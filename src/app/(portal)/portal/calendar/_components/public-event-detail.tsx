"use client";

import { useEffect, useState } from "react";
import { Archive, CalendarClock, Globe, MapPin, Users, X } from "lucide-react";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import type { PublicPortalEventDto } from "@/app/api/events/_lib/validation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface PublicEventDetailProps {
    event: PublicPortalEventDto | null;
    onClose: () => void;
}

export function PublicEventDetail({ event, onClose }: PublicEventDetailProps) {
    useEffect(() => {
        if (!event) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [event, onClose]);

    if (!event) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/30 p-0 md:items-center md:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="portal-event-detail-title"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div
                className="w-full max-w-lg rounded-t-[14px] border border-border bg-card p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:rounded-[14px] md:pb-5"
                style={{ boxShadow: "var(--shadow-overlay-md)" }}
            >
                <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            {event.status === "PUBLISHED" ? (
                                <Badge variant="success">
                                    <Globe className="size-3" strokeWidth={1.75} aria-hidden="true" />
                                    PUBLISHED
                                </Badge>
                            ) : (
                                <Badge variant="neutral">
                                    <Archive className="size-3" strokeWidth={1.75} aria-hidden="true" />
                                    COMPLETED
                                </Badge>
                            )}
                            <Badge variant="neutral" className="font-mono">
                                {event.academicTerm.code}
                            </Badge>
                        </div>
                        <h2 id="portal-event-detail-title" className="mt-2 text-lg font-semibold">
                            {event.title}
                        </h2>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Close event details"
                        onClick={onClose}
                    >
                        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                </div>

                <div className="mt-4 flex flex-col gap-3 text-sm">
                    {event.publicSummary ? (
                        <p className="leading-relaxed text-foreground">{event.publicSummary}</p>
                    ) : (
                        <p className="text-muted-foreground">
                            No additional public summary provided.
                        </p>
                    )}

                    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                        <div className="flex items-center gap-2">
                            <CalendarClock
                                className="size-3.5 shrink-0 text-muted-foreground"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <span className="font-mono text-foreground">
                                {formatManilaTimestamp(event.startAt)} &ndash;{" "}
                                {formatManilaTimestamp(event.endAt)}
                            </span>
                        </div>
                        {event.venue ? (
                            <div className="flex items-center gap-2">
                                <MapPin
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span className="text-foreground">{event.venue}</span>
                            </div>
                        ) : null}
                        {event.targetAudience ? (
                            <div className="flex items-center gap-2">
                                <Users
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span className="text-foreground">{event.targetAudience}</span>
                            </div>
                        ) : null}
                    </div>
                </div>
            </div>
        </div>
    );
}

export function PublicEventDetailTrigger({ event }: { event: PublicPortalEventDto }) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 shrink-0 sm:min-h-8"
                aria-label={`View details for ${event.title}`}
                onClick={() => setOpen(true)}
            >
                Details
            </Button>
            <PublicEventDetail event={open ? event : null} onClose={() => setOpen(false)} />
        </>
    );
}
