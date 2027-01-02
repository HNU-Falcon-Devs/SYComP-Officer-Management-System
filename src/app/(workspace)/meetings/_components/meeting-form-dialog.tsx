"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, AlertTriangle, X } from "lucide-react";
import { toast } from "sonner";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import {
    evaluateMeetingTermWindow,
    isoToManilaDateTimeLocal,
    manilaDateTimeLocalToIso,
    type MeetingDetailDto,
    type TermDateWindow,
} from "@/app/api/meetings/_lib/validation";
import { RichTextEditor } from "@/components/editor/rich-text-editor";
import { BreakGlassModal } from "@/components/ui/break-glass-modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface MeetingFormDialogProps {
    open: boolean;
    userRole: SystemRole;
    termWindow?: TermDateWindow | null;
    initialMeeting?: MeetingDetailDto | null;
    onClose: () => void;
    onSuccess: (meeting: MeetingDetailDto) => void;
}

export function shouldCloseMeetingFormOnEscape(params: {
    key: string;
    defaultPrevented: boolean;
    saving: boolean;
    hasPendingBreakGlass: boolean;
}): boolean {
    return (
        params.key === "Escape" &&
        !params.defaultPrevented &&
        !params.saving &&
        !params.hasPendingBreakGlass
    );
}

export function MeetingFormDialog(props: MeetingFormDialogProps) {
    if (!props.open) {
        return null;
    }
    return (
        <MeetingFormDialogBody
            key={props.initialMeeting?.id ?? "create"}
            {...props}
        />
    );
}

