"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
    CalendarClock,
    Download,
    Loader2,
    Lock,
    Pencil,
    Plus,
    Search,
    UserPlus,
} from "lucide-react";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { apiFetch } from "@/lib/api-client";
import {
    ATTENDANCE_DEFAULT_LIMIT,
    ATTENDANCE_STATUSES,
    type AttendanceRecordDto,
    type CheckpointDto,
} from "@/lib/attendance/validation";
import { AttendanceOverrideForm } from "@/components/shared/attendance-override-form";
import { AttendanceBadge, CheckpointManager } from "@/components/shared/checkpoint-manager";
import { ErrorAlert } from "@/components/shared/error-alert";
import { PaginationBar } from "@/components/shared/pagination-bar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

export interface EventAttendanceTabProps {
    eventId: string;
    eventStatus: string;
    userRole: SystemRole;
}

export function EventAttendanceTab({
    eventId,
    eventStatus,
    userRole,
}: EventAttendanceTabProps) {
    const canManage = userRole === "EXECUTIVE" || userRole === "SUPER_ADMIN";
    const isSuperAdmin = userRole === "SUPER_ADMIN";
    const isEventLocked = eventStatus === "COMPLETED" || eventStatus === "REJECTED";
    const isPreApproval =
        eventStatus === "DRAFT" ||
        eventStatus === "PENDING_REVIEW" ||
        eventStatus === "NEEDS_REVISION";
    const canManageCheckpoints = canManage && !isEventLocked;
    const canCreateCheckpoint = canManageCheckpoints && !isPreApproval;
    const canOpenCheckpoint = canManageCheckpoints && eventStatus === "PUBLISHED";
    const canOverrideAttendance = canManage && eventStatus !== "REJECTED";
    const isHistoricalOverride = eventStatus === "COMPLETED";

    const [loading, setLoading] = useState(true);
    const [checkpoints, setCheckpoints] = useState<CheckpointDto[]>([]);
    const [records, setRecords] = useState<AttendanceRecordDto[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);

    // Filter state
    const [q, setQ] = useState("");
    const [checkpointFilter, setCheckpointFilter] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");
    const [filtering, setFiltering] = useState(false);

    // Add checkpoint & manual override panel state
    const [showAddCp, setShowAddCp] = useState(false);
    const [overrideMode, setOverrideMode] = useState<"create" | "edit" | null>(null);
    const [overrideRecord, setOverrideRecord] = useState<AttendanceRecordDto | null>(null);

    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    const buildRecordParams = useCallback(
        (targetPage?: number) => {
            const params = new URLSearchParams({ eventId });
            if (q.trim()) params.set("q", q.trim());
            if (checkpointFilter) params.set("checkpointId", checkpointFilter);
            if (statusFilter) params.set("status", statusFilter);
            if (fromDate) params.set("from", fromDate);
            if (toDate) params.set("to", toDate);
            if (targetPage !== undefined) {
                params.set("page", String(targetPage));
                params.set("limit", String(ATTENDANCE_DEFAULT_LIMIT));
            }
            return params;
        },
        [checkpointFilter, eventId, fromDate, q, statusFilter, toDate],
    );

    const loadTabData = useCallback(
        async (targetPage = 1, signalOverride?: AbortSignal) => {
            const controller = signalOverride ? null : new AbortController();
            if (controller) {
                abortRef.current?.abort();
                abortRef.current = controller;
            }
            const signal = signalOverride ?? controller?.signal;

            try {
                const [cpRes, recRes] = await Promise.all([
                    apiFetch<{ checkpoints: CheckpointDto[] }>(
                        `${ROUTES.api.attendance.checkpoints}?eventId=${encodeURIComponent(eventId)}`,
                        { signal, fallbackError: "Failed to load checkpoints." },
                    ),
                    apiFetch<{
                        items: AttendanceRecordDto[];
                        pagination: { page: number; total: number };
                    }>(
                        `${ROUTES.api.attendance.records}?${buildRecordParams(targetPage).toString()}`,
                        {
                            signal,
                            fallbackError: "Failed to load attendance records.",
                        },
                    ),
                ]);

                if (signal?.aborted) {
                    return;
                }

                const errors: string[] = [];
                if (cpRes.ok) {
                    setCheckpoints(cpRes.data.checkpoints);
                } else if (!cpRes.aborted) {
                    errors.push(cpRes.message);
                }

                if (recRes.ok) {
                    setRecords(recRes.data.items);
                    setTotal(recRes.data.pagination.total);
                    setPage(recRes.data.pagination.page);
                } else if (!recRes.aborted) {
                    errors.push(recRes.message);
                }

                setErrorMsg(errors.length > 0 ? errors.join(" ") : null);
            } finally {
                if (!signal?.aborted) {
                    setLoading(false);
                }
            }
        },
        [buildRecordParams, eventId],
    );

    useEffect(() => {
        const controller = new AbortController();
        abortRef.current = controller;
        async function loadInitial() {
            const [cpRes, recRes] = await Promise.all([
                apiFetch<{ checkpoints: CheckpointDto[] }>(
                    `${ROUTES.api.attendance.checkpoints}?eventId=${encodeURIComponent(eventId)}`,
                    { signal: controller.signal, fallbackError: "Failed to load checkpoints." },
                ),
                apiFetch<{
                    items: AttendanceRecordDto[];
                    pagination: { page: number; total: number };
                }>(
                    `${ROUTES.api.attendance.records}?${new URLSearchParams({
                        eventId,
                        page: "1",
                        limit: String(ATTENDANCE_DEFAULT_LIMIT),
                    }).toString()}`,
                    {
                        signal: controller.signal,
                        fallbackError: "Failed to load attendance records.",
                    },
                ),
            ]);

            if (controller.signal.aborted) return;

            const errors: string[] = [];
            if (cpRes.ok) {
                setCheckpoints(cpRes.data.checkpoints);
            } else if (!cpRes.aborted) {
                errors.push(cpRes.message);
            }

            if (recRes.ok) {
                setRecords(recRes.data.items);
                setTotal(recRes.data.pagination.total);
                setPage(recRes.data.pagination.page);
            } else if (!recRes.aborted) {
                errors.push(recRes.message);
            }

            setErrorMsg(errors.length > 0 ? errors.join(" ") : null);
            setLoading(false);
        }
        void loadInitial();
        return () => {
            controller.abort();
        };
    }, [eventId]);

    async function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (fromDate && toDate && toDate < fromDate) {
            setErrorMsg("'To' date must be on or after 'From' date.");
            return;
        }
        setErrorMsg(null);
        setFiltering(true);
        try {
            await loadTabData(1);
        } finally {
            setFiltering(false);
        }
    }

    if (loading) {
        return (
            <div className="flex flex-col gap-4">
                <Skeleton className="h-32 w-full" />
                <Skeleton className="h-64 w-full" />
            </div>
        );
    }

    const exportHref = `${ROUTES.api.attendance.export}?${buildRecordParams().toString()}`;

    return (
        <div className="flex flex-col gap-6">
            <ErrorAlert message={errorMsg} />

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle>Dynamic Checkpoints</CardTitle>
                        <CardDescription>
                            Event status:{" "}
                            <span className="font-mono text-xs text-foreground">{eventStatus}</span>
                        </CardDescription>
                    </div>
                    {canManageCheckpoints || canOverrideAttendance ? (
                        <div className="flex flex-wrap gap-2">
                            {canManageCheckpoints ? (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    disabled={!canCreateCheckpoint}
                                    title={
                                        isPreApproval
                                            ? "Checkpoints require an APPROVED or PUBLISHED event."
                                            : undefined
                                    }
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
                                    <UserPlus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                    <span>Manual Entry</span>
                                </Button>
                            ) : null}
                        </div>
                    ) : null}
                </CardHeader>

                <CardContent className="flex flex-col gap-4">
                    {isEventLocked ? (
                        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground">
                            <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                            <span>
                                {eventStatus === "REJECTED"
                                    ? "Checkpoints and attendance records are permanently locked for rejected events."
                                    : "Checkpoints are permanently locked for completed events. Audited historical attendance overrides remain available with an explanation of at least 10 characters."}
                            </span>
                        </div>
                    ) : canManage && isPreApproval ? (
                        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground">
                            <CalendarClock
                                className="size-3.5 shrink-0"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            <span>
                                Dynamic checkpoints can be added once this event proposal is
                                APPROVED, and opened for scanning once PUBLISHED.
                            </span>
                        </div>
                    ) : null}

                    <CheckpointManager
                        parentKind="EVENT"
                        parentId={eventId}
                        checkpoints={checkpoints}
                        canManage={canManage}
                        canCreateCheckpoint={canCreateCheckpoint}
                        canOpenCheckpoint={canOpenCheckpoint}
                        isSuperAdmin={isSuperAdmin}
                        showAddForm={showAddCp}
                        onToggleAddForm={setShowAddCp}
                        onError={setErrorMsg}
                        onMutated={() => loadTabData(page)}
                        openBlockedReason="Event must be PUBLISHED before opening checkpoints."
                        emptyMessage="No checkpoints configured for this event yet."
                    />
                </CardContent>
            </Card>

            {canOverrideAttendance ? (
                <AttendanceOverrideForm
                    mode={overrideMode}
                    record={overrideRecord}
                    checkpoints={checkpoints}
                    initialCheckpointId={checkpoints[0]?.id}
                    isSuperAdmin={isSuperAdmin}
                    isHistoricalOverride={isHistoricalOverride}
                    idPrefix="hub-override"
                    onError={setErrorMsg}
                    onClose={() => {
                        setOverrideMode(null);
                        setOverrideRecord(null);
                    }}
                    onSaved={() => loadTabData(page)}
                />
            ) : null}

            <div className="overflow-hidden rounded-lg border border-border bg-card">
                <form
                    onSubmit={handleFilterSubmit}
                    className="grid gap-3 border-b border-border bg-muted/40 p-4 md:grid-cols-6"
                >
                    <div className="relative md:col-span-2">
                        <Search
                            className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <Input
                            aria-label="Search Student ID or name"
                            placeholder="Search Student ID or name..."
                            className="pl-9"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                        />
                    </div>
                    <select
                        aria-label="Filter by checkpoint"
                        value={checkpointFilter}
                        onChange={(e) => setCheckpointFilter(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Checkpoints</option>
                        {checkpoints.map((cp) => (
                            <option key={cp.id} value={cp.id}>
                                {cp.label}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by attendance status"
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Statuses</option>
                        {ATTENDANCE_STATUSES.map((st) => (
                            <option key={st} value={st}>
                                {st}
                            </option>
                        ))}
                    </select>
                    <Input
                        aria-label="From date (PHT)"
                        type="date"
                        className="font-mono text-xs"
                        value={fromDate}
                        onChange={(e) => setFromDate(e.target.value)}
                    />
                    <div className="flex gap-2">
                        <Input
                            aria-label="To date (PHT)"
                            type="date"
                            className="min-w-0 flex-1 font-mono text-xs"
                            value={toDate}
                            onChange={(e) => setToDate(e.target.value)}
                        />
                        <Button type="submit" disabled={filtering}>
                            {filtering ? (
                                <Loader2
                                    className="size-4 animate-spin"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                            ) : (
                                "Filter"
                            )}
                        </Button>
                    </div>
                </form>

                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2.5 text-xs font-medium text-muted-foreground">
                    <span>
                        Showing <span className="font-mono text-foreground">{records.length}</span>{" "}
                        of <span className="font-mono text-foreground">{total}</span> records
                    </span>
                    <a
                        href={exportHref}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted sm:min-h-9"
                    >
                        <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Export CSV (max 2,000)</span>
                    </a>
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium text-muted-foreground">
                            <tr>
                                <th className="px-4 py-3">Student ID</th>
                                <th className="px-4 py-3">Name</th>
                                <th className="px-4 py-3">Checkpoint</th>
                                <th className="px-4 py-3">Status</th>
                                <th className="px-4 py-3">Recorded (PHT)</th>
                                {canOverrideAttendance ? (
                                    <th className="px-4 py-3 text-right">Action</th>
                                ) : null}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {records.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={canOverrideAttendance ? 6 : 5}
                                        className="px-4 py-10 text-center text-muted-foreground"
                                    >
                                        No attendance records found.
                                    </td>
                                </tr>
                            ) : (
                                records.map((rec) => (
                                    <tr key={rec.id}>
                                        <td className="px-4 py-3 font-mono text-xs font-medium">
                                            {rec.studentIdNumber}
                                        </td>
                                        <td className="px-4 py-3 font-medium">{rec.fullName}</td>
                                        <td className="px-4 py-3 text-xs text-muted-foreground">
                                            {rec.checkpointLabel}
                                        </td>
                                        <td className="px-4 py-3">
                                            <AttendanceBadge status={rec.status} />
                                        </td>
                                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                                            {formatManilaTimestamp(rec.recordedAt)}
                                        </td>
                                        {canOverrideAttendance ? (
                                            <td className="px-4 py-3 text-right">
                                                <Button
                                                    type="button"
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => {
                                                        setOverrideMode("edit");
                                                        setOverrideRecord(rec);
                                                    }}
                                                >
                                                    <Pencil
                                                        className="size-3.5"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    <span>Override</span>
                                                </Button>
                                            </td>
                                        ) : null}
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                <PaginationBar
                    page={page}
                    limit={ATTENDANCE_DEFAULT_LIMIT}
                    total={total}
                    itemLabel="records"
                    onPageChange={(nextPage) => void loadTabData(nextPage)}
                />
            </div>
        </div>
    );
}
