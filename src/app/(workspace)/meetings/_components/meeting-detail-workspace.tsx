"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
    ArrowLeft,
    Ban,
    CheckCheck,
    Download,
    FileUp,
    Link2,
    Lock,
    MapPin,
    Pencil,
    PlayCircle,
    Plus,
    ShieldAlert,
    UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { apiFetch } from "@/lib/api-client";
import {
    ATTENDANCE_DEFAULT_LIMIT,
    type AttendanceRecordDto,
    type CheckpointDto,
} from "@/lib/attendance/validation";
import type {
    ActiveDocumentTypeOption,
    DocumentDto,
    DocumentTermOption,
} from "@/lib/drive/validation";
import type { MeetingDetailDto } from "@/app/api/meetings/_lib/validation";
import { BreakGlassDialog } from "@/app/(workspace)/documents/_components/break-glass-dialog";
import { DocumentDetailDrawer } from "@/app/(workspace)/documents/_components/document-detail-drawer";
import { DocumentUploadDialog } from "@/app/(workspace)/documents/_components/document-upload-dialog";
import { AttendanceOverrideForm } from "@/components/shared/attendance-override-form";
import { AttendanceBadge, CheckpointManager } from "@/components/shared/checkpoint-manager";
import { DocumentsTable } from "@/components/shared/documents-table";
import { ErrorAlert } from "@/components/shared/error-alert";
import { PaginationBar } from "@/components/shared/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MeetingFormDialog } from "./meeting-form-dialog";
import { MeetingRichTextEditor, SafeRichTextDisplay } from "./meeting-rich-text-editor";
import { MeetingStatusBadge } from "./meeting-status-badge";

interface MeetingDetailWorkspaceProps {
    userRole: SystemRole;
    hasActiveAppointment: boolean;
    initialMeeting: MeetingDetailDto;
    initialCheckpoints: CheckpointDto[];
    initialAttendance: AttendanceRecordDto[];
    initialAttendanceTotal: number;
    initialDocuments: DocumentDto[];
    documentTypes: ActiveDocumentTypeOption[];
    activeTerm: DocumentTermOption | null;
    driveShareMode: "domain" | "unlisted";
    maxUploadSizeBytes: number;
}

