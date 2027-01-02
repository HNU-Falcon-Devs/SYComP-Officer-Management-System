import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as database from "@/db";
import {
    academicTerms,
    announcements,
    auditLogs,
    events,
    notifications,
    userSessions,
    users,
} from "@/db/schema";
import * as audit from "@/lib/audit";
import * as server from "@/lib/auth/server";
import * as txGuards from "@/lib/auth/tx-guards";
import { loadPortalHomeData } from "@/app/(portal)/portal/_lib/queries";
import { createSession } from "@/lib/auth/session";
import type { SystemRole } from "@/config/permissions";
import { toSessionActorDto } from "@/lib/auth/dto";
import { queryUserNotifications } from "@/lib/notifications/service";
import { loadAnnouncement, queryAnnouncements } from "./_lib/queries";

const jar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
    cookies: async () => ({ get: () => (jar.token ? { value: jar.token } : undefined) }),
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
    redirect: (path: string) => {
        throw new Error(`REDIRECT:${path}`);
    },
    notFound: () => {
        throw new Error("NOT_FOUND");
    },
}));
import { GET, POST } from "./route";
import { GET as detail, PATCH } from "./[id]/route";
import AnnouncementsPage from "@/app/(workspace)/announcements/page";
import AnnouncementPage from "@/app/(workspace)/announcements/[id]/page";
import PortalAnnouncementsPage from "@/app/(portal)/portal/announcements/page";

