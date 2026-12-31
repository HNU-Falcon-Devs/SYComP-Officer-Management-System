import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection } from "@/db";
import {
    notifications,
    pushSubscriptions,
    rateLimitBuckets,
    userSessions,
    users,
} from "@/db/schema";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { dispatchPushBatch } from "@/lib/notifications/push";
import { resolveEligibleRecipients } from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import {
    deleteAllUserPushSubscriptions,
    hashSubscriptionEndpoint,
    MAX_PUSH_SUBSCRIPTIONS_PER_USER,
    upsertPushSubscription,
} from "@/lib/notifications/subscriptions";

const cookieJar = vi.hoisted(() => ({
    value: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({
        get: (name: string) =>
            name === SESSION_COOKIE_NAME && cookieJar.value
                ? { name, value: cookieJar.value }
                : undefined,
    }),
}));

import { PATCH as notificationsReadPatch } from "./read/route";
import { GET as notificationsGet } from "./route";
import {
    DELETE as subscriptionsDelete,
    GET as subscriptionsGet,
    POST as subscriptionsPost,
} from "./subscriptions/route";

const directUrl = process.env.DIRECT_DATABASE_URL;
const TEST_VAPID = {
    publicKey: Buffer.alloc(65, 4).toString("base64url"),
    privateKey: Buffer.alloc(32, 7).toString("base64url"),
    subject: "mailto:tech@hnu.edu.ph",
};
const VALID_P256DH = Buffer.alloc(65, 9).toString("base64url");
const VALID_AUTH = Buffer.alloc(16, 5).toString("base64url");

