import "server-only";
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { SystemRole } from "@/config/permissions";
import type { DbExecutor } from "@/db";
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
import { loadOpenScannerCheckpoints } from "@/lib/attendance/validation";
import type { EventStatus } from "@/app/api/events/_lib/validation";
import type { TaskPriority, TaskStatus } from "@/app/api/tasks/_lib/validation";

export const DUE_SOON_WINDOW_DAYS = 7;

export const SUPER_ADMIN_GOVERNANCE_AUDIT_ACTIONS = [
    "MASTERLIST_IMPORTED",
    "USER_STATUS_CHANGED",
    "USER_DISABLED",
    "USER_PASSWORD_ADMIN_RESET",
    "TERM_ACTIVATED",
    "TERM_CLOSED",
    "OFFICER_APPOINTED",
    "OFFICER_ENDED",
] as const;

export const EXECUTIVE_HIGH_IMPACT_AUDIT_ACTIONS = [
    ...SUPER_ADMIN_GOVERNANCE_AUDIT_ACTIONS,
    "EVENT_APPROVED",
    "EVENT_REJECTED",
    "EVENT_REVISION_REQUESTED",
    "EVENT_PUBLISHED",
    "EVENT_UNPUBLISHED",
    "EVENT_COMPLETED",
    "COMMITTEE_CREATED",
    "COMMITTEE_HEAD_ASSIGNED",
    "CHECKPOINT_CREATED",
    "CHECKPOINT_STATE_CHANGED",
    "ATTENDANCE_MANUAL_CREATED",
    "ATTENDANCE_OVERRIDDEN",
    "ATTENDANCE_SCAN_BREAK_GLASS",
    "DOCUMENT_APPROVED",
    "DOCUMENT_ARCHIVED",
    "ANNOUNCEMENT_PUBLISHED",
    "ANNOUNCEMENT_ARCHIVED",
    "MEETING_CANCELLED",
    "MEETING_COMPLETED",
] as const;

const BREAK_GLASS_SQL_PREDICATE = sql`jsonb_typeof(${auditLogs.afterState}) = 'object' AND (${auditLogs.afterState} ->> 'break_glass') = 'true'`;

export interface DashboardActiveTerm {
    id: string;
    code: string;
    name: string;
}

export interface OfficerDashboardTaskItem {
    id: string;
    title: string;
    status: Exclude<TaskStatus, "DONE">;
    priority: TaskPriority;
    dueAt: string | null;
    event: {
        id: string;
        slug: string;
        title: string;
    } | null;
    committee: {
        id: string;
        name: string;
    } | null;
}

export interface OfficerDashboardCommitteeItem {
    id: string;
    name: string;
    role: "HEAD" | "MEMBER";
    eventId: string;
    eventSlug: string;
    eventTitle: string;
    eventStatus: "APPROVED" | "PUBLISHED";
    eventStartAt: string;
    taskTotal: number;
    taskDone: number;
}

export interface OfficerDashboardProposalItem {
    id: string;
    slug: string;
    title: string;
    status: "DRAFT" | "PENDING_REVIEW" | "NEEDS_REVISION";
    startAt: string;
    updatedAt: string;
}

export interface DashboardMeetingItem {
    id: string;
    title: string;
    status: "SCHEDULED" | "ONGOING";
    scheduledStartAt: string;
    locationOrLink: string | null;
}

export interface OfficerDashboardData {
    activeTerm: DashboardActiveTerm | null;
    openScannerCheckpointsCount: number;
    assignedTasks: OfficerDashboardTaskItem[];
    committees: OfficerDashboardCommitteeItem[];
    openProposals: OfficerDashboardProposalItem[];
    upcomingMeetings: DashboardMeetingItem[];
}

