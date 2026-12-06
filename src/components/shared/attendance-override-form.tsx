"use client";

import { useState, type FormEvent } from "react";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import { apiFetch } from "@/lib/api-client";
import {
    ATTENDANCE_STATUSES,
    type AttendanceRecordDto,
    type AttendanceStatus,
    type CheckpointDto,
} from "@/lib/attendance/validation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export interface AttendanceOverrideFormProps {
    mode: "create" | "edit" | null;
    record: AttendanceRecordDto | null;
    checkpoints: CheckpointDto[];
    initialCheckpointId?: string;
    isSuperAdmin: boolean;
    isHistoricalOverride?: boolean;
    idPrefix?: string;
    onError: (msg: string | null) => void;
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}

export function AttendanceOverrideForm(props: AttendanceOverrideFormProps) {
    if (!props.mode) {
        return null;
    }
    return (
        <AttendanceOverrideFormBody
            key={`${props.mode}-${props.record?.id ?? "create"}`}
            {...props}
            mode={props.mode}
        />
    );
}

function AttendanceOverrideFormBody({
    mode,
    record,
    checkpoints,
    initialCheckpointId,
    isSuperAdmin,
    isHistoricalOverride = false,
    idPrefix = "override",
    onError,
    onClose,
    onSaved,
}: Omit<AttendanceOverrideFormProps, "mode"> & { mode: "create" | "edit" }) {
    const [checkpointId, setCheckpointId] = useState(
        initialCheckpointId || checkpoints[0]?.id || "",
    );
    const [studentIdNumber, setStudentIdNumber] = useState("");
    const [status, setStatus] = useState<AttendanceStatus>(
        mode === "edit" && record ? record.status : "PRESENT",
    );
    const [editReason, setEditReason] = useState("");
    const [saving, setSaving] = useState(false);

    const minReason = isSuperAdmin || isHistoricalOverride ? 10 : 5;

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!mode) return;
        onError(null);
        setSaving(true);
        try {
            if (mode === "create") {
                const res = await apiFetch<{ record: AttendanceRecordDto }>(
                    ROUTES.api.attendance.override,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        fallbackError: "Failed to save manual attendance entry.",
                        body: JSON.stringify({
                            checkpointId,
                            studentIdNumber: studentIdNumber.trim(),
                            status,
                            editReason: editReason.trim(),
                            ...(isSuperAdmin ? { breakGlass: true } : {}),
                        }),
                    },
                );
                if (!res.ok) {
                    onError(res.message);
                    return;
                }
                toast.success(
                    `Logged ${res.data.record.status} for ${res.data.record.studentIdNumber}.`,
                );
            } else if (record) {
                const res = await apiFetch<{ record: AttendanceRecordDto }>(
                    ROUTES.api.attendance.override,
                    {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        fallbackError: "Failed to override attendance.",
                        body: JSON.stringify({
                            recordId: record.id,
                            status,
                            editReason: editReason.trim(),
                            ...(isSuperAdmin ? { breakGlass: true } : {}),
                        }),
                    },
                );
                if (!res.ok) {
                    onError(res.message);
                    return;
                }
                toast.success(
                    `Updated ${res.data.record.studentIdNumber} to ${res.data.record.status}.`,
                );
            }

            onClose();
            await onSaved();
        } finally {
            setSaving(false);
        }
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>
                    {mode === "edit" && record
                        ? `Override Attendance — ${record.studentIdNumber} (${record.fullName})`
                        : "Manual Executive Attendance Entry"}
                </CardTitle>
                <CardDescription>
                    All manual entries and overrides require an explanation and write an immutable
                    audit entry.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <form onSubmit={handleSubmit} className="grid gap-3 md:grid-cols-4">
                    {mode === "create" ? (
                        <>
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor={`${idPrefix}-cp`} className="text-xs font-medium">
                                    Checkpoint
                                </label>
                                <select
                                    id={`${idPrefix}-cp`}
                                    value={checkpointId}
                                    onChange={(e) => setCheckpointId(e.target.value)}
                                    className="min-h-11 rounded-md border border-border bg-muted px-3 text-sm sm:min-h-10"
                                >
                                    {checkpoints.map((cp) => (
                                        <option key={cp.id} value={cp.id}>
                                            {cp.label}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex flex-col gap-1.5">
                                <label
                                    htmlFor={`${idPrefix}-student`}
                                    className="text-xs font-medium"
                                >
                                    Student ID
                                </label>
                                <Input
                                    id={`${idPrefix}-student`}
                                    placeholder="2024-01234"
                                    className="font-mono"
                                    value={studentIdNumber}
                                    onChange={(e) => setStudentIdNumber(e.target.value)}
                                    required
                                />
                            </div>
                        </>
                    ) : null}

                    <div className="flex flex-col gap-1.5">
                        <label htmlFor={`${idPrefix}-status`} className="text-xs font-medium">
                            Attendance Status
                        </label>
                        <select
                            id={`${idPrefix}-status`}
                            value={status}
                            onChange={(e) => setStatus(e.target.value as AttendanceStatus)}
                            className="min-h-11 rounded-md border border-border bg-muted px-3 text-sm sm:min-h-10"
                        >
                            {ATTENDANCE_STATUSES.map((st) => (
                                <option key={st} value={st}>
                                    {st}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div
                        className={
                            mode === "edit"
                                ? "flex flex-col gap-1.5 md:col-span-3"
                                : "flex flex-col gap-1.5"
                        }
                    >
                        <label htmlFor={`${idPrefix}-reason`} className="text-xs font-medium">
                            {isSuperAdmin ? (
                                <span className="inline-flex items-center gap-1 text-warning">
                                    <ShieldAlert
                                        className="size-3.5"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                    Break-Glass Edit Reason (min 10 chars)
                                </span>
                            ) : (
                                `Audit Reason (min ${minReason} chars)`
                            )}
                        </label>
                        <Input
                            id={`${idPrefix}-reason`}
                            placeholder="Verified in person with ID / excused letter..."
                            value={editReason}
                            onChange={(e) => setEditReason(e.target.value)}
                            required
                        />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 md:col-span-4">
                        <Button
                            type="submit"
                            disabled={saving || editReason.trim().length < minReason}
                        >
                            {saving ? "Saving..." : "Save Attendance"}
                        </Button>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            Cancel
                        </Button>
                    </div>
                </form>
            </CardContent>
        </Card>
    );
}
