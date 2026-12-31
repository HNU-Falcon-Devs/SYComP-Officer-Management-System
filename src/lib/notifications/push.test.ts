import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { sendNotification as sendWebPushNotification } from "web-push";
import type { VapidConfig } from "@/config/env";
import type { Database } from "@/db";
import {
    dispatchPushBatch,
    getPushTtlSeconds,
    MAX_PUSH_FAILURE_COUNT,
    PUSH_DISPATCH_CONCURRENCY,
    PUSH_REQUEST_TIMEOUT_MS,
    PUSH_TTL_BROADCAST_SECONDS,
    PUSH_TTL_WORKFLOW_SECONDS,
    schedulePushDispatch,
} from "./push";
import type { PendingPushBatch, PendingPushItem } from "./types";

const TEST_VAPID: VapidConfig = {
    publicKey: Buffer.alloc(65, 4).toString("base64url"),
    privateKey: Buffer.alloc(32, 7).toString("base64url"),
    subject: "mailto:tech@hnu.edu.ph",
};

function makeBatchItem(overrides: Partial<PendingPushItem> = {}): PendingPushItem {
    return {
        notificationId: "11111111-1111-4111-8111-111111111111",
        userId: "u-1",
        category: "ANNOUNCEMENT_PUBLISHED",
        visibility: "ALL_MEMBERS",
        title: "Notice",
        body: "Summary body",
        actionUrl: "/portal/announcements",
        entityType: "announcement",
        entityId: "22222222-2222-4222-8222-222222222222",
        createdAt: "2026-12-30T10:00:00.000Z",
        ...overrides,
    };
}

function makeFakeDb(
    rows: Array<{
        id: string;
        userId: string;
        endpoint: string;
        p256dhKey: string;
        authSecret: string;
        systemRole: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER";
    }>,
    failureCountAfterUpdate: Record<string, number> = {},
    deleteReturningRows: Array<{ id: string }> = [{ id: "deleted" }],
) {
    const deleteWhereClauses: unknown[] = [];
    const updatedSuccessSets: unknown[] = [];
    const updatedFailureSets: unknown[] = [];
    const select = vi.fn().mockReturnValue({
        from: () => ({
            innerJoin: () => ({
                where: async () => rows,
            }),
        }),
    });
    const del = vi.fn().mockImplementation(() => ({
        where: (whereClause: unknown) => {
            deleteWhereClauses.push(whereClause);
            return {
                returning: async () => deleteReturningRows,
            };
        },
    }));
    const update = vi.fn().mockImplementation(() => ({
        set: (values: Record<string, unknown>) => ({
            where: () => {
                if ("lastSuccessAt" in values) {
                    updatedSuccessSets.push(values);
                    return Promise.resolve([]);
                }
                updatedFailureSets.push(values);
                return {
                    returning: async () =>
                        Object.entries(failureCountAfterUpdate).map(([id, failureCount]) => ({
                            id,
                            failureCount,
                        })),
                };
            },
        }),
    }));

    return {
        db: { select, delete: del, update } as unknown as Database,
        select,
        del,
        update,
        deleteWhereClauses,
        updatedSuccessSets,
        updatedFailureSets,
    };
}