export function MeetingDetailWorkspace({
    userRole,
    hasActiveAppointment,
    initialMeeting,
    initialCheckpoints,
    initialAttendance,
    initialAttendanceTotal,
    initialDocuments,
    documentTypes,
    activeTerm,
    driveShareMode,
    maxUploadSizeBytes,
}: MeetingDetailWorkspaceProps) {
    const canManage = userRole === "EXECUTIVE" || userRole === "SUPER_ADMIN";
    const isSuperAdmin = userRole === "SUPER_ADMIN";

    const [meeting, setMeeting] = useState<MeetingDetailDto>(initialMeeting);
    const [checkpoints, setCheckpoints] = useState<CheckpointDto[]>(initialCheckpoints);
    const [attendance, setAttendance] = useState<AttendanceRecordDto[]>(initialAttendance);
    const [attendanceTotal, setAttendanceTotal] = useState(initialAttendanceTotal);
    const [attendancePage, setAttendancePage] = useState(1);
    const [docs, setDocs] = useState<DocumentDto[]>(initialDocuments);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const bundleAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        return () => {
            bundleAbortRef.current?.abort();
        };
    }, []);

    // Edit details & agenda modal
    const [editOpen, setEditOpen] = useState(false);

    // Cancel modal / reason
    const [cancelOpen, setCancelOpen] = useState(false);
    const [cancelReason, setCancelReason] = useState("");
    const [savingTransition, setSavingTransition] = useState(false);

    // Super Admin break-glass dialog for one-click transitions
    const [bgTransition, setBgTransition] = useState<{
        actionLabel: string;
        status: "ONGOING" | "COMPLETED";
    } | null>(null);

    // Minutes editor
    const [editingMinutes, setEditingMinutes] = useState(false);
    const [minutesDraft, setMinutesDraft] = useState(initialMeeting.minutesHtml ?? "");
    const [minutesBgReason, setMinutesBgReason] = useState("");
    const [savingMinutes, setSavingMinutes] = useState(false);

    // Officer Attendance Checkpoints & Manual Override
    const [showAddCp, setShowAddCp] = useState(false);
    const [overrideMode, setOverrideMode] = useState<"create" | "edit" | null>(null);
    const [overrideRecord, setOverrideRecord] = useState<AttendanceRecordDto | null>(null);

    // Documents (reusing M4A /api/documents/*)
    const [uploadMode, setUploadMode] = useState<"upload" | "external" | null>(null);
    const [selectedDoc, setSelectedDoc] = useState<DocumentDto | null>(null);

    const isLocked =
        meeting.academicTerm.status === "CLOSED" ||
        meeting.status === "COMPLETED" ||
        meeting.status === "CANCELLED";
    const canMutate = !isLocked;
    const canManageMutate = canManage && canMutate;
    const canOverrideAttendance = canManage && meeting.status !== "CANCELLED";
    const isHistoricalAttendanceOverride =
        meeting.status === "COMPLETED" || meeting.academicTerm.status === "CLOSED";
    const canOpenCheckpoint =
        meeting.status === "SCHEDULED" || meeting.status === "ONGOING";

    const canEditMinutes =
        !isLocked &&
        (userRole === "SUPER_ADMIN" ||
            userRole === "EXECUTIVE" ||
            (userRole === "OFFICER" && hasActiveAppointment));

    const loadAttendancePage = useCallback(
        async (targetPage: number, signal?: AbortSignal) => {
            const recRes = await apiFetch<{
                items: AttendanceRecordDto[];
                pagination: { page: number; total: number };
            }>(
                `${ROUTES.api.attendance.records}?${new URLSearchParams({
                    meetingId: meeting.id,
                    page: String(targetPage),
                    limit: String(ATTENDANCE_DEFAULT_LIMIT),
                }).toString()}`,
                { signal, fallbackError: "Failed to load officer attendance records." },
            );
            if (!recRes.ok) {
                if (!recRes.aborted) {
                    setErrorMsg(recRes.message);
                }
                return;
            }
            setAttendance(recRes.data.items);
            setAttendancePage(recRes.data.pagination.page);
            setAttendanceTotal(recRes.data.pagination.total);
        },
        [meeting.id],
    );

    const refreshMeetingBundle = useCallback(
        async (targetAttendancePage = attendancePage) => {
            bundleAbortRef.current?.abort();
            const controller = new AbortController();
            bundleAbortRef.current = controller;

            const [bundleRes] = await Promise.all([
                apiFetch<{
                    meeting: MeetingDetailDto;
                    checkpoints: CheckpointDto[];
                    documents: DocumentDto[];
                }>(`${ROUTES.api.meetings}/${meeting.id}`, {
                    signal: controller.signal,
                    fallbackError: "Failed to refresh meeting data.",
                }),
                loadAttendancePage(targetAttendancePage, controller.signal),
            ]);

            if (!bundleRes.ok) {
                if (!bundleRes.aborted) {
                    setErrorMsg(bundleRes.message);
                }
                return;
            }
            setMeeting(bundleRes.data.meeting);
            setCheckpoints(bundleRes.data.checkpoints);
            setDocs(bundleRes.data.documents);
        },
        [attendancePage, loadAttendancePage, meeting.id],
    );

    async function runStatusTransition(
        nextStatus: "ONGOING" | "COMPLETED" | "CANCELLED",
        reason?: string,
    ) {
        setErrorMsg(null);
        setSavingTransition(true);
        try {
            const res = await apiFetch<{ meeting: MeetingDetailDto }>(
                `${ROUTES.api.meetings}/${meeting.id}`,
                {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    fallbackError: "Failed to update meeting status.",
                    body: JSON.stringify({
                        status: nextStatus,
                        ...(reason ? { reason } : {}),
                        ...(isSuperAdmin ? { breakGlass: true } : {}),
                    }),
                },
            );
            if (!res.ok || !res.data.meeting) {
                setErrorMsg(res.ok ? "Failed to update meeting status." : res.message);
                return;
            }
            setMeeting(res.data.meeting);
            setBgTransition(null);
            setCancelOpen(false);
            setCancelReason("");
            toast.success(`Meeting status updated to ${nextStatus}.`);
        } finally {
            setSavingTransition(false);
        }
    }

    async function handleSaveMinutes(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setErrorMsg(null);
        if (isSuperAdmin && minutesBgReason.trim().length < 10) {
            setErrorMsg("Super Admin break-glass override requires at least 10 characters.");
            return;
        }
        setSavingMinutes(true);
        try {
            const res = await apiFetch<{ meeting: MeetingDetailDto }>(
                `${ROUTES.api.meetings}/${meeting.id}/minutes`,
                {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    fallbackError: "Failed to save meeting minutes.",
                    body: JSON.stringify({
                        minutesHtml: minutesDraft.trim() || null,
                        ...(isSuperAdmin
                            ? { breakGlass: true, reason: minutesBgReason.trim() }
                            : {}),
                    }),
                },
            );
            if (!res.ok || !res.data.meeting) {
                setErrorMsg(res.ok ? "Failed to save meeting minutes." : res.message);
                return;
            }
            setMeeting(res.data.meeting);
            setMinutesDraft(res.data.meeting.minutesHtml ?? "");
            setMinutesBgReason("");
            setEditingMinutes(false);
            toast.success("Minutes of Meeting saved.");
        } finally {
            setSavingMinutes(false);
        }
    }

    const minCancelLen = isSuperAdmin ? 10 : 5;
    const exportHref = `${ROUTES.api.attendance.export}?${new URLSearchParams({ meetingId: meeting.id }).toString()}`;

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3">
                <Link
                    href={ROUTES.workspace.meetings}
                    className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Back to Officer Meetings</span>
                </Link>

                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <MeetingStatusBadge status={meeting.status} />
                            <Badge variant="neutral" className="font-mono">
                                {meeting.academicTerm.code}
                            </Badge>
                        </div>
                        <h1 className="text-2xl font-semibold tracking-tight">{meeting.title}</h1>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            <span className="font-mono">
                                Start: {formatManilaTimestamp(meeting.scheduledStartAt)}
                            </span>
                            {meeting.scheduledEndAt ? (
                                <span className="font-mono">
                                    End: {formatManilaTimestamp(meeting.scheduledEndAt)}
                                </span>
                            ) : null}
                            {meeting.locationOrLink ? (
                                <span className="inline-flex items-center gap-1 text-foreground">
                                    <MapPin className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                    {meeting.locationOrLink}
                                </span>
                            ) : null}
                        </div>
                    </div>

                    {canManageMutate ? (
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setEditOpen(true)}
                            >
                                <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Edit Details</span>
                            </Button>
                            {meeting.status === "SCHEDULED" ? (
                                <>
                                    <Button
                                        type="button"
                                        size="sm"
                                        disabled={savingTransition}
                                        onClick={() => {
                                            if (isSuperAdmin) {
                                                setErrorMsg(null);
                                                setBgTransition({
                                                    actionLabel: "MEETING_STARTED",
                                                    status: "ONGOING",
                                                });
                                            } else {
                                                void runStatusTransition("ONGOING");
                                            }
                                        }}
                                    >
                                        <PlayCircle
                                            className="size-3.5"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                        <span>Start Meeting</span>
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="destructive"
                                        size="sm"
                                        disabled={savingTransition}
                                        onClick={() => setCancelOpen((v) => !v)}
                                    >
                                        <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                        <span>Cancel Meeting</span>
                                    </Button>
                                </>
                            ) : null}
                            {meeting.status === "ONGOING" ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={savingTransition}
                                    onClick={() => {
                                        if (isSuperAdmin) {
                                            setErrorMsg(null);
                                            setBgTransition({
                                                actionLabel: "MEETING_COMPLETED",
                                                status: "COMPLETED",
                                            });
                                        } else {
                                            void runStatusTransition("COMPLETED");
                                        }
                                    }}
                                >
                                    <CheckCheck
                                        className="size-3.5"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                    <span>Complete Meeting</span>
                                </Button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </div>

            {isLocked ? (
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground">
                    <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span>
                        Read-only record: this meeting is{" "}
                        {meeting.academicTerm.status === "CLOSED"
                            ? "in a closed academic term"
                            : meeting.status.toLowerCase()}
                        . Details, minutes, checkpoints, and documents are permanently locked.
                    </span>
                </div>
            ) : null}

            {!bgTransition ? <ErrorAlert message={errorMsg} /> : null}

            {canManageMutate && cancelOpen && meeting.status === "SCHEDULED" ? (
                <Card>
                    <CardHeader>
                        <CardTitle>Cancel Officer Meeting</CardTitle>
                        <CardDescription>
                            Provide a mandatory cancellation reason ({minCancelLen}+ characters).
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                void runStatusTransition("CANCELLED", cancelReason.trim());
                            }}
                            className="flex flex-col gap-3"
                        >
                            <Input
                                aria-label="Cancellation reason"
                                required
                                placeholder="Explain why this officer meeting is being cancelled..."
                                value={cancelReason}
                                onChange={(e) => setCancelReason(e.target.value)}
                            />
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    type="submit"
                                    variant="destructive"
                                    size="sm"
                                    disabled={
                                        savingTransition || cancelReason.trim().length < minCancelLen
                                    }
                                >
                                    {savingTransition ? "Cancelling..." : "Confirm Cancellation"}
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setCancelOpen(false)}
                                >
                                    Keep Meeting
                                </Button>
                            </div>
                        </form>
                    </CardContent>
                </Card>
            ) : null}

            <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                    <CardHeader>
                        <CardTitle>Agenda</CardTitle>
                        <CardDescription>
                            Executive-authored meeting agenda (sanitized HTML).
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <SafeRichTextDisplay
                            html={meeting.agendaHtml}
                            emptyLabel="No agenda has been added to this meeting yet."
                        />
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle>Minutes of Meeting</CardTitle>
                            <CardDescription>
                                Editable by active Officers or Executives until completed.
                            </CardDescription>
                        </div>
                        {canEditMinutes && !editingMinutes ? (
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                    setMinutesDraft(meeting.minutesHtml ?? "");
                                    setEditingMinutes(true);
                                }}
                            >
                                <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>{meeting.hasMinutes ? "Edit Minutes" : "Write Minutes"}</span>
                            </Button>
                        ) : null}
                    </CardHeader>
                    <CardContent>
                        {editingMinutes ? (
                            <form onSubmit={handleSaveMinutes} className="flex flex-col gap-3">
                                <MeetingRichTextEditor
                                    id="meeting-minutes-editor"
                                    label="Minutes Content"
                                    value={minutesDraft}
                                    onChange={setMinutesDraft}
                                    disabled={savingMinutes}
                                    placeholder="<p>Summary of decisions and action items...</p>"
                                />
                                {isSuperAdmin ? (
                                    <div className="flex flex-col gap-1.5 rounded-md border border-warning/30 bg-warning/10 p-3">
                                        <label
                                            htmlFor="minutes-bg-reason"
                                            className="flex items-center gap-1.5 text-xs font-medium text-warning"
                                        >
                                            <ShieldAlert
                                                className="size-3.5"
                                                strokeWidth={1.75}
                                                aria-hidden="true"
                                            />
                                            Super Admin Break-Glass Reason (min 10 chars)
                                        </label>
                                        <Input
                                            id="minutes-bg-reason"
                                            required
                                            value={minutesBgReason}
                                            onChange={(e) => setMinutesBgReason(e.target.value)}
                                            placeholder="Reason for updating meeting minutes..."
                                        />
                                    </div>
                                ) : null}
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        type="submit"
                                        size="sm"
                                        disabled={
                                            savingMinutes ||
                                            (isSuperAdmin && minutesBgReason.trim().length < 10)
                                        }
                                    >
                                        {savingMinutes ? "Saving..." : "Save Minutes"}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={savingMinutes}
                                        onClick={() => setEditingMinutes(false)}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </form>
                        ) : (
                            <SafeRichTextDisplay
                                html={meeting.minutesHtml}
                                emptyLabel="No Minutes of Meeting have been recorded yet."
                            />
                        )}
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle>Officer Attendance (OFFICERS ONLY)</CardTitle>
                        <CardDescription>
                            Dynamic checkpoints and attendance logs restricted strictly to active
                            Officers &amp; Executives.
                        </CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <a
                            href={exportHref}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border bg-secondary px-3 text-xs font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-9"
                        >
                            <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                            <span>Export CSV</span>
                        </a>
                        {canManageMutate ? (
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setShowAddCp((v) => !v)}
                            >
                                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Add Checkpoint</span>
                            </Button>
                        ) : null}
                        {canOverrideAttendance ? (
                            <Button
                                type="button"
                                size="sm"
                                disabled={checkpoints.length === 0}
                                onClick={() => {
                                    setOverrideMode("create");
                                    setOverrideRecord(null);
                                }}
                            >
                                <UserPlus
                                    className="size-3.5"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Manual Entry</span>
                            </Button>
                        ) : null}
                    </div>
                </CardHeader>

                <CardContent className="flex flex-col gap-4">
                    <CheckpointManager
                        parentKind="MEETING"
                        parentId={meeting.id}
                        checkpoints={checkpoints}
                        canManage={canManage}
                        canCreateCheckpoint={canManageMutate}
                        canOpenCheckpoint={canManageMutate && canOpenCheckpoint}
                        isSuperAdmin={isSuperAdmin}
                        showAddForm={showAddCp}
                        onToggleAddForm={setShowAddCp}
                        onError={setErrorMsg}
                        onMutated={() => refreshMeetingBundle()}
                        openBlockedReason="Checkpoints cannot be opened for completed or cancelled meetings."
                        emptyMessage="No officer attendance checkpoints configured for this meeting yet."
                    />

                    {canOverrideAttendance ? (
                        <AttendanceOverrideForm
                            mode={overrideMode}
                            record={overrideRecord}
                            checkpoints={checkpoints}
                            initialCheckpointId={checkpoints[0]?.id}
                            isSuperAdmin={isSuperAdmin}
                            isHistoricalOverride={isHistoricalAttendanceOverride}
                            idPrefix="mtg-ovr"
                            onError={setErrorMsg}
                            onClose={() => {
                                setOverrideMode(null);
                                setOverrideRecord(null);
                            }}
                            onSaved={() => refreshMeetingBundle()}
                        />
                    ) : null}

                    {attendance.length === 0 ? (
                        <p className="py-4 text-center text-sm text-muted-foreground">
                            No officer attendance records logged yet.
                        </p>
                    ) : (
                        <div className="overflow-hidden rounded-lg border border-border">
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                                    <thead>
                                        <tr className="border-b border-border bg-muted/60 text-xs font-medium text-muted-foreground">
                                            <th className="px-4 py-2.5">Officer</th>
                                            <th className="px-4 py-2.5">Checkpoint</th>
                                            <th className="px-4 py-2.5">Status</th>
                                            <th className="px-4 py-2.5">Recorded (PHT)</th>
                                            {canOverrideAttendance ? (
                                                <th className="px-4 py-2.5 text-right">Edit</th>
                                            ) : null}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                        {attendance.map((rec) => (
                                            <tr key={rec.id} className="hover:bg-muted/30">
                                                <td className="px-4 py-2.5">
                                                    <div className="font-medium text-foreground">
                                                        {rec.fullName}
                                                    </div>
                                                    <div className="font-mono text-xs text-muted-foreground">
                                                        {rec.studentIdNumber}
                                                    </div>
                                                </td>
                                                <td className="px-4 py-2.5 text-xs text-foreground">
                                                    {rec.checkpointLabel}
                                                </td>
                                                <td className="px-4 py-2.5">
                                                    <AttendanceBadge status={rec.status} />
                                                </td>
                                                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                                                    {formatManilaTimestamp(rec.recordedAt)}
                                                </td>
                                                {canOverrideAttendance ? (
                                                    <td className="px-4 py-2.5 text-right">
                                                        <Button
                                                            type="button"
                                                            variant="secondary"
                                                            size="sm"
                                                            onClick={() => {
                                                                setOverrideMode("edit");
                                                                setOverrideRecord(rec);
                                                            }}
                                                        >
                                                            Override
                                                        </Button>
                                                    </td>
                                                ) : null}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <PaginationBar
                                page={attendancePage}
                                limit={ATTENDANCE_DEFAULT_LIMIT}
                                total={attendanceTotal}
                                itemLabel="records"
                                onPageChange={(nextPage) => void loadAttendancePage(nextPage)}
                            />
                        </div>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle>Minutes &amp; Attachments</CardTitle>
                        <CardDescription>
                            Files uploaded here route automatically to{" "}
                            <span className="font-mono text-xs">
                                {meeting.academicTerm.name} / Minutes / General
                            </span>
                            .
                        </CardDescription>
                    </div>
                    {canMutate ? (
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setUploadMode("external")}
                            >
                                <Link2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Link Drive URL</span>
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                onClick={() => setUploadMode("upload")}
                            >
                                <FileUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Upload Minutes</span>
                            </Button>
                        </div>
                    ) : null}
                </CardHeader>

                <CardContent className="p-0">
                    <DocumentsTable
                        items={docs}
                        emptyMessage="No minutes or attachment files linked to this meeting yet."
                        onSelectDocument={setSelectedDoc}
                    />
                </CardContent>
            </Card>

            <MeetingFormDialog
                open={editOpen}
                userRole={userRole}
                initialMeeting={meeting}
                onClose={() => setEditOpen(false)}
                onSuccess={(updated) => {
                    setEditOpen(false);
                    setMeeting(updated);
                }}
            />

            <BreakGlassDialog
                open={Boolean(bgTransition)}
                actionLabel={bgTransition?.actionLabel ?? ""}
                targetLabel={meeting.title}
                submitting={savingTransition}
                error={errorMsg}
                onCancel={() => {
                    setBgTransition(null);
                    setErrorMsg(null);
                }}
                onConfirm={(reason) => {
                    if (!bgTransition) return;
                    return runStatusTransition(bgTransition.status, reason);
                }}
            />

            <DocumentUploadDialog
                open={uploadMode !== null}
                initialMode={uploadMode ?? "upload"}
                documentTypes={documentTypes}
                activeTerm={activeTerm}
                lockedMeeting={{
                    id: meeting.id,
                    title: meeting.title,
                    status: meeting.status,
                    academicTermCode: meeting.academicTerm.code,
                    academicTermName: meeting.academicTerm.name,
                    academicTermStatus: meeting.academicTerm.status,
                }}
                defaultDocTypeSlug="minutes"
                maxUploadSizeBytes={maxUploadSizeBytes}
                onClose={() => setUploadMode(null)}
                onSuccess={() => {
                    setUploadMode(null);
                    void refreshMeetingBundle();
                }}
            />

            <DocumentDetailDrawer
                document={selectedDoc}
                userRole={userRole}
                driveShareMode={driveShareMode}
                onClose={() => setSelectedDoc(null)}
                onUpdated={(updated) => {
                    setSelectedDoc(updated);
                    setDocs((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
                }}
            />
        </div>
    );
}
