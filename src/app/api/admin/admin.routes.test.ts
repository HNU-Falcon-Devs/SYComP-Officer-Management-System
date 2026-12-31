import { randomUUID } from "node:crypto";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection } from "@/db";
import {
    academicTerms,
    auditLogs,
    masterlistImports,
    meetings,
    officerAppointments,
    pushSubscriptions,
    userSessions,
    users,
} from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { hashPassword, normalizeDefaultPassword, verifyPassword } from "@/lib/auth/password";
import { createSession, getSessionFromToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { recomputeUserSystemRole } from "@/lib/admin/role-sync";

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

import { GET as directoryExportGet } from "./directory/export/route";
import { GET as directoryGet } from "./directory/route";
import { GET as reportGet } from "./masterlist/[id]/report/route";
import { POST as commitPost } from "./masterlist/commit/route";
import { POST as previewPost } from "./masterlist/preview/route";
import { GET as masterlistGet } from "./masterlist/route";
import { POST as activateTermPost } from "./terms/[id]/activate/route";
import { PATCH as endAppointmentPatch } from "./terms/[id]/appointments/[appointmentId]/route";
import {
    GET as appointmentsGet,
    POST as appointmentsPost,
} from "./terms/[id]/appointments/route";
import { GET as termsGet, POST as termsPost } from "./terms/route";
import { POST as closeTermPost } from "./terms/[id]/close/route";
import { POST as resetPasswordPost } from "./users/[id]/reset-password/route";
import { PATCH as updateStatusPost } from "./users/[id]/status/route";
import { POST as meetingsPost } from "../meetings/route";

const directUrl = process.env.DIRECT_DATABASE_URL;

function makeRequest(
    path: string,
    method: "GET" | "POST" | "PATCH",
    body?: unknown,
    options?: { origin?: string | null },
) {
    const headers = new Headers();
    if (body !== undefined && !(body instanceof FormData)) {
        headers.set("content-type", "application/json");
    }
    if (options?.origin !== null && method !== "GET") {
        headers.set("origin", options?.origin ?? "http://localhost:3000");
    }
    return new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body:
            body === undefined
                ? undefined
                : body instanceof FormData
                  ? body
                  : JSON.stringify(body),
    });
}

