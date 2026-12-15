import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbConnection } from "@/db";
import { seedDatabase } from "@/db/seed";
import {
    academicTerms,
    attendanceCheckpoints,
    auditLogs,
    eventCommitteeMembers,
    eventCommittees,
    events,
    masterlistImports,
    meetings,
    officerAppointments,
    taskAssignees,
    tasks,
    users,
} from "@/db/schema";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { queryTasksList } from "@/app/api/tasks/_lib/queries";
import {
    loadExecutiveDashboardData,
    loadOfficerDashboardData,
    loadSuperAdminDashboardData,
} from "./_lib/queries";

const directUrl = process.env.DIRECT_DATABASE_URL;

describe.skipIf(!directUrl)("Workspace Dashboard role-scoped loaders", () => {
    let conn: DbConnection;
    let activeTermId: string;
    const createdUserIds: string[] = [];
    const createdTermIds: string[] = [];
    const createdEventIds: string[] = [];
    const createdMeetingIds: string[] = [];
    const createdCommitteeIds: string[] = [];
    const createdTaskIds: string[] = [];
    const createdCheckpointIds: string[] = [];
    const createdAuditIds: string[] = [];
    const createdImportIds: string[] = [];

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [activeTerm] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);
        if (!activeTerm) {
            throw new Error("Expected an ACTIVE academic term for dashboard DB tests.");
        }
        activeTermId = activeTerm.id;
    });

    afterAll(async () => {
        if (!conn) return;
        try {
            await conn.db.transaction(async (tx) => {
                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "audit_logs" DISABLE TRIGGER "audit_logs_immutable_trg";
                        ALTER TABLE "events" DISABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "meetings" DISABLE TRIGGER "meetings_no_hard_delete_trg";
                        ALTER TABLE "officer_appointments" DISABLE TRIGGER "officer_appointments_no_hard_delete_trg";
                        ALTER TABLE "academic_terms" DISABLE TRIGGER "academic_terms_no_hard_delete_trg";
                        ALTER TABLE "users" DISABLE TRIGGER "users_no_hard_delete_trg";
                    `),
                );

                if (createdAuditIds.length > 0) {
                    await tx.delete(auditLogs).where(inArray(auditLogs.id, createdAuditIds));
                }
                if (createdImportIds.length > 0) {
                    await tx
                        .delete(masterlistImports)
                        .where(inArray(masterlistImports.id, createdImportIds));
                }
                if (createdTaskIds.length > 0) {
                    await tx
                        .delete(taskAssignees)
                        .where(inArray(taskAssignees.taskId, createdTaskIds));
                    await tx.delete(tasks).where(inArray(tasks.id, createdTaskIds));
                }
                if (createdCheckpointIds.length > 0) {
                    await tx
                        .delete(attendanceCheckpoints)
                        .where(inArray(attendanceCheckpoints.id, createdCheckpointIds));
                }
                if (createdCommitteeIds.length > 0) {
                    await tx
                        .delete(eventCommitteeMembers)
                        .where(inArray(eventCommitteeMembers.committeeId, createdCommitteeIds));
                    await tx
                        .delete(eventCommittees)
                        .where(inArray(eventCommittees.id, createdCommitteeIds));
                }
                if (createdEventIds.length > 0) {
                    await tx.delete(events).where(inArray(events.id, createdEventIds));
                }
                if (createdMeetingIds.length > 0) {
                    await tx.delete(meetings).where(inArray(meetings.id, createdMeetingIds));
                }
                if (createdUserIds.length > 0) {
                    await tx
                        .delete(officerAppointments)
                        .where(inArray(officerAppointments.userId, createdUserIds));
                }
                if (createdTermIds.length > 0) {
                    await tx
                        .delete(academicTerms)
                        .where(inArray(academicTerms.id, createdTermIds));
                }
                if (createdUserIds.length > 0) {
                    await tx.delete(users).where(inArray(users.id, createdUserIds));
                }

                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "audit_logs" ENABLE TRIGGER "audit_logs_immutable_trg";
                        ALTER TABLE "events" ENABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "meetings" ENABLE TRIGGER "meetings_no_hard_delete_trg";
                        ALTER TABLE "officer_appointments" ENABLE TRIGGER "officer_appointments_no_hard_delete_trg";
                        ALTER TABLE "academic_terms" ENABLE TRIGGER "academic_terms_no_hard_delete_trg";
                        ALTER TABLE "users" ENABLE TRIGGER "users_no_hard_delete_trg";
                    `),
                );
            });
        } finally {
            await conn.client.end({ timeout: 5 });
        }
    });

    it("scopes Officer & Committee Head dashboard accurately without leaking private drafts or duplicating committees", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("Dash", suffix));

        const [officer, otherOfficer, exec] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: `DO1-${suffix}`,
                    firstName: "Officer",
                    lastName: suffix,
                    fullName: `Officer One ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `DO2-${suffix}`,
                    firstName: "Other",
                    lastName: suffix,
                    fullName: `Officer Two ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `DEX-${suffix}`,
                    firstName: "Exec",
                    lastName: suffix,
                    fullName: `Executive ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(officer.id, otherOfficer.id, exec.id);

        const now = new Date("2026-11-10T04:00:00.000Z");

        const [pubEvent, completedEvent, ownDraft, otherDraft, pendingProposal] = await conn.db
            .insert(events)
            .values([
                {
                    academicTermId: activeTermId,
                    title: `Dash Active Event ${suffix}`,
                    slug: `dash-active-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Active</p>",
                    publicSummary: "Active event summary.",
                    venue: "HNU Barder Hall",
                    startAt: new Date("2026-11-20T01:00:00.000Z"),
                    endAt: new Date("2026-11-20T09:00:00.000Z"),
                    status: "PUBLISHED",
                    createdBy: exec.id,
                    approvedBy: exec.id,
                    approvedAt: now,
                    publishedBy: exec.id,
                    publishedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Dash Completed Event ${suffix}`,
                    slug: `dash-completed-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Completed</p>",
                    publicSummary: "Completed event summary.",
                    venue: "HNU Auditorium",
                    startAt: new Date("2026-10-01T01:00:00.000Z"),
                    endAt: new Date("2026-10-01T09:00:00.000Z"),
                    status: "COMPLETED",
                    createdBy: exec.id,
                    approvedBy: exec.id,
                    approvedAt: now,
                    publishedBy: exec.id,
                    publishedAt: now,
                    completedBy: exec.id,
                    completedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Own Draft ${suffix}`,
                    slug: `own-draft-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Own draft</p>",
                    startAt: new Date("2026-12-01T01:00:00.000Z"),
                    endAt: new Date("2026-12-01T05:00:00.000Z"),
                    status: "DRAFT",
                    createdBy: officer.id,
                },
                {
                    academicTermId: activeTermId,
                    title: `Secret Other Draft ${suffix}`,
                    slug: `secret-draft-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Private</p>",
                    startAt: new Date("2026-12-02T01:00:00.000Z"),
                    endAt: new Date("2026-12-02T05:00:00.000Z"),
                    status: "DRAFT",
                    createdBy: otherOfficer.id,
                },
                {
                    academicTermId: activeTermId,
                    title: `Open Pending Proposal ${suffix}`,
                    slug: `open-pending-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Pending</p>",
                    startAt: new Date("2026-12-03T01:00:00.000Z"),
                    endAt: new Date("2026-12-03T05:00:00.000Z"),
                    status: "PENDING_REVIEW",
                    createdBy: otherOfficer.id,
                },
            ])
            .returning();
        createdEventIds.push(
            pubEvent.id,
            completedEvent.id,
            ownDraft.id,
            otherDraft.id,
            pendingProposal.id,
        );

        // Open checkpoints: one ALL (counted for OFFICER), one OFFICERS_ONLY (excluded for OFFICER)
        const [allCp, officerOnlyCp] = await conn.db
            .insert(attendanceCheckpoints)
            .values([
                {
                    eventId: pubEvent.id,
                    label: `All Open ${suffix}`,
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "OPEN",
                    createdBy: exec.id,
                },
                {
                    eventId: pubEvent.id,
                    label: `Officers Only Open ${suffix}`,
                    audienceScope: "OFFICERS_ONLY",
                    sortOrder: 2,
                    status: "OPEN",
                    createdBy: exec.id,
                },
            ])
            .returning();
        createdCheckpointIds.push(allCp.id, officerOnlyCp.id);

        // Committees: officer heads Logistics, is member of Documentation (zero tasks)
        const [headedComm, memberComm] = await conn.db
            .insert(eventCommittees)
            .values([
                {
                    eventId: pubEvent.id,
                    name: `Logistics ${suffix}`,
                    headUserId: officer.id,
                    createdBy: exec.id,
                },
                {
                    eventId: pubEvent.id,
                    name: `Documentation ${suffix}`,
                    headUserId: otherOfficer.id,
                    createdBy: exec.id,
                },
            ])
            .returning();
        createdCommitteeIds.push(headedComm.id, memberComm.id);

        await conn.db.insert(eventCommitteeMembers).values([
            { committeeId: memberComm.id, userId: officer.id, addedBy: exec.id },
        ]);

        // Tasks:
        // - 2 committee tasks on headedComm (1 DONE, 1 TO_DO assigned to officer)
        // - 1 general event task (committeeId: null) — MUST NOT affect headedComm denominator
        // - 1 task on completedEvent assigned to officer — MUST be excluded from actionable tasks
        // - 1 task on otherDraft assigned to officer — MUST be excluded (private draft confidentiality)
        const insertedTasks = await conn.db
            .insert(tasks)
            .values([
                {
                    academicTermId: activeTermId,
                    eventId: pubEvent.id,
                    committeeId: headedComm.id,
                    title: `Actionable Logistics Task ${suffix}`,
                    status: "TO_DO",
                    priority: "HIGH",
                    dueAt: new Date("2026-11-12T04:00:00.000Z"),
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: pubEvent.id,
                    committeeId: headedComm.id,
                    title: `Done Logistics Task ${suffix}`,
                    status: "DONE",
                    priority: "MEDIUM",
                    completedBy: exec.id,
                    completedAt: now,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: pubEvent.id,
                    committeeId: null,
                    title: `General Event Task ${suffix}`,
                    status: "IN_PROGRESS",
                    priority: "LOW",
                    dueAt: null,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: completedEvent.id,
                    committeeId: null,
                    title: `Completed Event Locked Task ${suffix}`,
                    status: "TO_DO",
                    priority: "URGENT",
                    dueAt: new Date("2026-10-01T00:00:00.000Z"),
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: otherDraft.id,
                    committeeId: null,
                    title: `Private Draft Task ${suffix}`,
                    status: "TO_DO",
                    priority: "HIGH",
                    dueAt: new Date("2026-11-11T00:00:00.000Z"),
                    createdBy: otherOfficer.id,
                },
            ])
            .returning();
        for (const t of insertedTasks) createdTaskIds.push(t.id);
        const [actionableTask, doneTask, generalTask, lockedTask, privateDraftTask] = insertedTasks;

        await conn.db.insert(taskAssignees).values([
            { taskId: actionableTask.id, userId: officer.id, assignedBy: exec.id },
            { taskId: doneTask.id, userId: officer.id, assignedBy: exec.id },
            { taskId: generalTask.id, userId: officer.id, assignedBy: exec.id },
            { taskId: lockedTask.id, userId: officer.id, assignedBy: exec.id },
            { taskId: privateDraftTask.id, userId: officer.id, assignedBy: otherOfficer.id },
        ]);

        const data = await loadOfficerDashboardData(
            conn.db,
            { id: officer.id, systemRole: "OFFICER" },
            now,
        );

        // Scanner checkpoint count includes ALL checkpoint but excludes OFFICERS_ONLY for OFFICER
        const execOpenCount = (
            await loadOfficerDashboardData(conn.db, { id: exec.id, systemRole: "EXECUTIVE" }, now)
        ).openScannerCheckpointsCount;
        expect(execOpenCount).toBeGreaterThanOrEqual(data.openScannerCheckpointsCount + 1);

        // Actionable assigned tasks: includes actionableTask & generalTask; excludes doneTask, lockedTask, privateDraftTask
        const taskIds = data.assignedTasks.map((t) => t.id);
        expect(taskIds).toContain(actionableTask.id);
        expect(taskIds).toContain(generalTask.id);
        expect(taskIds).not.toContain(doneTask.id);
        expect(taskIds).not.toContain(lockedTask.id);
        expect(taskIds).not.toContain(privateDraftTask.id);

        // Committees: both headed and member appear once each, with exact committee-only denominators
        const headed = data.committees.find((c) => c.id === headedComm.id);
        const member = data.committees.find((c) => c.id === memberComm.id);
        expect(headed).toMatchObject({ role: "HEAD", taskDone: 1, taskTotal: 2 });
        expect(member).toMatchObject({ role: "MEMBER", taskDone: 0, taskTotal: 0 });
        expect(data.committees.filter((c) => c.id === headedComm.id)).toHaveLength(1);

        // Open proposals: includes ownDraft & pendingProposal; strictly excludes otherDraft
        const proposalIds = data.openProposals.map((p) => p.id);
        expect(proposalIds).toContain(ownDraft.id);
        expect(proposalIds).toContain(pendingProposal.id);
        expect(proposalIds).not.toContain(otherDraft.id);
    });

    it("aggregates Executive & Super Admin metrics accurately, filters audit highlights before limiting, and handles no-active-term cleanly", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("Gov", suffix));

        const [exec, disabledHead, flaggedMember, healthyHead] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: `GE-${suffix}`,
                    firstName: "Exec",
                    lastName: suffix,
                    fullName: `Gov Exec ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `GDH-${suffix}`,
                    firstName: "Disabled",
                    lastName: suffix,
                    fullName: `Disabled Head ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "DISABLED",
                    disabledAt: new Date(),
                },
                {
                    studentIdNumber: `GFM-${suffix}`,
                    firstName: "Flagged",
                    lastName: suffix,
                    fullName: `Flagged Member ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "MEMBER",
                    accountStatus: "NEEDS_REVIEW",
                },
                {
                    studentIdNumber: `GHH-${suffix}`,
                    firstName: "Healthy",
                    lastName: suffix,
                    fullName: `Healthy Head ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(exec.id, disabledHead.id, flaggedMember.id, healthyHead.id);

        await conn.db.insert(officerAppointments).values({
            userId: healthyHead.id,
            academicTermId: activeTermId,
            positionTitle: "Committee Director",
            grantedSystemRole: "OFFICER",
            isCurrent: true,
            appointedBy: exec.id,
        });

        const now = new Date("2026-11-15T04:00:00.000Z");
        const baselineOverdueCount = (await loadExecutiveDashboardData(conn.db, now)).oversight
            .overdueDeliverablesCount;

        const [activeEv] = await conn.db
            .insert(events)
            .values({
                academicTermId: activeTermId,
                title: `Gov Active Event ${suffix}`,
                slug: `gov-active-${suffix.toLowerCase()}`,
                descriptionHtml: "<p>Active</p>",
                publicSummary: "Governance active event summary.",
                venue: "HNU Main Hall",
                startAt: new Date("2026-11-25T01:00:00.000Z"),
                endAt: new Date("2026-11-25T09:00:00.000Z"),
                status: "PUBLISHED",
                createdBy: exec.id,
                approvedBy: exec.id,
                approvedAt: now,
                publishedBy: exec.id,
                publishedAt: now,
            })
            .returning();
        createdEventIds.push(activeEv.id);

        // Two committees on activeEv:
        // Comm A (healthy head): 1/1 DONE (100%)
        // Comm B (disabled head -> reassignment warning): 0/3 DONE (0%)
        // Combined event committee completion MUST be 1/4 = 25% (NOT average of 100% and 0% = 50%!)
        const [commA, commB] = await conn.db
            .insert(eventCommittees)
            .values([
                {
                    eventId: activeEv.id,
                    name: `Comm A ${suffix}`,
                    headUserId: healthyHead.id,
                    createdBy: exec.id,
                },
                {
                    eventId: activeEv.id,
                    name: `Comm B ${suffix}`,
                    headUserId: disabledHead.id,
                    createdBy: exec.id,
                },
            ])
            .returning();
        createdCommitteeIds.push(commA.id, commB.id);

        // Tasks: 1 done in Comm A, 3 open in Comm B (1 overdue with 2 assignees to verify no duplicate counting), 1 general event task (excluded from committee math)
        const insertedTasks = await conn.db
            .insert(tasks)
            .values([
                {
                    academicTermId: activeTermId,
                    eventId: activeEv.id,
                    committeeId: commA.id,
                    title: `Comm A Done ${suffix}`,
                    status: "DONE",
                    priority: "MEDIUM",
                    completedBy: exec.id,
                    completedAt: now,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: activeEv.id,
                    committeeId: commB.id,
                    title: `Comm B Overdue Multi-Assignee ${suffix}`,
                    status: "IN_PROGRESS",
                    priority: "URGENT",
                    dueAt: new Date("2026-11-10T00:00:00.000Z"),
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: activeEv.id,
                    committeeId: commB.id,
                    title: `Comm B Null Deadline ${suffix}`,
                    status: "TO_DO",
                    priority: "LOW",
                    dueAt: null,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: activeEv.id,
                    committeeId: commB.id,
                    title: `Comm B Future ${suffix}`,
                    status: "TO_DO",
                    priority: "MEDIUM",
                    dueAt: new Date("2026-11-28T00:00:00.000Z"),
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: activeEv.id,
                    committeeId: null,
                    title: `General Event Done ${suffix}`,
                    status: "DONE",
                    priority: "LOW",
                    completedBy: exec.id,
                    completedAt: now,
                    createdBy: exec.id,
                },
            ])
            .returning();
        for (const t of insertedTasks) createdTaskIds.push(t.id);

        await conn.db.insert(taskAssignees).values([
            { taskId: insertedTasks[1].id, userId: healthyHead.id, assignedBy: exec.id },
            { taskId: insertedTasks[1].id, userId: exec.id, assignedBy: exec.id },
        ]);

        // Persisted checkpoints on activeEv
        const cps = await conn.db
            .insert(attendanceCheckpoints)
            .values([
                {
                    eventId: activeEv.id,
                    label: `Open CP ${suffix}`,
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "OPEN",
                    createdBy: exec.id,
                },
                {
                    eventId: activeEv.id,
                    label: `Scheduled CP ${suffix}`,
                    audienceScope: "ALL",
                    sortOrder: 2,
                    status: "SCHEDULED",
                    createdBy: exec.id,
                },
            ])
            .returning();
        for (const cp of cps) createdCheckpointIds.push(cp.id);

        // Latest masterlist import
        const [imp] = await conn.db
            .insert(masterlistImports)
            .values({
                academicTermId: activeTermId,
                uploadedBy: exec.id,
                sourceFilename: `masterlist-${suffix}.csv`,
                totalRows: 120,
                createdCount: 100,
                skippedExistingCount: 15,
                flaggedReviewCount: 5,
                createdAt: new Date("2099-01-01T00:00:00.000Z"),
            })
            .returning();
        createdImportIds.push(imp.id);

        // Audit logs: insert 6 routine TASK_UPDATED entries NEWER than 6 high-impact/break-glass entries
        // Filtering BEFORE limit(5) must return exactly 5 high-impact/break-glass entries and zero routine non-break-glass entries!
        const baseTs = new Date("2099-02-01T00:00:00.000Z").getTime();
        const auditRows = await conn.db
            .insert(auditLogs)
            .values([
                {
                    actorId: exec.id,
                    action: "MEETING_COMPLETED",
                    entityType: "meetings",
                    entityId: activeEv.id,
                    afterState: { status: "COMPLETED" },
                    createdAt: new Date(baseTs + 100),
                },
                {
                    actorId: exec.id,
                    action: "DOCUMENT_APPROVED",
                    entityType: "documents",
                    entityId: activeEv.id,
                    afterState: { status: "APPROVED" },
                    createdAt: new Date(baseTs + 200),
                },
                {
                    actorId: exec.id,
                    action: "ANNOUNCEMENT_PUBLISHED",
                    entityType: "announcements",
                    entityId: activeEv.id,
                    afterState: { status: "PUBLISHED" },
                    createdAt: new Date(baseTs + 300),
                },
                {
                    actorId: exec.id,
                    action: "USER_STATUS_CHANGED",
                    entityType: "users",
                    entityId: flaggedMember.id,
                    afterState: { account_status: "NEEDS_REVIEW" },
                    createdAt: new Date(baseTs + 1_000),
                },
                {
                    actorId: exec.id,
                    action: "EVENT_APPROVED",
                    entityType: "events",
                    entityId: activeEv.id,
                    afterState: { status: "APPROVED" },
                    createdAt: new Date(baseTs + 2_000),
                },
                {
                    actorId: exec.id,
                    action: "TASK_UPDATED",
                    entityType: "tasks",
                    entityId: insertedTasks[1].id,
                    afterState: { break_glass: true, status: "IN_PROGRESS" },
                    reason: "Emergency break-glass test override",
                    createdAt: new Date(baseTs + 3_000),
                },
                ...Array.from({ length: 6 }, (_, i) => ({
                    actorId: exec.id,
                    action: "TASK_UPDATED",
                    entityType: "tasks",
                    entityId: insertedTasks[1].id,
                    afterState: { status: "IN_PROGRESS" },
                    createdAt: new Date(baseTs + 10_000 + i * 1_000),
                })),
            ])
            .returning({ id: auditLogs.id });
        for (const a of auditRows) createdAuditIds.push(a.id);

        const execData = await loadExecutiveDashboardData(conn.db, now);
        const saData = await loadSuperAdminDashboardData(conn.db, now);

        // Overdue deliverables incremented by exactly 1 (2 assignees on same task = 1 deliverable, null deadline excluded)
        expect(execData.oversight.overdueDeliverablesCount).toBe(baselineOverdueCount + 1);

        // Event progress: 1/4 committee tasks (excludes general event task, never averages percentages)
        const evOverview = execData.oversight.activeEvents.find((e) => e.id === activeEv.id);
        expect(evOverview).toMatchObject({
            committeeTaskDone: 1,
            committeeTaskTotal: 4,
            checkpoints: { open: 1, scheduled: 1, closed: 0 },
        });

        // Reassignment warning flags disabledHead on commB, NOT healthyHead on commA
        expect(
            execData.oversight.reassignmentWarnings.some(
                (w) => w.committeeId === commB.id && w.reason === "DISABLED",
            ),
        ).toBe(true);
        expect(
            execData.oversight.reassignmentWarnings.some((w) => w.committeeId === commA.id),
        ).toBe(false);

        // Executive audit highlights: filtered before limit(5) — includes latest 5 high-impact/break-glass entries and zero routine TASK_UPDATED
        expect(execData.auditHighlights).toHaveLength(5);
        expect(execData.auditHighlights.some((a) => a.id === auditRows[3].id)).toBe(true);
        expect(execData.auditHighlights.some((a) => a.id === auditRows[4].id)).toBe(true);
        expect(
            execData.auditHighlights.some((a) => a.id === auditRows[5].id && a.isBreakGlass),
        ).toBe(true);
        expect(
            execData.auditHighlights.some(
                (a) => a.action === "TASK_UPDATED" && !a.isBreakGlass,
            ),
        ).toBe(false);

        // Super Admin audit highlights: includes USER_STATUS_CHANGED & break_glass TASK_UPDATED, excludes non-break-glass EVENT_APPROVED
        expect(saData.auditHighlights.some((a) => a.id === auditRows[3].id)).toBe(true);
        expect(
            saData.auditHighlights.some((a) => a.id === auditRows[5].id && a.isBreakGlass),
        ).toBe(true);
        expect(saData.auditHighlights.some((a) => a.id === auditRows[4].id)).toBe(false);

        // Super Admin masterlist & read-only oversight parity
        expect(saData.latestMasterlistImport?.id).toBe(imp.id);
        expect(saData.latestMasterlistImport?.flaggedReviewCount).toBe(5);
        expect(saData.needsReviewAccountsCount).toBeGreaterThanOrEqual(1);
        expect(saData.activeAccountsCount).toBeGreaterThanOrEqual(2);
        expect(saData.oversight.overdueDeliverablesCount).toBe(
            execData.oversight.overdueDeliverablesCount,
        );

        // Verify no-active-term empty state inside a rolled-back transaction (no side effects)
        await expect(
            conn.db.transaction(async (tx) => {
                await tx
                    .update(academicTerms)
                    .set({ status: "CLOSED", closedAt: now })
                    .where(eq(academicTerms.status, "ACTIVE"));

                const [noTermOfficer, noTermExec, noTermSa] = await Promise.all([
                    loadOfficerDashboardData(tx, { id: healthyHead.id, systemRole: "OFFICER" }, now),
                    loadExecutiveDashboardData(tx, now),
                    loadSuperAdminDashboardData(tx, now),
                ]);

                expect(noTermOfficer.activeTerm).toBeNull();
                expect(noTermOfficer.assignedTasks).toEqual([]);
                expect(noTermOfficer.committees).toEqual([]);
                expect(noTermExec.activeTerm).toBeNull();
                expect(noTermExec.oversight.activeEvents).toEqual([]);
                expect(noTermExec.oversight.overdueDeliverablesCount).toBe(0);
                expect(noTermSa.activeTerm).toBeNull();
                expect(noTermSa.activeAccountsCount).toBeGreaterThanOrEqual(2);
                expect(noTermSa.oversight.activeEvents).toEqual([]);

                throw new Error("__ROLLBACK_NO_ACTIVE_TERM_TEST__");
            }),
        ).rejects.toThrow("__ROLLBACK_NO_ACTIVE_TERM_TEST__");
    });

    it("maintains overdue drill-down parity with actionableOnly, preserves historical visibility, and prioritizes ONGOING meetings with OPEN checkpoints", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("Parity", suffix));

        await expect(
            conn.db.transaction(async (tx) => {
                const now = new Date();
                const pastDue = new Date(now.getTime() - 5 * 86_400_000);
                const futureDue = new Date(now.getTime() + 14 * 86_400_000);

                // Isolate this test on a dedicated synthetic ACTIVE term inside a rolled-back transaction
                await tx
                    .update(academicTerms)
                    .set({ status: "CLOSED", closedAt: now })
                    .where(eq(academicTerms.status, "ACTIVE"));

                const [exec, officerA, officerB] = await tx
                    .insert(users)
                    .values([
                        {
                            studentIdNumber: `PE-${suffix}`,
                            firstName: "ParityExec",
                            lastName: suffix,
                            fullName: `Parity Exec ${suffix}`,
                            passwordHash,
                            mustChangePassword: false,
                            systemRole: "EXECUTIVE",
                            accountStatus: "ACTIVE",
                        },
                        {
                            studentIdNumber: `POA-${suffix}`,
                            firstName: "ParityOffA",
                            lastName: suffix,
                            fullName: `Parity Officer A ${suffix}`,
                            passwordHash,
                            mustChangePassword: false,
                            systemRole: "OFFICER",
                            accountStatus: "ACTIVE",
                        },
                        {
                            studentIdNumber: `POB-${suffix}`,
                            firstName: "ParityOffB",
                            lastName: suffix,
                            fullName: `Parity Officer B ${suffix}`,
                            passwordHash,
                            mustChangePassword: false,
                            systemRole: "OFFICER",
                            accountStatus: "ACTIVE",
                        },
                    ])
                    .returning();

                const [isolatedActiveTerm, closedTerm] = await tx
                    .insert(academicTerms)
                    .values([
                        {
                            code: `PARITY-ACTIVE-${suffix}`,
                            name: `Parity Active Term ${suffix}`,
                            startDate: "2026-08-01",
                            endDate: "2026-12-31",
                            status: "ACTIVE",
                            createdBy: exec.id,
                            activatedAt: pastDue,
                        },
                        {
                            code: `PARITY-CLOSED-${suffix}`,
                            name: `Parity Closed Term ${suffix}`,
                            startDate: "2025-01-01",
                            endDate: "2025-05-01",
                            status: "CLOSED",
                            createdBy: exec.id,
                            closedAt: new Date("2025-05-01T00:00:00.000Z"),
                        },
                    ])
                    .returning();

                const execActor = { id: exec.id, systemRole: "EXECUTIVE" as const };

                const [approvedEv, publishedEv, completedEv] = await tx
                    .insert(events)
                    .values([
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Parity Approved Event ${suffix}`,
                            slug: `parity-approved-${suffix.toLowerCase()}`,
                            descriptionHtml: "<p>Approved</p>",
                            publicSummary: "Approved event summary.",
                            venue: "HNU Room 101",
                            startAt: futureDue,
                            endAt: new Date(futureDue.getTime() + 3_600_000),
                            status: "APPROVED",
                            createdBy: exec.id,
                            approvedBy: exec.id,
                            approvedAt: pastDue,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Parity Published Event ${suffix}`,
                            slug: `parity-published-${suffix.toLowerCase()}`,
                            descriptionHtml: "<p>Published</p>",
                            publicSummary: "Published event summary.",
                            venue: "HNU Room 102",
                            startAt: futureDue,
                            endAt: new Date(futureDue.getTime() + 3_600_000),
                            status: "PUBLISHED",
                            createdBy: exec.id,
                            approvedBy: exec.id,
                            approvedAt: pastDue,
                            publishedBy: exec.id,
                            publishedAt: pastDue,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Parity Completed Event ${suffix}`,
                            slug: `parity-completed-${suffix.toLowerCase()}`,
                            descriptionHtml: "<p>Completed</p>",
                            publicSummary: "Completed event summary.",
                            venue: "HNU Room 103",
                            startAt: pastDue,
                            endAt: new Date(pastDue.getTime() + 3_600_000),
                            status: "COMPLETED",
                            createdBy: exec.id,
                            approvedBy: exec.id,
                            approvedAt: pastDue,
                            publishedBy: exec.id,
                            publishedAt: pastDue,
                            completedBy: exec.id,
                            completedAt: pastDue,
                        },
                    ])
                    .returning();

                const [
                    generalOverdueTask,
                    approvedMultiAssigneeOverdueTask,
                    publishedOverdueTask,
                    completedEventOverdueTask,
                    donePastDueTask,
                    nullDeadlineTask,
                    futureDeadlineTask,
                    closedTermOverdueTask,
                ] = await tx
                    .insert(tasks)
                    .values([
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: null,
                            title: `General Overdue ${suffix}`,
                            status: "TO_DO",
                            priority: "HIGH",
                            dueAt: pastDue,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: approvedEv.id,
                            title: `Approved Multi-Assignee Overdue ${suffix}`,
                            status: "IN_PROGRESS",
                            priority: "URGENT",
                            dueAt: pastDue,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: publishedEv.id,
                            title: `Published Overdue ${suffix}`,
                            status: "FOR_REVIEW",
                            priority: "MEDIUM",
                            dueAt: pastDue,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: completedEv.id,
                            title: `Completed Event Unfinished Overdue ${suffix}`,
                            status: "TO_DO",
                            priority: "HIGH",
                            dueAt: pastDue,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: publishedEv.id,
                            title: `Done Past Due ${suffix}`,
                            status: "DONE",
                            priority: "LOW",
                            dueAt: pastDue,
                            completedBy: exec.id,
                            completedAt: now,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: publishedEv.id,
                            title: `Null Deadline Open ${suffix}`,
                            status: "TO_DO",
                            priority: "LOW",
                            dueAt: null,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            eventId: publishedEv.id,
                            title: `Future Deadline Open ${suffix}`,
                            status: "TO_DO",
                            priority: "LOW",
                            dueAt: futureDue,
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: closedTerm.id,
                            eventId: null,
                            title: `Closed Term Overdue ${suffix}`,
                            status: "TO_DO",
                            priority: "HIGH",
                            dueAt: pastDue,
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                await tx.insert(taskAssignees).values([
                    {
                        taskId: approvedMultiAssigneeOverdueTask.id,
                        userId: officerA.id,
                        assignedBy: exec.id,
                    },
                    {
                        taskId: approvedMultiAssigneeOverdueTask.id,
                        userId: officerB.id,
                        assignedBy: exec.id,
                    },
                ]);

                // Meetings: older SCHEDULED (with an OPEN checkpoint) vs two newer ONGOING meetings
                const [olderScheduledMeeting, ongoingMeetingFirst, ongoingMeetingSecond] = await tx
                    .insert(meetings)
                    .values([
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Older Scheduled Meeting ${suffix}`,
                            status: "SCHEDULED",
                            scheduledStartAt: new Date("2026-10-01T01:00:00.000Z"),
                            scheduledEndAt: new Date("2026-10-01T02:00:00.000Z"),
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Ongoing Meeting First ${suffix}`,
                            status: "ONGOING",
                            scheduledStartAt: new Date("2026-10-02T01:00:00.000Z"),
                            scheduledEndAt: new Date("2026-10-02T02:00:00.000Z"),
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: isolatedActiveTerm.id,
                            title: `Ongoing Meeting Second ${suffix}`,
                            status: "ONGOING",
                            scheduledStartAt: new Date("2026-10-03T01:00:00.000Z"),
                            scheduledEndAt: new Date("2026-10-03T02:00:00.000Z"),
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                const [, , ongoingOpenCp] = await tx
                    .insert(attendanceCheckpoints)
                    .values([
                        {
                            meetingId: olderScheduledMeeting.id,
                            label: `Older Scheduled Open CP ${suffix}`,
                            audienceScope: "OFFICERS_ONLY",
                            sortOrder: 1,
                            status: "OPEN",
                            createdBy: exec.id,
                        },
                        {
                            meetingId: ongoingMeetingFirst.id,
                            label: `Ongoing Scheduled CP ${suffix}`,
                            audienceScope: "OFFICERS_ONLY",
                            sortOrder: 1,
                            status: "SCHEDULED",
                            createdBy: exec.id,
                        },
                        {
                            meetingId: ongoingMeetingFirst.id,
                            label: `Ongoing Open CP ${suffix}`,
                            audienceScope: "OFFICERS_ONLY",
                            sortOrder: 2,
                            status: "OPEN",
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                const execData = await loadExecutiveDashboardData(tx, now);
                const officerData = await loadOfficerDashboardData(
                    tx,
                    { id: officerA.id, systemRole: "OFFICER" },
                    now,
                );
                const actionableList = await queryTasksList(tx, execActor, {
                    scope: "all",
                    termId: isolatedActiveTerm.id,
                    generalOnly: false,
                    overdueOnly: true,
                    actionableOnly: true,
                    page: 1,
                    limit: 100,
                });
                const historicalOverdueList = await queryTasksList(tx, execActor, {
                    scope: "all",
                    termId: isolatedActiveTerm.id,
                    generalOnly: false,
                    overdueOnly: true,
                    actionableOnly: false,
                    page: 1,
                    limit: 100,
                });

                // Exactly 3 actionable overdue tasks: general + approved (counted once despite 2 assignees) + published
                expect(execData.oversight.overdueDeliverablesCount).toBe(3);
                expect(actionableList.total).toBe(3);

                const actionableIds = actionableList.items.map((t) => t.id);
                expect(actionableIds).toContain(generalOverdueTask.id);
                expect(actionableIds).toContain(approvedMultiAssigneeOverdueTask.id);
                expect(actionableIds).toContain(publishedOverdueTask.id);
                expect(actionableIds).not.toContain(completedEventOverdueTask.id);
                expect(actionableIds).not.toContain(donePastDueTask.id);
                expect(actionableIds).not.toContain(nullDeadlineTask.id);
                expect(actionableIds).not.toContain(futureDeadlineTask.id);
                expect(actionableIds).not.toContain(closedTermOverdueTask.id);

                // Ordinary overdueOnly without actionableOnly preserves completed-event historical tasks
                expect(historicalOverdueList.total).toBe(4);
                const historicalIds = historicalOverdueList.items.map((t) => t.id);
                expect(historicalIds).toContain(completedEventOverdueTask.id);
                expect(historicalIds).not.toContain(donePastDueTask.id);
                expect(historicalIds).not.toContain(nullDeadlineTask.id);
                expect(historicalIds).not.toContain(closedTermOverdueTask.id);

                // Meeting priority: ONGOING before SCHEDULED, deterministic within status, and OPEN checkpoint selected from upcomingMeetings[0]
                expect(execData.oversight.upcomingMeetings.map((m) => m.id)).toEqual([
                    ongoingMeetingFirst.id,
                    ongoingMeetingSecond.id,
                    olderScheduledMeeting.id,
                ]);
                expect(execData.oversight.nextMeetingOpenCheckpointId).toBe(ongoingOpenCp.id);

                expect(officerData.upcomingMeetings.map((m) => m.id)).toEqual([
                    ongoingMeetingFirst.id,
                    ongoingMeetingSecond.id,
                    olderScheduledMeeting.id,
                ]);

                throw new Error("__ROLLBACK_PARITY_AND_MEETINGS_TEST__");
            }),
        ).rejects.toThrow("__ROLLBACK_PARITY_AND_MEETINGS_TEST__");
    });
});
