import Link from "next/link";
import {
    Calendar,
    CalendarDays,
    Crown,
    FilePlus2,
    PlayCircle,
    QrCode,
    Users,
    UsersRound,
} from "lucide-react";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { EventStatusBadge } from "@/components/event-hub/event-status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCommitteeCompletion } from "../_lib/helpers";
import type { OfficerDashboardData } from "../_lib/queries";
import { OfficerTasksCard } from "./officer-tasks-card";

interface OfficerDashboardProps {
    actor: {
        fullName: string;
        studentIdNumber: string;
    };
    data: OfficerDashboardData;
    renderedAtIso: string;
}

export function OfficerDashboard({ actor, data, renderedAtIso }: OfficerDashboardProps) {
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        Officer Operations Cockpit
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Signed in as {actor.fullName} (
                        <span className="font-mono text-foreground">{actor.studentIdNumber}</span>)
                        {data.activeTerm ? (
                            <>
                                {" "}
                                &middot; Active Term:{" "}
                                <span className="font-mono text-foreground">
                                    {data.activeTerm.code}
                                </span>
                            </>
                        ) : (
                            <> &middot; No active academic term</>
                        )}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <Link
                        href={ROUTES.workspace.scanner}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 sm:min-h-10"
                    >
                        <QrCode className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Open QR Scanner</span>
                        <span className="rounded-full bg-primary-foreground/20 px-2 py-0.5 font-mono text-xs tabular-nums">
                            {data.openScannerCheckpointsCount} open
                        </span>
                    </Link>
                    <Link
                        href={ROUTES.workspace.eventNew}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-4 text-sm font-medium text-secondary-foreground transition-colors hover:bg-secondary/80 sm:min-h-10"
                    >
                        <FilePlus2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Draft Proposal</span>
                    </Link>
                </div>
            </div>

            {!data.activeTerm ? (
                <div className="rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
                    No academic term is currently active. Active-term tasks, committees, proposals,
                    and meetings will appear once a Super Admin activates a term.
                </div>
            ) : null}

            <OfficerTasksCard
                initialTasks={data.assignedTasks}
                renderedAtIso={renderedAtIso}
            />

            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-3">
                    <div>
                        <CardTitle>My Active Committees</CardTitle>
                        <CardDescription>
                            Event committees you head or serve on in the active term
                        </CardDescription>
                    </div>
                    <Link
                        href={ROUTES.workspace.events}
                        className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                    >
                        View events
                    </Link>
                </CardHeader>
                <CardContent>
                    {data.committees.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                            <Users
                                className="size-10 text-muted-foreground"
                                strokeWidth={1.5}
                                aria-hidden="true"
                            />
                            <p className="text-sm text-muted-foreground">
                                You are not assigned to any active-term event committees yet.
                            </p>
                        </div>
                    ) : (
                        <div className="grid gap-3 md:grid-cols-2">
                            {data.committees.map((committee) => {
                                const progress = formatCommitteeCompletion(
                                    committee.taskDone,
                                    committee.taskTotal,
                                );
                                return (
                                    <Link
                                        key={committee.id}
                                        href={`${ROUTES.workspace.eventDetail(committee.eventSlug)}?tab=committees`}
                                        className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4 transition-colors hover:border-brand-accent/60"
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <p className="truncate text-sm font-semibold text-foreground">
                                                    {committee.name}
                                                </p>
                                                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                                    {committee.eventTitle}
                                                </p>
                                            </div>
                                            {committee.role === "HEAD" ? (
                                                <Badge variant="brand" className="shrink-0">
                                                    <Crown
                                                        className="size-3"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    Committee Head
                                                </Badge>
                                            ) : (
                                                <Badge variant="neutral" className="shrink-0">
                                                    <Users
                                                        className="size-3"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    Member
                                                </Badge>
                                            )}
                                        </div>

                                        <div className="flex flex-col gap-1.5">
                                            <div className="flex items-center justify-between text-xs">
                                                <span className="text-muted-foreground">
                                                    Committee task progress
                                                </span>
                                                <span className="font-mono font-medium text-foreground tabular-nums">
                                                    {progress.label}
                                                </span>
                                            </div>
                                            <div
                                                className="h-2 w-full overflow-hidden rounded-full bg-muted"
                                                role="progressbar"
                                                aria-label={`${committee.name} task completion`}
                                                aria-valuemin={0}
                                                aria-valuemax={100}
                                                aria-valuenow={progress.percent ?? 0}
                                            >
                                                <div
                                                    className="h-full rounded-full bg-primary transition-all"
                                                    style={{ width: `${progress.percent ?? 0}%` }}
                                                />
                                            </div>
                                        </div>
                                    </Link>
                                );
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>

            <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <div>
                            <CardTitle>Open Proposals</CardTitle>
                            <CardDescription>
                                Eligible active-term event proposals and your drafts
                            </CardDescription>
                        </div>
                        <Link
                            href={`${ROUTES.workspace.events}?view=proposals`}
                            className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                        >
                            All proposals
                        </Link>
                    </CardHeader>
                    <CardContent>
                        {data.openProposals.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                                <CalendarDays
                                    className="size-10 text-muted-foreground"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                />
                                <p className="text-sm text-muted-foreground">
                                    No open event proposals in the active term.
                                </p>
                            </div>
                        ) : (
                            <ul className="divide-y divide-border">
                                {data.openProposals.map((proposal) => (
                                    <li
                                        key={proposal.id}
                                        className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                                    >
                                        <div className="min-w-0">
                                            <Link
                                                href={`${ROUTES.workspace.eventDetail(proposal.slug)}?tab=overview`}
                                                className="block truncate text-sm font-medium text-foreground hover:underline"
                                            >
                                                {proposal.title}
                                            </Link>
                                            <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                                                {formatManilaTimestamp(proposal.startAt)}
                                            </p>
                                        </div>
                                        <EventStatusBadge status={proposal.status} />
                                    </li>
                                ))}
                            </ul>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <div>
                            <CardTitle>Upcoming Officer Meetings</CardTitle>
                            <CardDescription>
                                Scheduled and ongoing internal officer meetings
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
                        {data.upcomingMeetings.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                                <UsersRound
                                    className="size-10 text-muted-foreground"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                />
                                <p className="text-sm text-muted-foreground">
                                    No upcoming officer meetings scheduled.
                                </p>
                            </div>
                        ) : (
                            <ul className="divide-y divide-border">
                                {data.upcomingMeetings.map((mtg) => (
                                    <li
                                        key={mtg.id}
                                        className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                                    >
                                        <div className="min-w-0">
                                            <Link
                                                href={ROUTES.workspace.meetingDetail(mtg.id)}
                                                className="block truncate text-sm font-medium text-foreground hover:underline"
                                            >
                                                {mtg.title}
                                            </Link>
                                            <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                                                {formatManilaTimestamp(mtg.scheduledStartAt)}
                                            </p>
                                        </div>
                                        {mtg.status === "ONGOING" ? (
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
                                    </li>
                                ))}
                            </ul>
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