describe.skipIf(!directUrl)("M2A admin Terms, Masterlist, and Directory routes (local Supabase)", () => {
    let conn: DbConnection;
    const createdUserIds: string[] = [];
    const createdImportIds: string[] = [];
    let originalActiveTermId: string | null = null;
    const createdTermIds: string[] = [];

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [active] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);
        originalActiveTermId = active?.id ?? null;
    });

    beforeEach(() => {
        cookieJar.value = undefined;
    });

    async function restoreOriginalActiveTerm() {
        if (!originalActiveTermId) {
            return;
        }
        await conn.db
            .update(academicTerms)
            .set({ status: "CLOSED", closedAt: new Date() })
            .where(eq(academicTerms.status, "ACTIVE"));
        await conn.db
            .update(academicTerms)
            .set({ status: "ACTIVE", closedAt: null })
            .where(eq(academicTerms.id, originalActiveTermId));

        const restoredAppts = await conn.db
            .update(officerAppointments)
            .set({ isCurrent: true, endedAt: null })
            .where(
                and(
                    eq(officerAppointments.academicTermId, originalActiveTermId),
                    createdUserIds.length > 0
                        ? notInArray(officerAppointments.userId, createdUserIds)
                        : undefined,
                ),
            )
            .returning({ userId: officerAppointments.userId });

        for (const uid of new Set(restoredAppts.map((a) => a.userId))) {
            await recomputeUserSystemRole(conn.db, uid, originalActiveTermId);
        }
    }

    afterAll(async () => {
        // Restore seeded active term & appointments if rollover test closed it
        await restoreOriginalActiveTerm();

        if (createdImportIds.length > 0) {
            await conn.db
                .delete(masterlistImports)
                .where(inArray(masterlistImports.id, createdImportIds));
        }
        if (createdUserIds.length > 0) {
            await conn.db
                .delete(pushSubscriptions)
                .where(inArray(pushSubscriptions.userId, createdUserIds));
            await conn.db
                .delete(userSessions)
                .where(inArray(userSessions.userId, createdUserIds));
        }
        await conn.client.end();
    });

    async function createTestUser(role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER", status: "ACTIVE" | "DISABLED" | "NEEDS_REVIEW" = "ACTIVE") {
        const studentId = `M2A-${randomUUID().slice(0, 8).toUpperCase()}`;
        const lastName = "Santos";
        const passwordHash = await hashPassword(normalizeDefaultPassword(lastName, studentId));
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "AdminTest",
                lastName,
                fullName: `AdminTest ${studentId}`,
                passwordHash,
                mustChangePassword: true,
                systemRole: role,
                accountStatus: status,
                disabledAt: status === "DISABLED" ? new Date() : null,
            })
            .returning();
        createdUserIds.push(user.id);
        return user;
    }

    async function signInAs(user: { id: string; systemRole: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER" }) {
        const sess = await createSession(conn.db, {
            userId: user.id,
            roleTierSnapshot: user.systemRole,
        });
        cookieJar.value = sess.token;
        return sess.token;
    }

    const testP256dhKey = Buffer.alloc(65, 9).toString("base64url");
    const testAuthSecret = Buffer.alloc(16, 5).toString("base64url");

    async function createTestPushSubscription(userId: string, label = "Test Device") {
        const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
        await conn.db.insert(pushSubscriptions).values({
            userId,
            endpoint,
            p256dhKey: testP256dhKey,
            authSecret: testAuthSecret,
            deviceLabel: label,
        });
        return endpoint;
    }

    async function listUserEndpoints(userId: string): Promise<string[]> {
        const rows = await conn.db
            .select({ endpoint: pushSubscriptions.endpoint })
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, userId));
        return rows.map((r) => r.endpoint);
    }

    it("enforces RBAC (403) and CSRF (403) across M2A endpoints", async () => {
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER");
        const exec = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");

        // Unauthenticated -> 401
        const unauthTerms = await termsGet();
        expect(unauthTerms.status).toBe(401);

        // Missing/cross-origin CSRF -> 403
        await signInAs(superAdmin);
        const missingOrigin = await termsPost(
            makeRequest("/api/admin/terms", "POST", { code: "X", name: "X" }, { origin: null }),
        );
        expect(missingOrigin.status).toBe(403);
        expect(await missingOrigin.json()).toMatchObject({ error: { code: "CSRF_FORBIDDEN" } });

        // MEMBER denied directory, terms, masterlist
        await signInAs(member);
        expect((await directoryGet(makeRequest("/api/admin/directory", "GET"))).status).toBe(403);
        expect((await termsGet()).status).toBe(403);
        expect((await masterlistGet()).status).toBe(403);

        // OFFICER allowed directory/terms read, denied masterlist & term mutations
        await signInAs(officer);
        expect((await directoryGet(makeRequest("/api/admin/directory", "GET"))).status).toBe(200);
        expect((await termsGet()).status).toBe(200);
        expect((await masterlistGet()).status).toBe(403);
        expect(
            (
                await termsPost(
                    makeRequest("/api/admin/terms", "POST", {
                        code: "T-DENY",
                        name: "Denied",
                        startDate: "2027-01-01",
                        endDate: "2027-05-01",
                    }),
                )
            ).status,
        ).toBe(403);

        // EXECUTIVE allowed read-only masterlist history, denied preview/commit & term mutations
        await signInAs(exec);
        expect((await masterlistGet()).status).toBe(200);
        expect(
            (await previewPost(makeRequest("/api/admin/masterlist/preview", "POST", new FormData())))
                .status,
        ).toBe(403);
    });

    it("performs atomic term rollover, preserves re-appointed officers, downgrades/revokes non-reappointed, and enforces closed-term break-glass", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const outgoingDrop = await createTestUser("MEMBER");
        const reappointed = await createTestUser("MEMBER");
        const preStaged = await createTestUser("MEMBER");

        await signInAs(superAdmin);

        // Create outgoing term A and activate it
        const codeA = `TA-${randomUUID().slice(0, 6).toUpperCase()}`;
        const createARes = await termsPost(
            makeRequest("/api/admin/terms", "POST", {
                code: codeA,
                name: `Term ${codeA}`,
                startDate: "2028-01-01",
                endDate: "2028-05-01",
            }),
        );
        expect(createARes.status).toBe(201);
        const termA = (await createARes.json()).data.term;
        createdTermIds.push(termA.id);

        // Duplicate term code returns 409 TERM_CONFLICT (unwrapping DrizzleQueryError cause)
        const dupTermRes = await termsPost(
            makeRequest("/api/admin/terms", "POST", {
                code: codeA,
                name: `Duplicate ${codeA}`,
                startDate: "2028-01-01",
                endDate: "2028-05-01",
            }),
        );
        expect(dupTermRes.status).toBe(409);
        expect(await dupTermRes.json()).toMatchObject({ error: { code: "TERM_CONFLICT" } });

        const actARes = await activateTermPost(
            makeRequest(`/api/admin/terms/${termA.id}/activate`, "POST", {}),
            { params: Promise.resolve({ id: termA.id }) },
        );
        expect(actARes.status).toBe(200);

        // Appoint outgoingDrop and reappointed on active term A
        for (const [u, title, role] of [
            [outgoingDrop, "Secretary", "OFFICER"],
            [reappointed, "VP Internal", "EXECUTIVE"],
        ] as const) {
            const apptRes = await appointmentsPost(
                makeRequest(`/api/admin/terms/${termA.id}/appointments`, "POST", {
                    userId: u.id,
                    positionTitle: title,
                    grantedSystemRole: role,
                }),
                { params: Promise.resolve({ id: termA.id }) },
            );
            expect(apptRes.status).toBe(201);
        }

        const dropSession = await createSession(conn.db, {
            userId: outgoingDrop.id,
            roleTierSnapshot: "OFFICER",
        });
        const keepSession = await createSession(conn.db, {
            userId: reappointed.id,
            roleTierSnapshot: "EXECUTIVE",
        });

        // Create DRAFT term B and pre-stage reappointed + preStaged BEFORE activation
        const codeB = `TB-${randomUUID().slice(0, 6).toUpperCase()}`;
        const createBRes = await termsPost(
            makeRequest("/api/admin/terms", "POST", {
                code: codeB,
                name: `Term ${codeB}`,
                startDate: "2028-06-01",
                endDate: "2028-10-01",
            }),
        );
        expect(createBRes.status).toBe(201);
        const termB = (await createBRes.json()).data.term;
        createdTermIds.push(termB.id);

        await appointmentsPost(
            makeRequest(`/api/admin/terms/${termB.id}/appointments`, "POST", {
                userId: reappointed.id,
                positionTitle: "President",
                grantedSystemRole: "EXECUTIVE",
            }),
            { params: Promise.resolve({ id: termB.id }) },
        );
        await appointmentsPost(
            makeRequest(`/api/admin/terms/${termB.id}/appointments`, "POST", {
                userId: preStaged.id,
                positionTitle: "Auditor",
                grantedSystemRole: "OFFICER",
            }),
            { params: Promise.resolve({ id: termB.id }) },
        );

        // Activate term B (rollover)
        const actBRes = await activateTermPost(
            makeRequest(`/api/admin/terms/${termB.id}/activate`, "POST", {}),
            { params: Promise.resolve({ id: termB.id }) },
        );
        expect(actBRes.status).toBe(200);

        // Verify roles & sessions
        const [dropRow] = await conn.db.select().from(users).where(eq(users.id, outgoingDrop.id));
        const [keepRow] = await conn.db.select().from(users).where(eq(users.id, reappointed.id));
        const [preRow] = await conn.db.select().from(users).where(eq(users.id, preStaged.id));

        expect(dropRow.systemRole).toBe("MEMBER");
        expect(await getSessionFromToken(conn.db, dropSession.token)).toBeNull();
        expect(keepRow.systemRole).toBe("EXECUTIVE");
        expect(await getSessionFromToken(conn.db, keepSession.token)).not.toBeNull();
        expect(preRow.systemRole).toBe("OFFICER");

        // Closed term A permanently locks appointment mutations (409 RESOURCE_LOCKED even with SUPER_ADMIN break-glass)
        const lockedAppt = await appointmentsPost(
            makeRequest(`/api/admin/terms/${termA.id}/appointments`, "POST", {
                userId: preStaged.id,
                positionTitle: "Late Fix",
                grantedSystemRole: "OFFICER",
            }),
            { params: Promise.resolve({ id: termA.id }) },
        );
        expect(lockedAppt.status).toBe(409);
        expect(await lockedAppt.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });

        const bgClosedAppt = await appointmentsPost(
            makeRequest(`/api/admin/terms/${termA.id}/appointments`, "POST", {
                userId: preStaged.id,
                positionTitle: "Historical Correction",
                grantedSystemRole: "OFFICER",
                breakGlass: true,
                reason: "Recording missed appointment from previous semester.",
            }),
            { params: Promise.resolve({ id: termA.id }) },
        );
        expect(bgClosedAppt.status).toBe(409);
        expect(await bgClosedAppt.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });

        // Closed term A also permanently locks PATCH appointment end (409 even with break-glass)
        const [closedTermAppt] = await conn.db
            .select({ id: officerAppointments.id })
            .from(officerAppointments)
            .where(eq(officerAppointments.academicTermId, termA.id))
            .limit(1);

        if (closedTermAppt) {
            const lockedEndPatch = await endAppointmentPatch(
                makeRequest(`/api/admin/terms/${termA.id}/appointments/${closedTermAppt.id}`, "PATCH", {
                    action: "END",
                    breakGlass: true,
                    reason: "Closing missed historical appointment record.",
                }),
                { params: Promise.resolve({ id: termA.id, appointmentId: closedTermAppt.id }) },
            );
            expect(lockedEndPatch.status).toBe(409);
            expect(await lockedEndPatch.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });
        }

        // End appointment on term B (active) -> downgrades preStaged and returns empty committees list
        const termBAppts = await appointmentsGet(
            makeRequest(`/api/admin/terms/${termB.id}/appointments`, "GET"),
            { params: Promise.resolve({ id: termB.id }) },
        );
        const apptsList = (await termBAppts.json()).data.appointments as Array<{
            id: string;
            userId: string;
        }>;
        const preAppt = apptsList.find((a) => a.userId === preStaged.id)!;

        const endRes = await endAppointmentPatch(
            makeRequest(`/api/admin/terms/${termB.id}/appointments/${preAppt.id}`, "PATCH", {
                action: "END",
            }),
            { params: Promise.resolve({ id: termB.id, appointmentId: preAppt.id }) },
        );
        expect(endRes.status).toBe(200);
        const [afterEndRow] = await conn.db.select().from(users).where(eq(users.id, preStaged.id));
        expect(afterEndRow.systemRole).toBe("MEMBER");

        const closeBRes = await closeTermPost(
            makeRequest(`/api/admin/terms/${termB.id}/close`, "POST", {}),
            { params: Promise.resolve({ id: termB.id }) },
        );
        expect(closeBRes.status).toBe(200);
        const [closeAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(and(eq(auditLogs.entityId, termB.id), eq(auditLogs.action, "TERM_CLOSED")));
        expect(closeAudit).toBeDefined();
        const [afterCloseKeep] = await conn.db
            .select()
            .from(users)
            .where(eq(users.id, reappointed.id));
        expect(afterCloseKeep.systemRole).toBe("MEMBER");
        expect(await getSessionFromToken(conn.db, keepSession.token)).toBeNull();

        await signInAs(superAdmin);
        const blockedTitle = `Blocked After Term Close ${randomUUID().slice(0, 6)}`;
        const noTermMeetingRes = await meetingsPost(
            makeRequest("/api/meetings", "POST", {
                title: blockedTitle,
                scheduledStartAt: "2028-07-01T10:00:00+08:00",
                breakGlass: true,
                reason: "Testing meeting creation block after active term closes.",
            }),
        );
        expect(noTermMeetingRes.status).toBe(409);
        expect(await noTermMeetingRes.json()).toMatchObject({ error: { code: "NO_ACTIVE_TERM" } });
        const [leakedMeeting] = await conn.db
            .select({ id: meetings.id })
            .from(meetings)
            .where(eq(meetings.title, blockedTitle))
            .limit(1);
        expect(leakedMeeting).toBeUndefined();

        await restoreOriginalActiveTerm();
    });

    it("imports 100 masterlist students (AC-01), skips re-imports with 0 dupes, flags non-ACTIVE warnings, and exports safe CSV", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const existingDisabled = await createTestUser("MEMBER", "DISABLED");
        const existingNeedsReview = await createTestUser("MEMBER", "NEEDS_REVIEW");
        await signInAs(superAdmin);

        const prefix = randomUUID().slice(0, 4).toUpperCase();
        const csvLines = ["student_id_number,first_name,last_name"];
        for (let i = 1; i <= 100; i++) {
            csvLines.push(`M100-${prefix}-${String(i).padStart(3, "0")},Student${i},Dela Cruz`);
        }
        csvLines.push(`${existingDisabled.studentIdNumber},Former,Student`);
        csvLines.push(`${existingNeedsReview.studentIdNumber},Review,Student`);

        const file = new File([csvLines.join("\n")], "ac01.csv", { type: "text/csv" });
        const formData = new FormData();
        formData.append("file", file);

        const prevRes = await previewPost(
            makeRequest("/api/admin/masterlist/preview", "POST", formData),
        );
        expect(prevRes.status).toBe(200);
        const prevBody = await prevRes.json();
        expect(prevBody.data.preview.toCreate).toHaveLength(100);

        const warnings = prevBody.data.preview.warnings as Array<{
            studentIdNumber: string;
            code: string;
        }>;
        const toCreateIds = new Set(
            (prevBody.data.preview.toCreate as Array<{ studentIdNumber: string }>).map(
                (r) => r.studentIdNumber,
            ),
        );
        const existingActiveIds = new Set(
            (prevBody.data.preview.existingActive as Array<{ studentIdNumber: string }>).map(
                (r) => r.studentIdNumber,
            ),
        );

        for (const nonActiveUser of [existingDisabled, existingNeedsReview]) {
            expect(
                warnings.some(
                    (w) =>
                        w.studentIdNumber === nonActiveUser.studentIdNumber &&
                        w.code === "EXISTING_NON_ACTIVE",
                ),
            ).toBe(true);
            expect(toCreateIds.has(nonActiveUser.studentIdNumber)).toBe(false);
            expect(existingActiveIds.has(nonActiveUser.studentIdNumber)).toBe(false);
        }

        const commitRes = await commitPost(
            makeRequest("/api/admin/masterlist/commit", "POST", {
                sourceFilename: "ac01.csv",
                rows: prevBody.data.parsedRows,
                flagMissingAsNeedsReview: false,
            }),
        );
        expect(commitRes.status).toBe(201);
        const commitBody = await commitRes.json();
        createdImportIds.push(commitBody.data.importRecord.id);
        expect(commitBody.data.importRecord.createdCount).toBe(100);

        // Verify first seeded member can verify normalized default password
        const sampleId = `M100-${prefix}-001`;
        const [sampleUser] = await conn.db
            .select()
            .from(users)
            .where(eq(users.studentIdNumber, sampleId));
        createdUserIds.push(sampleUser.id);
        await expect(
            verifyPassword(
                normalizeDefaultPassword("Dela Cruz", sampleId),
                sampleUser.passwordHash,
            ),
        ).resolves.toBe(true);

        // Re-import creates 0 duplicates
        const recommitRes = await commitPost(
            makeRequest("/api/admin/masterlist/commit", "POST", {
                sourceFilename: "ac01-reimport.csv",
                rows: prevBody.data.parsedRows,
                flagMissingAsNeedsReview: false,
            }),
        );
        expect(recommitRes.status).toBe(201);
        const recommitBody = await recommitRes.json();
        createdImportIds.push(recommitBody.data.importRecord.id);
        expect(recommitBody.data.importRecord.createdCount).toBe(0);
        expect(recommitBody.data.importRecord.skippedExistingCount).toBe(100);

        // Report CSV export headers
        const reportRes = await reportGet(
            makeRequest(`/api/admin/masterlist/${commitBody.data.importRecord.id}/report`, "GET"),
            { params: Promise.resolve({ id: commitBody.data.importRecord.id }) },
        );
        expect(reportRes.status).toBe(200);
        expect(reportRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
        expect(reportRes.headers.get("cache-control")).toBe("no-store");
        expect(reportRes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(reportRes.headers.get("content-disposition")).toContain("attachment;");
        expect(await reportRes.text()).toContain(existingDisabled.studentIdNumber);

        // Track remaining created users for session cleanup
        const createdBatch = await conn.db
            .select({ id: users.id })
            .from(users)
            .where(inArray(users.studentIdNumber, prevBody.data.preview.toCreate.map((r: { studentIdNumber: string }) => r.studentIdNumber)));
        for (const u of createdBatch) {
            createdUserIds.push(u.id);
        }
    });

    it("enforces soft-disable revocation (AC-08), last-SUPER_ADMIN guard (409), admin reset, and safe directory export", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const officer = await createTestUser("OFFICER");
        const officerSession = await createSession(conn.db, {
            userId: officer.id,
            roleTierSnapshot: "OFFICER",
        });

        await signInAs(superAdmin);

        // Disable officer -> revokes session immediately & preserves record
        const disableRes = await updateStatusPost(
            makeRequest(`/api/admin/users/${officer.id}/status`, "PATCH", {
                accountStatus: "DISABLED",
                reason: "Graduated BSCS 2026",
            }),
            { params: Promise.resolve({ id: officer.id }) },
        );
        expect(disableRes.status).toBe(200);
        expect(await getSessionFromToken(conn.db, officerSession.token)).toBeNull();

        // Admin password reset sets mustChangePassword = true & audits without hash
        const resetRes = await resetPasswordPost(
            makeRequest(`/api/admin/users/${officer.id}/reset-password`, "POST", {
                reason: "In-person identity verified at SYComP office.",
            }),
            { params: Promise.resolve({ id: officer.id }) },
        );
        expect(resetRes.status).toBe(200);
        expect((await resetRes.json()).data.user.mustChangePassword).toBe(true);

        // Directory search & export headers
        const dirRes = await directoryGet(
            makeRequest(`/api/admin/directory?q=${officer.studentIdNumber}`, "GET"),
        );
        expect(dirRes.status).toBe(200);
        const dirText = await dirRes.text();
        expect(dirText).not.toContain("passwordHash");
        expect(dirText).toContain(officer.studentIdNumber);

        const expRes = await directoryExportGet(
            makeRequest(`/api/admin/directory/export?q=${officer.studentIdNumber}`, "GET"),
        );
        expect(expRes.status).toBe(200);
        expect(expRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
        expect(expRes.headers.get("cache-control")).toBe("no-store");
        expect(expRes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(expRes.headers.get("content-disposition")).toContain("attachment;");

        // Formula neutralization in directory CSV export
        const formulaId = `M2A-${randomUUID().slice(0, 8).toUpperCase()}`;
        const formulaHash = await hashPassword(normalizeDefaultPassword("Formula", formulaId));
        const [formulaUser] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: formulaId,
                firstName: "Evil",
                lastName: "Formula",
                fullName: '=HYPERLINK("http://evil")',
                passwordHash: formulaHash,
                mustChangePassword: true,
                systemRole: "MEMBER",
                accountStatus: "ACTIVE",
            })
            .returning();
        createdUserIds.push(formulaUser.id);

        const formulaExpRes = await directoryExportGet(
            makeRequest(`/api/admin/directory/export?q=${formulaUser.studentIdNumber}`, "GET"),
        );
        expect(formulaExpRes.status).toBe(200);
        const formulaExpText = await formulaExpRes.text();
        expect(formulaExpText).toContain("'=HYPERLINK");
        expect(formulaExpText).not.toContain("passwordHash");

        // Last SUPER_ADMIN guard: disable all other active SUPER_ADMINs temporarily inside check?
        // Only assert if exactly 1 active SUPER_ADMIN exists; otherwise create & verify count check is deterministic:
        const activeAdmins = await conn.db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.systemRole, "SUPER_ADMIN"), eq(users.accountStatus, "ACTIVE")));
        for (const extra of activeAdmins) {
            if (extra.id !== superAdmin.id) {
                await conn.db
                    .update(users)
                    .set({ accountStatus: "DISABLED", disabledAt: new Date() })
                    .where(eq(users.id, extra.id));
            }
        }

        try {
            for (const targetStatus of ["DISABLED", "NEEDS_REVIEW"] as const) {
                const blocked = await updateStatusPost(
                    makeRequest(`/api/admin/users/${superAdmin.id}/status`, "PATCH", {
                        accountStatus: targetStatus,
                        reason: "Attempting to disable last super admin.",
                    }),
                    { params: Promise.resolve({ id: superAdmin.id }) },
                );
                expect(blocked.status).toBe(409);
                expect(await blocked.json()).toMatchObject({
                    error: { code: "LAST_SUPER_ADMIN" },
                });
            }
        } finally {
            for (const extra of activeAdmins) {
                if (extra.id !== superAdmin.id) {
                    await conn.db
                        .update(users)
                        .set({ accountStatus: "ACTIVE", disabledAt: null })
                        .where(eq(users.id, extra.id));
                }
            }
        }
    });

    it("prevents concurrent ending of the last two term-appointed SUPER_ADMINs with 409 LAST_SUPER_ADMIN", async () => {
        expect(originalActiveTermId).toBeTruthy();
        const activeTermId = originalActiveTermId!;

        const appointer = await createTestUser("SUPER_ADMIN");
        const admin1 = await createTestUser("MEMBER");
        const admin2 = await createTestUser("MEMBER");

        await signInAs(appointer);

        const apptRes1 = await appointmentsPost(
            makeRequest(`/api/admin/terms/${activeTermId}/appointments`, "POST", {
                userId: admin1.id,
                positionTitle: `Concurrent SA 1 ${randomUUID().slice(0, 6)}`,
                grantedSystemRole: "SUPER_ADMIN",
            }),
            { params: Promise.resolve({ id: activeTermId }) },
        );
        expect(apptRes1.status).toBe(201);
        const appt1 = (await apptRes1.json()).data.appointment as { id: string };

        const apptRes2 = await appointmentsPost(
            makeRequest(`/api/admin/terms/${activeTermId}/appointments`, "POST", {
                userId: admin2.id,
                positionTitle: `Concurrent SA 2 ${randomUUID().slice(0, 6)}`,
                grantedSystemRole: "SUPER_ADMIN",
            }),
            { params: Promise.resolve({ id: activeTermId }) },
        );
        expect(apptRes2.status).toBe(201);
        const appt2 = (await apptRes2.json()).data.appointment as { id: string };

        const token1 = await signInAs(admin1);
        const token2 = await signInAs(admin2);

        const otherActiveAdmins = await conn.db
            .select({ id: users.id, statusReason: users.statusReason })
            .from(users)
            .where(
                and(
                    eq(users.systemRole, "SUPER_ADMIN"),
                    eq(users.accountStatus, "ACTIVE"),
                    notInArray(users.id, [admin1.id, admin2.id]),
                ),
            );

        if (otherActiveAdmins.length > 0) {
            await conn.db
                .update(users)
                .set({ accountStatus: "NEEDS_REVIEW", statusReason: "Concurrent SA test hold" })
                .where(inArray(users.id, otherActiveAdmins.map((u) => u.id)));
        }

        try {
            cookieJar.value = token1;
            const p1 = endAppointmentPatch(
                makeRequest(
                    `/api/admin/terms/${activeTermId}/appointments/${appt1.id}`,
                    "PATCH",
                    { action: "END" },
                ),
                { params: Promise.resolve({ id: activeTermId, appointmentId: appt1.id }) },
            );
            await Promise.resolve();
            cookieJar.value = token2;
            const p2 = endAppointmentPatch(
                makeRequest(
                    `/api/admin/terms/${activeTermId}/appointments/${appt2.id}`,
                    "PATCH",
                    { action: "END" },
                ),
                { params: Promise.resolve({ id: activeTermId, appointmentId: appt2.id }) },
            );

            const responses = await Promise.all([p1, p2]);
            const sorted = [...responses].sort((a, b) => a.status - b.status);
            expect(sorted.map((r) => r.status)).toEqual([200, 409]);
            expect(await sorted[1].json()).toMatchObject({
                error: { code: "LAST_SUPER_ADMIN" },
            });

            const remainingActive = await conn.db
                .select({ id: users.id })
                .from(users)
                .where(
                    and(eq(users.systemRole, "SUPER_ADMIN"), eq(users.accountStatus, "ACTIVE")),
                );
            expect(remainingActive.length).toBeGreaterThanOrEqual(1);
        } finally {
            for (const other of otherActiveAdmins) {
                await conn.db
                    .update(users)
                    .set({ accountStatus: "ACTIVE", statusReason: other.statusReason })
                    .where(eq(users.id, other.id));
            }
        }
    });

    it("retries cleanly when appointments race with term close/activate, rejects concurrent dual-term activation with 409, and rolls back LAST_SUPER_ADMIN atomically", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        await signInAs(superAdmin);

        async function createTerm(prefix: string, startDate: string, endDate: string) {
            const code = `${prefix}-${randomUUID().slice(0, 6).toUpperCase()}`;
            const res = await termsPost(
                makeRequest("/api/admin/terms", "POST", {
                    code,
                    name: `Term ${code}`,
                    startDate,
                    endDate,
                }),
            );
            expect(res.status).toBe(201);
            const term = (await res.json()).data.term as { id: string; code: string };
            createdTermIds.push(term.id);
            return term;
        }

        try {
            // 1. Deterministic LockScopeStaleError retry on CLOSE when an appointment commits after pre-discovery
            const termCloseTarget = await createTerm("CL", "2029-01-01", "2029-05-01");
            expect(
                (
                    await activateTermPost(
                        makeRequest(`/api/admin/terms/${termCloseTarget.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: termCloseTarget.id }) },
                    )
                ).status,
            ).toBe(200);

            const lateCloseUser = await createTestUser("MEMBER");
            const lateCloseSession = await createSession(conn.db, {
                userId: lateCloseUser.id,
                roleTierSnapshot: "OFFICER",
            });

            const lockerClose = createDb(directUrl!, { max: 1 });
            let closePromise: Promise<Response> | null = null;
            try {
                await lockerClose.db.transaction(async (tx) => {
                    const [{ pid: holderPid }] = await tx.execute<{ pid: number }>(
                        sql`SELECT pg_backend_pid() AS pid`,
                    );
                    await tx.execute(
                        sql`SELECT id FROM academic_terms WHERE id = ${termCloseTarget.id}::uuid FOR UPDATE`,
                    );

                    let settled = false;
                    closePromise = closeTermPost(
                        makeRequest(`/api/admin/terms/${termCloseTarget.id}/close`, "POST", {}),
                        { params: Promise.resolve({ id: termCloseTarget.id }) },
                    ).finally(() => {
                        settled = true;
                    });

                    const deadline = Date.now() + 5_000;
                    let observedBlock = false;
                    while (Date.now() < deadline && !settled) {
                        const [row] = await conn.client<{ blocked: boolean }[]>`
                            SELECT EXISTS (
                                SELECT 1
                                FROM pg_stat_activity
                                WHERE datname = current_database()
                                  AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
                            ) AS blocked
                        `;
                        if (row?.blocked) {
                            observedBlock = true;
                            break;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 15));
                    }
                    expect(observedBlock).toBe(true);

                    // Simulate concurrent appointment commit on the active term before close acquired its lock
                    await tx.insert(officerAppointments).values({
                        userId: lateCloseUser.id,
                        academicTermId: termCloseTarget.id,
                        positionTitle: "Late Appointed Secretary",
                        grantedSystemRole: "OFFICER",
                        isCurrent: true,
                        appointedBy: superAdmin.id,
                    });
                    await tx
                        .update(users)
                        .set({ systemRole: "OFFICER" })
                        .where(eq(users.id, lateCloseUser.id));
                });

                const closeRes = await closePromise!;
                expect(closeRes.status).toBe(200);

                const [afterCloseUser] = await conn.db
                    .select({ systemRole: users.systemRole })
                    .from(users)
                    .where(eq(users.id, lateCloseUser.id));
                expect(afterCloseUser.systemRole).toBe("MEMBER");
                expect(await getSessionFromToken(conn.db, lateCloseSession.token)).toBeNull();
            } finally {
                await Promise.allSettled([closePromise]);
                await lockerClose.client.end({ timeout: 5 });
            }

            // 2. Concurrent Promise.all race between POST /appointments and POST /activate on DRAFT term (zero deadlocks, consistent role)
            const draftRaceTerm = await createTerm("AR", "2029-06-01", "2029-10-01");
            const raceAppointee = await createTestUser("MEMBER");

            const [apptRaceRes, actRaceRes] = await Promise.all([
                appointmentsPost(
                    makeRequest(`/api/admin/terms/${draftRaceTerm.id}/appointments`, "POST", {
                        userId: raceAppointee.id,
                        positionTitle: "Race Treasurer",
                        grantedSystemRole: "OFFICER",
                    }),
                    { params: Promise.resolve({ id: draftRaceTerm.id }) },
                ),
                activateTermPost(
                    makeRequest(`/api/admin/terms/${draftRaceTerm.id}/activate`, "POST", {}),
                    { params: Promise.resolve({ id: draftRaceTerm.id }) },
                ),
            ]);
            expect(apptRaceRes.status).toBe(201);
            expect(actRaceRes.status).toBe(200);

            const [syncedRaceUser] = await conn.db
                .select({ systemRole: users.systemRole })
                .from(users)
                .where(eq(users.id, raceAppointee.id));
            expect(syncedRaceUser.systemRole).toBe("OFFICER");

            // 3. Deterministic LockScopeStaleError retry on ACTIVATE when a late appointment is committed before lock acquisition
            const draftStaleTerm = await createTerm("AS", "2029-11-01", "2030-03-01");
            const staleAppointee = await createTestUser("MEMBER");
            const lockerActivate = createDb(directUrl!, { max: 1 });
            let activatePromise: Promise<Response> | null = null;
            try {
                await lockerActivate.db.transaction(async (tx) => {
                    const [{ pid: holderPid }] = await tx.execute<{ pid: number }>(
                        sql`SELECT pg_backend_pid() AS pid`,
                    );
                    await tx.execute(
                        sql`SELECT id FROM academic_terms WHERE id = ${draftStaleTerm.id}::uuid FOR UPDATE`,
                    );

                    let settled = false;
                    activatePromise = activateTermPost(
                        makeRequest(`/api/admin/terms/${draftStaleTerm.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: draftStaleTerm.id }) },
                    ).finally(() => {
                        settled = true;
                    });

                    const deadline = Date.now() + 5_000;
                    let observedBlock = false;
                    while (Date.now() < deadline && !settled) {
                        const [row] = await conn.client<{ blocked: boolean }[]>`
                            SELECT EXISTS (
                                SELECT 1
                                FROM pg_stat_activity
                                WHERE datname = current_database()
                                  AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
                            ) AS blocked
                        `;
                        if (row?.blocked) {
                            observedBlock = true;
                            break;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 15));
                    }
                    expect(observedBlock).toBe(true);

                    await tx.insert(officerAppointments).values({
                        userId: staleAppointee.id,
                        academicTermId: draftStaleTerm.id,
                        positionTitle: "Pre-Staged Late Appointee",
                        grantedSystemRole: "EXECUTIVE",
                        isCurrent: true,
                        appointedBy: superAdmin.id,
                    });
                });

                const activateStaleRes = await activatePromise!;
                expect(activateStaleRes.status).toBe(200);

                const [promotedStaleUser] = await conn.db
                    .select({ systemRole: users.systemRole })
                    .from(users)
                    .where(eq(users.id, staleAppointee.id));
                expect(promotedStaleUser.systemRole).toBe("EXECUTIVE");
            } finally {
                await Promise.allSettled([activatePromise]);
                await lockerActivate.client.end({ timeout: 5 });
            }

            // 4. Concurrent Promise.all race between POST /appointments and POST /close on ACTIVE term (zero deadlocks, consistent role)
            const activeRaceTerm = await createTerm("CR", "2030-04-01", "2030-08-01");
            expect(
                (
                    await activateTermPost(
                        makeRequest(`/api/admin/terms/${activeRaceTerm.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: activeRaceTerm.id }) },
                    )
                ).status,
            ).toBe(200);
            const closeRaceAppointee = await createTestUser("MEMBER");

            const [closeApptRes, closeTermRes] = await Promise.all([
                appointmentsPost(
                    makeRequest(`/api/admin/terms/${activeRaceTerm.id}/appointments`, "POST", {
                        userId: closeRaceAppointee.id,
                        positionTitle: "Close Race Officer",
                        grantedSystemRole: "OFFICER",
                    }),
                    { params: Promise.resolve({ id: activeRaceTerm.id }) },
                ),
                closeTermPost(
                    makeRequest(`/api/admin/terms/${activeRaceTerm.id}/close`, "POST", {}),
                    { params: Promise.resolve({ id: activeRaceTerm.id }) },
                ),
            ]);
            expect(closeTermRes.status).toBe(200);
            expect([201, 409]).toContain(closeApptRes.status);

            const [afterCloseRaceUser] = await conn.db
                .select({ systemRole: users.systemRole })
                .from(users)
                .where(eq(users.id, closeRaceAppointee.id));
            expect(afterCloseRaceUser.systemRole).toBe("MEMBER");
            const remainingCurrentAppts = await conn.db
                .select({ id: officerAppointments.id })
                .from(officerAppointments)
                .where(
                    and(
                        eq(officerAppointments.academicTermId, activeRaceTerm.id),
                        eq(officerAppointments.isCurrent, true),
                    ),
                );
            expect(remainingCurrentAppts).toHaveLength(0);

            // 5. Concurrent activation of two DRAFT terms: one succeeds (200), one fails cleanly (409), leaving exactly 1 ACTIVE term
            const baseActiveTerm = await createTerm("B0", "2030-09-01", "2030-12-20");
            expect(
                (
                    await activateTermPost(
                        makeRequest(`/api/admin/terms/${baseActiveTerm.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: baseActiveTerm.id }) },
                    )
                ).status,
            ).toBe(200);

            const draftA = await createTerm("DA", "2031-01-01", "2031-05-01");
            const draftB = await createTerm("DB", "2031-06-01", "2031-10-01");

            const lockerDual = createDb(directUrl!, { max: 1 });
            let actAPromise: Promise<Response> | null = null;
            let actBPromise: Promise<Response> | null = null;
            try {
                await lockerDual.db.transaction(async (tx) => {
                    const [{ pid: holderPid }] = await tx.execute<{ pid: number }>(
                        sql`SELECT pg_backend_pid() AS pid`,
                    );
                    await tx.execute(
                        sql`SELECT id FROM academic_terms WHERE id = ${baseActiveTerm.id}::uuid FOR UPDATE`,
                    );

                    actAPromise = activateTermPost(
                        makeRequest(`/api/admin/terms/${draftA.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: draftA.id }) },
                    );
                    actBPromise = activateTermPost(
                        makeRequest(`/api/admin/terms/${draftB.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: draftB.id }) },
                    );

                    const deadline = Date.now() + 5_000;
                    let blockedCount = 0;
                    while (Date.now() < deadline) {
                        const [row] = await conn.client<{ blockedCount: number }[]>`
                            WITH RECURSIVE blocked_chain AS (
                                SELECT pid
                                FROM pg_stat_activity
                                WHERE datname = current_database()
                                  AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
                                UNION
                                SELECT a.pid
                                FROM pg_stat_activity a
                                JOIN blocked_chain b ON b.pid = ANY(pg_blocking_pids(a.pid))
                                WHERE a.datname = current_database()
                            )
                            SELECT count(*)::int AS "blockedCount" FROM blocked_chain
                        `;
                        blockedCount = row?.blockedCount ?? 0;
                        if (blockedCount >= 2) {
                            break;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 15));
                    }
                    expect(blockedCount).toBeGreaterThanOrEqual(2);
                });

                const dualResponses = await Promise.all([actAPromise!, actBPromise!]);
                const dualSorted = [...dualResponses].sort((a, b) => a.status - b.status);
                expect(dualSorted.map((r) => r.status)).toEqual([200, 409]);
                expect(await dualSorted[1].json()).toMatchObject({
                    error: { code: "INVALID_TERM_STATE" },
                });

                const activeTerms = await conn.db
                    .select({ id: academicTerms.id })
                    .from(academicTerms)
                    .where(eq(academicTerms.status, "ACTIVE"));
                expect(activeTerms).toHaveLength(1);
                expect([draftA.id, draftB.id]).toContain(activeTerms[0].id);

                const winnerId = activeTerms[0].id;
                const loserId = winnerId === draftA.id ? draftB.id : draftA.id;
                const [loserTermRow] = await conn.db
                    .select({ status: academicTerms.status })
                    .from(academicTerms)
                    .where(eq(academicTerms.id, loserId));
                expect(loserTermRow.status).toBe("DRAFT");

                const loserActivateAudits = await conn.db
                    .select({ id: auditLogs.id })
                    .from(auditLogs)
                    .where(
                        and(
                            eq(auditLogs.entityId, loserId),
                            eq(auditLogs.action, "TERM_ACTIVATED"),
                        ),
                    );
                expect(loserActivateAudits).toHaveLength(0);
            } finally {
                await Promise.allSettled([actAPromise, actBPromise]);
                await lockerDual.client.end({ timeout: 5 });
            }

            // 6. Rollback atomicity when LAST_SUPER_ADMIN triggers during close() and activate()
            const guardTerm = await createTerm("LS", "2032-01-01", "2032-05-01");
            const nextDraftTerm = await createTerm("LD", "2032-06-01", "2032-10-01");
            expect(
                (
                    await activateTermPost(
                        makeRequest(`/api/admin/terms/${guardTerm.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: guardTerm.id }) },
                    )
                ).status,
            ).toBe(200);

            const soleAppointedAdmin = await createTestUser("MEMBER");
            const guardOfficer = await createTestUser("MEMBER");
            expect(
                (
                    await appointmentsPost(
                        makeRequest(`/api/admin/terms/${guardTerm.id}/appointments`, "POST", {
                            userId: soleAppointedAdmin.id,
                            positionTitle: "Sole Term Super Admin",
                            grantedSystemRole: "SUPER_ADMIN",
                        }),
                        { params: Promise.resolve({ id: guardTerm.id }) },
                    )
                ).status,
            ).toBe(201);
            expect(
                (
                    await appointmentsPost(
                        makeRequest(`/api/admin/terms/${guardTerm.id}/appointments`, "POST", {
                            userId: guardOfficer.id,
                            positionTitle: "Term Officer Before Guard",
                            grantedSystemRole: "OFFICER",
                        }),
                        { params: Promise.resolve({ id: guardTerm.id }) },
                    )
                ).status,
            ).toBe(201);

            const otherAdmins = await conn.db
                .select({ id: users.id, statusReason: users.statusReason })
                .from(users)
                .where(
                    and(
                        eq(users.systemRole, "SUPER_ADMIN"),
                        eq(users.accountStatus, "ACTIVE"),
                        notInArray(users.id, [soleAppointedAdmin.id]),
                    ),
                );
            if (otherAdmins.length > 0) {
                await conn.db
                    .update(users)
                    .set({ accountStatus: "NEEDS_REVIEW", statusReason: "Term rollback test hold" })
                    .where(inArray(users.id, otherAdmins.map((a) => a.id)));
            }

            try {
                await signInAs(soleAppointedAdmin);

                const blockedClose = await closeTermPost(
                    makeRequest(`/api/admin/terms/${guardTerm.id}/close`, "POST", {}),
                    { params: Promise.resolve({ id: guardTerm.id }) },
                );
                expect(blockedClose.status).toBe(409);
                expect(await blockedClose.json()).toMatchObject({
                    error: { code: "LAST_SUPER_ADMIN" },
                });

                const blockedRollover = await activateTermPost(
                    makeRequest(`/api/admin/terms/${nextDraftTerm.id}/activate`, "POST", {}),
                    { params: Promise.resolve({ id: nextDraftTerm.id }) },
                );
                expect(blockedRollover.status).toBe(409);
                expect(await blockedRollover.json()).toMatchObject({
                    error: { code: "LAST_SUPER_ADMIN" },
                });

                const [guardTermRow] = await conn.db
                    .select({ status: academicTerms.status })
                    .from(academicTerms)
                    .where(eq(academicTerms.id, guardTerm.id));
                const [nextDraftRow] = await conn.db
                    .select({ status: academicTerms.status })
                    .from(academicTerms)
                    .where(eq(academicTerms.id, nextDraftTerm.id));
                expect(guardTermRow.status).toBe("ACTIVE");
                expect(nextDraftRow.status).toBe("DRAFT");

                const guardAppts = await conn.db
                    .select({ isCurrent: officerAppointments.isCurrent })
                    .from(officerAppointments)
                    .where(eq(officerAppointments.academicTermId, guardTerm.id));
                expect(guardAppts).toHaveLength(2);
                expect(guardAppts.every((a) => a.isCurrent)).toBe(true);

                const [officerRow] = await conn.db
                    .select({ systemRole: users.systemRole })
                    .from(users)
                    .where(eq(users.id, guardOfficer.id));
                const [saRow] = await conn.db
                    .select({ systemRole: users.systemRole })
                    .from(users)
                    .where(eq(users.id, soleAppointedAdmin.id));
                expect(officerRow.systemRole).toBe("OFFICER");
                expect(saRow.systemRole).toBe("SUPER_ADMIN");

                const leakedAudits = await conn.db
                    .select({ id: auditLogs.id })
                    .from(auditLogs)
                    .where(
                        and(
                            inArray(auditLogs.entityId, [guardTerm.id, nextDraftTerm.id]),
                            inArray(auditLogs.action, ["TERM_CLOSED", "TERM_ACTIVATED"]),
                        ),
                    );
                // Only the initial TERM_ACTIVATED on guardTerm exists; failed close/activate wrote zero rows
                expect(leakedAudits).toHaveLength(1);
            } finally {
                for (const other of otherAdmins) {
                    await conn.db
                        .update(users)
                        .set({ accountStatus: "ACTIVE", statusReason: other.statusReason })
                        .where(eq(users.id, other.id));
                }
            }
        } finally {
            await restoreOriginalActiveTerm();
        }
    }, 20_000);

    it("clears push subscriptions on status holds and admin password reset while preserving bystander and LAST_SUPER_ADMIN subscriptions", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const target = await createTestUser("OFFICER");
        const bystander = await createTestUser("MEMBER");

        const targetSub1 = await createTestPushSubscription(target.id, "Target Phone");
        await createTestPushSubscription(target.id, "Target Laptop");
        const bystanderSub = await createTestPushSubscription(bystander.id, "Bystander Phone");
        const superAdminSub = await createTestPushSubscription(superAdmin.id, "Admin Phone");

        const targetSess = await createSession(conn.db, {
            userId: target.id,
            roleTierSnapshot: "OFFICER",
        });

        await signInAs(superAdmin);

        // ACTIVE -> DISABLED wipes target subscriptions, keeps bystander
        const disableRes = await updateStatusPost(
            makeRequest(`/api/admin/users/${target.id}/status`, "PATCH", {
                accountStatus: "DISABLED",
                reason: "Graduated BSCS 2026.",
            }),
            { params: Promise.resolve({ id: target.id }) },
        );
        expect(disableRes.status).toBe(200);
        expect(await getSessionFromToken(conn.db, targetSess.token)).toBeNull();
        expect(await listUserEndpoints(target.id)).toEqual([]);
        expect(await listUserEndpoints(bystander.id)).toEqual([bystanderSub]);

        // Reactivation (DISABLED -> ACTIVE) preserves existing subscriptions
        const strayBeforeReactivate = await createTestPushSubscription(target.id, "Reactivate Keep");
        const reactivateRes = await updateStatusPost(
            makeRequest(`/api/admin/users/${target.id}/status`, "PATCH", {
                accountStatus: "ACTIVE",
                reason: "Reinstated for next semester.",
            }),
            { params: Promise.resolve({ id: target.id }) },
        );
        expect(reactivateRes.status).toBe(200);
        expect(await listUserEndpoints(target.id)).toEqual([strayBeforeReactivate]);

        // ACTIVE -> NEEDS_REVIEW wipes target subscriptions, keeps bystander
        const reviewRes = await updateStatusPost(
            makeRequest(`/api/admin/users/${target.id}/status`, "PATCH", {
                accountStatus: "NEEDS_REVIEW",
                reason: "Flagged for enrollment verification.",
            }),
            { params: Promise.resolve({ id: target.id }) },
        );
        expect(reviewRes.status).toBe(200);
        expect(await listUserEndpoints(target.id)).toEqual([]);
        expect(await listUserEndpoints(bystander.id)).toEqual([bystanderSub]);

        // 409 LAST_SUPER_ADMIN preserves subscriptions
        const otherActiveAdmins = await conn.db
            .select({ id: users.id, statusReason: users.statusReason })
            .from(users)
            .where(
                and(
                    eq(users.systemRole, "SUPER_ADMIN"),
                    eq(users.accountStatus, "ACTIVE"),
                    notInArray(users.id, [superAdmin.id]),
                ),
            );
        if (otherActiveAdmins.length > 0) {
            await conn.db
                .update(users)
                .set({ accountStatus: "NEEDS_REVIEW", statusReason: "Push LAST_SA guard test" })
                .where(inArray(users.id, otherActiveAdmins.map((u) => u.id)));
        }

        try {
            for (const status of ["DISABLED", "NEEDS_REVIEW"] as const) {
                const blocked = await updateStatusPost(
                    makeRequest(`/api/admin/users/${superAdmin.id}/status`, "PATCH", {
                        accountStatus: status,
                        reason: "Attempt to hold last active super admin.",
                    }),
                    { params: Promise.resolve({ id: superAdmin.id }) },
                );
                expect(blocked.status).toBe(409);
                expect(await listUserEndpoints(superAdmin.id)).toEqual([superAdminSub]);
            }
        } finally {
            for (const other of otherActiveAdmins) {
                await conn.db
                    .update(users)
                    .set({ accountStatus: "ACTIVE", statusReason: other.statusReason })
                    .where(eq(users.id, other.id));
            }
        }

        // Admin password reset wipes target subscriptions alongside sessions
        const resetTargetSess = await createSession(conn.db, {
            userId: target.id,
            roleTierSnapshot: "OFFICER",
        });
        await createTestPushSubscription(target.id, "Pre-Reset Device");
        expect(targetSub1).toBeTruthy();

        const resetRes = await resetPasswordPost(
            makeRequest(`/api/admin/users/${target.id}/reset-password`, "POST", {
                reason: "In-person identity verified at SYComP office.",
            }),
            { params: Promise.resolve({ id: target.id }) },
        );
        expect(resetRes.status).toBe(200);
        expect(await getSessionFromToken(conn.db, resetTargetSess.token)).toBeNull();
        expect(await listUserEndpoints(target.id)).toEqual([]);
        expect(await listUserEndpoints(bystander.id)).toEqual([bystanderSub]);
    });

    it("wipes push subscriptions and revokes sessions only for members flagged NEEDS_REVIEW by masterlist commit", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const presentMember = await createTestUser("MEMBER");
        const missingMember = await createTestUser("MEMBER");

        const presentSub = await createTestPushSubscription(presentMember.id, "Present Member");
        await createTestPushSubscription(missingMember.id, "Missing Member");

        const presentSess = await createSession(conn.db, {
            userId: presentMember.id,
            roleTierSnapshot: "MEMBER",
        });
        const missingSess = await createSession(conn.db, {
            userId: missingMember.id,
            roleTierSnapshot: "MEMBER",
        });

        const preExistingActiveMembers = await conn.db
            .select({ id: users.id, statusReason: users.statusReason })
            .from(users)
            .where(
                and(
                    eq(users.accountStatus, "ACTIVE"),
                    eq(users.systemRole, "MEMBER"),
                    notInArray(users.id, [presentMember.id, missingMember.id]),
                ),
            );

        await signInAs(superAdmin);

        try {
            const commitRes = await commitPost(
                makeRequest("/api/admin/masterlist/commit", "POST", {
                    sourceFilename: "push-cleanup-test.csv",
                    rows: [
                        {
                            rowNumber: 2,
                            studentIdNumber: presentMember.studentIdNumber,
                            firstName: presentMember.firstName,
                            middleName: null,
                            lastName: presentMember.lastName,
                            fullName: presentMember.fullName,
                        },
                    ],
                    flagMissingAsNeedsReview: true,
                }),
            );
            expect(commitRes.status).toBe(201);
            const commitBody = await commitRes.json();
            createdImportIds.push(commitBody.data.importRecord.id);

            const [flaggedRow] = await conn.db
                .select({ accountStatus: users.accountStatus, statusReason: users.statusReason })
                .from(users)
                .where(eq(users.id, missingMember.id));
            const [keptRow] = await conn.db
                .select({ accountStatus: users.accountStatus })
                .from(users)
                .where(eq(users.id, presentMember.id));

            expect(flaggedRow).toEqual({
                accountStatus: "NEEDS_REVIEW",
                statusReason: "MISSING_FROM_MASTERLIST",
            });
            expect(await getSessionFromToken(conn.db, missingSess.token)).toBeNull();
            expect(await listUserEndpoints(missingMember.id)).toEqual([]);

            expect(keptRow.accountStatus).toBe("ACTIVE");
            expect(await getSessionFromToken(conn.db, presentSess.token)).not.toBeNull();
            expect(await listUserEndpoints(presentMember.id)).toEqual([presentSub]);
        } finally {
            for (const other of preExistingActiveMembers) {
                await conn.db
                    .update(users)
                    .set({ accountStatus: "ACTIVE", statusReason: other.statusReason })
                    .where(eq(users.id, other.id));
            }
        }
    });

    it("wipes push subscriptions on role downgrade and preserves them on unchanged or promoted roles", async () => {
        expect(originalActiveTermId).toBeTruthy();
        const activeTermId = originalActiveTermId!;
        const superAdmin = await createTestUser("SUPER_ADMIN");
        await signInAs(superAdmin);

        // 1. Direct recomputeUserSystemRole: downgrade wipes, unchanged/promotion keeps
        const directDowngrade = await createTestUser("OFFICER");
        const directDowngradeSub = await createTestPushSubscription(directDowngrade.id, "Direct Down");
        const directDowngradeSess = await createSession(conn.db, {
            userId: directDowngrade.id,
            roleTierSnapshot: "OFFICER",
        });
        expect(directDowngradeSub).toBeTruthy();

        const directPromote = await createTestUser("MEMBER");
        const directPromoteSub = await createTestPushSubscription(directPromote.id, "Direct Promote");
        await conn.db.insert(officerAppointments).values({
            userId: directPromote.id,
            academicTermId: activeTermId,
            positionTitle: `Direct Promo ${randomUUID().slice(0, 6)}`,
            grantedSystemRole: "OFFICER",
            isCurrent: true,
            appointedBy: superAdmin.id,
        });

        const unchangedMember = await createTestUser("MEMBER");
        const unchangedSub = await createTestPushSubscription(unchangedMember.id, "Unchanged");

        const downRes = await recomputeUserSystemRole(conn.db, directDowngrade.id, activeTermId);
        expect(downRes?.downgraded).toBe(true);
        expect(await getSessionFromToken(conn.db, directDowngradeSess.token)).toBeNull();
        expect(await listUserEndpoints(directDowngrade.id)).toEqual([]);

        const promRes = await recomputeUserSystemRole(conn.db, directPromote.id, activeTermId);
        expect(promRes?.downgraded).toBe(false);
        expect(promRes?.nextRole).toBe("OFFICER");
        expect(await listUserEndpoints(directPromote.id)).toEqual([directPromoteSub]);

        const sameRes = await recomputeUserSystemRole(conn.db, unchangedMember.id, activeTermId);
        expect(sameRes?.downgraded).toBe(false);
        expect(await listUserEndpoints(unchangedMember.id)).toEqual([unchangedSub]);

        // 2. Ending an appointment wipes downgraded officer's subscriptions, preserves promoted/kept officers
        const officerToEnd = await createTestUser("MEMBER");
        const officerToKeep = await createTestUser("MEMBER");
        const endSub = await createTestPushSubscription(officerToEnd.id, "End Appt");
        const keepSub = await createTestPushSubscription(officerToKeep.id, "Keep Appt");

        const endApptRes = await appointmentsPost(
            makeRequest(`/api/admin/terms/${activeTermId}/appointments`, "POST", {
                userId: officerToEnd.id,
                positionTitle: `End Sub Test ${randomUUID().slice(0, 6)}`,
                grantedSystemRole: "OFFICER",
            }),
            { params: Promise.resolve({ id: activeTermId }) },
        );
        expect(endApptRes.status).toBe(201);
        const endApptId = (await endApptRes.json()).data.appointment.id as string;

        const keepApptRes = await appointmentsPost(
            makeRequest(`/api/admin/terms/${activeTermId}/appointments`, "POST", {
                userId: officerToKeep.id,
                positionTitle: `Keep Sub Test ${randomUUID().slice(0, 6)}`,
                grantedSystemRole: "OFFICER",
            }),
            { params: Promise.resolve({ id: activeTermId }) },
        );
        expect(keepApptRes.status).toBe(201);

        // Promotion via appointment preserves existing push subscription
        expect(await listUserEndpoints(officerToEnd.id)).toEqual([endSub]);
        expect(await listUserEndpoints(officerToKeep.id)).toEqual([keepSub]);

        const endedRes = await endAppointmentPatch(
            makeRequest(
                `/api/admin/terms/${activeTermId}/appointments/${endApptId}`,
                "PATCH",
                { action: "END" },
            ),
            { params: Promise.resolve({ id: activeTermId, appointmentId: endApptId }) },
        );
        expect(endedRes.status).toBe(200);
        expect(await listUserEndpoints(officerToEnd.id)).toEqual([]);
        expect(await listUserEndpoints(officerToKeep.id)).toEqual([keepSub]);

        // 3. Term rollover and close
        try {
            const termOutCode = `PO-${randomUUID().slice(0, 6).toUpperCase()}`;
            const termOutRes = await termsPost(
                makeRequest("/api/admin/terms", "POST", {
                    code: termOutCode,
                    name: `Term ${termOutCode}`,
                    startDate: "2033-01-01",
                    endDate: "2033-05-01",
                }),
            );
            expect(termOutRes.status).toBe(201);
            const termOut = (await termOutRes.json()).data.term as { id: string };
            createdTermIds.push(termOut.id);

            expect(
                (
                    await activateTermPost(
                        makeRequest(`/api/admin/terms/${termOut.id}/activate`, "POST", {}),
                        { params: Promise.resolve({ id: termOut.id }) },
                    )
                ).status,
            ).toBe(200);

            const outgoingDrop = await createTestUser("MEMBER");
            const reappointed = await createTestUser("MEMBER");
            const preStaged = await createTestUser("MEMBER");

            await appointmentsPost(
                makeRequest(`/api/admin/terms/${termOut.id}/appointments`, "POST", {
                    userId: outgoingDrop.id,
                    positionTitle: "Outgoing Officer",
                    grantedSystemRole: "OFFICER",
                }),
                { params: Promise.resolve({ id: termOut.id }) },
            );
            await appointmentsPost(
                makeRequest(`/api/admin/terms/${termOut.id}/appointments`, "POST", {
                    userId: reappointed.id,
                    positionTitle: "Continuing Exec",
                    grantedSystemRole: "EXECUTIVE",
                }),
                { params: Promise.resolve({ id: termOut.id }) },
            );

            await createTestPushSubscription(outgoingDrop.id, "Outgoing Phone");
            const reappointedSub = await createTestPushSubscription(reappointed.id, "Reappointed Phone");
            const preStagedSub = await createTestPushSubscription(preStaged.id, "PreStaged Phone");

            const dropSess = await createSession(conn.db, {
                userId: outgoingDrop.id,
                roleTierSnapshot: "OFFICER",
            });
            const keepSess = await createSession(conn.db, {
                userId: reappointed.id,
                roleTierSnapshot: "EXECUTIVE",
            });

            const termNextCode = `PN-${randomUUID().slice(0, 6).toUpperCase()}`;
            const termNextRes = await termsPost(
                makeRequest("/api/admin/terms", "POST", {
                    code: termNextCode,
                    name: `Term ${termNextCode}`,
                    startDate: "2033-06-01",
                    endDate: "2033-10-01",
                }),
            );
            expect(termNextRes.status).toBe(201);
            const termNext = (await termNextRes.json()).data.term as { id: string };
            createdTermIds.push(termNext.id);

            await appointmentsPost(
                makeRequest(`/api/admin/terms/${termNext.id}/appointments`, "POST", {
                    userId: reappointed.id,
                    positionTitle: "President",
                    grantedSystemRole: "EXECUTIVE",
                }),
                { params: Promise.resolve({ id: termNext.id }) },
            );
            await appointmentsPost(
                makeRequest(`/api/admin/terms/${termNext.id}/appointments`, "POST", {
                    userId: preStaged.id,
                    positionTitle: "Auditor",
                    grantedSystemRole: "OFFICER",
                }),
                { params: Promise.resolve({ id: termNext.id }) },
            );

            const rolloverRes = await activateTermPost(
                makeRequest(`/api/admin/terms/${termNext.id}/activate`, "POST", {}),
                { params: Promise.resolve({ id: termNext.id }) },
            );
            expect(rolloverRes.status).toBe(200);

            expect(await getSessionFromToken(conn.db, dropSess.token)).toBeNull();
            expect(await listUserEndpoints(outgoingDrop.id)).toEqual([]);
            expect(await getSessionFromToken(conn.db, keepSess.token)).not.toBeNull();
            expect(await listUserEndpoints(reappointed.id)).toEqual([reappointedSub]);
            expect(await listUserEndpoints(preStaged.id)).toEqual([preStagedSub]);

            const closeRes = await closeTermPost(
                makeRequest(`/api/admin/terms/${termNext.id}/close`, "POST", {}),
                { params: Promise.resolve({ id: termNext.id }) },
            );
            expect(closeRes.status).toBe(200);

            expect(await getSessionFromToken(conn.db, keepSess.token)).toBeNull();
            expect(await listUserEndpoints(reappointed.id)).toEqual([]);
            expect(await listUserEndpoints(preStaged.id)).toEqual([]);
        } finally {
            await restoreOriginalActiveTerm();
        }
    });
});
