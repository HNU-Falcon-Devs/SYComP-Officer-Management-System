"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import {
    CalendarClock,
    Check,
    ClockAlert,
    FileCheck,
    Lock,
    QrCode,
    Radio,
    X,
} from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import { apiFetch } from "@/lib/api-client";
import {
    CHECKPOINT_AUDIENCE_SCOPES,
    type AttendanceStatus,
    type CheckpointAudienceScope,
    type CheckpointDto,
} from "@/lib/attendance/validation";
import { BreakGlassDialog } from "@/app/(workspace)/documents/_components/break-glass-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function CheckpointBadge({ status }: { status: CheckpointDto["status"] }) {
    if (status === "OPEN") {
        return (
            <Badge variant="success">
                <Radio className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                OPEN
            </Badge>
        );
    }
    if (status === "CLOSED") {
        return (
            <Badge variant="neutral">
                <Lock className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                CLOSED
            </Badge>
        );
    }
    return (
        <Badge variant="neutral">
            <CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            SCHEDULED
        </Badge>
    );
}

export function AttendanceBadge({ status }: { status: AttendanceStatus }) {
    if (status === "PRESENT") {
        return (
            <Badge variant="success">
                <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                PRESENT
            </Badge>
        );
    }
    if (status === "LATE") {
        return (
            <Badge variant="warning">
                <ClockAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                LATE
            </Badge>
        );
    }
    if (status === "EXCUSED") {
        return (
            <Badge variant="info">
                <FileCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                EXCUSED
            </Badge>
        );
    }
    return (
        <Badge variant="destructive">
            <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            ABSENT
        </Badge>
    );
}

type PendingCheckpointAction =
    | {
          kind: "create";
          label: string;
          audienceScope: CheckpointAudienceScope;
          sortOrder: number;
      }
    | {
          kind: "toggle";
          checkpoint: CheckpointDto;
          nextStatus: "OPEN" | "CLOSED";
      };

export interface CheckpointManagerProps {
    parentKind: "EVENT" | "MEETING";
    parentId: string;
    checkpoints: CheckpointDto[];
    canManage: boolean;
    canCreateCheckpoint: boolean;
    canOpenCheckpoint: boolean;
    isSuperAdmin: boolean;
    showAddForm: boolean;
    onToggleAddForm: (open: boolean) => void;
    onError: (msg: string | null) => void;
    onMutated: () => Promise<void> | void;
    openBlockedReason?: string;
    emptyMessage?: string;
}