describe("Web Push dispatcher & scheduler", () => {
    it("exports sendNotification as a named function from web-push", () => {
        expect(typeof sendWebPushNotification).toBe("function");
    });

    it("maps broadcast vs workflow TTLs accurately", () => {
        expect(getPushTtlSeconds("ANNOUNCEMENT_PUBLISHED")).toBe(PUSH_TTL_BROADCAST_SECONDS);
        expect(getPushTtlSeconds("EVENT_PUBLISHED")).toBe(PUSH_TTL_BROADCAST_SECONDS);
        expect(getPushTtlSeconds("PROPOSAL_SUBMITTED")).toBe(PUSH_TTL_WORKFLOW_SECONDS);
        expect(getPushTtlSeconds("PROPOSAL_REVIEWED")).toBe(PUSH_TTL_WORKFLOW_SECONDS);
        expect(getPushTtlSeconds("TASK_ASSIGNED")).toBe(PUSH_TTL_WORKFLOW_SECONDS);
        expect(getPushTtlSeconds("TASK_UPDATED")).toBe(PUSH_TTL_WORKFLOW_SECONDS);
    });

    it("skips DB queries and outbound sends when VAPID is disabled", async () => {
        const fake = makeFakeDb([]);
        const sender = vi.fn();
        const summary = await dispatchPushBatch(
            fake.db,
            { items: [makeBatchItem()] },
            { vapidConfig: null, sender },
        );

        expect(summary.skippedDisabled).toBe(true);
        expect(summary.attempted).toBe(0);
        expect(fake.select).not.toHaveBeenCalled();
        expect(sender).not.toHaveBeenCalled();
    });

    it("enforces concurrency <= 15, timeout option, and live role downgrade visibility skip", async () => {
        const rows = Array.from({ length: 30 }, (_, idx) => ({
            id: `sub-${idx}`,
            userId: `u-${idx}`,
            endpoint: `https://fcm.googleapis.com/fcm/send/device-${idx}`,
            p256dhKey: Buffer.alloc(65, 1).toString("base64url"),
            authSecret: Buffer.alloc(16, 2).toString("base64url"),
            systemRole: idx === 0 ? ("MEMBER" as const) : ("OFFICER" as const),
        }));
        const batch: PendingPushBatch = {
            items: rows.map((row, idx) =>
                makeBatchItem({
                    notificationId: `n-${idx}`,
                    userId: row.userId,
                    visibility: idx === 0 ? "OFFICERS_ONLY" : "ALL_MEMBERS",
                    category: idx % 2 === 0 ? "EVENT_PUBLISHED" : "TASK_ASSIGNED",
                }),
            ),
        };

        const fake = makeFakeDb(rows);
        let inFlight = 0;
        let maxInFlight = 0;
        const sender = vi.fn(async (_sub, _payload, options) => {
            expect(options.timeoutMs).toBe(PUSH_REQUEST_TIMEOUT_MS);
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 10));
            inFlight -= 1;
        });

        const summary = await dispatchPushBatch(fake.db, batch, {
            vapidConfig: TEST_VAPID,
            sender,
        });

        expect(summary.attempted).toBe(29);
        expect(summary.succeeded).toBe(29);
        expect(maxInFlight).toBeLessThanOrEqual(PUSH_DISPATCH_CONCURRENCY);
        expect(fake.updatedSuccessSets).toHaveLength(1);
    });

    it("prunes 404/410 and 5-failure subscriptions and emits aggregate-only logs without secrets", async () => {
        const secretEndpoint = "https://fcm.googleapis.com/fcm/send/secret-endpoint-token";
        const secretP256dh = Buffer.alloc(65, 11).toString("base64url");
        const secretAuth = Buffer.alloc(16, 22).toString("base64url");

        const fake = makeFakeDb(
            [
                {
                    id: "sub-gone",
                    userId: "u-1",
                    endpoint: secretEndpoint,
                    p256dhKey: secretP256dh,
                    authSecret: secretAuth,
                    systemRole: "MEMBER",
                },
                {
                    id: "sub-fail",
                    userId: "u-2",
                    endpoint: "https://updates.push.services.mozilla.com/wpush/v2/fail-device",
                    p256dhKey: secretP256dh,
                    authSecret: secretAuth,
                    systemRole: "MEMBER",
                },
            ],
            { "sub-fail": 5 },
        );

        const logger = vi.fn();
        const sender = vi.fn(async (sub) => {
            if (sub.endpoint === secretEndpoint) {
                throw Object.assign(new Error("Gone"), { statusCode: 410 });
            }
            throw Object.assign(new Error("Service unavailable"), { statusCode: 503 });
        });

        const summary = await dispatchPushBatch(
            fake.db,
            {
                items: [
                    makeBatchItem({ userId: "u-1" }),
                    makeBatchItem({ userId: "u-2", notificationId: "n-2" }),
                ],
            },
            { vapidConfig: TEST_VAPID, sender, logger },
        );

        expect(summary).toMatchObject({
            skippedDisabled: false,
            attempted: 2,
            succeeded: 0,
            prunedGone: 1,
            failedTransient: 1,
            prunedMaxFailures: 1,
        });
        expect(fake.del).toHaveBeenCalledTimes(2);
        const pruneQuery = new PgDialect().sqlToQuery(fake.deleteWhereClauses[1] as SQL);
        expect(pruneQuery.sql).toContain('"failure_count" >=');
        expect(pruneQuery.params).toContain(MAX_PUSH_FAILURE_COUNT);
        expect(logger).toHaveBeenCalledTimes(1);
        const serializedLog = JSON.stringify(logger.mock.calls[0]);
        expect(serializedLog).not.toContain(secretEndpoint);
        expect(serializedLog).not.toContain(secretP256dh);
        expect(serializedLog).not.toContain(secretAuth);
        expect(serializedLog).not.toContain(TEST_VAPID.privateKey);
    });

    it("does not count a failure-pruned subscription when conditional delete matches zero rows", async () => {
        const fake = makeFakeDb(
            [
                {
                    id: "sub-refreshed",
                    userId: "u-1",
                    endpoint: "https://fcm.googleapis.com/fcm/send/refreshed-device",
                    p256dhKey: Buffer.alloc(65, 11).toString("base64url"),
                    authSecret: Buffer.alloc(16, 22).toString("base64url"),
                    systemRole: "MEMBER",
                },
            ],
            { "sub-refreshed": MAX_PUSH_FAILURE_COUNT },
            [],
        );

        const summary = await dispatchPushBatch(
            fake.db,
            { items: [makeBatchItem({ userId: "u-1" })] },
            {
                vapidConfig: TEST_VAPID,
                logger: () => {},
                sender: async () => {
                    throw Object.assign(new Error("Temporary failure"), { statusCode: 503 });
                },
            },
        );

        expect(summary).toMatchObject({
            attempted: 1,
            failedTransient: 1,
            prunedMaxFailures: 0,
        });
        expect(fake.del).toHaveBeenCalledTimes(1);
    });

    it("schedules via after() and falls back safely outside Next.js request scope", async () => {
        const fake = makeFakeDb([]);
        const scheduled: Array<() => Promise<void>> = [];
        schedulePushDispatch(fake.db, { items: [makeBatchItem()] }, {
            afterFn: (fn) => scheduled.push(fn),
        });
        expect(scheduled).toHaveLength(1);
        await scheduled[0]();

        expect(() =>
            schedulePushDispatch(fake.db, { items: [makeBatchItem()] }, {
                afterFn: () => {
                    throw new Error("after called outside request scope");
                },
            }),
        ).not.toThrow();
    });
});
