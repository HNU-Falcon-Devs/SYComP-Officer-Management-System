import Link from "next/link";
import {
    AlertTriangle,
    ArrowRight,
    Calendar,
    CalendarClock,
    CheckCircle2,
    Clock,
    ClockAlert,
    Lock,
    PlayCircle,
    QrCode,
    Radio,
    ScrollText,
    ShieldAlert,
    UsersRound,
} from "lucide-react";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { EventStatusBadge } from "@/components/event-hub/event-status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCommitteeCompletion } from "../_lib/helpers";
import type {
    CommitteeHeadReassignmentWarning,
    DashboardActiveTerm,
    DashboardAuditHighlight,
    OperationalOversightSummary,
} from "../_lib/queries";

const REASSIGNMENT_REASON_LABELS: Record<CommitteeHeadReassignmentWarning["reason"], string> = {
    DISABLED: "Head account disabled",
    NEEDS_REVIEW: "Head account needs review",
    ROLE_DOWNGRADED: "Head role downgraded to Member",
    NO_ACTIVE_APPOINTMENT: "No active term officer appointment",
};

export function GovernanceAttentionStrip({
    activeTerm,
    oversight,
    heading = "Governance Attention",
}: {
    activeTerm: DashboardActiveTerm | null;
    oversight: OperationalOversightSummary;
    heading?: string;
}) {
    const termParam = activeTerm ? `&termId=${encodeURIComponent(activeTerm.id)}` : "";
    const pendingHref = `${ROUTES.workspace.events}?status=PENDING_REVIEW${termParam}`;
    const approvedHref = `${ROUTES.workspace.events}?status=APPROVED${termParam}`;
    const overdueHref = `${ROUTES.workspace.tasks}?scope=all&overdueOnly=true&actionableOnly=true${termParam}`;

    return (
        <section
            aria-label={heading}
            className="overflow-hidden rounded-lg border border-border bg-card"
        >
            <div className="border-b border-border bg-muted px-4 py-2.5 text-xs font-medium text-muted-foreground">
                {heading}
            </div>
            <div className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                <Link
                    href={pendingHref}
                    className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-muted/40"
                >
                    <div className="min-w-0">
                        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                            <Clock
                                className="size-4 shrink-0 text-warning"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <span>Proposals Pending Review</span>
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Active-term proposals awaiting decision
                        </p>
                    </div>
                    <span className="font-mono text-xl font-semibold tabular-nums">
                        {oversight.pendingProposalsCount}
                    </span>
                </Link>

                <Link
                    href={approvedHref}
                    className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-muted/40"
                >
                    <div className="min-w-0">
                        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                            <CheckCircle2
                                className="size-4 shrink-0 text-brand-accent"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <span>Approved &mdash; Ready to Publish</span>
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Approved events not yet published
                        </p>
                    </div>
                    <span className="font-mono text-xl font-semibold tabular-nums">
                        {oversight.approvedReadyCount}
                    </span>
                </Link>

                <Link
                    href={overdueHref}
                    className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-muted/40"
                >
                    <div className="min-w-0">
                        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                            <ClockAlert
                                className="size-4 shrink-0 text-destructive"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <span>Overdue Event Deliverables</span>
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Past-due open active-term tasks
                        </p>
                    </div>
                    <span className="font-mono text-xl font-semibold tabular-nums">
                        {oversight.overdueDeliverablesCount}
                    </span>
                </Link>
            </div>
        </section>
    );
}