function makeRequest(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    body?: unknown,
    options?: { origin?: string | null; userAgent?: string },
) {
    const headers = new Headers();
    if (body !== undefined) {
        headers.set("content-type", "application/json");
    }
    if (options?.origin !== null && method !== "GET") {
        headers.set("origin", options?.origin ?? "http://localhost:3000");
    }
    if (options?.userAgent) {
        headers.set("user-agent", options.userAgent);
    }
    return new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe.skipIf(!directUrl)("Notifications & Web Push routes (PostgreSQL integration)", () => {
    let conn: DbConnection;
    const createdUserIds: string[] = [];
    const savedVapidEnv = {
        VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
        VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
        VAPID_SUBJECT: process.env.VAPID_SUBJECT,
    };

    function setVapidEnv(enabled: boolean) {
        if (enabled) {
            process.env.VAPID_PUBLIC_KEY = TEST_VAPID.publicKey;
            process.env.VAPID_PRIVATE_KEY = TEST_VAPID.privateKey;
            process.env.VAPID_SUBJECT = TEST_VAPID.subject;
        } else {
            delete process.env.VAPID_PUBLIC_KEY;
            delete process.env.VAPID_PRIVATE_KEY;
            delete process.env.VAPID_SUBJECT;
        }
    }

    function restoreVapidEnv() {
        for (const [key, val] of Object.entries(savedVapidEnv)) {
            if (val === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = val;
            }
        }
    }

    beforeAll(() => {
        conn = createDb(directUrl!, { max: 2 });
    });

    beforeEach(() => {
        cookieJar.value = undefined;
        setVapidEnv(true);
    });

    afterEach(() => {
        restoreVapidEnv();
    });

    afterAll(async () => {
        if (createdUserIds.length > 0) {
            await conn.db
                .delete(pushSubscriptions)
                .where(inArray(pushSubscriptions.userId, createdUserIds));
            await conn.db
                .delete(notifications)
                .where(inArray(notifications.userId, createdUserIds));
            await conn.db
                .delete(userSessions)
                .where(inArray(userSessions.userId, createdUserIds));
            await conn.db
                .delete(rateLimitBuckets)
                .where(
                    inArray(
                        rateLimitBuckets.key,
                        createdUserIds.flatMap((id) => [
                            `notifications:read:user:${id}`,
                            `notifications:sub-write:user:${id}`,
                            `notifications:sub-delete:user:${id}`,
                        ]),
                    ),
                );
        }
        await conn.client.end();
    });

    async function createTestUser(
        role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER",
        accountStatus: "ACTIVE" | "DISABLED" | "NEEDS_REVIEW" = "ACTIVE",
    ) {
        const studentId = `NTF-${randomUUID().slice(0, 8).toUpperCase()}`;
        const passwordHash = await hashPassword(normalizeDefaultPassword("Santos", studentId));
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "Notif",
                lastName: "Santos",
                fullName: `Notif ${studentId}`,
                passwordHash,
                mustChangePassword: false,
                systemRole: role,
                accountStatus,
                disabledAt: accountStatus === "DISABLED" ? new Date() : null,
            })
            .returning();
        createdUserIds.push(user.id);
        const session = await createSession(conn.db, {
            userId: user.id,
            roleTierSnapshot: role,
        });
        return { user, token: session.token };
    }

    it("enforces 401, 403 ACCOUNT_HOLD, 403 CSRF, and Cache-Control: no-store across handlers", async () => {
        const unauthResponses = await Promise.all([
            notificationsGet(makeRequest("/api/notifications", "GET")),
            notificationsReadPatch(makeRequest("/api/notifications/read", "PATCH", { mode: "all" })),
            subscriptionsGet(makeRequest("/api/notifications/subscriptions", "GET")),
            subscriptionsPost(
                makeRequest("/api/notifications/subscriptions", "POST", {
                    endpoint: "https://fcm.googleapis.com/fcm/send/unauth",
                    keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                }),
            ),
            subscriptionsDelete(
                makeRequest("/api/notifications/subscriptions", "DELETE", { allDevices: true }),
            ),
        ]);
        for (const res of unauthResponses) {
            expect(res.status).toBe(401);
            expect(res.headers.get("cache-control")).toBe("no-store");
        }

        const member = await createTestUser("MEMBER", "ACTIVE");
        cookieJar.value = member.token;
        for (const res of [
            await notificationsReadPatch(
                makeRequest("/api/notifications/read", "PATCH", { mode: "all" }, { origin: null }),
            ),
            await subscriptionsPost(
                makeRequest(
                    "/api/notifications/subscriptions",
                    "POST",
                    {
                        endpoint: "https://fcm.googleapis.com/fcm/send/csrf",
                        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                    },
                    { origin: "https://evil.example.com" },
                ),
            ),
            await subscriptionsDelete(
                makeRequest(
                    "/api/notifications/subscriptions",
                    "DELETE",
                    { allDevices: true },
                    { origin: null },
                ),
            ),
        ]) {
            expect(res.status).toBe(403);
            expect(res.headers.get("cache-control")).toBe("no-store");
        }

        for (const status of ["DISABLED", "NEEDS_REVIEW"] as const) {
            const held = await createTestUser("MEMBER", status);
            cookieJar.value = held.token;
            const res = await notificationsGet(makeRequest("/api/notifications", "GET"));
            expect(res.status).toBe(403);
            expect(res.headers.get("cache-control")).toBe("no-store");
            expect(await res.json()).toMatchObject({ error: { code: "ACCOUNT_HOLD" } });
        }
    });

    it("enforces IDOR protection, cursor pagination, deduplication, and role-downgrade isolation", async () => {
        const officer = await createTestUser("OFFICER");
        const member = await createTestUser("MEMBER");
        const entityId = randomUUID();

        // Create both ALL_MEMBERS and OFFICERS_ONLY rows + verify dedupe returns only newly inserted rows
        const firstBatch = await conn.db.transaction(async (tx) => {
            const b1 = await createNotificationsInTx(tx, {
                category: "EVENT_PUBLISHED",
                visibility: "ALL_MEMBERS",
                title: "Public Event",
                bodyHtml: "<p>Welcome <strong>everyone</strong>!</p>",
                entityType: "event",
                entityId,
                dedupeKey: `event:${entityId}:pub`,
                recipients: [{ userId: officer.user.id, actionUrl: "/events/demo" }],
            });
            const b1Dup = await createNotificationsInTx(tx, {
                category: "EVENT_PUBLISHED",
                visibility: "ALL_MEMBERS",
                title: "Public Event Dup",
                body: "Should be ignored",
                entityType: "event",
                entityId,
                dedupeKey: `event:${entityId}:pub`,
                recipients: [{ userId: officer.user.id, actionUrl: "/events/demo" }],
            });
            const b2 = await createNotificationsInTx(tx, {
                category: "PROPOSAL_SUBMITTED",
                visibility: "OFFICERS_ONLY",
                title: "Internal Proposal",
                body: "Officers only details",
                entityType: "event",
                entityId,
                dedupeKey: `proposal:${entityId}:sub`,
                recipients: [{ userId: officer.user.id, actionUrl: "/events/demo?tab=overview" }],
            });
            expect(b1.items).toHaveLength(1);
            expect(b1.items[0].body).toBe("Welcome everyone!");
            expect(b1Dup.items).toHaveLength(0);
            expect(b2.items).toHaveLength(1);
            return { publicId: b1.items[0].notificationId, officerId: b2.items[0].notificationId };
        });

        // Verify recipient eligibility helper excludes non-ACTIVE, actor, and wrong role
        const exec = await createTestUser("EXECUTIVE");
        const disabledExec = await createTestUser("EXECUTIVE", "DISABLED");
        const eligibleExecs = await resolveEligibleRecipients(conn.db, {
            audience: "EXECUTIVES_ONLY",
            targetUserIds: [exec.user.id, disabledExec.user.id, member.user.id, officer.user.id],
            excludeActorId: officer.user.id,
        });
        expect(eligibleExecs).toEqual([{ userId: exec.user.id, systemRole: "EXECUTIVE" }]);

        // Cross-user IDOR checks
        cookieJar.value = member.token;
        expect(
            (await notificationsGet(makeRequest(`/api/notifications?userId=${officer.user.id}`, "GET"))).status,
        ).toBe(403);
        expect(
            (
                await notificationsReadPatch(
                    makeRequest("/api/notifications/read", "PATCH", {
                        mode: "single",
                        notificationId: firstBatch.publicId,
                    }),
                )
            ).status,
        ).toBe(404);

        // Officer sees both rows before downgrade
        cookieJar.value = officer.token;
        const page1Res = await notificationsGet(makeRequest("/api/notifications?limit=1", "GET"));
        expect(page1Res.status).toBe(200);
        const page1 = (await page1Res.json()) as {
            data: { items: Array<{ id: string }>; nextCursor: string | null; unreadCount: number };
        };
        expect(page1.data.items).toHaveLength(1);
        expect(page1.data.unreadCount).toBe(2);
        expect(page1.data.nextCursor).not.toBeNull();

        const page2Res = await notificationsGet(
            makeRequest(`/api/notifications?limit=1&cursor=${encodeURIComponent(page1.data.nextCursor!)}`, "GET"),
        );
        expect(page2Res.status).toBe(200);
        const page2 = (await page2Res.json()) as {
            data: { items: Array<{ id: string }>; nextCursor: string | null };
        };
        expect(page2.data.items).toHaveLength(1);
        expect(page2.data.items[0].id).not.toBe(page1.data.items[0].id);
        expect(page2.data.nextCursor).toBeNull();

        // Invalid calendar timestamps in cursor fail validation (400) before hitting PostgreSQL
        for (const badTimestamp of ["2026-02-31T00:00:00Z", "0000-01-01T00:00:00Z"]) {
            const badCursor = Buffer.from(
                JSON.stringify({ t: badTimestamp, id: randomUUID() }),
                "utf8",
            ).toString("base64url");
            const badCursorRes = await notificationsGet(
                makeRequest(`/api/notifications?cursor=${encodeURIComponent(badCursor)}`, "GET"),
            );
            expect(badCursorRes.status, badTimestamp).toBe(400);
            expect(badCursorRes.headers.get("cache-control")).toBe("no-store");
            expect(await badCursorRes.json()).toMatchObject({
                error: { code: "VALIDATION_ERROR" },
            });
        }

        // Downgrade officer -> MEMBER: live visibility blocks reading, marking read, and push delivery
        await conn.db
            .update(users)
            .set({ systemRole: "MEMBER" })
            .where(eq(users.id, officer.user.id));

        const downgradedRes = await notificationsGet(makeRequest("/api/notifications", "GET"));
        const downgraded = (await downgradedRes.json()) as {
            data: { items: Array<{ id: string; visibility: string }>; unreadCount: number };
        };
        expect(downgraded.data.items.map((i) => i.id)).toEqual([firstBatch.publicId]);
        expect(downgraded.data.unreadCount).toBe(1);

        expect(
            (
                await notificationsReadPatch(
                    makeRequest("/api/notifications/read", "PATCH", {
                        mode: "single",
                        notificationId: firstBatch.officerId,
                    }),
                )
            ).status,
        ).toBe(404);

        const markAllRes = await notificationsReadPatch(
            makeRequest("/api/notifications/read", "PATCH", { mode: "all" }),
        );
        expect(await markAllRes.json()).toMatchObject({
            data: { updatedCount: 1, unreadCount: 0 },
        });

        // Verify OFFICERS_ONLY row remained unread (untouched by downgraded MEMBER)
        const [stillUnread] = await conn.db
            .select({ readAt: notifications.readAt })
            .from(notifications)
            .where(eq(notifications.id, firstBatch.officerId));
        expect(stillUnread.readAt).toBeNull();
    });

    it("filters unread notifications and returns 429 RATE_LIMITED with Retry-After", async () => {
        const member = await createTestUser("MEMBER");
        const entityId = randomUUID();
        const created = await conn.db.transaction(async (tx) => {
            const first = await createNotificationsInTx(tx, {
                category: "ANNOUNCEMENT_PUBLISHED",
                visibility: "ALL_MEMBERS",
                title: "First Unread",
                body: "Will be marked read",
                entityType: "announcement",
                entityId,
                dedupeKey: `unread-test:${entityId}:1`,
                recipients: [{ userId: member.user.id, actionUrl: "/portal/announcements" }],
            });
            const second = await createNotificationsInTx(tx, {
                category: "EVENT_PUBLISHED",
                visibility: "ALL_MEMBERS",
                title: "Second Unread",
                body: "Stays unread",
                entityType: "event",
                entityId,
                dedupeKey: `unread-test:${entityId}:2`,
                recipients: [{ userId: member.user.id, actionUrl: "/portal/calendar" }],
            });
            return {
                firstId: first.items[0].notificationId,
                secondId: second.items[0].notificationId,
            };
        });

        cookieJar.value = member.token;
        const markOneRes = await notificationsReadPatch(
            makeRequest("/api/notifications/read", "PATCH", {
                mode: "single",
                notificationId: created.firstId,
            }),
        );
        expect(markOneRes.status).toBe(200);

        const unreadRes = await notificationsGet(
            makeRequest("/api/notifications?filter=unread", "GET"),
        );
        expect(unreadRes.status).toBe(200);
        expect(unreadRes.headers.get("cache-control")).toBe("no-store");
        const unreadBody = (await unreadRes.json()) as {
            data: { items: Array<{ id: string }>; unreadCount: number };
        };
        expect(unreadBody.data.items.map((item) => item.id)).toEqual([created.secondId]);
        expect(unreadBody.data.unreadCount).toBe(1);

        await conn.db
            .insert(rateLimitBuckets)
            .values({
                key: `notifications:read:user:${member.user.id}`,
                count: 60,
                windowExpiresAt: new Date(Date.now() + 60_000),
                updatedAt: new Date(),
            })
            .onConflictDoUpdate({
                target: rateLimitBuckets.key,
                set: {
                    count: 60,
                    windowExpiresAt: new Date(Date.now() + 60_000),
                    updatedAt: new Date(),
                },
            });

        const limitedRes = await notificationsReadPatch(
            makeRequest("/api/notifications/read", "PATCH", { mode: "all" }),
        );
        expect(limitedRes.status).toBe(429);
        expect(limitedRes.headers.get("cache-control")).toBe("no-store");
        expect(Number(limitedRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
        expect(await limitedRes.json()).toMatchObject({
            error: { code: "RATE_LIMITED" },
        });
    });

    it("handles >200-row chunked notification inserts inside a transaction", async () => {
        const recipients = await Promise.all(
            Array.from({ length: 205 }, async () => {
                const { user } = await createTestUser("MEMBER");
                return { userId: user.id, actionUrl: "/portal/announcements" };
            }),
        );
        const batch = await conn.db.transaction((tx) =>
            createNotificationsInTx(tx, {
                category: "ANNOUNCEMENT_PUBLISHED",
                visibility: "ALL_MEMBERS",
                title: "Bulk Notice",
                body: "Chunked insert verification",
                entityType: "announcement",
                entityId: randomUUID(),
                recipients,
            }),
        );
        expect(batch.items).toHaveLength(205);
    });

    it("validates SSRF/keys/503, re-binds shared endpoints, enforces 10-device cap, and prunes on push failure", async () => {
        const userA = await createTestUser("OFFICER");
        const userB = await createTestUser("MEMBER");
        const sharedEndpoint = `https://fcm.googleapis.com/fcm/send/shared-${randomUUID()}`;

        // 503 when VAPID unset
        setVapidEnv(false);
        cookieJar.value = userA.token;
        const disabledStatus = await subscriptionsGet(
            makeRequest("/api/notifications/subscriptions", "GET"),
        );
        expect(await disabledStatus.json()).toMatchObject({
            data: { pushEnabled: false, vapidPublicKey: null, activeDeviceCount: 0, devices: [] },
        });
        const unconfiguredRes = await subscriptionsPost(
            makeRequest("/api/notifications/subscriptions", "POST", {
                endpoint: sharedEndpoint,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            }),
        );
        expect(unconfiguredRes.status).toBe(503);
        expect(await unconfiguredRes.json()).toMatchObject({
            error: { code: "PUSH_NOT_CONFIGURED" },
        });

        // 400 on SSRF and malformed key
        setVapidEnv(true);
        expect(
            (
                await subscriptionsPost(
                    makeRequest("/api/notifications/subscriptions", "POST", {
                        endpoint: "https://127.0.0.1/fcm/send/ssrf",
                        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                    }),
                )
            ).status,
        ).toBe(400);
        expect(
            (
                await subscriptionsPost(
                    makeRequest("/api/notifications/subscriptions", "POST", {
                        endpoint: sharedEndpoint,
                        keys: { p256dh: Buffer.alloc(10, 1).toString("base64url"), auth: VALID_AUTH },
                    }),
                )
            ).status,
        ).toBe(400);

        // User A subscribes
        const regARes = await subscriptionsPost(
            makeRequest(
                "/api/notifications/subscriptions",
                "POST",
                { endpoint: sharedEndpoint, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
                { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0 Mobile" },
            ),
        );
        expect(regARes.status).toBe(201);
        const regA = (await regARes.json()) as {
            data: {
                subscription: { id: string; endpointHash: string; deviceLabel: string };
                activeDeviceCount: number;
            };
        };
        expect(regA.data.subscription.endpointHash).toBe(hashSubscriptionEndpoint(sharedEndpoint));
        expect(regA.data.subscription.deviceLabel).toBe("Chrome on Android");
        expect(JSON.stringify(regA)).not.toContain(sharedEndpoint);
        expect(JSON.stringify(regA)).not.toContain(VALID_P256DH);
        expect(JSON.stringify(regA)).not.toContain(VALID_AUTH);

        // Backdate createdAt and lastSuccessAt on A; same-user refresh preserves createdAt,
        // while User B re-binding resets owner, createdAt, and lastSuccessAt.
        const oldTimestamp = new Date("2026-12-01T00:00:00Z");
        await conn.db
            .update(pushSubscriptions)
            .set({ createdAt: oldTimestamp, lastSuccessAt: oldTimestamp })
            .where(eq(pushSubscriptions.id, regA.data.subscription.id));

        await subscriptionsPost(
            makeRequest("/api/notifications/subscriptions", "POST", {
                endpoint: sharedEndpoint,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            }),
        );
        const [refreshedByA] = await conn.db
            .select()
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.endpoint, sharedEndpoint));
        expect(refreshedByA.createdAt.toISOString()).toBe(oldTimestamp.toISOString());
        expect(refreshedByA.lastSuccessAt?.toISOString()).toBe(oldTimestamp.toISOString());

        cookieJar.value = userB.token;
        await subscriptionsPost(
            makeRequest("/api/notifications/subscriptions", "POST", {
                endpoint: sharedEndpoint,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            }),
        );
        const [rebound] = await conn.db
            .select()
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.endpoint, sharedEndpoint));
        expect(rebound.userId).toBe(userB.user.id);
        expect(rebound.lastSuccessAt).toBeNull();
        expect(rebound.createdAt.getTime()).toBeGreaterThan(oldTimestamp.getTime());

        // Cross-user IDOR on DELETE
        cookieJar.value = userA.token;
        expect(
            (
                await subscriptionsDelete(
                    makeRequest("/api/notifications/subscriptions", "DELETE", {
                        subscriptionId: rebound.id,
                    }),
                )
            ).status,
        ).toBe(404);
        const foreignEndpointDel = await subscriptionsDelete(
            makeRequest("/api/notifications/subscriptions", "DELETE", { endpoint: sharedEndpoint }),
        );
        expect(foreignEndpointDel.status).toBe(200);
        expect(await foreignEndpointDel.json()).toMatchObject({ data: { deletedCount: 0 } });

        // 10-device cap eviction for User A
        for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS_PER_USER + 2; i++) {
            await upsertPushSubscription(
                conn.db,
                userA.user.id,
                {
                    endpoint: `https://fcm.googleapis.com/fcm/send/cap-${userA.user.id}-${i}`,
                    keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                },
                "Chrome/120 Linux",
            );
        }
        const statusARes = await subscriptionsGet(
            makeRequest("/api/notifications/subscriptions", "GET"),
        );
        const statusA = (await statusARes.json()) as {
            data: { activeDeviceCount: number; vapidPublicKey: string; devices: Array<{ id: string }> };
        };
        expect(statusA.data.vapidPublicKey).toBe(TEST_VAPID.publicKey);
        expect(statusA.data.activeDeviceCount).toBe(MAX_PUSH_SUBSCRIPTIONS_PER_USER);

        // Post-commit dispatchPushBatch prunes 410 Gone and keeps healthy devices updated
        const [firstSub] = await conn.db
            .select()
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, userA.user.id))
            .limit(1);
        const goneEndpoint = firstSub.endpoint;
        const dispatchSummary = await dispatchPushBatch(
            conn.db,
            {
                items: [
                    {
                        notificationId: randomUUID(),
                        userId: userA.user.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Live Push",
                        body: "Checking prune",
                        actionUrl: "/events/demo",
                        entityType: "event",
                        entityId: randomUUID(),
                        createdAt: new Date().toISOString(),
                    },
                ],
            },
            {
                vapidConfig: TEST_VAPID,
                logger: () => {},
                sender: async (sub) => {
                    if (sub.endpoint === goneEndpoint) {
                        throw Object.assign(new Error("Expired"), { statusCode: 410 });
                    }
                },
            },
        );
        expect(dispatchSummary.prunedGone).toBe(1);
        expect(dispatchSummary.succeeded).toBe(MAX_PUSH_SUBSCRIPTIONS_PER_USER - 1);

        // Delete remaining by endpoint, allDevices, and lifecycle cleanup helper
        const [{ count: remainingBeforeCleanup }] = await conn.db
            .select({ count: sql<number>`count(*)::int` })
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, userA.user.id));
        expect(remainingBeforeCleanup).toBe(MAX_PUSH_SUBSCRIPTIONS_PER_USER - 1);

        const removedByHelper = await deleteAllUserPushSubscriptions(conn.db, userA.user.id);
        expect(removedByHelper).toBe(MAX_PUSH_SUBSCRIPTIONS_PER_USER - 1);

        // Delete by own endpoint, verify 5-failure auto-prune, downgrade push skip, and allDevices
        await conn.db
            .update(pushSubscriptions)
            .set({ failureCount: 4 })
            .where(eq(pushSubscriptions.userId, userB.user.id));
        const failPruneSummary = await dispatchPushBatch(
            conn.db,
            {
                items: [
                    {
                        notificationId: randomUUID(),
                        userId: userB.user.id,
                        category: "TASK_ASSIGNED",
                        visibility: "OFFICERS_ONLY",
                        title: "Hidden",
                        body: "Downgraded MEMBER must not receive",
                        actionUrl: "/tasks",
                        entityType: "task",
                        entityId: randomUUID(),
                        createdAt: new Date().toISOString(),
                    },
                    {
                        notificationId: randomUUID(),
                        userId: userB.user.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Fail 5th",
                        body: "Triggers max failure prune",
                        actionUrl: "/portal/calendar",
                        entityType: "event",
                        entityId: randomUUID(),
                        createdAt: new Date().toISOString(),
                    },
                ],
            },
            {
                vapidConfig: TEST_VAPID,
                logger: () => {},
                sender: async () => {
                    throw Object.assign(new Error("Temporary failure"), { statusCode: 503 });
                },
            },
        );
        expect(failPruneSummary).toMatchObject({
            attempted: 1,
            failedTransient: 1,
            prunedMaxFailures: 1,
        });
        expect(
            await conn.db
                .select()
                .from(pushSubscriptions)
                .where(eq(pushSubscriptions.userId, userB.user.id)),
        ).toHaveLength(0);

        const endpointB = `https://fcm.googleapis.com/fcm/send/del-b-${randomUUID()}`;
        cookieJar.value = userB.token;
        await subscriptionsPost(
            makeRequest("/api/notifications/subscriptions", "POST", {
                endpoint: endpointB,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            }),
        );
        const delByEndpoint = await subscriptionsDelete(
            makeRequest("/api/notifications/subscriptions", "DELETE", { endpoint: endpointB }),
        );
        expect(await delByEndpoint.json()).toMatchObject({ data: { deletedCount: 1 } });

        await subscriptionsPost(
            makeRequest("/api/notifications/subscriptions", "POST", {
                endpoint: sharedEndpoint,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            }),
        );
        const delB = await subscriptionsDelete(
            makeRequest("/api/notifications/subscriptions", "DELETE", { allDevices: true }),
        );
        expect(await delB.json()).toMatchObject({ data: { deletedCount: 1 } });
    });

    it("preserves a refreshed subscription during an overlapping failure-prune race", async () => {
        const racedUser = await createTestUser("MEMBER");
        const racedEndpoint = `https://fcm.googleapis.com/fcm/send/race-${randomUUID()}`;

        const { subscription } = await upsertPushSubscription(
            conn.db,
            racedUser.user.id,
            {
                endpoint: racedEndpoint,
                keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            },
            "Chrome/120 Linux",
        );
        await conn.db
            .update(pushSubscriptions)
            .set({ failureCount: 4 })
            .where(eq(pushSubscriptions.id, subscription.id));

        let refreshedDuringDelete = false;
        const racingDb = new Proxy(conn.db, {
            get(target, prop, receiver) {
                if (prop === "delete") {
                    return (table: Parameters<typeof target.delete>[0]) => {
                        const deleteQuery = target.delete(table);
                        return {
                            where: (whereClause: Parameters<typeof deleteQuery.where>[0]) => {
                                const whereQuery = deleteQuery.where(whereClause);
                                return {
                                    returning: async (fields?: Record<string, unknown>) => {
                                        if (!refreshedDuringDelete) {
                                            refreshedDuringDelete = true;
                                            await upsertPushSubscription(
                                                conn.db,
                                                racedUser.user.id,
                                                {
                                                    endpoint: racedEndpoint,
                                                    keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
                                                },
                                                "Chrome/120 Linux",
                                            );
                                        }
                                        return fields
                                            ? whereQuery.returning(fields as never)
                                            : whereQuery.returning();
                                    },
                                };
                            },
                        };
                    };
                }
                const value = Reflect.get(target, prop, receiver);
                return typeof value === "function" ? value.bind(target) : value;
            },
        });

        const summary = await dispatchPushBatch(
            racingDb,
            {
                items: [
                    {
                        notificationId: randomUUID(),
                        userId: racedUser.user.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Race Test",
                        body: "Overlapping refresh prevents stale prune",
                        actionUrl: "/portal/calendar",
                        entityType: "event",
                        entityId: randomUUID(),
                        createdAt: new Date().toISOString(),
                    },
                ],
            },
            {
                vapidConfig: TEST_VAPID,
                logger: () => {},
                sender: async () => {
                    throw Object.assign(new Error("Temporary failure"), { statusCode: 503 });
                },
            },
        );

        expect(refreshedDuringDelete).toBe(true);
        expect(summary).toMatchObject({
            attempted: 1,
            failedTransient: 1,
            prunedMaxFailures: 0,
        });
        const [surviving] = await conn.db
            .select({ id: pushSubscriptions.id, failureCount: pushSubscriptions.failureCount })
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.id, subscription.id));
        expect(surviving).toEqual({ id: subscription.id, failureCount: 0 });
    });

    it("preserves plain-text computing titles with angle brackets in feed and push batch while sanitizing HTML bodies", async () => {
        const member = await createTestUser("MEMBER");
        const cases = [
            { input: "C++ Workshop: vector<int>", expected: "C++ Workshop: vector<int>" },
            { input: "Preventing <script> XSS", expected: "Preventing <script> XSS" },
            { input: "<style> & CSS Grid Basics", expected: "<style> & CSS Grid Basics" },
            { input: "  \n\t\u0000 ", expected: "EVENT_PUBLISHED" },
            { input: "X".repeat(175), expected: `${"X".repeat(157)}...` },
        ];
        const htmlBody = "<p>Bring <strong>laptops</strong><script>alert(1)</script></p>";

        const batchItems = await conn.db.transaction(async (tx) => {
            const results = [];
            for (const testCase of cases) {
                const batch = await createNotificationsInTx(tx, {
                    category: "EVENT_PUBLISHED",
                    visibility: "ALL_MEMBERS",
                    title: testCase.input,
                    bodyHtml: htmlBody,
                    entityType: "event",
                    entityId: randomUUID(),
                    recipients: [{ userId: member.user.id, actionUrl: "/portal/calendar" }],
                });
                results.push(...batch.items);
            }
            return results;
        });

        expect(batchItems.map((item) => item.title)).toEqual(cases.map((c) => c.expected));
        expect(batchItems.every((item) => item.body === "Bring laptops")).toBe(true);

        cookieJar.value = member.token;
        const res = await notificationsGet(makeRequest("/api/notifications?limit=10", "GET"));
        expect(res.status).toBe(200);
        const json = (await res.json()) as {
            data: { items: Array<{ id: string; title: string; body: string }> };
        };
        const expectedById = new Map(batchItems.map((item) => [item.notificationId, item.title]));
        expect(json.data.items).toHaveLength(cases.length);
        for (const item of json.data.items) {
            expect(item.title).toBe(expectedById.get(item.id));
            expect(item.title.length).toBeLessThanOrEqual(160);
            expect(item.body).toBe("Bring laptops");
        }
    });

    it("preserves plain-text notification bodies with angle brackets while sanitizing bodyHtml", async () => {
        const member = await createTestUser("MEMBER");
        const cases = [
            {
                input: "Workshop on vector<int> & map<K, V>",
                expected: "Workshop on vector<int> & map<K, V>",
            },
            {
                input: '"Preventing <script> XSS" is ready for review.',
                expected: '"Preventing <script> XSS" is ready for review.',
            },
            {
                input: "<style> & CSS Grid Basics",
                expected: "<style> & CSS Grid Basics",
            },
            {
                input: "  Line 1\r\n\tLine 2\u0000  ",
                expected: "Line 1 Line 2",
            },
            {
                input: "B".repeat(335),
                expected: `${"B".repeat(317)}...`,
            },
        ];

        const batchItems = await conn.db.transaction(async (tx) => {
            const results = [];
            for (const testCase of cases) {
                const batch = await createNotificationsInTx(tx, {
                    category: "TASK_UPDATED",
                    visibility: "ALL_MEMBERS",
                    title: "Plain-text body check",
                    body: testCase.input,
                    entityType: "task",
                    entityId: randomUUID(),
                    recipients: [{ userId: member.user.id, actionUrl: "/portal/calendar" }],
                });
                results.push(...batch.items);
            }
            return results;
        });

        expect(batchItems.map((item) => item.body)).toEqual(cases.map((c) => c.expected));

        cookieJar.value = member.token;
        const res = await notificationsGet(makeRequest("/api/notifications?limit=10", "GET"));
        expect(res.status).toBe(200);
        const json = (await res.json()) as {
            data: { items: Array<{ id: string; body: string }> };
        };
        const expectedById = new Map(batchItems.map((item) => [item.notificationId, item.body]));
        expect(json.data.items).toHaveLength(cases.length);
        for (const item of json.data.items) {
            expect(item.body).toBe(expectedById.get(item.id));
            expect(item.body.length).toBeLessThanOrEqual(320);
        }
    });
});