export function CheckpointManager({
    parentKind,
    parentId,
    checkpoints,
    canManage,
    canCreateCheckpoint,
    canOpenCheckpoint,
    isSuperAdmin,
    showAddForm,
    onToggleAddForm,
    onError,
    onMutated,
    openBlockedReason = "Checkpoints cannot be opened in the current lifecycle status.",
    emptyMessage = "No checkpoints configured yet.",
}: CheckpointManagerProps) {
    const [cpLabel, setCpLabel] = useState("");
    const [cpScope, setCpScope] = useState<CheckpointAudienceScope>(
        parentKind === "MEETING" ? "OFFICERS_ONLY" : "ALL",
    );
    const [cpSort, setCpSort] = useState("1");
    const [savingCp, setSavingCp] = useState(false);
    const [togglingCpId, setTogglingCpId] = useState<string | null>(null);
    const [pendingAction, setPendingAction] = useState<PendingCheckpointAction | null>(null);
    const [bgSubmitting, setBgSubmitting] = useState(false);
    const [bgError, setBgError] = useState<string | null>(null);

    async function executeCreate(
        label: string,
        audienceScope: CheckpointAudienceScope,
        sortOrder: number,
        breakGlassReason?: string,
    ): Promise<boolean> {
        onError(null);
        setSavingCp(true);
        try {
            const res = await apiFetch<{ checkpoint: CheckpointDto }>(
                ROUTES.api.attendance.checkpoints,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    fallbackError: "Failed to create checkpoint.",
                    body: JSON.stringify({
                        ...(parentKind === "EVENT"
                            ? { eventId: parentId, audienceScope }
                            : { meetingId: parentId, audienceScope: "OFFICERS_ONLY" }),
                        label,
                        sortOrder,
                        ...(breakGlassReason
                            ? { breakGlass: true, reason: breakGlassReason }
                            : {}),
                    }),
                },
            );
            if (!res.ok) {
                if (breakGlassReason) {
                    setBgError(res.message);
                } else {
                    onError(res.message);
                }
                return false;
            }
            toast.success(`Checkpoint "${res.data.checkpoint.label}" created.`);
            setCpLabel("");
            onToggleAddForm(false);
            await onMutated();
            return true;
        } finally {
            setSavingCp(false);
        }
    }

    async function executeToggle(
        cp: CheckpointDto,
        nextStatus: "OPEN" | "CLOSED",
        breakGlassReason?: string,
    ): Promise<boolean> {
        onError(null);
        setTogglingCpId(cp.id);
        try {
            const res = await apiFetch<{ checkpoint: CheckpointDto }>(
                `${ROUTES.api.attendance.checkpoints}/${cp.id}`,
                {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    fallbackError: "Failed to update checkpoint status.",
                    body: JSON.stringify({
                        status: nextStatus,
                        ...(breakGlassReason
                            ? { breakGlass: true, reason: breakGlassReason }
                            : {}),
                    }),
                },
            );
            if (!res.ok) {
                if (breakGlassReason) {
                    setBgError(res.message);
                } else {
                    onError(res.message);
                }
                return false;
            }
            toast.success(`Checkpoint "${cp.label}" is now ${nextStatus}.`);
            await onMutated();
            return true;
        } finally {
            setTogglingCpId(null);
        }
    }

    function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const label = cpLabel.trim();
        if (!label) return;
        const audienceScope = parentKind === "MEETING" ? "OFFICERS_ONLY" : cpScope;
        const sortOrder = Number(cpSort) || 1;

        if (isSuperAdmin) {
            setBgError(null);
            setPendingAction({ kind: "create", label, audienceScope, sortOrder });
            return;
        }
        void executeCreate(label, audienceScope, sortOrder);
    }

    function handleToggleClick(cp: CheckpointDto, nextStatus: "OPEN" | "CLOSED") {
        if (isSuperAdmin) {
            setBgError(null);
            setPendingAction({ kind: "toggle", checkpoint: cp, nextStatus });
            return;
        }
        void executeToggle(cp, nextStatus);
    }

    async function handleBreakGlassConfirm(reason: string) {
        if (!pendingAction) return;
        setBgError(null);
        setBgSubmitting(true);
        try {
            const ok =
                pendingAction.kind === "create"
                    ? await executeCreate(
                          pendingAction.label,
                          pendingAction.audienceScope,
                          pendingAction.sortOrder,
                          reason,
                      )
                    : await executeToggle(
                          pendingAction.checkpoint,
                          pendingAction.nextStatus,
                          reason,
                      );
            if (ok) {
                setPendingAction(null);
            }
        } finally {
            setBgSubmitting(false);
        }
    }

    const inputPrefix = parentKind === "EVENT" ? "hub-cp" : "mtg-cp";

    return (
        <>
            {canCreateCheckpoint && showAddForm ? (
                <form
                    onSubmit={handleCreateSubmit}
                    className="grid gap-3 rounded-md border border-border bg-muted/50 p-3.5 sm:grid-cols-4"
                >
                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                        <label htmlFor={`${inputPrefix}-label`} className="text-xs font-medium">
                            Checkpoint Label
                        </label>
                        <Input
                            id={`${inputPrefix}-label`}
                            placeholder={parentKind === "EVENT" ? "AM In" : "Officer Roll Call"}
                            value={cpLabel}
                            onChange={(e) => setCpLabel(e.target.value)}
                            required
                        />
                    </div>
                    {parentKind === "EVENT" ? (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={`${inputPrefix}-scope`} className="text-xs font-medium">
                                Audience Scope
                            </label>
                            <select
                                id={`${inputPrefix}-scope`}
                                value={cpScope}
                                onChange={(e) =>
                                    setCpScope(e.target.value as CheckpointAudienceScope)
                                }
                                className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                            >
                                {CHECKPOINT_AUDIENCE_SCOPES.map((scope) => (
                                    <option key={scope} value={scope}>
                                        {scope}
                                    </option>
                                ))}
                            </select>
                        </div>
                    ) : null}
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor={`${inputPrefix}-sort`} className="text-xs font-medium">
                            Sort Order
                        </label>
                        <Input
                            id={`${inputPrefix}-sort`}
                            type="number"
                            min={1}
                            max={100}
                            className="font-mono"
                            value={cpSort}
                            onChange={(e) => setCpSort(e.target.value)}
                        />
                    </div>
                    <div className="flex items-end gap-2 sm:col-span-4">
                        <Button type="submit" size="sm" disabled={savingCp}>
                            {savingCp ? "Creating..." : "Create Checkpoint"}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onToggleAddForm(false)}
                        >
                            Cancel
                        </Button>
                    </div>
                </form>
            ) : null}

            {checkpoints.length === 0 ? (
                <p className="py-5 text-center text-sm text-muted-foreground">{emptyMessage}</p>
            ) : (
                <div className="divide-y divide-border rounded-lg border border-border">
                    {checkpoints.map((cp) => {
                        const busy = togglingCpId === cp.id;
                        const canOpenScanner =
                            cp.status === "OPEN" &&
                            (cp.audienceScope !== "OFFICERS_ONLY" || canManage);
                        return (
                            <div
                                key={cp.id}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                            >
                                <div className="flex flex-wrap items-center gap-2.5">
                                    <span className="font-medium">{cp.label}</span>
                                    <CheckpointBadge status={cp.status} />
                                    <Badge variant="neutral">
                                        {cp.audienceScope === "OFFICERS_ONLY"
                                            ? "OFFICERS ONLY"
                                            : cp.audienceScope}
                                    </Badge>
                                    <span className="font-mono text-xs text-muted-foreground">
                                        {cp.recordCount} logs
                                    </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    {canOpenScanner ? (
                                        <Link
                                            href={`${ROUTES.workspace.scanner}?checkpointId=${cp.id}`}
                                            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-primary bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 sm:min-h-9"
                                        >
                                            <QrCode
                                                className="size-3.5"
                                                strokeWidth={1.75}
                                                aria-hidden="true"
                                            />
                                            <span>Scan Checkpoint</span>
                                        </Link>
                                    ) : null}
                                    {canManage && cp.status !== "OPEN" ? (
                                        <Button
                                            type="button"
                                            variant="secondary"
                                            size="sm"
                                            disabled={busy || !canOpenCheckpoint}
                                            title={!canOpenCheckpoint ? openBlockedReason : undefined}
                                            onClick={() => handleToggleClick(cp, "OPEN")}
                                        >
                                            Open
                                        </Button>
                                    ) : null}
                                    {canManage && cp.status === "OPEN" ? (
                                        <Button
                                            type="button"
                                            variant="secondary"
                                            size="sm"
                                            disabled={busy}
                                            onClick={() => handleToggleClick(cp, "CLOSED")}
                                        >
                                            Close
                                        </Button>
                                    ) : null}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <BreakGlassDialog
                open={pendingAction !== null}
                actionLabel={
                    pendingAction?.kind === "create"
                        ? "ATTENDANCE_CHECKPOINT_CREATED"
                        : pendingAction?.kind === "toggle"
                          ? `ATTENDANCE_CHECKPOINT_${pendingAction.nextStatus}`
                          : "ATTENDANCE_CHECKPOINT_MUTATION"
                }
                targetLabel={
                    pendingAction?.kind === "create"
                        ? `Create checkpoint "${pendingAction.label}" (${pendingAction.audienceScope})`
                        : pendingAction?.kind === "toggle"
                          ? `Set checkpoint "${pendingAction.checkpoint.label}" to ${pendingAction.nextStatus}`
                          : ""
                }
                submitting={bgSubmitting}
                error={bgError}
                onCancel={() => {
                    if (!bgSubmitting) {
                        setPendingAction(null);
                        setBgError(null);
                    }
                }}
                onConfirm={handleBreakGlassConfirm}
            />
        </>
    );
}
