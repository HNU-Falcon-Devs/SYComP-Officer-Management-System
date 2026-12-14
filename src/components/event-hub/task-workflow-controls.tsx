"use client";

import { ArrowRight, CheckCircle2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import type { SystemRole } from "@/config/permissions";
import type { TaskDto, TaskStatus } from "@/app/api/tasks/_lib/validation";
import { Button } from "@/components/ui/button";

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
    TO_DO: "To Do",
    IN_PROGRESS: "In Progress",
    FOR_REVIEW: "For Review",
    DONE: "Done",
};

export function isTaskWorkflowLocked(task: Pick<TaskDto, "academicTerm" | "event">): boolean {
    const isPreApprovalEvent =
        task.event?.status === "DRAFT" ||
        task.event?.status === "PENDING_REVIEW" ||
        task.event?.status === "NEEDS_REVISION";
    return (
        task.academicTerm.status === "CLOSED" ||
        task.event?.status === "COMPLETED" ||
        task.event?.status === "REJECTED" ||
        isPreApprovalEvent
    );
}

export function getTaskWorkflowPermissions(params: {
    task: Pick<TaskDto, "committee" | "assignees">;
    actorId: string;
    userRole: SystemRole;
    headedCommitteeIds: ReadonlySet<string>;
    isLocked: boolean;
}): { canManage: boolean; canProgress: boolean } {
    const { task, actorId, userRole, headedCommitteeIds, isLocked } = params;
    const isSuperAdmin = userRole === "SUPER_ADMIN";
    const isExecutive = userRole === "EXECUTIVE";
    const isOwnCommitteeHead = Boolean(task.committee && headedCommitteeIds.has(task.committee.id));
    const canManage = !isLocked && (isSuperAdmin || isExecutive || isOwnCommitteeHead);
    const isAssigned = task.assignees.some((a) => a.userId === actorId);
    const canProgress = canManage || (!isLocked && isAssigned);
    return { canManage, canProgress };
}

export interface TaskWorkflowControlsProps {
    task: TaskDto;
    canManage: boolean;
    canProgress: boolean;
    busy: boolean;
    onStatusChange: (task: TaskDto, nextStatus: TaskStatus) => void;
    onEdit: (task: TaskDto) => void;
    onDelete: (task: TaskDto) => void;
}

export function TaskWorkflowControls({
    task,
    canManage,
    canProgress,
    busy,
    onStatusChange,
    onEdit,
    onDelete,
}: TaskWorkflowControlsProps) {
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            {canProgress && task.status === "TO_DO" ? (
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => onStatusChange(task, "IN_PROGRESS")}
                >
                    <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Start</span>
                </Button>
            ) : null}
            {canProgress && task.status === "IN_PROGRESS" ? (
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => onStatusChange(task, "FOR_REVIEW")}
                >
                    <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Submit for Review</span>
                </Button>
            ) : null}
            {canManage && task.status === "FOR_REVIEW" ? (
                <>
                    <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => onStatusChange(task, "DONE")}
                    >
                        <CheckCircle2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Mark Done</span>
                    </Button>
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => onStatusChange(task, "IN_PROGRESS")}
                    >
                        <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Return</span>
                    </Button>
                </>
            ) : null}
            {canManage && task.status !== "DONE" && task.status !== "FOR_REVIEW" ? (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => onStatusChange(task, "DONE")}
                >
                    <CheckCircle2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Done</span>
                </Button>
            ) : null}
            {canManage && task.status === "DONE" ? (
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => onStatusChange(task, "IN_PROGRESS")}
                >
                    <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Reopen</span>
                </Button>
            ) : null}
            {canManage ? (
                <>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        aria-label={`Edit ${task.title}`}
                        onClick={() => onEdit(task)}
                    >
                        <Pencil className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        aria-label={`Delete ${task.title}`}
                        onClick={() => onDelete(task)}
                    >
                        <Trash2
                            className="size-4 text-destructive"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                    </Button>
                </>
            ) : null}
        </div>
    );
}