const directUrl = process.env.DIRECT_DATABASE_URL;
describe.skipIf(!directUrl)("announcement governance on disposable PostgreSQL", () => {
    let admin: database.DbConnection;
    let conn: database.DbConnection;
    let databaseName: string;
    let databaseUrl: string;
    let termId: string;
    let officer: Awaited<ReturnType<typeof makeUser>>;
    let other: Awaited<ReturnType<typeof makeUser>>;
    let executive: Awaited<ReturnType<typeof makeUser>>;
    let member: Awaited<ReturnType<typeof makeUser>>;
    let superAdmin: Awaited<ReturnType<typeof makeUser>>;
    let draftId: string;
    let publishedId: string;
    const bg = { break_glass: true, reason: "Approved local governance verification" };

    async function makeUser(role: SystemRole) {
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: `ANN-${randomUUID().slice(0, 8)}`,
                firstName: "Notice",
                lastName: role,
                fullName: `Notice ${role}`,
                passwordHash: "synthetic-test-fixture",
                systemRole: role,
                mustChangePassword: false,
            })
            .returning();
        return {
            user,
            token: (await createSession(conn.db, { userId: user.id, roleTierSnapshot: role }))
                .token,
        };
    }
    function request(
        method = "GET",
        body?: unknown,
        path = "/api/announcements",
        origin = "http://localhost:3000",
    ) {
        return new Request(`http://localhost:3000${path}`, {
            method,
            headers: { origin, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    }
    async function create(who = officer, overrides = {}) {
        jar.token = who.token;
        return POST(
            request("POST", {
                academicTermId: termId,
                title: "Computing assembly",
                bodyHtml: "<p>Read the official notice.</p>",
                audience: "ALL_MEMBERS",
                ...overrides,
            }),
        );
    }
    async function row(id: string) {
        return (await conn.db.select().from(announcements).where(eq(announcements.id, id)))[0];
    }
    async function patch(id: string, action: string, who = executive, extra = {}) {
        jar.token = who.token;
        return PATCH(
            request("PATCH", {
                action,
                expectedUpdatedAt: (await row(id)).updatedAt.toISOString(),
                ...extra,
            }),
            { params: Promise.resolve({ id }) },
        );
    }
    async function freshDraft(who = officer) {
        const response = await create(who);
        expect(response.status).toBe(201);
        return (await response.json()).data.announcement.id as string;
    }
    beforeAll(async () => {
        admin = database.createDb(directUrl!, { max: 1 });
        databaseName = `announcement_${randomUUID().replaceAll("-", "")}`;
        await admin.client.unsafe(`CREATE DATABASE "${databaseName}"`);
        const url = new URL(directUrl!);
        url.pathname = `/${databaseName}`;
        databaseUrl = url.toString();
        conn = database.createDb(databaseUrl, { max: 4 });
        await migrate(conn.db, { migrationsFolder: "./drizzle" });
        vi.spyOn(database, "getDb").mockReturnValue(conn.db);
        [officer, other, executive, member, superAdmin] = await Promise.all([
            makeUser("OFFICER"),
            makeUser("OFFICER"),
            makeUser("EXECUTIVE"),
            makeUser("MEMBER"),
            makeUser("SUPER_ADMIN"),
        ]);
        const [term] = await conn.db
            .insert(academicTerms)
            .values({
                code: "M5A-TEST",
                name: "Announcement test term",
                status: "ACTIVE",
                createdBy: executive.user.id,
                startDate: "2026-08-01",
                endDate: "2027-05-31",
            })
            .returning();
        termId = term.id;
        draftId = await freshDraft();
        publishedId = await freshDraft();
        expect((await patch(publishedId, "PUBLISH")).status).toBe(200);
    }, 30_000);
    afterAll(async () => {
        vi.restoreAllMocks();
        await conn?.client.end();
        if (admin && databaseName) {
            await admin.client.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
            await admin.client.end();
        }
    });

    it("isolates Officers' drafts in list, detail and direct page queries", async () => {
        jar.token = other.token;
        const response = await GET(request("GET", undefined, "/api/announcements?status=DRAFT"));
        expect(response.status).toBe(200);
        expect((await response.json()).data.items).toEqual([]);
        const emptyAudience = await GET(
            request("GET", undefined, "/api/announcements?status=DRAFT&audience="),
        );
        expect(emptyAudience.status).toBe(200);
        expect((await emptyAudience.json()).data.items).toEqual([]);
        expect((await detail(request(), { params: Promise.resolve({ id: draftId }) })).status).toBe(
            404,
        );
        await expect(
            AnnouncementPage({ params: Promise.resolve({ id: draftId }) }),
        ).rejects.toThrow("NOT_FOUND");
        jar.token = officer.token;
        expect((await detail(request(), { params: Promise.resolve({ id: draftId }) })).status).toBe(
            200,
        );
        expect(
            (await GET(request("GET", undefined, "/api/announcements?status=DRAFT"))).status,
        ).toBe(200);
    });
    it("lets Executives review every draft without granting cross-author editing", async () => {
        jar.token = executive.token;
        const response = await GET(request("GET", undefined, "/api/announcements?status=DRAFT"));
        expect((await response.json()).data.items.map((item: { id: string }) => item.id)).toContain(
            draftId,
        );
        expect(
            (
                await patch(draftId, "EDIT", executive, {
                    title: "Changed",
                    bodyHtml: "<p>Content</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(403);
    });
    it("allows authors to edit their own drafts only", async () => {
        const fields = {
            title: "Updated draft",
            bodyHtml: "<p>Updated copy</p>",
            audience: "OFFICERS_ONLY",
        };
        expect((await patch(draftId, "EDIT", officer, fields)).status).toBe(200);
        expect((await patch(draftId, "EDIT", other, fields)).status).toBe(404);
        expect((await row(draftId)).title).toBe(fields.title);
        expect((await row(draftId)).authoredBy).toBe(officer.user.id);
    });
    it("denies Members all manager routes before body parsing", async () => {
        jar.token = member.token;
        expect((await GET(request())).status).toBe(403);
        expect((await POST(request("POST", {}))).status).toBe(403);
        expect(
            (await detail(request(), { params: Promise.resolve({ id: publishedId }) })).status,
        ).toBe(403);
        expect(
            (await PATCH(request("PATCH", {}), { params: Promise.resolve({ id: draftId }) }))
                .status,
        ).toBe(403);
        await expect(AnnouncementsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
            "REDIRECT:/portal",
        );
        await expect(
            AnnouncementPage({ params: Promise.resolve({ id: draftId }) }),
        ).rejects.toThrow("REDIRECT:/portal");
    });
    it.each(["PUBLISH", "ARCHIVE", "PIN", "UNPIN", "EDIT"])(
        "denies Officer %s on published content",
        async (action) => {
            const extra =
                action === "EDIT"
                    ? { title: "Denied", bodyHtml: "<p>Denied</p>", audience: "ALL_MEMBERS" }
                    : {};
            expect((await patch(publishedId, action, officer, extra)).status).toBe(403);
        },
    );
    it("denies Officer publication of an own draft", async () => {
        expect((await patch(draftId, "PUBLISH", officer)).status).toBe(403);
    });
    it("allows Executive own drafting and published-content edits with immutable publisher metadata", async () => {
        const own = await freshDraft(executive);
        expect(
            (
                await patch(own, "EDIT", executive, {
                    title: "Executive copy",
                    bodyHtml: "<p>Approved copy</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);
        const before = await row(publishedId);
        expect(
            (
                await patch(publishedId, "EDIT", executive, {
                    title: "Published revision",
                    bodyHtml: "<p>Revised official copy</p>",
                    audience: "OFFICERS_ONLY",
                })
            ).status,
        ).toBe(200);
        const after = await row(publishedId);
        expect(after.publishedBy).toBe(before.publishedBy);
        expect(after.publishedAt).toEqual(before.publishedAt);
        expect(after.audience).toBe("OFFICERS_ONLY");
    });
    it("supports Executive pin/unpin and audits each state change", async () => {
        expect((await patch(publishedId, "PIN")).status).toBe(200);
        expect((await row(publishedId)).isPinned).toBe(true);
        expect((await patch(publishedId, "PIN")).status).toBe(409);
        expect((await patch(publishedId, "UNPIN")).status).toBe(200);
        const logs = await conn.db
            .select()
            .from(auditLogs)
            .where(eq(auditLogs.entityId, publishedId));
        expect(logs.map((entry) => entry.action)).toEqual(
            expect.arrayContaining([
                "ANNOUNCEMENT_PUBLISHED",
                "ANNOUNCEMENT_CONTENT_UPDATED",
                "ANNOUNCEMENT_PINNED",
                "ANNOUNCEMENT_UNPINNED",
            ]),
        );
    });
    it("archives permanently and blocks every subsequent mutation", async () => {
        const id = await freshDraft();
        await patch(id, "PUBLISH");
        await patch(id, "PIN");
        expect((await patch(id, "ARCHIVE")).status).toBe(200);
        expect((await row(id)).isPinned).toBe(false);
        for (const action of ["PUBLISH", "ARCHIVE", "PIN", "UNPIN", "EDIT"]) {
            expect(
                (
                    await patch(
                        id,
                        action,
                        executive,
                        action === "EDIT"
                            ? { title: "Never", bodyHtml: "<p>Never</p>", audience: "ALL_MEMBERS" }
                            : {},
                    )
                ).status,
            ).toBe(409);
        }
        expect((await patch(id, "PUBLISH", superAdmin, bg)).status).toBe(409);
        expect(
            await conn.db
                .select()
                .from(auditLogs)
                .where(
                    and(eq(auditLogs.entityId, id), eq(auditLogs.action, "ANNOUNCEMENT_ARCHIVED")),
                ),
        ).toHaveLength(1);
    });
    it("rejects invalid draft state transitions", async () => {
        for (const action of ["ARCHIVE", "PIN", "UNPIN"])
            expect((await patch(draftId, action)).status).toBe(409);
        expect((await patch(publishedId, "PUBLISH")).status).toBe(409);
    });
    it("requires Super Admin break-glass intent and a trimmed 10-character reason", async () => {
        expect((await create(superAdmin)).status).toBe(400);
        expect((await create(superAdmin, { break_glass: true, reason: "short" })).status).toBe(400);
        const response = await create(superAdmin, bg);
        expect(response.status).toBe(201);
        const id = (await response.json()).data.announcement.id;
        expect(
            (
                await patch(id, "EDIT", superAdmin, {
                    ...bg,
                    title: "Admin draft",
                    bodyHtml: "<p>Reviewed draft</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);
        expect((await patch(id, "PUBLISH", superAdmin)).status).toBe(400);
        expect((await patch(id, "PUBLISH", superAdmin, { reason: bg.reason })).status).toBe(400);
        expect((await patch(id, "PUBLISH", superAdmin, bg)).status).toBe(200);
        const content = {
            title: "Audited admin revision",
            bodyHtml: "<p>Reviewed official notice</p>",
            audience: "ALL_MEMBERS",
        };
        expect((await patch(id, "EDIT", superAdmin, content)).status).toBe(400);
        expect((await patch(id, "EDIT", superAdmin, { ...content, ...bg })).status).toBe(200);
        for (const action of ["PIN", "UNPIN", "ARCHIVE"]) {
            expect((await patch(id, action, superAdmin)).status).toBe(400);
            expect((await patch(id, action, superAdmin, bg)).status).toBe(200);
        }
        const logs = await conn.db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
        expect(
            logs.every(
                (entry) =>
                    entry.reason === bg.reason &&
                    (entry.afterState as { break_glass?: boolean }).break_glass,
            ),
        ).toBe(true);
        jar.token = superAdmin.token;
        expect((await detail(request(), { params: Promise.resolve({ id: draftId }) })).status).toBe(
            404,
        );
    });
    it("accepts camelCase breakGlass alongside legacy break_glass and rejects conflicts or unknown keys", async () => {
        const camelBg = { breakGlass: true, reason: "Approved camelCase governance override" };
        expect(
            (await create(superAdmin, { breakGlass: true, break_glass: false, reason: bg.reason }))
                .status,
        ).toBe(400);
        expect(
            (await create(superAdmin, { breakGlass: false, break_glass: true, reason: bg.reason }))
                .status,
        ).toBe(400);
        expect((await create(superAdmin, { ...camelBg, unexpectedKey: true })).status).toBe(400);

        const createdRes = await create(superAdmin, camelBg);
        expect(createdRes.status).toBe(201);
        const id = (await createdRes.json()).data.announcement.id;

        expect(
            (
                await patch(id, "PUBLISH", superAdmin, {
                    breakGlass: true,
                    break_glass: false,
                    reason: bg.reason,
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await patch(id, "PUBLISH", superAdmin, {
                    breakGlass: false,
                    break_glass: true,
                    reason: bg.reason,
                })
            ).status,
        ).toBe(400);
        expect((await patch(id, "PUBLISH", superAdmin, { ...camelBg, extra: 1 })).status).toBe(400);
        expect((await patch(id, "PUBLISH", superAdmin, camelBg)).status).toBe(200);

        const logs = await conn.db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
        expect(logs.length).toBeGreaterThanOrEqual(2);
        expect(
            logs.every(
                (entry) =>
                    entry.reason === camelBg.reason &&
                    (entry.afterState as { break_glass?: boolean }).break_glass === true,
            ),
        ).toBe(true);
    });
    it("allows audited Super Admin publication without granting cross-author draft reads or edits", async () => {
        const id = await freshDraft();
        jar.token = superAdmin.token;
        expect((await detail(request(), { params: Promise.resolve({ id }) })).status).toBe(404);
        expect(
            (
                await patch(id, "EDIT", superAdmin, {
                    ...bg,
                    title: "Denied",
                    bodyHtml: "<p>Denied</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(404);
        expect((await patch(id, "PUBLISH", superAdmin)).status).toBe(400);
        expect((await patch(id, "PUBLISH", superAdmin, bg)).status).toBe(200);
        expect((await row(id)).publishedBy).toBe(superAdmin.user.id);
    });
    it("keeps both audiences available only to active operational users", async () => {
        const publicId = await freshDraft();
        await patch(publicId, "PUBLISH");
        for (const who of [officer, executive, superAdmin]) {
            const actor = toSessionActorDto(who.user);
            expect(await loadAnnouncement(conn.db, actor, publishedId)).toBeDefined();
            expect(await loadAnnouncement(conn.db, actor, publicId)).toBeDefined();
        }
        expect(
            await loadAnnouncement(conn.db, toSessionActorDto(member.user), publishedId),
        ).toBeUndefined();
        expect(
            await loadAnnouncement(
                conn.db,
                toSessionActorDto({ ...officer.user, accountStatus: "NEEDS_REVIEW" }),
                publishedId,
            ),
        ).toBeUndefined();
    });
    it("preserves the Member Portal published ALL_MEMBERS feed and pinned-first ordering", async () => {
        const pinned = await freshDraft();
        await patch(pinned, "PUBLISH");
        await patch(pinned, "EDIT", executive, {
            title: "PINNED PUBLIC NOTICE",
            bodyHtml: "<p>Member message</p>",
            audience: "ALL_MEMBERS",
        });
        await patch(pinned, "PIN");
        const latest = await freshDraft();
        await patch(latest, "PUBLISH");
        await patch(latest, "EDIT", executive, {
            title: "LATEST PUBLIC NOTICE",
            bodyHtml: "<p>Latest member message</p>",
            audience: "ALL_MEMBERS",
        });
        jar.token = member.token;
        const html = renderToStaticMarkup(await PortalAnnouncementsPage());
        expect(html).toContain("PINNED PUBLIC NOTICE");
        expect(html).toContain("LATEST PUBLIC NOTICE");
        expect(html.indexOf("PINNED PUBLIC NOTICE")).toBeLessThan(
            html.indexOf("LATEST PUBLIC NOTICE"),
        );
        expect(html).not.toContain("Published revision");
        expect(html).not.toContain("Updated draft");
        const list = await queryAnnouncements(conn.db, toSessionActorDto(officer.user), {
            status: "PUBLISHED",
            audience: "ALL_MEMBERS",
            page: 1,
        });
        expect(list.items.every((item) => item.audience === "ALL_MEMBERS")).toBe(true);
    });
    it("sanitizes HTML and removes unsafe links before persistence", async () => {
        const response = await create(officer, {
            bodyHtml:
                '<script>alert(1)</script><p onclick="bad()">Notice <a href="javascript:alert(1)">link</a><a href="https://hnu.edu.ph" target="_blank">University</a></p>',
        });
        expect(response.status).toBe(201);
        const saved = await row((await response.json()).data.announcement.id);
        expect(saved.bodyHtml).not.toMatch(/script|onclick|javascript:/);
        expect(saved.bodyHtml).toContain('rel="noopener noreferrer"');
        expect(saved.bodyHtml).toContain('href="https://hnu.edu.ph"');
        expect(
            (await create(officer, { bodyHtml: "<script>only unsafe content</script>" })).status,
        ).toBe(400);
    });
    it.each([
        { title: "x".repeat(201) },
        { title: " " },
        { bodyHtml: "<p>&nbsp;</p>" },
        { audience: "EVERYONE" },
        { academicTermId: "invalid" },
        { eventId: "invalid" },
        { authoredBy: randomUUID() },
        { publishedBy: randomUUID() },
        { publishedAt: new Date().toISOString() },
        { status: "PUBLISHED" },
    ])("validates input and rejects controlled fields %j", async (input) => {
        expect((await create(officer, input)).status).toBe(400);
    });
    it("enforces event/term associations and frozen-term restrictions", async () => {
        const [term] = await conn.db
            .insert(academicTerms)
            .values({
                code: `CLOSED-${randomUUID().slice(0, 6)}`,
                name: "Closed term",
                closedAt: new Date(),
                status: "CLOSED",
                createdBy: executive.user.id,
                startDate: "2025-01-01",
                endDate: "2025-05-31",
            })
            .returning();
        expect((await create(officer, { academicTermId: term.id })).status).toBe(409);
        const [event] = await conn.db
            .insert(events)
            .values({
                academicTermId: termId,
                title: "Approved event",
                slug: `notice-${randomUUID()}`,
                descriptionHtml: "<p>Event</p>",
                startAt: new Date(),
                endAt: new Date(),
                status: "APPROVED",
                approvedBy: executive.user.id,
                approvedAt: new Date(),
                createdBy: officer.user.id,
            })
            .returning();
        expect((await create(officer, { eventId: event.id })).status).toBe(201);
        await conn.db
            .update(events)
            .set({ academicTermId: term.id })
            .where(eq(events.id, event.id));
        expect((await create(officer, { eventId: event.id })).status).toBe(403);
        const frozen = await freshDraft();
        await conn.db
            .update(announcements)
            .set({ academicTermId: term.id })
            .where(eq(announcements.id, frozen));
        expect((await patch(frozen, "PUBLISH")).status).toBe(409);
        expect((await patch(frozen, "PUBLISH", superAdmin, bg)).status).toBe(409);
    });
    it("rolls back the mutation if its immutable audit write fails", async () => {
        const before = await row(publishedId);
        const spy = vi
            .spyOn(audit, "writeAuditLog")
            .mockRejectedValueOnce(new Error("Synthetic audit failure"));
        expect((await patch(publishedId, "PIN")).status).toBe(500);
        spy.mockRestore();
        expect(await row(publishedId)).toEqual(before);
        const createSpy = vi
            .spyOn(audit, "writeAuditLog")
            .mockRejectedValueOnce(new Error("Synthetic create audit failure"));
        expect((await create(officer, { title: "MUST ROLLBACK" })).status).toBe(500);
        createSpy.mockRestore();
        expect(
            await conn.db
                .select()
                .from(announcements)
                .where(eq(announcements.title, "MUST ROLLBACK")),
        ).toHaveLength(0);
    });
    it.each(["PUBLISH", "EDIT", "ARCHIVE", "UNPIN"])(
        "keeps %s atomic with its audit record",
        async (action) => {
            const id = await freshDraft();
            if (action !== "PUBLISH") await patch(id, "PUBLISH");
            if (action === "UNPIN") await patch(id, "PIN");
            const before = await row(id);
            const logsBefore = await conn.db
                .select()
                .from(auditLogs)
                .where(eq(auditLogs.entityId, id));
            const spy = vi
                .spyOn(audit, "writeAuditLog")
                .mockRejectedValueOnce(new Error("Synthetic audit failure"));
            try {
                const extra =
                    action === "EDIT"
                        ? {
                              title: "Must roll back",
                              bodyHtml: "<p>Must roll back</p>",
                              audience: "OFFICERS_ONLY",
                          }
                        : {};
                expect((await patch(id, action, executive, extra)).status).toBe(500);
            } finally {
                spy.mockRestore();
            }
            expect(await row(id)).toEqual(before);
            expect(
                await conn.db.select().from(auditLogs).where(eq(auditLogs.entityId, id)),
            ).toEqual(logsBefore);
        },
    );
    it("serializes concurrent updates and rejects a stale version", async () => {
        const id = await freshDraft();
        await patch(id, "PUBLISH");
        const expectedUpdatedAt = (await row(id)).updatedAt.toISOString();
        jar.token = executive.token;
        const responses = await Promise.all([
            PATCH(request("PATCH", { action: "PIN", expectedUpdatedAt }), {
                params: Promise.resolve({ id }),
            }),
            PATCH(request("PATCH", { action: "ARCHIVE", expectedUpdatedAt }), {
                params: Promise.resolve({ id }),
            }),
        ]);
        expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    });
    it("rejects unauthenticated and cross-origin requests", async () => {
        jar.token = "";
        expect((await GET(request())).status).toBe(401);
        jar.token = officer.token;
        expect(
            (await POST(request("POST", {}, "/api/announcements", "https://example.com"))).status,
        ).toBe(403);
    });
    it("denies held accounts even with an existing session", async () => {
        const held = await makeUser("OFFICER");
        await conn.db
            .update(users)
            .set({ accountStatus: "NEEDS_REVIEW" })
            .where(eq(users.id, held.user.id));
        jar.token = held.token;
        expect((await GET(request())).status).toBe(403);
    });
    async function makeEvent(status: "APPROVED" | "PUBLISHED" = "APPROVED") {
        const [event] = await conn.db
            .insert(events)
            .values({
                academicTermId: termId,
                title: "Publication fixture",
                slug: randomUUID(),
                descriptionHtml: "<p>Event</p>",
                startAt: new Date(),
                endAt: new Date(),
                status,
                createdBy: officer.user.id,
                ...(status === "PUBLISHED"
                    ? {
                          publishedBy: executive.user.id,
                          publishedAt: new Date(),
                          venue: "Synthetic venue",
                          publicSummary: "Synthetic summary",
                      }
                    : {}),
            })
            .returning();
        return event;
    }
    async function linkedDraft(eventId: string, audience = "ALL_MEMBERS") {
        const response = await create(officer, { eventId, audience });
        expect(response.status).toBe(201);
        return (await response.json()).data.announcement.id as string;
    }

    // Use the existing WP02 row-lock observation pattern to order competing commits.
    async function behindGovernanceChange(
        change: (tx: database.DbTransaction) => Promise<unknown>,
        invoke: () => Promise<Response>,
    ) {
        const locker = database.createDb(databaseUrl, { max: 1 });
        let pending: Promise<Response> | undefined;
        let settled = false;
        try {
            const [{ pid }] = await locker.client<
                { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            await locker.db.transaction(async (tx) => {
                await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
                await change(tx);
                pending = invoke().finally(() => {
                    settled = true;
                });
                const deadline = Date.now() + 5_000;
                while (Date.now() < deadline && !settled) {
                    const [result] = await conn.client<{ blocked: boolean }[]>`
                        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                            WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS blocked
                    `;
                    if (result.blocked) return;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                throw new Error("Expected governance row-lock serialization was not observed.");
            });
            return await pending!;
        } finally {
            await pending;
            await locker.client.end();
        }
    }

    it("keeps persisted audit snapshots metadata-only across draft, publication and override writes", async () => {
        for (const who of [officer, superAdmin]) {
            const override = who === superAdmin ? bg : {};
            const originalTitle = `Synthetic confidential headline ${randomUUID()}`;
            const originalBody = `Synthetic confidential body ${randomUUID()}`;
            const editedTitle = `Synthetic revised headline ${randomUUID()}`;
            const editedBody = `Synthetic revised body ${randomUUID()}`;
            const created = await create(who, {
                title: originalTitle,
                bodyHtml: `<p>${originalBody}</p>`,
                ...override,
            });
            expect(created.status).toBe(201);
            const id = (await created.json()).data.announcement.id;
            expect((await row(id)).authoredBy).toBe(who.user.id);
            expect(
                (
                    await patch(id, "EDIT", who, {
                        title: editedTitle,
                        bodyHtml: `<p>${editedBody}</p>`,
                        audience: "OFFICERS_ONLY",
                        ...override,
                    })
                ).status,
            ).toBe(200);
            expect(
                (await patch(id, "PUBLISH", who === officer ? executive : superAdmin, override))
                    .status,
            ).toBe(200);
            const logs = await conn.db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
            expect(logs).toHaveLength(3);
            const persisted = JSON.stringify(logs);
            for (const content of [originalTitle, originalBody, editedTitle, editedBody])
                expect(persisted).not.toContain(content);
            for (const log of logs) {
                expect(log.actorId).toBeTruthy();
                expect(log.entityType).toBe("announcement");
                expect(log.afterState).toMatchObject({
                    authoredBy: who.user.id,
                    academicTermId: termId,
                });
                for (const state of [log.beforeState, log.afterState]) {
                    if (!state) continue;
                    expect(state).not.toHaveProperty("title");
                    expect(state).not.toHaveProperty("bodyHtml");
                    expect(state).toHaveProperty("changedFields");
                    expect(state).toHaveProperty("updatedAt");
                }
                if (who === superAdmin) expect(log.afterState).toMatchObject({ break_glass: true });
            }
            expect(
                logs.find((entry) => entry.action === "ANNOUNCEMENT_DRAFT_UPDATED")?.afterState,
            ).toMatchObject({
                changedFields: expect.arrayContaining(["title", "bodyHtml", "audience"]),
            });
            expect(
                logs.find((entry) => entry.action === "ANNOUNCEMENT_PUBLISHED")?.afterState,
            ).toMatchObject({
                publishedBy: who === officer ? executive.user.id : superAdmin.user.id,
                publishedAt: expect.any(String),
            });
        }
    });

    it("sanitizes EDIT and retains original publication attribution after audience changes and archive", async () => {
        const id = await freshDraft();
        expect(
            (
                await patch(id, "EDIT", officer, {
                    title: "Sanitized revision",
                    bodyHtml:
                        '<p onclick="bad()">Edited<script>bad()</script><a href="javascript:bad()">link</a></p>',
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);
        const draft = await row(id);
        expect(draft.bodyHtml).not.toMatch(/script|onclick|javascript:/);
        expect(draft.authoredBy).toBe(officer.user.id);
        expect((await patch(id, "PUBLISH")).status).toBe(200);
        const publication = await row(id);
        expect(publication.publishedBy).toBe(executive.user.id);
        expect(publication.publishedAt).toBeInstanceOf(Date);
        for (const [who, audience] of [
            [executive, "OFFICERS_ONLY"],
            [superAdmin, "ALL_MEMBERS"],
        ] as const) {
            expect(
                (
                    await patch(id, "EDIT", who, {
                        title: "Audience correction",
                        bodyHtml: "<p>Official copy</p>",
                        audience,
                        ...(who === superAdmin ? bg : {}),
                    })
                ).status,
            ).toBe(200);
            const changed = await row(id);
            expect(changed.publishedBy).toBe(publication.publishedBy);
            expect(changed.publishedAt).toEqual(publication.publishedAt);
            const [log] = await conn.db
                .select()
                .from(auditLogs)
                .where(
                    and(
                        eq(auditLogs.entityId, id),
                        eq(auditLogs.actorId, who.user.id),
                        eq(auditLogs.action, "ANNOUNCEMENT_CONTENT_UPDATED"),
                    ),
                );
            expect(log.beforeState).toMatchObject({
                audience: audience === "ALL_MEMBERS" ? "OFFICERS_ONLY" : "ALL_MEMBERS",
            });
            expect(log.afterState).toMatchObject({
                audience,
                changedFields: expect.arrayContaining(["audience"]),
            });
        }
        expect((await patch(id, "ARCHIVE")).status).toBe(200);
        expect(await row(id)).toMatchObject({
            authoredBy: officer.user.id,
            publishedBy: publication.publishedBy,
            publishedAt: publication.publishedAt,
            status: "ARCHIVED",
        });
    });

    it("returns linked event context only on authorized announcement surfaces", async () => {
        const event = await makeEvent();
        const created = await create(officer, { eventId: event.id });
        expect(created.status).toBe(201);
        const item = (await created.json()).data.announcement;
        expect(item).toMatchObject({ eventTitle: event.title, eventSlug: event.slug });
        const id = item.id as string;
        jar.token = executive.token;
        const response = await detail(request(), { params: Promise.resolve({ id }) });
        expect((await response.json()).data.announcement).toMatchObject({
            eventTitle: event.title,
            eventSlug: event.slug,
        });
        const html = renderToStaticMarkup(
            await AnnouncementPage({ params: Promise.resolve({ id }) }),
        );
        expect(html).toContain(event.title);
        expect(html).toContain(`/events/${event.slug}`);
        const edited = await patch(id, "EDIT", officer, {
            title: "Linked edit",
            bodyHtml: "<p>Notice</p>",
            audience: "OFFICERS_ONLY",
        });
        expect(edited.status).toBe(200);
        expect((await edited.json()).data.announcement).toMatchObject({
            eventTitle: event.title,
            eventSlug: event.slug,
        });
        jar.token = other.token;
        expect((await detail(request(), { params: Promise.resolve({ id }) })).status).toBe(404);
        jar.token = member.token;
        expect((await detail(request(), { params: Promise.resolve({ id }) })).status).toBe(403);
        expect(renderToStaticMarkup(await PortalAnnouncementsPage())).not.toContain(event.slug);
    });

    it("withholds draft event metadata even when the notice itself is visible", async () => {
        const event = await makeEvent();
        const created = await create(other, { eventId: event.id });
        const { id } = (await created.json()).data.announcement;
        await conn.db.update(events).set({ status: "DRAFT" }).where(eq(events.id, event.id));
        jar.token = other.token;
        const response = await detail(request(), { params: Promise.resolve({ id }) });
        expect((await response.json()).data.announcement).toMatchObject({
            eventTitle: null,
            eventSlug: null,
        });
        const list = await GET(request("GET", undefined, "/api/announcements?status=DRAFT"));
        expect((await list.json()).data.items).toContainEqual(
            expect.objectContaining({ id, eventTitle: null, eventSlug: null }),
        );
        const html = renderToStaticMarkup(
            await AnnouncementPage({ params: Promise.resolve({ id }) }),
        );
        expect(html).not.toContain(event.title);
        expect(html).not.toContain(event.slug);
    });

    it("requires a published linked event only when a notice becomes public", async () => {
        const event = await makeEvent();
        const publicId = await linkedDraft(event.id);
        const internalId = await linkedDraft(event.id, "OFFICERS_ONLY");
        expect((await patch(publicId, "PUBLISH")).status).toBe(409);
        expect((await patch(publicId, "PUBLISH", superAdmin, bg)).status).toBe(409);
        expect((await patch(internalId, "PUBLISH")).status).toBe(200);
        const content = {
            title: "Public correction",
            bodyHtml: "<p>Official copy</p>",
            audience: "ALL_MEMBERS",
        };
        const before = await row(internalId);
        for (const [who, extra] of [
            [executive, {}],
            [superAdmin, bg],
        ] as const) {
            expect((await patch(internalId, "EDIT", who, { ...content, ...extra })).status).toBe(
                409,
            );
            expect(await row(internalId)).toEqual(before);
        }
        await conn.db
            .update(events)
            .set({
                status: "PUBLISHED",
                publishedBy: executive.user.id,
                publishedAt: new Date(),
                venue: "Synthetic venue",
                publicSummary: "Synthetic summary",
            })
            .where(eq(events.id, event.id));
        expect((await patch(publicId, "PUBLISH")).status).toBe(200);
        expect((await patch(internalId, "EDIT", superAdmin, { ...content, ...bg })).status).toBe(
            200,
        );
        expect((await row(internalId)).publishedAt).toEqual(before.publishedAt);
        expect((await patch(internalId, "PIN")).status).toBe(200);
        await conn.db.update(events).set({ status: "APPROVED" }).where(eq(events.id, event.id));
        jar.token = member.token;
        const html = renderToStaticMarkup(await PortalAnnouncementsPage());
        expect(html).toContain("Public correction");
        expect(
            (await loadPortalHomeData(conn.db, member.user.id)).recentNotices.map(
                (notice) => notice.id,
            ),
        ).toContain(internalId);
        expect((await row(publicId)).status).toBe("PUBLISHED");
        expect((await patch(internalId, "EDIT", executive, content)).status).toBe(200);
        expect((await patch(internalId, "UNPIN")).status).toBe(200);
    });

    it("checks the linked event's committed publication state after waiting for its lock", async () => {
        const event = await makeEvent("PUBLISHED");
        const id = await linkedDraft(event.id);
        const before = await row(id);
        const response = await behindGovernanceChange(
            (tx) => tx.update(events).set({ status: "APPROVED" }).where(eq(events.id, event.id)),
            () => patch(id, "PUBLISH"),
        );
        expect(response.status).toBe(409);
        expect((await response.json()).error.code).toBe("EVENT_NOT_PUBLISHED");
        expect(await row(id)).toEqual(before);
    });

    it("excludes archived public notices from both Member Portal surfaces", async () => {
        const id = await freshDraft();
        const title = `Archive exclusion ${randomUUID()}`;
        await patch(id, "EDIT", officer, {
            title,
            bodyHtml: "<p>Notice</p>",
            audience: "ALL_MEMBERS",
        });
        await patch(id, "PUBLISH");
        await patch(id, "PIN");
        jar.token = member.token;
        expect(renderToStaticMarkup(await PortalAnnouncementsPage())).toContain(title);
        expect(
            (await loadPortalHomeData(conn.db, member.user.id)).recentNotices.map(
                (notice) => notice.id,
            ),
        ).toContain(id);
        await patch(id, "ARCHIVE");
        jar.token = member.token;
        expect(renderToStaticMarkup(await PortalAnnouncementsPage())).not.toContain(title);
        expect(
            (await loadPortalHomeData(conn.db, member.user.id)).recentNotices.map(
                (notice) => notice.id,
            ),
        ).not.toContain(id);
    });

    it.each(["CLOSED", "COMPLETED", "REJECTED"] as const)(
        "derives read-only controls and denies mutations for %s resources",
        async (status) => {
            const event = await makeEvent("PUBLISHED");
            const id = await linkedDraft(event.id);
            await patch(id, "PUBLISH");
            let closedId: string | undefined;
            if (status === "CLOSED") {
                const [term] = await conn.db
                    .insert(academicTerms)
                    .values({
                        code: randomUUID(),
                        name: "Synthetic closed term",
                        status: "CLOSED",
                        closedAt: new Date(),
                        startDate: "2025-01-01",
                        endDate: "2025-12-31",
                        createdBy: executive.user.id,
                    })
                    .returning();
                closedId = term.id;
                await conn.db
                    .update(events)
                    .set({ academicTermId: closedId })
                    .where(eq(events.id, event.id));
                await conn.db
                    .update(announcements)
                    .set({ academicTermId: closedId })
                    .where(eq(announcements.id, id));
            } else {
                await conn.db
                    .update(events)
                    .set({
                        status,
                        ...(status === "COMPLETED"
                            ? { completedBy: executive.user.id, completedAt: new Date() }
                            : {}),
                    })
                    .where(eq(events.id, event.id));
            }
            for (const who of [executive, superAdmin]) {
                jar.token = who.token;
                const response = await detail(request(), { params: Promise.resolve({ id }) });
                expect((await response.json()).data.announcement.readOnlyReason).toMatch(
                    /permanently read-only/,
                );
                const html = renderToStaticMarkup(
                    await AnnouncementPage({ params: Promise.resolve({ id }) }),
                );
                expect(html).toContain("permanently read-only");
                expect(html).not.toMatch(
                    /Edit published content|Pin announcement|>Unpin<|>Archive</,
                );
                for (const action of ["EDIT", "PIN", "UNPIN", "ARCHIVE"]) {
                    expect(
                        (
                            await patch(id, action, who, {
                                ...(who === superAdmin ? bg : {}),
                                ...(action === "EDIT"
                                    ? {
                                          title: "Locked",
                                          bodyHtml: "<p>Locked</p>",
                                          audience: "ALL_MEMBERS",
                                      }
                                    : {}),
                            })
                        ).status,
                    ).toBe(409);
                }
            }
            const draftResponse = await create(officer, { eventId: null });
            const draft = (await draftResponse.json()).data.announcement.id;
            await conn.db
                .update(announcements)
                .set({ academicTermId: closedId ?? termId, eventId: closedId ? null : event.id })
                .where(eq(announcements.id, draft));
            jar.token = executive.token;
            expect(
                renderToStaticMarkup(
                    await AnnouncementPage({ params: Promise.resolve({ id: draft }) }),
                ),
            ).not.toContain("Publish announcement");
            expect((await patch(draft, "PUBLISH")).status).toBe(409);
            jar.token = officer.token;
            const authorHtml = renderToStaticMarkup(
                await AnnouncementPage({ params: Promise.resolve({ id: draft }) }),
            );
            expect(authorHtml).toContain("permanently read-only");
            expect(authorHtml).not.toContain("Edit draft");
        },
    );

    it.each(["DISABLED", "NEEDS_REVIEW"] as const)(
        "rechecks a committed %s hold after preflight and durably revokes sessions after rollback",
        async (accountStatus) => {
            const who = await makeUser("EXECUTIVE");
            const id = await freshDraft(who);
            const before = await row(id);
            const run = txGuards.runAuthorizedTransaction;
            let lateSessionId: string | undefined;
            const spy = vi
                .spyOn(txGuards, "runAuthorizedTransaction")
                .mockImplementationOnce(async (db, params, work) => {
                    await conn.db
                        .update(users)
                        .set({
                            accountStatus,
                            ...(accountStatus === "DISABLED" ? { disabledAt: new Date() } : {}),
                        })
                        .where(eq(users.id, who.user.id));
                    // A session created after the status trigger isolates the guard's post-rollback revocation.
                    lateSessionId = (
                        await createSession(conn.db, {
                            userId: who.user.id,
                            roleTierSnapshot: "EXECUTIVE",
                        })
                    ).sessionId;
                    return run(db, params, work);
                });
            try {
                expect((await patch(id, "PUBLISH", who)).status).toBe(403);
            } finally {
                spy.mockRestore();
            }
            expect(await row(id)).toEqual(before);
            const sessions = await conn.db
                .select()
                .from(userSessions)
                .where(eq(userSessions.userId, who.user.id));
            expect(
                sessions.find((session) => session.id === lateSessionId)?.revokedAt,
            ).toBeInstanceOf(Date);
            expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
            expect(
                await conn.db
                    .select()
                    .from(auditLogs)
                    .where(
                        and(
                            eq(auditLogs.entityId, id),
                            eq(auditLogs.action, "ANNOUNCEMENT_PUBLISHED"),
                        ),
                    ),
            ).toHaveLength(0);
        },
    );

    it("rechecks Executive publication authority after a committed downgrade following preflight", async () => {
        const who = await makeUser("EXECUTIVE");
        const id = await freshDraft(who);
        const before = await row(id);
        const run = txGuards.runAuthorizedTransaction;
        const spy = vi
            .spyOn(txGuards, "runAuthorizedTransaction")
            .mockImplementationOnce(async (db, params, work) => {
                await conn.db
                    .update(users)
                    .set({ systemRole: "OFFICER" })
                    .where(eq(users.id, who.user.id));
                return run(db, params, work);
            });
        try {
            expect((await patch(id, "PUBLISH", who)).status).toBe(403);
        } finally {
            spy.mockRestore();
        }
        expect(await row(id)).toEqual(before);
    });

    it("serializes concurrent publication into one publication and audit event", async () => {
        const id = await freshDraft();
        const expectedUpdatedAt = (await row(id)).updatedAt.toISOString();
        jar.token = executive.token;
        const responses = await Promise.all(
            [1, 2].map(() =>
                PATCH(request("PATCH", { action: "PUBLISH", expectedUpdatedAt }), {
                    params: Promise.resolve({ id }),
                }),
            ),
        );
        expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
        expect(
            await conn.db
                .select()
                .from(auditLogs)
                .where(
                    and(eq(auditLogs.entityId, id), eq(auditLogs.action, "ANNOUNCEMENT_PUBLISHED")),
                ),
        ).toHaveLength(1);
    });

    it("serializes an Officer draft edit against Executive publication", async () => {
        const id = await freshDraft();
        const expectedUpdatedAt = (await row(id)).updatedAt.toISOString();
        jar.token = officer.token;
        const officerSession = await server.getServerSession(conn.db);
        jar.token = executive.token;
        const executiveSession = await server.getServerSession(conn.db);
        const spy = vi
            .spyOn(server, "getServerSession")
            .mockResolvedValueOnce(officerSession)
            .mockResolvedValueOnce(executiveSession);
        let responses: Response[];
        try {
            responses = await Promise.all([
                PATCH(
                    request("PATCH", {
                        action: "EDIT",
                        title: "Concurrent author edit",
                        bodyHtml: "<p>Author copy</p>",
                        audience: "ALL_MEMBERS",
                        expectedUpdatedAt,
                    }),
                    { params: Promise.resolve({ id }) },
                ),
                PATCH(request("PATCH", { action: "PUBLISH", expectedUpdatedAt }), {
                    params: Promise.resolve({ id }),
                }),
            ]);
        } finally {
            spy.mockRestore();
        }
        expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
        expect([403, 409]).toContain(responses.find((response) => response.status !== 200)?.status);
        const saved = await row(id);
        expect(saved.status === "DRAFT" ? saved.title : saved.publishedBy).toBe(
            saved.status === "DRAFT" ? "Concurrent author edit" : executive.user.id,
        );
        expect(
            await conn.db.select().from(auditLogs).where(eq(auditLogs.entityId, id)),
        ).toHaveLength(2);
    });

    it.each(["CLOSED", "COMPLETED", "REJECTED"] as const)(
        "serializes announcement mutation behind %s governance changes",
        async (status) => {
            const event = await makeEvent("PUBLISHED");
            const id = await linkedDraft(event.id);
            const before = await row(id);
            const response = await behindGovernanceChange(
                async (tx) =>
                    status === "CLOSED"
                        ? tx
                              .update(academicTerms)
                              .set({ status: "CLOSED", closedAt: new Date() })
                              .where(eq(academicTerms.id, termId))
                        : tx
                              .update(events)
                              .set({
                                  status,
                                  ...(status === "COMPLETED"
                                      ? { completedBy: executive.user.id, completedAt: new Date() }
                                      : {}),
                              })
                              .where(eq(events.id, event.id)),
                () => patch(id, "PUBLISH"),
            );
            try {
                expect(response.status).toBe(409);
                expect(await row(id)).toEqual(before);
            } finally {
                if (status === "CLOSED")
                    await conn.db
                        .update(academicTerms)
                        .set({ status: "ACTIVE", closedAt: null })
                        .where(eq(academicTerms.id, termId));
            }
        },
    );

    it.each(["DISABLED", "NEEDS_REVIEW", "DOWNGRADE"] as const)(
        "serializes publication behind an actor %s change",
        async (change) => {
            const who = await makeUser("EXECUTIVE");
            const id = await freshDraft(who);
            const before = await row(id);
            const response = await behindGovernanceChange(
                (tx) =>
                    tx
                        .update(users)
                        .set(
                            change === "DOWNGRADE"
                                ? { systemRole: "OFFICER" }
                                : {
                                      accountStatus: change,
                                      ...(change === "DISABLED" ? { disabledAt: new Date() } : {}),
                                  },
                        )
                        .where(eq(users.id, who.user.id)),
                () => patch(id, "PUBLISH", who),
            );
            expect(response.status).toBe(403);
            expect(await row(id)).toEqual(before);
        },
    );

    it("emits deduplicated notifications on publish and audience widening while excluding actor and held users", async () => {
        const held = await makeUser("MEMBER");
        await conn.db
            .update(users)
            .set({ accountStatus: "NEEDS_REVIEW" })
            .where(eq(users.id, held.user.id));

        const id = await freshDraft(officer);
        expect(
            (
                await patch(id, "EDIT", officer, {
                    title: "Officers briefing",
                    bodyHtml: "<p>Internal <strong>agenda</strong> ready.</p>",
                    audience: "OFFICERS_ONLY",
                })
            ).status,
        ).toBe(200);
        expect((await patch(id, "PUBLISH", executive)).status).toBe(200);

        const afterOfficersPublish = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, id));
        const officerRecipients = new Set(afterOfficersPublish.map((n) => n.userId));
        expect(officerRecipients.has(officer.user.id)).toBe(true);
        expect(officerRecipients.has(other.user.id)).toBe(true);
        expect(officerRecipients.has(superAdmin.user.id)).toBe(true);
        expect(officerRecipients.has(executive.user.id)).toBe(false);
        expect(officerRecipients.has(member.user.id)).toBe(false);
        expect(officerRecipients.has(held.user.id)).toBe(false);
        for (const n of afterOfficersPublish) {
            expect(n.category).toBe("ANNOUNCEMENT_PUBLISHED");
            expect(n.visibility).toBe("OFFICERS_ONLY");
            expect(n.actionUrl).toBe(`/announcements/${id}`);
            expect(n.body).toBe("Internal agenda ready.");
            expect(n.dedupeKey).toBe(`announcement:${id}:published`);
        }

        // Widening OFFICERS_ONLY -> ALL_MEMBERS notifies members without double-notifying officers.
        expect(
            (
                await patch(id, "EDIT", executive, {
                    title: "Public assembly briefing",
                    bodyHtml: "<p>Updated public details.</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);

        const afterWiden = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, id));
        const memberRows = afterWiden.filter((n) => n.userId === member.user.id);
        expect(memberRows).toHaveLength(1);
        expect(memberRows[0]).toMatchObject({
            category: "ANNOUNCEMENT_PUBLISHED",
            visibility: "ALL_MEMBERS",
            actionUrl: "/portal/announcements",
            dedupeKey: `announcement:${id}:published`,
        });
        expect(afterWiden.filter((n) => n.userId === officer.user.id)).toHaveLength(1);
        expect(afterWiden.some((n) => n.userId === held.user.id)).toBe(false);
        expect(afterWiden.some((n) => n.userId === executive.user.id)).toBe(false);

        // Direct ALL_MEMBERS publish emits role-appropriate URLs for both officers and members.
        const publicId = await freshDraft(officer);
        expect((await patch(publicId, "PUBLISH", executive)).status).toBe(200);
        const publicRows = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, publicId));
        expect(publicRows.find((n) => n.userId === member.user.id)?.actionUrl).toBe(
            "/portal/announcements",
        );
        expect(publicRows.find((n) => n.userId === officer.user.id)?.actionUrl).toBe(
            `/announcements/${publicId}`,
        );
        expect(publicRows.some((n) => n.userId === executive.user.id)).toBe(false);
        expect(publicRows.some((n) => n.userId === held.user.id)).toBe(false);
    });

    it("hides member notifications on narrowing and restores updated copy on re-widening", async () => {
        const id = await freshDraft(officer);
        expect(
            (
                await patch(id, "EDIT", officer, {
                    title: "Open townhall",
                    bodyHtml: "<p>Initial public summary.</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);
        expect((await patch(id, "PUBLISH", executive)).status).toBe(200);

        const memberActor = toSessionActorDto(member.user);
        const officerActor = toSessionActorDto(officer.user);

        const memberAfterPublish = await queryUserNotifications(conn.db, memberActor, {
            filter: "unread",
            limit: 20,
        });
        const officerAfterPublish = await queryUserNotifications(conn.db, officerActor, {
            filter: "unread",
            limit: 20,
        });
        expect(memberAfterPublish.items.some((n) => n.entityId === id)).toBe(true);
        expect(officerAfterPublish.items.some((n) => n.entityId === id)).toBe(true);
        const memberUnreadBeforeNarrow = memberAfterPublish.unreadCount;

        // Narrow ALL_MEMBERS -> OFFICERS_ONLY: member inbox drops the notice immediately.
        expect(
            (
                await patch(id, "EDIT", executive, {
                    title: "Internal officers review",
                    bodyHtml: "<p>Confidential draft notes.</p>",
                    audience: "OFFICERS_ONLY",
                })
            ).status,
        ).toBe(200);

        const memberAfterNarrow = await queryUserNotifications(conn.db, memberActor, {
            filter: "all",
            limit: 20,
        });
        const officerAfterNarrow = await queryUserNotifications(conn.db, officerActor, {
            filter: "all",
            limit: 20,
        });
        expect(memberAfterNarrow.items.some((n) => n.entityId === id)).toBe(false);
        expect(memberAfterNarrow.unreadCount).toBe(memberUnreadBeforeNarrow - 1);
        expect(officerAfterNarrow.items.some((n) => n.entityId === id)).toBe(true);

        // Re-widen OFFICERS_ONLY -> ALL_MEMBERS with new copy: restores visibility without duplicates.
        expect(
            (
                await patch(id, "EDIT", executive, {
                    title: "Updated open townhall: vector<int>",
                    bodyHtml: "<p>Approved <strong>public</strong> summary.</p>",
                    audience: "ALL_MEMBERS",
                })
            ).status,
        ).toBe(200);

        const memberAfterRewiden = await queryUserNotifications(conn.db, memberActor, {
            filter: "unread",
            limit: 20,
        });
        const memberNotice = memberAfterRewiden.items.find((n) => n.entityId === id);
        expect(memberNotice).toMatchObject({
            title: "Updated open townhall: vector<int>",
            body: "Approved public summary.",
            visibility: "ALL_MEMBERS",
        });
        expect(memberAfterRewiden.unreadCount).toBe(memberUnreadBeforeNarrow);

        const persistedRows = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, id));
        expect(persistedRows.filter((n) => n.userId === member.user.id)).toHaveLength(1);
        expect(persistedRows.filter((n) => n.userId === officer.user.id)).toHaveLength(1);
        expect(persistedRows.find((n) => n.userId === officer.user.id)).toMatchObject({
            title: "Updated open townhall: vector<int>",
            body: "Approved public summary.",
            visibility: "ALL_MEMBERS",
        });
    });
});