export interface CommitteeHeadReassignmentWarning {
    committeeId: string;
    committeeName: string;
    eventId: string;
    eventSlug: string;
    eventTitle: string;
    headFullName: string;
    headStudentIdNumber: string;
    reason: "DISABLED" | "NEEDS_REVIEW" | "ROLE_DOWNGRADED" | "NO_ACTIVE_APPOINTMENT";
}

export interface ActiveEventOversightItem {
    id: string;
    slug: string;
    title: string;
    status: "APPROVED" | "PUBLISHED";
    startAt: string;
    committeeCount: number;
    committeeTaskTotal: number;
    committeeTaskDone: number;
    checkpoints: {
        open: number;
        scheduled: number;
        closed: number;
    };
}

export interface DashboardAuditHighlight {
    id: string;
    action: string;
    entityType: string;
    entityId: string;
    createdAt: string;
    actorFullName: string | null;
    actorStudentIdNumber: string | null;
    isBreakGlass: boolean;
    reason: string | null;
}

export interface OperationalOversightSummary {
    pendingProposalsCount: number;
    approvedReadyCount: number;
    overdueDeliverablesCount: number;
    reassignmentWarnings: CommitteeHeadReassignmentWarning[];
    activeEvents: ActiveEventOversightItem[];
    upcomingMeetings: DashboardMeetingItem[];
    nextMeetingOpenCheckpointId: string | null;
}

export interface ExecutiveDashboardData {
    activeTerm: DashboardActiveTerm | null;
    oversight: OperationalOversightSummary;
    auditHighlights: DashboardAuditHighlight[];
}

export interface MasterlistImportSummary {
    id: string;
    sourceFilename: string;
    totalRows: number;
    createdCount: number;
    skippedExistingCount: number;
    flaggedReviewCount: number;
    createdAt: string;
}

export interface SuperAdminDashboardData {
    activeTerm: DashboardActiveTerm | null;
    activeAccountsCount: number;
    needsReviewAccountsCount: number;
    latestMasterlistImport: MasterlistImportSummary | null;
    auditHighlights: DashboardAuditHighlight[];
    oversight: OperationalOversightSummary;
}

async function loadActiveTerm(db: DbExecutor): Promise<DashboardActiveTerm | null> {
    const [term] = await db
        .select({
            id: academicTerms.id,
            code: academicTerms.code,
            name: academicTerms.name,
        })
        .from(academicTerms)
        .where(eq(academicTerms.status, "ACTIVE"))
        .limit(1);
    return term ?? null;
}

async function loadAuditHighlights(
    db: DbExecutor,
    allowedActions: readonly string[],
    limit = 5,
): Promise<DashboardAuditHighlight[]> {
    const rows = await db
        .select({
            id: auditLogs.id,
            action: auditLogs.action,
            entityType: auditLogs.entityType,
            entityId: auditLogs.entityId,
            createdAt: auditLogs.createdAt,
            afterState: auditLogs.afterState,
            reason: auditLogs.reason,
            actorFullName: users.fullName,
            actorStudentIdNumber: users.studentIdNumber,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.actorId, users.id))
        .where(or(inArray(auditLogs.action, [...allowedActions]), BREAK_GLASS_SQL_PREDICATE))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(limit);

    return rows.map((row) => {
        const afterRecord =
            row.afterState && typeof row.afterState === "object" && !Array.isArray(row.afterState)
                ? (row.afterState as Record<string, unknown>)
                : null;
        return {
            id: row.id,
            action: row.action,
            entityType: row.entityType,
            entityId: row.entityId,
            createdAt: row.createdAt.toISOString(),
            actorFullName: row.actorFullName,
            actorStudentIdNumber: row.actorStudentIdNumber,
            isBreakGlass: Boolean(afterRecord && afterRecord.break_glass === true),
            reason: row.reason,
        };
    });
}

