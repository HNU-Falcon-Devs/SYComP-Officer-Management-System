"use client";

import { useMemo, useState } from "react";
import {
    Archive,
    Calendar,
    ChevronLeft,
    ChevronRight,
    Globe,
    List,
    MapPin,
} from "lucide-react";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import type { PublicPortalEventDto } from "@/app/api/events/_lib/validation";
import {
    buildManilaMonthGrid,
    formatCalendarMonthLabel,
    getManilaYearMonth,
} from "@/components/event-hub/manila-date";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PublicEventDetail } from "./public-event-detail";

export function PortalCalendarView({ events }: { events: PublicPortalEventDto[] }) {
    const [viewMode, setViewMode] = useState<"list" | "month">("list");
    const [selected, setSelected] = useState<PublicPortalEventDto | null>(null);

    const initialYm = getManilaYearMonth(new Date());
    const [calYear, setCalYear] = useState(initialYm.year);
    const [calMonth, setCalMonth] = useState(initialYm.month);

    const cells = useMemo(
        () => buildManilaMonthGrid(calYear, calMonth, events),
        [calMonth, calYear, events],
    );

    const monthLabel = formatCalendarMonthLabel(calYear, calMonth);

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">Event Calendar</h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Published and completed SYComP events visible to general members.
                    </p>
                </div>
                <div className="inline-flex rounded-md border border-border bg-muted p-0.5 text-xs">
                    <button
                        type="button"
                        onClick={() => setViewMode("list")}
                        className={`inline-flex min-h-11 items-center gap-1.5 rounded px-3 font-medium sm:min-h-8 ${
                            viewMode === "list"
                                ? "bg-card text-foreground"
                                : "text-muted-foreground hover:text-foreground"
                        }`}
                    >
                        <List className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>List</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setViewMode("month")}
                        className={`inline-flex min-h-11 items-center gap-1.5 rounded px-3 font-medium sm:min-h-8 ${
                            viewMode === "month"
                                ? "bg-card text-foreground"
                                : "text-muted-foreground hover:text-foreground"
                        }`}
                    >
                        <Calendar className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Month</span>
                    </button>
                </div>
            </div>

            {events.length === 0 ? (
                <Card>
                    <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                        <Calendar
                            className="size-10 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                        />
                        <p className="text-sm text-muted-foreground">
                            No published events are on the calendar yet.
                        </p>
                    </CardContent>
                </Card>
            ) : viewMode === "list" ? (
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                    <ul className="divide-y divide-border">
                        {events.map((ev) => (
                            <li
                                key={ev.id}
                                className="flex flex-col gap-3 p-5 sm:flex-row sm:items-start sm:justify-between"
                            >
                                <div className="flex flex-col gap-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-base font-semibold">{ev.title}</span>
                                        {ev.status === "PUBLISHED" ? (
                                            <Badge variant="success">
                                                <Globe
                                                    className="size-3"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                PUBLISHED
                                            </Badge>
                                        ) : (
                                            <Badge variant="neutral">
                                                <Archive
                                                    className="size-3"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                COMPLETED
                                            </Badge>
                                        )}
                                        <Badge variant="neutral" className="font-mono">
                                            {ev.academicTerm.code}
                                        </Badge>
                                    </div>
                                    {ev.publicSummary ? (
                                        <p className="max-w-2xl text-sm text-muted-foreground">
                                            {ev.publicSummary}
                                        </p>
                                    ) : null}
                                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                        <span className="font-mono">
                                            {formatManilaTimestamp(ev.startAt)}
                                        </span>
                                        {ev.venue ? (
                                            <span className="inline-flex items-center gap-1 text-foreground">
                                                <MapPin
                                                    className="size-3.5"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                {ev.venue}
                                            </span>
                                        ) : null}
                                        {ev.targetAudience ? <span>{ev.targetAudience}</span> : null}
                                    </div>
                                </div>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => setSelected(ev)}
                                >
                                    Details
                                </Button>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : (
                <Card>
                    <CardContent className="p-4">
                        <div className="mb-4 flex items-center justify-between gap-2">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                    if (calMonth === 0) {
                                        setCalMonth(11);
                                        setCalYear((y) => y - 1);
                                    } else {
                                        setCalMonth((m) => m - 1);
                                    }
                                }}
                            >
                                <ChevronLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                <span>Prev</span>
                            </Button>
                            <h2 className="text-sm font-semibold">{monthLabel}</h2>
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                    if (calMonth === 11) {
                                        setCalMonth(0);
                                        setCalYear((y) => y + 1);
                                    } else {
                                        setCalMonth((m) => m + 1);
                                    }
                                }}
                            >
                                <span>Next</span>
                                <ChevronRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                            </Button>
                        </div>

                        <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-border bg-border text-xs">
                            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                                <div
                                    key={d}
                                    className="bg-muted px-2 py-2 text-center font-medium text-muted-foreground"
                                >
                                    {d}
                                </div>
                            ))}
                            {cells.map((cell) => (
                                <div key={cell.key} className="min-h-24 bg-card p-1.5 align-top">
                                    {cell.day !== null ? (
                                        <>
                                            <div className="font-mono text-xs text-muted-foreground">
                                                {cell.day}
                                            </div>
                                            <div className="mt-1 flex flex-col gap-1">
                                                {cell.items.map((ev) => (
                                                    <button
                                                        key={ev.id}
                                                        type="button"
                                                        onClick={() => setSelected(ev)}
                                                        className="w-full truncate rounded bg-brand-soft px-1.5 py-1 text-left text-xs font-medium text-primary hover:opacity-80 dark:text-brand-accent"
                                                    >
                                                        {ev.title}
                                                    </button>
                                                ))}
                                            </div>
                                        </>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            )}

            <PublicEventDetail event={selected} onClose={() => setSelected(null)} />
        </div>
    );
}
