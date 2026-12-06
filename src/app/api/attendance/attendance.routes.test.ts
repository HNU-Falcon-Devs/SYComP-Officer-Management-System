import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection } from "@/db";
import {
    academicTerms,
    attendanceCheckpoints,
    attendanceRecords,
    auditLogs,
    events,
    meetings,
    officerAppointments,
    userSessions,
    users,
} from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { createSession, getSessionFromToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";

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

import { PATCH as checkpointPatch } from "./checkpoints/[id]/route";
import { GET as checkpointsGet, POST as checkpointsPost } from "./checkpoints/route";
import { POST as confirmPost } from "./confirm/route";
import { GET as exportGet } from "./export/route";
import { GET as lookupGet } from "./lookup/route";
import { PATCH as overridePatch, POST as overridePost } from "./override/route";
import { GET as recordsGet } from "./records/route";
import { PATCH as meetingByIdPatch } from "../meetings/[id]/route";

const directUrl = process.env.DIRECT_DATABASE_URL;

function makeRequest(
    path: string,
    method: "GET" | "POST" | "PATCH",
    body?: unknown,
    options?: { origin?: string | null },
) {
    const headers = new Headers();
    if (body !== undefined) {
        headers.set("content-type", "application/json");
    }
    if (options?.origin !== null && method !== "GET") {
        headers.set("origin", options?.origin ?? "http://localhost:3000");
    }
    return new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe.skipIf(!directUrl)("M3A dynamic attendance & 2-step QR scanner routes (local Supabase)", () => {
    let conn: DbConnection;
    const createdUserIds: string[] = [];
    let activeTermId = "";

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [activeTerm] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            throw new Error("Expected an ACTIVE academic term for M3A integration tests.");
        }
        activeTermId = activeTerm.id;
    });

    beforeEach(() => {
        cookieJar.value = undefined;
    });

    afterAll(async () => {
        if (createdUserIds.length > 0) {
            await conn.db
                .delete(userSessions)
                .where(inArray(userSessions.userId, createdUserIds));
        }
        await conn.client.end();
    });

    async function createTestUser(
        role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER",
        options?: {
            status?: "ACTIVE" | "DISABLED" | "NEEDS_REVIEW";
            fullName?: string;
            universityEmail?: string | null;
        },
    ) {
        const studentId = `M3A-${randomUUID().slice(0, 8).toUpperCase()}`;
        const lastName = "Deligero";
        const passwordHash = await hashPassword(normalizeDefaultPassword(lastName, studentId));
        const status = options?.status ?? "ACTIVE";
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "ScannerTest",
                lastName,
                fullName: options?.fullName ?? `ScannerTest ${studentId}`,
                universityEmail: options?.universityEmail ?? null,
                passwordHash,
                mustChangePassword: false,
                systemRole: role,
                accountStatus: status,
                disabledAt: status === "DISABLED" ? new Date() : null,
            })
            .returning();
        createdUserIds.push(user.id);
        return user;
    }

    async function signInAs(user: {
        id: string;
        systemRole: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER";
    }) {
        const sess = await createSession(conn.db, {
            userId: user.id,
            roleTierSnapshot: user.systemRole,
        });
        cookieJar.value = sess.token;
        return sess.token;
    }

    async function createTestEvent(
        creatorId: string,
        status: "DRAFT" | "APPROVED" | "PUBLISHED" | "COMPLETED",
        termId = activeTermId,
    ) {
        const now = new Date();
        const suffix = randomUUID().slice(0, 8).toLowerCase();
        const [ev] = await conn.db
            .insert(events)
            .values({
                academicTermId: termId,
                title: `M3A Event ${suffix}`,
                slug: `m3a-ev-${suffix}`,
                descriptionHtml: "<p>Event details</p>",
                venue:
                    status === "PUBLISHED" || status === "COMPLETED"
                        ? "HNU Main Auditorium"
                        : null,
                publicSummary:
                    status === "PUBLISHED" || status === "COMPLETED"
                        ? "Synthetic test event summary."
                        : null,
                startAt: now,
                endAt: new Date(now.getTime() + 3_600_000),
                status,
                createdBy: creatorId,
                approvedBy: status === "DRAFT" ? null : creatorId,
                approvedAt: status === "DRAFT" ? null : now,
                publishedBy: status === "PUBLISHED" || status === "COMPLETED" ? creatorId : null,
                publishedAt: status === "PUBLISHED" || status === "COMPLETED" ? now : null,
                completedBy: status === "COMPLETED" ? creatorId : null,
                completedAt: status === "COMPLETED" ? now : null,
            })
            .returning();
        return ev;
    }

    it("enforces checkpoint RBAC, meeting OFFICERS_ONLY invariant, event lifecycle gates, and break-glass", async () => {
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER");
        const exec = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const disabledExec = await createTestUser("EXECUTIVE", { status: "DISABLED" });

        const draftEv = await createTestEvent(exec.id, "DRAFT");
        const approvedEv = await createTestEvent(exec.id, "APPROVED");
        const publishedEv = await createTestEvent(exec.id, "PUBLISHED");
        const completedEv = await createTestEvent(exec.id, "COMPLETED");

        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `M3A Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "SCHEDULED",
                createdBy: exec.id,
            })
            .returning();

        // Unauthenticated -> 401
        expect(
            (await checkpointsGet(makeRequest("/api/attendance/checkpoints", "GET"))).status,
        ).toBe(401);

        // MEMBER denied across all attendance routes (403)
        await signInAs(member);
        expect(
            (await checkpointsGet(makeRequest("/api/attendance/checkpoints", "GET"))).status,
        ).toBe(403);
        expect(
            (
                await checkpointsPost(
                    makeRequest("/api/attendance/checkpoints", "POST", {
                        eventId: publishedEv.id,
                        label: "Denied",
                    }),
                )
            ).status,
        ).toBe(403);

        // DISABLED account -> 403 ACCOUNT_HOLD + session revoked
        const disabledToken = await signInAs(disabledExec);
        const holdRes = await checkpointsGet(makeRequest("/api/attendance/checkpoints", "GET"));
        expect(holdRes.status).toBe(403);
        expect(await holdRes.json()).toMatchObject({ error: { code: "ACCOUNT_HOLD" } });
        expect(await getSessionFromToken(conn.db, disabledToken)).toBeNull();

        // CSRF guard on POST
        await signInAs(exec);
        const csrfRes = await checkpointsPost(
            makeRequest(
                "/api/attendance/checkpoints",
                "POST",
                { eventId: publishedEv.id, label: "No Origin" },
                { origin: null },
            ),
        );
        expect(csrfRes.status).toBe(403);
        expect(await csrfRes.json()).toMatchObject({ error: { code: "CSRF_FORBIDDEN" } });

        // OFFICER cannot create/toggle checkpoints (403)
        await signInAs(officer);
        expect(
            (
                await checkpointsPost(
                    makeRequest("/api/attendance/checkpoints", "POST", {
                        eventId: publishedEv.id,
                        label: "Officer Denied",
                    }),
                )
            ).status,
        ).toBe(403);

        // EXECUTIVE guards: pre-approval event -> 409 EVENT_NOT_APPROVED
        await signInAs(exec);
        const draftCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: draftEv.id,
                label: "Too Early",
            }),
        );
        expect(draftCpRes.status).toBe(409);
        expect(await draftCpRes.json()).toMatchObject({ error: { code: "EVENT_NOT_APPROVED" } });

        // EXECUTIVE can create on APPROVED event, but cannot OPEN until PUBLISHED (409 EVENT_NOT_PUBLISHED)
        const approvedCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: approvedEv.id,
                label: "Pre-Staged",
                audienceScope: "GENERAL_MEMBERS",
            }),
        );
        expect(approvedCpRes.status).toBe(201);
        const approvedCp = (await approvedCpRes.json()).data.checkpoint;

        const openApprovedRes = await checkpointPatch(
            makeRequest(`/api/attendance/checkpoints/${approvedCp.id}`, "PATCH", {
                status: "OPEN",
            }),
            { params: Promise.resolve({ id: approvedCp.id }) },
        );
        expect(openApprovedRes.status).toBe(409);
        expect(await openApprovedRes.json()).toMatchObject({
            error: { code: "EVENT_NOT_PUBLISHED" },
        });

        // Meeting checkpoint enforces OFFICERS_ONLY on both POST and PATCH
        const badMeetingCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                meetingId: meeting.id,
                label: "Bad Scope",
                audienceScope: "ALL",
            }),
        );
        expect(badMeetingCpRes.status).toBe(400);
        expect(await badMeetingCpRes.json()).toMatchObject({
            error: { code: "INVALID_MEETING_AUDIENCE" },
        });

        const goodMeetingCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                meetingId: meeting.id,
                label: "Officer Roll Call",
            }),
        );
        expect(goodMeetingCpRes.status).toBe(201);
        const meetingCp = (await goodMeetingCpRes.json()).data.checkpoint;
        expect(meetingCp.audienceScope).toBe("OFFICERS_ONLY");

        const badMeetingPatchRes = await checkpointPatch(
            makeRequest(`/api/attendance/checkpoints/${meetingCp.id}`, "PATCH", {
                audienceScope: "GENERAL_MEMBERS",
            }),
            { params: Promise.resolve({ id: meetingCp.id }) },
        );
        expect(badMeetingPatchRes.status).toBe(400);
        expect(await badMeetingPatchRes.json()).toMatchObject({
            error: { code: "INVALID_MEETING_AUDIENCE" },
        });

        // Open meeting checkpoint & test ?forScanner=true filtering
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${meetingCp.id}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: meetingCp.id }) },
                )
            ).status,
        ).toBe(200);

        // EXECUTIVE creates & opens public event checkpoint, checks duplicate 409 & COMPLETED lock 409
        const pubCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "AM In",
                audienceScope: "ALL",
            }),
        );
        expect(pubCpRes.status).toBe(201);
        const pubCp = (await pubCpRes.json()).data.checkpoint;

        const dupCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "AM In",
            }),
        );
        expect(dupCpRes.status).toBe(409);
        expect(await dupCpRes.json()).toMatchObject({ error: { code: "CHECKPOINT_CONFLICT" } });

        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${pubCp.id}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: pubCp.id }) },
                )
            ).status,
        ).toBe(200);

        // ?forScanner=true excludes OFFICERS_ONLY for OFFICER, includes it for EXECUTIVE
        await signInAs(officer);
        const officerScannerRes = await checkpointsGet(
            makeRequest("/api/attendance/checkpoints?forScanner=true", "GET"),
        );
        const officerScannerIds = new Set(
            ((await officerScannerRes.json()).data.checkpoints as Array<{ id: string }>).map(
                (c) => c.id,
            ),
        );
        expect(officerScannerIds.has(pubCp.id)).toBe(true);
        expect(officerScannerIds.has(meetingCp.id)).toBe(false);

        await signInAs(exec);
        const execScannerRes = await checkpointsGet(
            makeRequest("/api/attendance/checkpoints?forScanner=true", "GET"),
        );
        const execScannerIds = new Set(
            ((await execScannerRes.json()).data.checkpoints as Array<{ id: string }>).map(
                (c) => c.id,
            ),
        );
        expect(execScannerIds.has(meetingCp.id)).toBe(true);

        // COMPLETED event permanently locks checkpoint:manage (409 RESOURCE_LOCKED even for SUPER_ADMIN break-glass)
        expect(
            (
                await checkpointsPost(
                    makeRequest("/api/attendance/checkpoints", "POST", {
                        eventId: completedEv.id,
                        label: "Locked",
                    }),
                )
            ).status,
        ).toBe(409);

        await signInAs(superAdmin);
        const bgCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: completedEv.id,
                label: "Retroactive",
                breakGlass: true,
                reason: "Retroactive checkpoint creation approved by Faculty Adviser.",
            }),
        );
        expect(bgCpRes.status).toBe(409);
        expect(await bgCpRes.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });
    });

    it("executes 2-step QR lookup/confirm (AC-06, SEC-TEST-04), manual override (AC-07), and formula-safe export", async () => {
        const officer = await createTestUser("OFFICER");
        const otherOfficer = await createTestUser("OFFICER");
        const exec = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const secretEmail = `secret.student.${randomUUID().slice(0, 8).toLowerCase()}@hnu.edu.ph`;
        const memberReady = await createTestUser("MEMBER", {
            fullName: '=HYPERLINK("http://evil","Formula Student")',
            universityEmail: secretEmail,
        });
        const memberHold = await createTestUser("MEMBER", { status: "NEEDS_REVIEW" });
        const appointedMemberRole = await createTestUser("MEMBER");

        await conn.db.insert(officerAppointments).values({
            userId: appointedMemberRole.id,
            academicTermId: activeTermId,
            positionTitle: "Committee Liaison",
            grantedSystemRole: "OFFICER",
            isCurrent: true,
            appointedBy: superAdmin.id,
        });

        const publishedEv = await createTestEvent(exec.id, "PUBLISHED");
        const completedEv = await createTestEvent(exec.id, "COMPLETED");

        await signInAs(exec);
        const cpAllRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "Main Check-In",
                audienceScope: "ALL",
            }),
        );
        const cpAll = (await cpAllRes.json()).data.checkpoint;
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${cpAll.id}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: cpAll.id }) },
                )
            ).status,
        ).toBe(200);

        const cpGenRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "General Only",
                audienceScope: "GENERAL_MEMBERS",
            }),
        );
        const cpGen = (await cpGenRes.json()).data.checkpoint;
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${cpGen.id}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: cpGen.id }) },
                )
            ).status,
        ).toBe(200);

        // OFFICER lookup verification states
        await signInAs(officer);

        const notFoundRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=NO-SUCH-999`,
                "GET",
            ),
        );
        expect((await notFoundRes.json()).data.verificationState).toBe("NOT_FOUND");

        const holdLookupRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=${memberHold.studentIdNumber}`,
                "GET",
            ),
        );
        expect((await holdLookupRes.json()).data.verificationState).toBe("ACCOUNT_HOLD");

        // BR-ATT-05: OFFICER scanning another OFFICER, self, or appointment-based officer -> OFFICER_RESTRICTED / 403
        for (const officerTarget of [otherOfficer, officer, appointedMemberRole]) {
            const lRes = await lookupGet(
                makeRequest(
                    `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=${officerTarget.studentIdNumber}`,
                    "GET",
                ),
            );
            expect((await lRes.json()).data.verificationState).toBe("OFFICER_RESTRICTED");

            const cRes = await confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: cpAll.id,
                    studentIdNumber: officerTarget.studentIdNumber,
                }),
            );
            expect(cRes.status).toBe(403);
            expect(await cRes.json()).toMatchObject({ error: { code: "OFFICER_SCAN_RESTRICTED" } });
        }

        // Step 1 + Step 2 for eligible MEMBER (< 1500ms)
        const t0 = performance.now();
        const readyRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=${memberReady.studentIdNumber}`,
                "GET",
            ),
        );
        expect(readyRes.status).toBe(200);
        expect((await readyRes.json()).data.verificationState).toBe("READY");

        const confirmRes = await confirmPost(
            makeRequest("/api/attendance/confirm", "POST", {
                checkpointId: cpAll.id,
                studentIdNumber: memberReady.studentIdNumber,
            }),
        );
        const elapsedMs = performance.now() - t0;
        expect(confirmRes.status).toBe(201);
        expect(elapsedMs).toBeLessThan(1500);
        const confirmedRecord = (await confirmRes.json()).data.record;

        // Duplicate scan -> lookup ALREADY_LOGGED & confirm 409 ALREADY_LOGGED
        const dupLookupRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=${memberReady.studentIdNumber}`,
                "GET",
            ),
        );
        expect((await dupLookupRes.json()).data.verificationState).toBe("ALREADY_LOGGED");

        const dupConfirmRes = await confirmPost(
            makeRequest("/api/attendance/confirm", "POST", {
                checkpointId: cpAll.id,
                studentIdNumber: memberReady.studentIdNumber,
            }),
        );
        expect(dupConfirmRes.status).toBe(409);
        expect(await dupConfirmRes.json()).toMatchObject({
            error: {
                code: "ALREADY_LOGGED",
                details: { existingRecord: { id: confirmedRecord.id } },
            },
        });

        // Audience mismatch check (EXECUTIVE scanning an OFFICER on GENERAL_MEMBERS checkpoint)
        await signInAs(exec);
        const mismatchLookup = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpGen.id}&studentId=${officer.studentIdNumber}`,
                "GET",
            ),
        );
        expect((await mismatchLookup.json()).data.verificationState).toBe("AUDIENCE_MISMATCH");
        expect(
            (
                await confirmPost(
                    makeRequest("/api/attendance/confirm", "POST", {
                        checkpointId: cpGen.id,
                        studentIdNumber: officer.studentIdNumber,
                    }),
                )
            ).status,
        ).toBe(400);

        // OFFICER cannot override attendance (403)
        await signInAs(officer);
        expect(
            (
                await overridePatch(
                    makeRequest("/api/attendance/override", "PATCH", {
                        recordId: confirmedRecord.id,
                        status: "LATE",
                        editReason: "Unauthorized edit",
                    }),
                )
            ).status,
        ).toBe(403);

        // EXECUTIVE override without valid editReason -> 400; with valid editReason -> 200 + audit log
        await signInAs(exec);
        expect(
            (
                await overridePatch(
                    makeRequest("/api/attendance/override", "PATCH", {
                        recordId: confirmedRecord.id,
                        status: "LATE",
                        editReason: "ok",
                    }),
                )
            ).status,
        ).toBe(400);

        const editReason = "Student arrived 15 minutes after opening bell.";
        const overrideOkRes = await overridePatch(
            makeRequest("/api/attendance/override", "PATCH", {
                recordId: confirmedRecord.id,
                status: "LATE",
                editReason,
            }),
        );
        expect(overrideOkRes.status).toBe(200);
        expect((await overrideOkRes.json()).data.record.status).toBe("LATE");

        const [overrideAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityId, confirmedRecord.id),
                    eq(auditLogs.action, "ATTENDANCE_OVERRIDDEN"),
                ),
            );
        expect(overrideAudit.beforeState).toMatchObject({ status: "PRESENT" });
        expect(overrideAudit.afterState).toMatchObject({ status: "LATE" });
        expect(overrideAudit.reason).toBe(editReason);

        // Adjustment 4: Duplicate POST /api/attendance/override -> 409 ALREADY_LOGGED with existingRecord
        const dupManualRes = await overridePost(
            makeRequest("/api/attendance/override", "POST", {
                checkpointId: cpAll.id,
                studentIdNumber: memberReady.studentIdNumber,
                status: "EXCUSED",
                editReason: "Duplicate manual check",
            }),
        );
        expect(dupManualRes.status).toBe(409);
        expect(await dupManualRes.json()).toMatchObject({
            error: {
                code: "ALREADY_LOGGED",
                details: { existingRecord: { id: confirmedRecord.id } },
            },
        });

        // Manual POST for officer succeeds for EXECUTIVE -> ATTENDANCE_MANUAL_CREATED
        const manualRes = await overridePost(
            makeRequest("/api/attendance/override", "POST", {
                checkpointId: cpAll.id,
                studentIdNumber: officer.studentIdNumber,
                status: "EXCUSED",
                editReason: "Excused due to concurrent class.",
            }),
        );
        expect(manualRes.status).toBe(201);

        // Close cpAll -> lookup returns 409 CHECKPOINT_NOT_OPEN (Adjustment 2 parity)
        const closeAllRes = await checkpointPatch(
            makeRequest(`/api/attendance/checkpoints/${cpAll.id}`, "PATCH", { status: "CLOSED" }),
            { params: Promise.resolve({ id: cpAll.id }) },
        );
        expect(closeAllRes.status).toBe(200);
        const closedLookupRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpAll.id}&studentId=${memberReady.studentIdNumber}`,
                "GET",
            ),
        );
        expect(closedLookupRes.status).toBe(409);
        expect(await closedLookupRes.json()).toMatchObject({
            error: { code: "CHECKPOINT_NOT_OPEN" },
        });

        // SUPER_ADMIN break-glass scan on OPEN checkpoint & COMPLETED event lock checks
        await signInAs(superAdmin);
        const saLookup = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${cpGen.id}&studentId=${memberReady.studentIdNumber}`,
                "GET",
            ),
        );
        expect((await saLookup.json()).data).toMatchObject({
            verificationState: "READY",
            requiresBreakGlass: true,
        });
        expect(
            (
                await confirmPost(
                    makeRequest("/api/attendance/confirm", "POST", {
                        checkpointId: cpGen.id,
                        studentIdNumber: memberReady.studentIdNumber,
                    }),
                )
            ).status,
        ).toBe(400);
        const saConfirmRes = await confirmPost(
            makeRequest("/api/attendance/confirm", "POST", {
                checkpointId: cpGen.id,
                studentIdNumber: memberReady.studentIdNumber,
                breakGlass: true,
                reason: "Super Admin stepping in for unavailable scanner.",
            }),
        );
        expect(saConfirmRes.status).toBe(201);
        const saScanId = (await saConfirmRes.json()).data.record.id;
        const [saScanAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityId, saScanId),
                    eq(auditLogs.action, "ATTENDANCE_SCAN_BREAK_GLASS"),
                ),
            );
        expect(saScanAudit.afterState).toMatchObject({ break_glass: true });

        const [compCp] = await conn.db
            .insert(attendanceCheckpoints)
            .values({
                eventId: completedEv.id,
                label: "Pre-existing Historical CP",
                audienceScope: "ALL",
                sortOrder: 1,
                status: "CLOSED",
                createdBy: exec.id,
            })
            .returning();

        // EXECUTIVE blocked from lookup on COMPLETED event (409 RESOURCE_LOCKED) & short override reason (409)
        await signInAs(exec);
        const lockedLookupRes = await lookupGet(
            makeRequest(
                `/api/attendance/lookup?checkpointId=${compCp.id}&studentId=${memberReady.studentIdNumber}`,
                "GET",
            ),
        );
        expect(lockedLookupRes.status).toBe(409);
        expect(await lockedLookupRes.json()).toMatchObject({
            error: { code: "RESOURCE_LOCKED" },
        });
        expect(
            (
                await overridePost(
                    makeRequest("/api/attendance/override", "POST", {
                        checkpointId: compCp.id,
                        studentIdNumber: memberReady.studentIdNumber,
                        status: "PRESENT",
                        editReason: "Short",
                    }),
                )
            ).status,
        ).toBe(409);

        // EXECUTIVE native historical attendance:override on COMPLETED event succeeds with reason >= 10 chars & logs historical_override: true
        const execHistReason = "Verified late manual sheet after event concluded.";
        const execHistRes = await overridePost(
            makeRequest("/api/attendance/override", "POST", {
                checkpointId: compCp.id,
                studentIdNumber: memberReady.studentIdNumber,
                status: "PRESENT",
                editReason: execHistReason,
            }),
        );
        expect(execHistRes.status).toBe(201);
        const execHistId = (await execHistRes.json()).data.record.id;
        const [execHistAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityId, execHistId),
                    eq(auditLogs.action, "ATTENDANCE_MANUAL_CREATED"),
                ),
            );
        expect(execHistAudit.afterState).toMatchObject({ historical_override: true });
        expect((execHistAudit.afterState as Record<string, unknown>)?.break_glass).toBeUndefined();

        // SUPER_ADMIN break-glass manual override on COMPLETED event succeeds & logs both break_glass and historical_override
        await signInAs(superAdmin);
        const bgManualRes = await overridePost(
            makeRequest("/api/attendance/override", "POST", {
                checkpointId: compCp.id,
                studentIdNumber: otherOfficer.studentIdNumber,
                status: "PRESENT",
                editReason: "Verified paper sign-in sheet after event close.",
                breakGlass: true,
            }),
        );
        expect(bgManualRes.status).toBe(201);
        const bgManualId = (await bgManualRes.json()).data.record.id;
        const [bgManualAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityId, bgManualId),
                    eq(auditLogs.action, "ATTENDANCE_MANUAL_CREATED"),
                ),
            );
        expect(bgManualAudit.afterState).toMatchObject({
            break_glass: true,
            historical_override: true,
        });

        // Timestamped record for Asia/Manila filter verification
        await conn.db
            .update(attendanceRecords)
            .set({ recordedAt: new Date("2031-04-10T15:30:00.000Z") }) // 2031-04-10 23:30 PHT
            .where(eq(attendanceRecords.id, confirmedRecord.id));

        const filteredRecRes = await recordsGet(
            makeRequest(
                `/api/attendance/records?eventId=${publishedEv.id}&from=2031-04-10&to=2031-04-10`,
                "GET",
            ),
        );
        expect(filteredRecRes.status).toBe(200);
        const filteredIds = (
            (await filteredRecRes.json()).data.items as Array<{ id: string }>
        ).map((r) => r.id);
        expect(filteredIds).toContain(confirmedRecord.id);

        // Formula-safe, PII-minimized CSV export with headers
        const exportRes = await exportGet(
            makeRequest(`/api/attendance/export?eventId=${publishedEv.id}`, "GET"),
        );
        expect(exportRes.status).toBe(200);
        expect(exportRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
        expect(exportRes.headers.get("cache-control")).toBe("no-store");
        expect(exportRes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(exportRes.headers.get("content-disposition")).toBe(
            'attachment; filename="sycomp-attendance.csv"',
        );
        expect(exportRes.headers.get("x-export-limit")).toBe("2000");
        expect(exportRes.headers.get("x-export-truncated")).toBe("false");

        const csvText = await exportRes.text();
        expect(csvText).toContain("'=HYPERLINK");
        expect(csvText).not.toContain(secretEmail);
        expect(csvText).not.toContain("passwordHash");
    });

    it("returns 404 for missing checkpoint/parent/student for authorized actors and 403 for MEMBER", async () => {
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER");
        const exec = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");

        const publishedEv = await createTestEvent(exec.id, "PUBLISHED");
        await signInAs(exec);
        const cpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "404 Check-In",
                audienceScope: "ALL",
            }),
        );
        expect(cpRes.status).toBe(201);
        const cpId = ((await cpRes.json()) as { data: { checkpoint: { id: string } } }).data
            .checkpoint.id;
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${cpId}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: cpId }) },
                )
            ).status,
        ).toBe(200);

        const missingCheckpointId = randomUUID();
        const missingParentId = randomUUID();

        // MEMBER receives 403 before 404 existence checks across confirm, checkpoints, and checkpoints/[id]
        await signInAs(member);
        expect(
            (
                await confirmPost(
                    makeRequest("/api/attendance/confirm", "POST", {
                        checkpointId: missingCheckpointId,
                        studentIdNumber: "NO-SUCH-999",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await confirmPost(
                    makeRequest("/api/attendance/confirm", "POST", {
                        checkpointId: cpId,
                        studentIdNumber: "NO-SUCH-999",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await checkpointsPost(
                    makeRequest("/api/attendance/checkpoints", "POST", {
                        eventId: missingParentId,
                        label: "Denied Missing Parent",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${missingCheckpointId}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: missingCheckpointId }) },
                )
            ).status,
        ).toBe(403);

        // Authorized actors receive 404 (including SUPER_ADMIN without breakGlass)
        for (const actor of [officer, exec, superAdmin]) {
            await signInAs(actor);
            const missingConfirmCpRes = await confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: missingCheckpointId,
                    studentIdNumber: "NO-SUCH-999",
                }),
            );
            expect(missingConfirmCpRes.status).toBe(404);
            expect(await missingConfirmCpRes.json()).toMatchObject({
                error: { code: "CHECKPOINT_NOT_FOUND" },
            });

            const missingStudentRes = await confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: cpId,
                    studentIdNumber: "NO-SUCH-999",
                }),
            );
            expect(missingStudentRes.status).toBe(404);
            expect(await missingStudentRes.json()).toMatchObject({
                error: { code: "STUDENT_NOT_FOUND" },
            });
        }

        for (const manager of [exec, superAdmin]) {
            await signInAs(manager);
            const missingParentRes = await checkpointsPost(
                makeRequest("/api/attendance/checkpoints", "POST", {
                    eventId: missingParentId,
                    label: "Missing Parent",
                }),
            );
            expect(missingParentRes.status).toBe(404);
            expect(await missingParentRes.json()).toMatchObject({
                error: { code: "PARENT_NOT_FOUND" },
            });

            const missingPatchCpRes = await checkpointPatch(
                makeRequest(`/api/attendance/checkpoints/${missingCheckpointId}`, "PATCH", {
                    status: "OPEN",
                }),
                { params: Promise.resolve({ id: missingCheckpointId }) },
            );
            expect(missingPatchCpRes.status).toBe(404);
            expect(await missingPatchCpRes.json()).toMatchObject({
                error: { code: "CHECKPOINT_NOT_FOUND" },
            });
        }
    });

    it("serializes confirm scans against concurrent meeting completion/cancellation and checkpoint CLOSE, while allowing parallel distinct scans", async () => {
        const exec = await createTestUser("EXECUTIVE");
        const officer = await createTestUser("OFFICER");
        const memberA = await createTestUser("MEMBER");
        const memberB = await createTestUser("MEMBER");
        const superAdmin = await createTestUser("SUPER_ADMIN");

        const publishedEv = await createTestEvent(exec.id, "PUBLISHED");
        await signInAs(exec);
        const evCpRes = await checkpointsPost(
            makeRequest("/api/attendance/checkpoints", "POST", {
                eventId: publishedEv.id,
                label: "Door Scan",
                audienceScope: "ALL",
            }),
        );
        expect(evCpRes.status).toBe(201);
        const evCp = (await evCpRes.json()).data.checkpoint as { id: string };
        expect(
            (
                await checkpointPatch(
                    makeRequest(`/api/attendance/checkpoints/${evCp.id}`, "PATCH", {
                        status: "OPEN",
                    }),
                    { params: Promise.resolve({ id: evCp.id }) },
                )
            ).status,
        ).toBe(200);

        // Parallel distinct scans succeed under FOR SHARE checkpoint lock; duplicate same-student scan returns 201 + 409 ALREADY_LOGGED
        await signInAs(officer);
        const [scanA, scanB] = await Promise.all([
            confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: evCp.id,
                    studentIdNumber: memberA.studentIdNumber,
                }),
            ),
            confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: evCp.id,
                    studentIdNumber: memberB.studentIdNumber,
                }),
            ),
        ]);
        expect(scanA.status).toBe(201);
        expect(scanB.status).toBe(201);

        const memberC = await createTestUser("MEMBER");
        const [dupA, dupB] = await Promise.all([
            confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: evCp.id,
                    studentIdNumber: memberC.studentIdNumber,
                }),
            ),
            confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: evCp.id,
                    studentIdNumber: memberC.studentIdNumber,
                }),
            ),
        ]);
        const dupStatuses = [dupA.status, dupB.status].sort((a, b) => a - b);
        expect(dupStatuses).toEqual([201, 409]);

        // Checkpoint CLOSE (FOR UPDATE on attendance_checkpoints) blocks concurrent confirm scan (FOR SHARE) -> 409 CHECKPOINT_NOT_OPEN
        const memberD = await createTestUser("MEMBER");
        const lockerCp = createDb(directUrl!, { max: 1 });
        try {
            let confirmPromise: Promise<Response> | null = null;
            await lockerCp.db.transaction(async (tx) => {
                const [{ pid: holderPid }] = await tx.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`,
                );
                await tx.execute(
                    sql`SELECT id FROM attendance_checkpoints WHERE id = ${evCp.id}::uuid FOR UPDATE`,
                );

                let settled = false;
                confirmPromise = confirmPost(
                    makeRequest("/api/attendance/confirm", "POST", {
                        checkpointId: evCp.id,
                        studentIdNumber: memberD.studentIdNumber,
                    }),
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

                await tx
                    .update(attendanceCheckpoints)
                    .set({ status: "CLOSED", updatedAt: new Date() })
                    .where(eq(attendanceCheckpoints.id, evCp.id));
            });

            const blockedScan = await confirmPromise!;
            expect(blockedScan.status).toBe(409);
            expect(await blockedScan.json()).toMatchObject({
                error: { code: "CHECKPOINT_NOT_OPEN" },
            });
            expect(
                await conn.db
                    .select()
                    .from(attendanceRecords)
                    .where(
                        and(
                            eq(attendanceRecords.checkpointId, evCp.id),
                            eq(attendanceRecords.userId, memberD.id),
                        ),
                    ),
            ).toHaveLength(0);
        } finally {
            await lockerCp.client.end({ timeout: 5 });
        }

        // Meeting COMPLETED and CANCELLED locks block concurrent confirm scans (409 RESOURCE_LOCKED)
        for (const terminalStatus of ["COMPLETED", "CANCELLED"] as const) {
            const [meeting] = await conn.db
                .insert(meetings)
                .values({
                    academicTermId: activeTermId,
                    title: `Scan Lock Meeting ${terminalStatus} ${randomUUID().slice(0, 6)}`,
                    scheduledStartAt: new Date(),
                    status: "ONGOING",
                    createdBy: exec.id,
                })
                .returning();

            const [meetingCp] = await conn.db
                .insert(attendanceCheckpoints)
                .values({
                    meetingId: meeting.id,
                    label: "Officer Scan",
                    audienceScope: "OFFICERS_ONLY",
                    sortOrder: 1,
                    status: "OPEN",
                    createdBy: exec.id,
                })
                .returning();

            await signInAs(exec);
            const lockerMtg = createDb(directUrl!, { max: 1 });
            try {
                let scanPromise: Promise<Response> | null = null;
                await lockerMtg.db.transaction(async (tx) => {
                    const [{ pid: holderPid }] = await tx.execute<{ pid: number }>(
                        sql`SELECT pg_backend_pid() AS pid`,
                    );
                    await tx.execute(
                        sql`SELECT id FROM meetings WHERE id = ${meeting.id}::uuid FOR UPDATE`,
                    );

                    let settled = false;
                    scanPromise = confirmPost(
                        makeRequest("/api/attendance/confirm", "POST", {
                            checkpointId: meetingCp.id,
                            studentIdNumber: officer.studentIdNumber,
                        }),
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

                    await tx
                        .update(meetings)
                        .set({
                            status: terminalStatus,
                            completedAt: terminalStatus === "COMPLETED" ? new Date() : null,
                        })
                        .where(eq(meetings.id, meeting.id));
                });

                const scanRes = await scanPromise!;
                expect(scanRes.status).toBe(409);
                expect(await scanRes.json()).toMatchObject({
                    error: { code: "RESOURCE_LOCKED" },
                });
                expect(
                    await conn.db
                        .select()
                        .from(attendanceRecords)
                        .where(eq(attendanceRecords.checkpointId, meetingCp.id)),
                ).toHaveLength(0);
            } finally {
                await lockerMtg.client.end({ timeout: 5 });
            }

            // SUPER_ADMIN break-glass is also locked out of scanning COMPLETED/CANCELLED meetings
            await signInAs(superAdmin);
            const saBlockedScan = await confirmPost(
                makeRequest("/api/attendance/confirm", "POST", {
                    checkpointId: meetingCp.id,
                    studentIdNumber: officer.studentIdNumber,
                    breakGlass: true,
                    reason: "Attempting scan after meeting reached terminal status.",
                }),
            );
            expect(saBlockedScan.status).toBe(409);
            expect(await saBlockedScan.json()).toMatchObject({
                error: { code: "RESOURCE_LOCKED" },
            });
        }
    });

    it("serializes concurrent PATCH /api/attendance/override audit history and preserves COMPLETED override vs CANCELLED lock", async () => {
        const exec = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER");

        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Override Serialization Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "ONGOING",
                createdBy: exec.id,
            })
            .returning();

        const [cp] = await conn.db
            .insert(attendanceCheckpoints)
            .values({
                meetingId: meeting.id,
                label: "Roll Call",
                audienceScope: "OFFICERS_ONLY",
                sortOrder: 1,
                status: "CLOSED",
                createdBy: exec.id,
            })
            .returning();

        await signInAs(exec);
        const createManualRes = await overridePost(
            makeRequest("/api/attendance/override", "POST", {
                checkpointId: cp.id,
                studentIdNumber: officer.studentIdNumber,
                status: "PRESENT",
                editReason: "Initial executive roll call entry.",
            }),
        );
        expect(createManualRes.status).toBe(201);
        const recordId = (await createManualRes.json()).data.record.id as string;

        // Missing-context checks for override POST & PATCH
        await signInAs(member);
        expect(
            (
                await overridePost(
                    makeRequest("/api/attendance/override", "POST", {
                        checkpointId: randomUUID(),
                        studentIdNumber: officer.studentIdNumber,
                        status: "PRESENT",
                        editReason: "Member forbidden check.",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await overridePatch(
                    makeRequest("/api/attendance/override", "PATCH", {
                        recordId: randomUUID(),
                        status: "LATE",
                        editReason: "Member forbidden check.",
                    }),
                )
            ).status,
        ).toBe(403);

        await signInAs(exec);
        expect(
            (
                await overridePost(
                    makeRequest("/api/attendance/override", "POST", {
                        checkpointId: cp.id,
                        studentIdNumber: "NO-SUCH-999",
                        status: "PRESENT",
                        editReason: "Missing student check.",
                    }),
                )
            ).status,
        ).toBe(404);
        expect(
            (
                await overridePatch(
                    makeRequest("/api/attendance/override", "PATCH", {
                        recordId: randomUUID(),
                        status: "LATE",
                        editReason: "Missing record check.",
                    }),
                )
            ).status,
        ).toBe(404);

        // Concurrent PATCH overrides on the same record serialize cleanly with accurate beforeState/afterState chain
        const [patchRes1, patchRes2] = await Promise.all([
            overridePatch(
                makeRequest("/api/attendance/override", "PATCH", {
                    recordId,
                    status: "LATE",
                    editReason: "Updated to LATE after timestamp verification.",
                }),
            ),
            overridePatch(
                makeRequest("/api/attendance/override", "PATCH", {
                    recordId,
                    status: "EXCUSED",
                    editReason: "Updated to EXCUSED after excuse slip review.",
                }),
            ),
        ]);
        expect(patchRes1.status).toBe(200);
        expect(patchRes2.status).toBe(200);

        const overrideAudits = await conn.db
            .select({
                beforeState: auditLogs.beforeState,
                afterState: auditLogs.afterState,
            })
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityId, recordId),
                    eq(auditLogs.action, "ATTENDANCE_OVERRIDDEN"),
                ),
            )
            .orderBy(asc(auditLogs.createdAt), asc(auditLogs.id));
        expect(overrideAudits).toHaveLength(2);

        const firstBefore = (overrideAudits[0].beforeState as { status: string }).status;
        const firstAfter = (overrideAudits[0].afterState as { status: string }).status;
        const secondBefore = (overrideAudits[1].beforeState as { status: string }).status;
        const secondAfter = (overrideAudits[1].afterState as { status: string }).status;

        expect(firstBefore).toBe("PRESENT");
        expect(secondBefore).toBe(firstAfter);
        expect(new Set([firstAfter, secondAfter])).toEqual(new Set(["LATE", "EXCUSED"]));

        const [finalRecord] = await conn.db
            .select({ status: attendanceRecords.status })
            .from(attendanceRecords)
            .where(eq(attendanceRecords.id, recordId));
        expect(finalRecord.status).toBe(secondAfter);

        // Complete meeting -> historical override still works with >=10 char reason
        const completeRes = await meetingByIdPatch(
            makeRequest(`/api/meetings/${meeting.id}`, "PATCH", { status: "COMPLETED" }),
            { params: Promise.resolve({ id: meeting.id }) },
        );
        expect(completeRes.status).toBe(200);

        const histPatchRes = await overridePatch(
            makeRequest("/api/attendance/override", "PATCH", {
                recordId,
                status: "PRESENT",
                editReason: "Post-meeting historical correction approved.",
            }),
        );
        expect(histPatchRes.status).toBe(200);

        // Cancelled meeting permanently locks override even for SUPER_ADMIN break-glass
        const [cancelledMeeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Cancelled Lock Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "CANCELLED",
                createdBy: exec.id,
            })
            .returning();
        const [cancelledCp] = await conn.db
            .insert(attendanceCheckpoints)
            .values({
                meetingId: cancelledMeeting.id,
                label: "Cancelled Roll Call",
                audienceScope: "OFFICERS_ONLY",
                sortOrder: 1,
                status: "CLOSED",
                createdBy: exec.id,
            })
            .returning();
        const [cancelledRec] = await conn.db
            .insert(attendanceRecords)
            .values({
                checkpointId: cancelledCp.id,
                userId: officer.id,
                status: "ABSENT",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: exec.id,
                editReason: "Pre-existing record before cancellation.",
            })
            .returning();

        await signInAs(superAdmin);
        const cancelledOverrideRes = await overridePatch(
            makeRequest("/api/attendance/override", "PATCH", {
                recordId: cancelledRec.id,
                status: "EXCUSED",
                editReason: "Attempting override on cancelled meeting.",
                breakGlass: true,
            }),
        );
        expect(cancelledOverrideRes.status).toBe(409);
        expect(await cancelledOverrideRes.json()).toMatchObject({
            error: { code: "RESOURCE_LOCKED" },
        });
    });
});