async function loadActiveTermOperationalOversight(
    db: DbExecutor,
    activeTerm: DashboardActiveTerm | null,
    now: Date,
): Promise<OperationalOversightSummary> {
    if (!activeTerm) {
        return {
            pendingProposalsCount: 0,
            approvedReadyCount: 0,
            overdueDeliverablesCount: 0,
            reassignmentWarnings: [],
            activeEvents: [],
            upcomingMeetings: [],
            nextMeetingOpenCheckpointId: null,
        };
    }

    const [
        pendingProposalAgg,
        approvedReadyAgg,
        overdueDeliverablesAgg,
        activeEventRows,
        upcomingMeetingRows,
        termAppointments,
    ] = await Promise.all([
        db
            .select({ value: count() })
            .from(events)
            .where(
                and(
                    eq(events.academicTermId, activeTerm.id),
                    eq(events.status, "PENDING_REVIEW"),
                ),
            ),
        db
            .select({ value: count() })
            .from(events)
            .where(and(eq(events.academicTermId, activeTerm.id), eq(events.status, "APPROVED"))),
        db
            .select({ value: count() })
            .from(tasks)
            .leftJoin(events, eq(tasks.eventId, events.id))
            .where(
                and(
                    eq(tasks.academicTermId, activeTerm.id),
                    ne(tasks.status, "DONE"),
                    isNotNull(tasks.dueAt),
                    lt(tasks.dueAt, now),
                    or(
                        isNull(tasks.eventId),
                        inArray(events.status, ["APPROVED", "PUBLISHED"]),
                    ),
                ),
            ),
        db
            .select({
                id: events.id,
                slug: events.slug,
                title: events.title,
                status: events.status,
                startAt: events.startAt,
            })
            .from(events)
            .where(
                and(
                    eq(events.academicTermId, activeTerm.id),
                    inArray(events.status, ["APPROVED", "PUBLISHED"]),
                ),
            )
            .orderBy(asc(events.startAt), asc(events.id)),
        db
            .select({
                id: meetings.id,
                title: meetings.title,
                status: meetings.status,
                scheduledStartAt: meetings.scheduledStartAt,
                locationOrLink: meetings.locationOrLink,
            })
            .from(meetings)
            .where(
                and(
                    eq(meetings.academicTermId, activeTerm.id),
                    inArray(meetings.status, ["SCHEDULED", "ONGOING"]),
                ),
            )
            .orderBy(asc(meetings.scheduledStartAt), asc(meetings.id))
            .limit(3),
        db
            .select({ userId: officerAppointments.userId })
            .from(officerAppointments)
            .where(
                and(
                    eq(officerAppointments.academicTermId, activeTerm.id),
                    eq(officerAppointments.isCurrent, true),
                ),
            ),
    ]);

    const activeEventIds = activeEventRows.map((ev) => ev.id);
    const activeAppointmentUserIds = new Set(termAppointments.map((a) => a.userId));
    const nextMeetingId = upcomingMeetingRows[0]?.id ?? null;

    const [committeeRows, committeeTaskRows, eventCheckpointRows, nextMeetingOpenCheckpoints] =
        await Promise.all([
            activeEventIds.length > 0
                ? db
                      .select({
                          committeeId: eventCommittees.id,
                          committeeName: eventCommittees.name,
                          eventId: eventCommittees.eventId,
                          headUserId: eventCommittees.headUserId,
                          headFullName: users.fullName,
                          headStudentIdNumber: users.studentIdNumber,
                          headRole: users.systemRole,
                          headAccountStatus: users.accountStatus,
                      })
                      .from(eventCommittees)
                      .innerJoin(users, eq(eventCommittees.headUserId, users.id))
                      .where(inArray(eventCommittees.eventId, activeEventIds))
                      .orderBy(asc(eventCommittees.name))
                : Promise.resolve([]),
            activeEventIds.length > 0
                ? db
                      .select({
                          eventId: tasks.eventId,
                          status: tasks.status,
                          cnt: count(),
                      })
                      .from(tasks)
                      .where(
                          and(
                              inArray(tasks.eventId, activeEventIds),
                              isNotNull(tasks.committeeId),
                          ),
                      )
                      .groupBy(tasks.eventId, tasks.status)
                : Promise.resolve([]),
            activeEventIds.length > 0
                ? db
                      .select({
                          eventId: attendanceCheckpoints.eventId,
                          status: attendanceCheckpoints.status,
                          cnt: count(),
                      })
                      .from(attendanceCheckpoints)
                      .where(inArray(attendanceCheckpoints.eventId, activeEventIds))
                      .groupBy(attendanceCheckpoints.eventId, attendanceCheckpoints.status)
                : Promise.resolve([]),
            nextMeetingId
                ? db
                      .select({ id: attendanceCheckpoints.id })
                      .from(attendanceCheckpoints)
                      .where(
                          and(
                              eq(attendanceCheckpoints.meetingId, nextMeetingId),
                              eq(attendanceCheckpoints.status, "OPEN"),
                          ),
                      )
                      .orderBy(asc(attendanceCheckpoints.sortOrder), asc(attendanceCheckpoints.createdAt))
                      .limit(1)
                : Promise.resolve([]),
        ]);

    const eventById = new Map(activeEventRows.map((ev) => [ev.id, ev]));
    const committeeCountByEvent = new Map<string, number>();
    const reassignmentWarnings: CommitteeHeadReassignmentWarning[] = [];

    for (const c of committeeRows) {
        committeeCountByEvent.set(c.eventId, (committeeCountByEvent.get(c.eventId) ?? 0) + 1);
        const ev = eventById.get(c.eventId);
        if (!ev) continue;

        let reason: CommitteeHeadReassignmentWarning["reason"] | null = null;
        if (c.headAccountStatus === "DISABLED") {
            reason = "DISABLED";
        } else if (c.headAccountStatus === "NEEDS_REVIEW") {
            reason = "NEEDS_REVIEW";
        } else if (c.headRole === "MEMBER") {
            reason = "ROLE_DOWNGRADED";
        } else if (!activeAppointmentUserIds.has(c.headUserId)) {
            reason = "NO_ACTIVE_APPOINTMENT";
        }

        if (reason) {
            reassignmentWarnings.push({
                committeeId: c.committeeId,
                committeeName: c.committeeName,
                eventId: ev.id,
                eventSlug: ev.slug,
                eventTitle: ev.title,
                headFullName: c.headFullName,
                headStudentIdNumber: c.headStudentIdNumber,
                reason,
            });
        }
    }

    const committeeTaskStatsByEvent = new Map<string, { total: number; done: number }>();
    for (const row of committeeTaskRows) {
        if (!row.eventId) continue;
        const curr = committeeTaskStatsByEvent.get(row.eventId) ?? { total: 0, done: 0 };
        const n = Number(row.cnt);
        curr.total += n;
        if (row.status === "DONE") {
            curr.done += n;
        }
        committeeTaskStatsByEvent.set(row.eventId, curr);
    }

    const checkpointStatsByEvent = new Map<
        string,
        { open: number; scheduled: number; closed: number }
    >();
    for (const row of eventCheckpointRows) {
        if (!row.eventId) continue;
        const curr = checkpointStatsByEvent.get(row.eventId) ?? {
            open: 0,
            scheduled: 0,
            closed: 0,
        };
        const n = Number(row.cnt);
        if (row.status === "OPEN") curr.open += n;
        else if (row.status === "SCHEDULED") curr.scheduled += n;
        else if (row.status === "CLOSED") curr.closed += n;
        checkpointStatsByEvent.set(row.eventId, curr);
    }

    const activeEvents: ActiveEventOversightItem[] = activeEventRows.map((ev) => {
        const taskStats = committeeTaskStatsByEvent.get(ev.id) ?? { total: 0, done: 0 };
        const cpStats = checkpointStatsByEvent.get(ev.id) ?? {
            open: 0,
            scheduled: 0,
            closed: 0,
        };
        return {
            id: ev.id,
            slug: ev.slug,
            title: ev.title,
            status: ev.status as "APPROVED" | "PUBLISHED",
            startAt: ev.startAt.toISOString(),
            committeeCount: committeeCountByEvent.get(ev.id) ?? 0,
            committeeTaskTotal: taskStats.total,
            committeeTaskDone: taskStats.done,
            checkpoints: cpStats,
        };
    });

    return {
        pendingProposalsCount: Number(pendingProposalAgg[0]?.value ?? 0),
        approvedReadyCount: Number(approvedReadyAgg[0]?.value ?? 0),
        overdueDeliverablesCount: Number(overdueDeliverablesAgg[0]?.value ?? 0),
        reassignmentWarnings,
        activeEvents,
        upcomingMeetings: upcomingMeetingRows.map((m) => ({
            id: m.id,
            title: m.title,
            status: m.status as "SCHEDULED" | "ONGOING",
            scheduledStartAt: m.scheduledStartAt.toISOString(),
            locationOrLink: m.locationOrLink,
        })),
        nextMeetingOpenCheckpointId: nextMeetingOpenCheckpoints[0]?.id ?? null,
    };
}

