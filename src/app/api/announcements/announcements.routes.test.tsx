import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as database from "@/db";
import { academicTerms, announcements, auditLogs, events, users } from "@/db/schema";
import * as audit from "@/lib/audit";
import { createSession } from "@/lib/auth/session";
import type { SystemRole } from "@/config/permissions";
import { toSessionActorDto } from "@/lib/auth/dto";
import { loadAnnouncement, queryAnnouncements } from "./_lib/queries";

const jar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
    cookies: async () => ({ get: () => (jar.token ? { value: jar.token } : undefined) }),
}));
vi.mock("next/navigation", () => ({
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
        conn = database.createDb(url.toString(), { max: 4 });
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
});