export function CommitteeHeadWarningsBanner({
    warnings,
    readOnly = false,
}: {
    warnings: CommitteeHeadReassignmentWarning[];
    readOnly?: boolean;
}) {
    if (warnings.length === 0) return null;

    return (
        <section
            aria-label="Committee head reassignment warnings"
            className="rounded-lg border border-warning/40 bg-warning/10 p-4"
        >
            <div className="flex items-start gap-3">
                <AlertTriangle
                    className="mt-0.5 size-5 shrink-0 text-warning"
                    strokeWidth={1.75}
                    aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold text-foreground">
                        Committee Heads Requiring Reassignment ({warnings.length})
                    </h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                        {readOnly
                            ? "Active-term committees whose assigned head is disabled, flagged, downgraded, or lacks an active appointment. Review on each event hub."
                            : "These active-term committees have a head who is disabled, flagged, downgraded, or lacks an active appointment. Reassign on the event hub."}
                    </p>
                    <ul className="mt-3 divide-y divide-warning/25 rounded-md border border-warning/25 bg-card">
                        {warnings.map((w) => (
                            <li
                                key={w.committeeId}
                                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                                <div className="min-w-0">
                                    <span className="font-medium text-foreground">
                                        {w.committeeName}
                                    </span>{" "}
                                    <span className="text-muted-foreground">
                                        in {w.eventTitle} &middot; {w.headFullName} (
                                        <span className="font-mono">{w.headStudentIdNumber}</span>)
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Badge variant="warning">
                                        {REASSIGNMENT_REASON_LABELS[w.reason]}
                                    </Badge>
                                    <Link
                                        href={`${ROUTES.workspace.eventDetail(w.eventSlug)}?tab=committees`}
                                        className="inline-flex items-center gap-1 font-medium text-primary hover:underline dark:text-brand-accent"
                                    >
                                        <span>Inspect</span>
                                        <ArrowRight
                                            className="size-3"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                    </Link>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </section>
    );
}

export function ActiveEventsOverviewCard({
    activeTerm,
    oversight,
}: {
    activeTerm: DashboardActiveTerm | null;
    oversight: OperationalOversightSummary;
}) {
    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div>
                    <CardTitle>Active Events Overview</CardTitle>
                    <CardDescription>
                        Active-term approved and published events with committee task completion and
                        persisted checkpoint states
                    </CardDescription>
                </div>
                <Link
                    href={
                        activeTerm
                            ? `${ROUTES.workspace.events}?view=active&termId=${encodeURIComponent(activeTerm.id)}`
                            : ROUTES.workspace.events
                    }
                    className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                >
                    All events
                </Link>
            </CardHeader>
            <CardContent>
                {oversight.activeEvents.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                        {activeTerm
                            ? "No approved or published events in the active term yet."
                            : "Activate an academic term to track active events."}
                    </p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                            <thead>
                                <tr className="border-b border-border text-xs font-medium text-muted-foreground">
                                    <th className="py-2 pr-4 font-medium">Event</th>
                                    <th className="py-2 pr-4 font-medium">Status</th>
                                    <th className="py-2 pr-4 font-medium">Committee Progress</th>
                                    <th className="py-2 font-medium">Checkpoints</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {oversight.activeEvents.map((ev) => {
                                    const completion = formatCommitteeCompletion(
                                        ev.committeeTaskDone,
                                        ev.committeeTaskTotal,
                                    );
                                    const totalCheckpoints =
                                        ev.checkpoints.open +
                                        ev.checkpoints.scheduled +
                                        ev.checkpoints.closed;
                                    return (
                                        <tr key={ev.id}>
                                            <td className="py-3 pr-4 align-top">
                                                <Link
                                                    href={ROUTES.workspace.eventDetail(ev.slug)}
                                                    className="font-medium text-foreground hover:underline"
                                                >
                                                    {ev.title}
                                                </Link>
                                                <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                                                    {formatManilaTimestamp(ev.startAt)}
                                                </p>
                                            </td>
                                            <td className="py-3 pr-4 align-top">
                                                <EventStatusBadge status={ev.status} />
                                            </td>
                                            <td className="py-3 pr-4 align-top">
                                                <div className="flex min-w-36 flex-col gap-1.5">
                                                    <span className="font-mono text-xs text-foreground tabular-nums">
                                                        {completion.label}
                                                    </span>
                                                    <div
                                                        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                                                        role="progressbar"
                                                        aria-label={`${ev.title} committee task progress`}
                                                        aria-valuemin={0}
                                                        aria-valuemax={100}
                                                        aria-valuenow={completion.percent ?? 0}
                                                    >
                                                        <div
                                                            className="h-full rounded-full bg-primary"
                                                            style={{
                                                                width: `${completion.percent ?? 0}%`,
                                                            }}
                                                        />
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="py-3 align-top">
                                                {totalCheckpoints === 0 ? (
                                                    <span className="text-xs text-muted-foreground">
                                                        None configured
                                                    </span>
                                                ) : (
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        {ev.checkpoints.open > 0 ? (
                                                            <Badge
                                                                variant="success"
                                                                className="font-mono"
                                                            >
                                                                <Radio
                                                                    className="size-3"
                                                                    strokeWidth={1.75}
                                                                    aria-hidden="true"
                                                                />
                                                                {ev.checkpoints.open} OPEN
                                                            </Badge>
                                                        ) : null}
                                                        {ev.checkpoints.scheduled > 0 ? (
                                                            <Badge
                                                                variant="neutral"
                                                                className="font-mono"
                                                            >
                                                                <CalendarClock
                                                                    className="size-3"
                                                                    strokeWidth={1.75}
                                                                    aria-hidden="true"
                                                                />
                                                                {ev.checkpoints.scheduled} SCHED
                                                            </Badge>
                                                        ) : null}
                                                        {ev.checkpoints.closed > 0 ? (
                                                            <Badge
                                                                variant="neutral"
                                                                className="font-mono"
                                                            >
                                                                <Lock
                                                                    className="size-3"
                                                                    strokeWidth={1.75}
                                                                    aria-hidden="true"
                                                                />
                                                                {ev.checkpoints.closed} CLOSED
                                                            </Badge>
                                                        ) : null}
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

export function UpcomingMeetingCard({
    oversight,
    readOnly = false,
}: {
    oversight: OperationalOversightSummary;
    readOnly?: boolean;
}) {
    const nextMeeting = oversight.upcomingMeetings[0] ?? null;

    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div>
                    <CardTitle>Upcoming Officer Meetings</CardTitle>
                    <CardDescription>
                        Next active-term meeting and attendance destination
                    </CardDescription>
                </div>
                <Link
                    href={ROUTES.workspace.meetings}
                    className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                >
                    All meetings
                </Link>
            </CardHeader>
            <CardContent>
                {!nextMeeting ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                        <UsersRound
                            className="size-10 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                        />
                        <p className="text-sm text-muted-foreground">
                            No upcoming active-term officer meetings scheduled.
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-4">
                        <div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4">
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <Link
                                        href={ROUTES.workspace.meetingDetail(nextMeeting.id)}
                                        className="block truncate text-sm font-semibold text-foreground hover:underline"
                                    >
                                        {nextMeeting.title}
                                    </Link>
                                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                                        {formatManilaTimestamp(nextMeeting.scheduledStartAt)}
                                    </p>
                                    {nextMeeting.locationOrLink ? (
                                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                            {nextMeeting.locationOrLink}
                                        </p>
                                    ) : null}
                                </div>
                                {nextMeeting.status === "ONGOING" ? (
                                    <Badge variant="success" className="shrink-0">
                                        <PlayCircle
                                            className="size-3"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                        ONGOING
                                    </Badge>
                                ) : (
                                    <Badge variant="brand" className="shrink-0">
                                        <Calendar
                                            className="size-3"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                        SCHEDULED
                                    </Badge>
                                )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <Link
                                    href={ROUTES.workspace.meetingDetail(nextMeeting.id)}
                                    className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-border bg-secondary px-3 text-xs font-medium text-secondary-foreground hover:bg-secondary/80"
                                >
                                    <span>
                                        {readOnly ? "View Meeting & Attendance" : "Open Meeting Attendance"}
                                    </span>
                                    <ArrowRight
                                        className="size-3.5"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                </Link>
                                {!readOnly && oversight.nextMeetingOpenCheckpointId ? (
                                    <Link
                                        href={`${ROUTES.workspace.scanner}?checkpointId=${encodeURIComponent(oversight.nextMeetingOpenCheckpointId)}`}
                                        className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                                    >
                                        <QrCode
                                            className="size-3.5"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                        <span>Scan Open Checkpoint</span>
                                    </Link>
                                ) : null}
                            </div>
                        </div>

                        {oversight.upcomingMeetings.length > 1 ? (
                            <ul className="divide-y divide-border">
                                {oversight.upcomingMeetings.slice(1).map((mtg) => (
                                    <li
                                        key={mtg.id}
                                        className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                                    >
                                        <div className="min-w-0">
                                            <Link
                                                href={ROUTES.workspace.meetingDetail(mtg.id)}
                                                className="block truncate text-sm font-medium text-foreground hover:underline"
                                            >
                                                {mtg.title}
                                            </Link>
                                            <p className="font-mono text-xs text-muted-foreground">
                                                {formatManilaTimestamp(mtg.scheduledStartAt)}
                                            </p>
                                        </div>
                                        <Badge variant="neutral">{mtg.status}</Badge>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

export function AuditHighlightsCard({
    title,
    description,
    entries,
}: {
    title: string;
    description: string;
    entries: DashboardAuditHighlight[];
}) {
    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div>
                    <CardTitle className="flex items-center gap-2">
                        <ScrollText
                            className="size-4 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <span>{title}</span>
                    </CardTitle>
                    <CardDescription>{description}</CardDescription>
                </div>
                <Link
                    href={ROUTES.admin.auditLogs}
                    className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                >
                    Inspect ledger
                </Link>
            </CardHeader>
            <CardContent>
                {entries.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                        No matching governance audit entries recorded yet.
                    </p>
                ) : (
                    <ul className="divide-y divide-border">
                        {entries.map((entry) => (
                            <li
                                key={entry.id}
                                className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-mono text-xs font-semibold text-foreground">
                                            {entry.action}
                                        </span>
                                        {entry.isBreakGlass ? (
                                            <Badge variant="warning">
                                                <ShieldAlert
                                                    className="size-3"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                Break-Glass
                                            </Badge>
                                        ) : null}
                                    </div>
                                    <span className="font-mono text-xs text-muted-foreground">
                                        {formatManilaTimestamp(entry.createdAt)}
                                    </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                    <span>
                                        {entry.actorFullName
                                            ? `${entry.actorFullName} (${entry.actorStudentIdNumber ?? ""})`
                                            : "System"}
                                    </span>
                                    <span>&middot;</span>
                                    <span className="font-mono">{entry.entityType}</span>
                                </div>
                                {entry.reason ? (
                                    <p className="truncate text-xs text-muted-foreground">
                                        Reason: {entry.reason}
                                    </p>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}