function MeetingFormDialogBody({
    userRole,
    termWindow = null,
    initialMeeting = null,
    onClose,
    onSuccess,
}: MeetingFormDialogProps) {
    const isEdit = Boolean(initialMeeting);
    const isSuperAdmin = userRole === "SUPER_ADMIN";

    const [title, setTitle] = useState(initialMeeting?.title ?? "");
    const [startLocal, setStartLocal] = useState(
        isoToManilaDateTimeLocal(initialMeeting?.scheduledStartAt),
    );
    const [endLocal, setEndLocal] = useState(
        isoToManilaDateTimeLocal(initialMeeting?.scheduledEndAt),
    );
    const [locationOrLink, setLocationOrLink] = useState(initialMeeting?.locationOrLink ?? "");
    const [agendaHtml, setAgendaHtml] = useState(initialMeeting?.agendaHtml ?? "");
    const [saving, setSaving] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const windowCheck = evaluateMeetingTermWindow(termWindow, { startLocal, endLocal });
    const outsideLabel =
        windowCheck.startOutside && windowCheck.endOutside
            ? "Scheduled start and end dates fall"
            : windowCheck.startOutside
              ? "Scheduled start date falls"
              : "Scheduled end date falls";
    const [pendingBreakGlass, setPendingBreakGlass] = useState<{
        actionLabel: "MEETING_CREATED" | "MEETING_UPDATED";
        payload: {
            title: string;
            scheduledStartAt: string;
            scheduledEndAt: string | null;
            locationOrLink: string | null;
            agendaHtml: string | null;
        };
    } | null>(null);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (
                shouldCloseMeetingFormOnEscape({
                    key: event.key,
                    defaultPrevented: event.defaultPrevented,
                    saving,
                    hasPendingBreakGlass: Boolean(pendingBreakGlass),
                })
            ) {
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose, pendingBreakGlass, saving]);

    async function submitMeeting(
        meetingPayload: {
            title: string;
            scheduledStartAt: string;
            scheduledEndAt: string | null;
            locationOrLink: string | null;
            agendaHtml: string | null;
        },
        breakGlassReason?: string,
    ) {
        setErrorMsg(null);
        setSaving(true);
        try {
            const url = isEdit
                ? `${ROUTES.api.meetings}/${initialMeeting!.id}`
                : ROUTES.api.meetings;
            const method = isEdit ? "PATCH" : "POST";

            const res = await fetch(url, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...meetingPayload,
                    ...(breakGlassReason
                        ? { breakGlass: true, reason: breakGlassReason }
                        : {}),
                }),
            });

            const payload = (await res.json()) as {
                data?: { meeting: MeetingDetailDto };
                error?: { message?: string };
            };
            if (!res.ok || !payload.data?.meeting) {
                setErrorMsg(payload.error?.message ?? "Failed to save officer meeting.");
                return;
            }
            toast.success(isEdit ? "Officer meeting updated." : "Officer meeting scheduled.");
            setPendingBreakGlass(null);
            onSuccess(payload.data.meeting);
        } catch {
            setErrorMsg("Network error while saving officer meeting. Please try again.");
        } finally {
            setSaving(false);
        }
    }

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setErrorMsg(null);

        const startIso = manilaDateTimeLocalToIso(startLocal);
        if (!startIso) {
            setErrorMsg("Provide a valid scheduled start date and time (PHT).");
            return;
        }
        const endIso = endLocal.trim() ? manilaDateTimeLocalToIso(endLocal) : null;
        if (endLocal.trim() && !endIso) {
            setErrorMsg("Provide a valid scheduled end date and time (PHT).");
            return;
        }
        if (endIso && new Date(endIso).getTime() < new Date(startIso).getTime()) {
            setErrorMsg("Scheduled end time must be on or after start time.");
            return;
        }

        const meetingPayload = {
            title: title.trim(),
            scheduledStartAt: startIso,
            scheduledEndAt: endIso,
            locationOrLink: locationOrLink.trim() || null,
            agendaHtml: agendaHtml.trim() || null,
        };

        if (isSuperAdmin) {
            setPendingBreakGlass({
                actionLabel: isEdit ? "MEETING_UPDATED" : "MEETING_CREATED",
                payload: meetingPayload,
            });
            return;
        }

        await submitMeeting(meetingPayload);
    }

    return (
        <>
            <div
                className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/30 p-0 md:items-center md:p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="meeting-form-title"
            >
            <div
                className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-[14px] border border-border bg-card p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:rounded-[14px] md:pb-5"
                style={{ boxShadow: "var(--shadow-overlay-md)" }}
            >
                <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
                    <div>
                        <h2 id="meeting-form-title" className="text-base font-semibold">
                            {isEdit ? "Edit Meeting Details & Agenda" : "Schedule Officer Meeting"}
                        </h2>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                            All meeting times are entered in Asia/Manila (PHT) and stored in UTC.
                            {termWindow ? (
                                <>
                                    {" "}
                                    Term{" "}
                                    <span className="font-mono text-foreground">
                                        {termWindow.code}
                                    </span>{" "}
                                    window:{" "}
                                    <span className="font-mono text-foreground">
                                        {termWindow.startDate}
                                    </span>{" "}
                                    to{" "}
                                    <span className="font-mono text-foreground">
                                        {termWindow.endDate}
                                    </span>{" "}
                                    (PHT).
                                </>
                            ) : null}
                        </p>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={saving}
                        aria-label="Close meeting dialog"
                        onClick={onClose}
                    >
                        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                </div>

                {errorMsg && !pendingBreakGlass ? (
                    <div
                        role="alert"
                        aria-live="polite"
                        className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm font-medium text-destructive"
                    >
                        <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                        <span>{errorMsg}</span>
                    </div>
                ) : null}

                <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="meeting-title-input" className="text-xs font-medium">
                            Meeting Title
                        </label>
                        <Input
                            id="meeting-title-input"
                            required
                            maxLength={200}
                            disabled={saving}
                            placeholder="e.g., 1st General Officers Assembly"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="meeting-start-input" className="text-xs font-medium">
                                Scheduled Start (PHT)
                            </label>
                            <Input
                                id="meeting-start-input"
                                type="datetime-local"
                                required
                                disabled={saving}
                                className="font-mono text-xs"
                                value={startLocal}
                                onChange={(e) => setStartLocal(e.target.value)}
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="meeting-end-input" className="text-xs font-medium">
                                Scheduled End (PHT, Optional)
                            </label>
                            <Input
                                id="meeting-end-input"
                                type="datetime-local"
                                disabled={saving}
                                className="font-mono text-xs"
                                value={endLocal}
                                onChange={(e) => setEndLocal(e.target.value)}
                            />
                        </div>
                    </div>

                    {termWindow && windowCheck.outside ? (
                        <div
                            role="status"
                            aria-live="polite"
                            className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-foreground"
                        >
                            <AlertTriangle
                                className="mt-0.5 size-4 shrink-0 text-warning"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <p className="leading-relaxed">
                                <span className="font-medium text-warning">
                                    Outside active term window:
                                </span>{" "}
                                {outsideLabel} outside{" "}
                                <span className="font-mono font-medium">{termWindow.code}</span> (
                                <span className="font-mono">{termWindow.startDate}</span> to{" "}
                                <span className="font-mono">{termWindow.endDate}</span>). You can
                                still save this meeting during rollover grace periods.
                            </p>
                        </div>
                    ) : null}

                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="meeting-location-input" className="text-xs font-medium">
                            Location or Video Link (Optional)
                        </label>
                        <Input
                            id="meeting-location-input"
                            maxLength={255}
                            disabled={saving}
                            placeholder="e.g., CCS Faculty Room / Google Meet link"
                            value={locationOrLink}
                            onChange={(e) => setLocationOrLink(e.target.value)}
                        />
                    </div>

                    <RichTextEditor
                        id="meeting-agenda-editor"
                        label="Meeting Agenda (Optional)"
                        value={agendaHtml}
                        onChange={setAgendaHtml}
                        disabled={saving}
                        placeholder="Outline meeting agenda items and discussion topics..."
                    />

                    <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            disabled={saving || title.trim().length < 2 || !startLocal}
                        >
                            {saving
                                ? "Saving..."
                                : isEdit
                                  ? "Save Changes"
                                  : "Schedule Meeting"}
                        </Button>
                    </div>
                </form>
            </div>
        </div>
            <BreakGlassModal
                open={Boolean(pendingBreakGlass)}
                actionLabel={pendingBreakGlass?.actionLabel ?? ""}
                targetLabel={title.trim() || initialMeeting?.title || "New Officer Meeting"}
                submitting={saving}
                error={pendingBreakGlass ? errorMsg : null}
                onCancel={() => {
                    if (!saving) {
                        setErrorMsg(null);
                        setPendingBreakGlass(null);
                    }
                }}
                onConfirm={(reason) =>
                    pendingBreakGlass ? submitMeeting(pendingBreakGlass.payload, reason) : undefined
                }
            />
        </>
    );
}