export async function loadOfficerDashboardData(
    db: DbExecutor,
    actor: { id: string; systemRole: SystemRole },
    now: Date = new Date(),
): Promise<OfficerDashboardData> {
    const [activeTerm, openCheckpoints] = await Promise.all([
        loadActiveTerm(db),
        loadOpenScannerCheckpoints(db, actor.systemRole),
    ]);

    if (!activeTerm) {
        return {
            activeTerm: null,
            openScannerCheckpointsCount: openCheckpoints.length,
            assignedTasks: [],
            committees: [],
            openProposals: [],
            upcomingMeetings: [],
        };
    }

    const [assignedTaskRows, committeeRows, openProposalRows, upcomingMeetingRows] =
        await Promise.all([
            db
                .select({
                    id: tasks.id,
                    title: tasks.title,
                    status: tasks.status,
                    priority: tasks.priority,
                    dueAt: tasks.dueAt,
                    eventId: events.id,
                    eventSlug: events.slug,
                    eventTitle: events.title,
                    committeeId: eventCommittees.id,
                    committeeName: eventCommittees.name,
                })
                .from(tasks)
                .leftJoin(events, eq(tasks.eventId, events.id))
                .leftJoin(eventCommittees, eq(tasks.committeeId, eventCommittees.id))
                .where(
                    and(
                        eq(tasks.academicTermId, activeTerm.id),
                        ne(tasks.status, "DONE"),
                        exists(
                            db
                                .select({ taskId: taskAssignees.taskId })
                                .from(taskAssignees)
                                .where(
                                    and(
                                        eq(taskAssignees.taskId, tasks.id),
                                        eq(taskAssignees.userId, actor.id),
                                    ),
                                ),
                        ),
                        or(
                            isNull(tasks.eventId),
                            inArray(events.status, ["APPROVED", "PUBLISHED"]),
                        ),
                    ),
                )
                .orderBy(sql`${tasks.dueAt} ASC NULLS LAST`, desc(tasks.updatedAt)),
            db
                .select({
                    id: eventCommittees.id,
                    name: eventCommittees.name,
                    headUserId: eventCommittees.headUserId,
                    eventId: events.id,
                    eventSlug: events.slug,
                    eventTitle: events.title,
                    eventStatus: events.status,
                    eventStartAt: events.startAt,
                })
                .from(eventCommittees)
                .innerJoin(events, eq(eventCommittees.eventId, events.id))
                .where(
                    and(
                        eq(events.academicTermId, activeTerm.id),
                        inArray(events.status, ["APPROVED", "PUBLISHED"]),
                        or(
                            eq(eventCommittees.headUserId, actor.id),
                            exists(
                                db
                                    .select({ committeeId: eventCommitteeMembers.committeeId })
                                    .from(eventCommitteeMembers)
                                    .where(
                                        and(
                                            eq(eventCommitteeMembers.committeeId, eventCommittees.id),
                                            eq(eventCommitteeMembers.userId, actor.id),
                                        ),
                                    ),
                            ),
                        ),
                    ),
                )
                .orderBy(asc(events.startAt), asc(eventCommittees.name)),
            db
                .select({
                    id: events.id,
                    slug: events.slug,
                    title: events.title,
                    status: events.status,
                    startAt: events.startAt,
                    updatedAt: events.updatedAt,
                })
                .from(events)
                .where(
                    and(
                        eq(events.academicTermId, activeTerm.id),
                        or(
                            inArray(events.status, ["PENDING_REVIEW", "NEEDS_REVISION"]),
                            and(eq(events.status, "DRAFT"), eq(events.createdBy, actor.id)),
                        ),
                    ),
                )
                .orderBy(desc(events.updatedAt), asc(events.id))
                .limit(5),
            db
                .select({
                    id: meetings.id,
                    title: meetings.title,
                    status: meetings.status,
                    scheduledStartAt: meetings.scheduledStartAt,
                    locationOrLink: meetings.locationOrLink,
                })
                .from(meetings)
                .where(
                    and(
                        eq(meetings.academicTermId, activeTerm.id),
                        inArray(meetings.status, ["SCHEDULED", "ONGOING"]),
                    ),
                )
                .orderBy(asc(meetings.scheduledStartAt), asc(meetings.id))
                .limit(5),
        ]);

    // Deduplicate committees defensively and compute committee-only task completion
    const uniqueCommitteeMap = new Map<string, (typeof committeeRows)[number]>();
    for (const row of committeeRows) {
        if (!uniqueCommitteeMap.has(row.id)) {
            uniqueCommitteeMap.set(row.id, row);
        }
    }
    const uniqueCommittees = Array.from(uniqueCommitteeMap.values());
    const committeeIds = uniqueCommittees.map((c) => c.id);

    const committeeTaskStats =
        committeeIds.length > 0
            ? await db
                  .select({
                      committeeId: tasks.committeeId,
                      status: tasks.status,
                      cnt: count(),
                  })
                  .from(tasks)
                  .where(inArray(tasks.committeeId, committeeIds))
                  .groupBy(tasks.committeeId, tasks.status)
            : [];

    const statsMap = new Map<string, { total: number; done: number }>();
    for (const row of committeeTaskStats) {
        if (!row.committeeId) continue;
        const curr = statsMap.get(row.committeeId) ?? { total: 0, done: 0 };
        const n = Number(row.cnt);
        curr.total += n;
        if (row.status === "DONE") {
            curr.done += n;
        }
        statsMap.set(row.committeeId, curr);
    }

    const committees: OfficerDashboardCommitteeItem[] = uniqueCommittees
        .map((c) => {
            const stats = statsMap.get(c.id) ?? { total: 0, done: 0 };
            return {
                id: c.id,
                name: c.name,
                role: (c.headUserId === actor.id ? "HEAD" : "MEMBER") as "HEAD" | "MEMBER",
                eventId: c.eventId,
                eventSlug: c.eventSlug,
                eventTitle: c.eventTitle,
                eventStatus: c.eventStatus as "APPROVED" | "PUBLISHED",
                eventStartAt: c.eventStartAt.toISOString(),
                taskTotal: stats.total,
                taskDone: stats.done,
            };
        })
        .sort((a, b) => {
            if (a.role !== b.role) return a.role === "HEAD" ? -1 : 1;
            return a.eventStartAt.localeCompare(b.eventStartAt) || a.name.localeCompare(b.name);
        });

    void now;

    return {
        activeTerm,
        openScannerCheckpointsCount: openCheckpoints.length,
        assignedTasks: assignedTaskRows.map((row) => ({
            id: row.id,
            title: row.title,
            status: row.status as Exclude<TaskStatus, "DONE">,
            priority: row.priority,
            dueAt: row.dueAt ? row.dueAt.toISOString() : null,
            event:
                row.eventId && row.eventSlug && row.eventTitle
                    ? { id: row.eventId, slug: row.eventSlug, title: row.eventTitle }
                    : null,
            committee:
                row.committeeId && row.committeeName
                    ? { id: row.committeeId, name: row.committeeName }
                    : null,
        })),
        committees,
        openProposals: openProposalRows.map((p) => ({
            id: p.id,
            slug: p.slug,
            title: p.title,
            status: p.status as Extract<EventStatus, "DRAFT" | "PENDING_REVIEW" | "NEEDS_REVISION">,
            startAt: p.startAt.toISOString(),
            updatedAt: p.updatedAt.toISOString(),
        })),
        upcomingMeetings: upcomingMeetingRows.map((m) => ({
            id: m.id,
            title: m.title,
            status: m.status as "SCHEDULED" | "ONGOING",
            scheduledStartAt: m.scheduledStartAt.toISOString(),
            locationOrLink: m.locationOrLink,
        })),
    };
}

