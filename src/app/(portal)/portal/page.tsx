import Link from "next/link";
import {
    ArrowRight,
    Calendar,
    CalendarCheck2,
    ClipboardCheck,
    Globe,
    GraduationCap,
    MapPin,
    Megaphone,
    Pin,
} from "lucide-react";
import { ROUTES } from "@/config/routes";
import { getDb } from "@/db";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { requireServerAuth } from "@/lib/auth/server";
import { getManilaDayKey } from "@/components/event-hub/manila-date";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PublicEventDetailTrigger } from "./calendar/_components/public-event-detail";
import { loadPortalHomeData } from "./_lib/queries";

export default async function PortalHomePage() {
    const { actor } = await requireServerAuth("event:public:view");
    const db = getDb();

    const {
        activeTerm,
        upcomingEvents,
        recentNotices,
        eventsAttendedCount,
        checkpointsLoggedCount,
    } = await loadPortalHomeData(db, actor.id);

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        Welcome, {actor.fullName}
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Read-only member overview for{" "}
                        <span className="font-mono text-foreground">{actor.studentIdNumber}</span>
                        {activeTerm ? (
                            <>
                                {" "}
                                &middot;{" "}
                                <span className="font-mono text-foreground">{activeTerm.code}</span>
                            </>
                        ) : (
                            <> &middot; No active academic term</>
                        )}
                    </p>
                </div>
            </div>

            <section
                aria-label="Attendance snapshot"
                className="overflow-hidden rounded-lg border border-border bg-card"
            >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2.5">
                    <span className="text-xs font-medium text-muted-foreground">
                        Attendance Snapshot
                    </span>
                    <Link
                        href={ROUTES.portal.attendance}
                        className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                    >
                        <span>View attendance history</span>
                        <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </Link>
                </div>
                <div className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                    <div className="flex items-center justify-between gap-3 p-4">
                        <div className="min-w-0">
                            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                <CalendarCheck2
                                    className="size-4 shrink-0 text-success"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Events Attended</span>
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Distinct events (Present / Late)
                            </p>
                        </div>
                        <span className="font-mono text-xl font-semibold tabular-nums">
                            {eventsAttendedCount}
                        </span>
                    </div>

                    <div className="flex items-center justify-between gap-3 p-4">
                        <div className="min-w-0">
                            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                <ClipboardCheck
                                    className="size-4 shrink-0 text-info"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Checkpoints Logged</span>
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Present, Late, or Excused logs
                            </p>
                        </div>
                        <span className="font-mono text-xl font-semibold tabular-nums">
                            {checkpointsLoggedCount}
                        </span>
                    </div>

                    <div className="flex items-center justify-between gap-3 p-4">
                        <div className="min-w-0">
                            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                <GraduationCap
                                    className="size-4 shrink-0 text-brand-accent"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Current Term</span>
                            </p>
                            <p className="mt-1 truncate text-xs text-muted-foreground">
                                {activeTerm ? activeTerm.name : "No active term configured"}
                            </p>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-semibold text-foreground">
                            {activeTerm ? activeTerm.code : "None"}
                        </span>
                    </div>
                </div>
            </section>

            <div className="grid gap-6 md:grid-cols-2">
                <Card>
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <div>
                            <CardTitle>Upcoming Published Events</CardTitle>
                            <CardDescription>
                                Next scheduled or ongoing SYComP events
                            </CardDescription>
                        </div>
                        <Link
                            href={ROUTES.portal.calendar}
                            className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                        >
                            Full calendar
                        </Link>
                    </CardHeader>
                    <CardContent>
                        {upcomingEvents.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                                <Calendar
                                    className="size-10 text-muted-foreground"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                />
                                <p className="text-sm text-muted-foreground">
                                    No upcoming or ongoing published events right now.
                                </p>
                            </div>
                        ) : (
                            <ul className="divide-y divide-border">
                                {upcomingEvents.map((item) => (
                                    <li
                                        key={item.id}
                                        className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                                    >
                                        <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <p className="truncate text-sm font-medium">
                                                    {item.title}
                                                </p>
                                                <Badge variant="success">
                                                    <Globe
                                                        className="size-3"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    PUBLISHED
                                                </Badge>
                                            </div>
                                            <p className="mt-1 font-mono text-xs text-muted-foreground">
                                                {formatManilaTimestamp(item.startAt)}
                                            </p>
                                            {item.venue ? (
                                                <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                                                    <MapPin
                                                        className="size-3 shrink-0"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    <span className="truncate">{item.venue}</span>
                                                </p>
                                            ) : null}
                                        </div>
                                        <PublicEventDetailTrigger event={item} />
                                    </li>
                                ))}
                            </ul>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <div>
                            <CardTitle>Latest Announcements</CardTitle>
                            <CardDescription>
                                Pinned and recent official member advisories
                            </CardDescription>
                        </div>
                        <Link
                            href={ROUTES.portal.announcements}
                            className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                        >
                            All notices
                        </Link>
                    </CardHeader>
                    <CardContent>
                        {recentNotices.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                                <Megaphone
                                    className="size-10 text-muted-foreground"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                />
                                <p className="text-sm text-muted-foreground">
                                    No published announcements yet.
                                </p>
                            </div>
                        ) : (
                            <ul className="divide-y divide-border">
                                {recentNotices.map((notice) => (
                                    <li
                                        key={notice.id}
                                        className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                                    >
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium">
                                                {notice.title}
                                            </p>
                                            {notice.publishedAt ? (
                                                <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                                                    {getManilaDayKey(
                                                        notice.publishedAt.toISOString(),
                                                    )}
                                                </p>
                                            ) : null}
                                        </div>
                                        {notice.isPinned ? (
                                            <Badge variant="brand" className="shrink-0">
                                                <Pin
                                                    className="size-3"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                Pinned
                                            </Badge>
                                        ) : null}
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