export async function loadExecutiveDashboardData(
    db: DbExecutor,
    now: Date = new Date(),
): Promise<ExecutiveDashboardData> {
    const activeTerm = await loadActiveTerm(db);
    const [oversight, auditHighlights] = await Promise.all([
        loadActiveTermOperationalOversight(db, activeTerm, now),
        loadAuditHighlights(db, EXECUTIVE_HIGH_IMPACT_AUDIT_ACTIONS, 5),
    ]);

    return {
        activeTerm,
        oversight,
        auditHighlights,
    };
}

export async function loadSuperAdminDashboardData(
    db: DbExecutor,
    now: Date = new Date(),
): Promise<SuperAdminDashboardData> {
    const activeTerm = await loadActiveTerm(db);
    const [activeAccountsAgg, needsReviewAgg, latestImportRows, auditHighlights, oversight] =
        await Promise.all([
            db
                .select({ value: count() })
                .from(users)
                .where(eq(users.accountStatus, "ACTIVE")),
            db
                .select({ value: count() })
                .from(users)
                .where(eq(users.accountStatus, "NEEDS_REVIEW")),
            db
                .select({
                    id: masterlistImports.id,
                    sourceFilename: masterlistImports.sourceFilename,
                    totalRows: masterlistImports.totalRows,
                    createdCount: masterlistImports.createdCount,
                    skippedExistingCount: masterlistImports.skippedExistingCount,
                    flaggedReviewCount: masterlistImports.flaggedReviewCount,
                    createdAt: masterlistImports.createdAt,
                })
                .from(masterlistImports)
                .orderBy(desc(masterlistImports.createdAt), desc(masterlistImports.id))
                .limit(1),
            loadAuditHighlights(db, SUPER_ADMIN_GOVERNANCE_AUDIT_ACTIONS, 5),
            loadActiveTermOperationalOversight(db, activeTerm, now),
        ]);

    const latestImport = latestImportRows[0];

    return {
        activeTerm,
        activeAccountsCount: Number(activeAccountsAgg[0]?.value ?? 0),
        needsReviewAccountsCount: Number(needsReviewAgg[0]?.value ?? 0),
        latestMasterlistImport: latestImport
            ? {
                  id: latestImport.id,
                  sourceFilename: latestImport.sourceFilename,
                  totalRows: latestImport.totalRows,
                  createdCount: latestImport.createdCount,
                  skippedExistingCount: latestImport.skippedExistingCount,
                  flaggedReviewCount: latestImport.flaggedReviewCount,
                  createdAt: latestImport.createdAt.toISOString(),
              }
            : null,
        auditHighlights,
        oversight,
    };
}
