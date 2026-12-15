"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CalendarClock, CheckSquare } from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { isTaskOverdue, type TaskStatus } from "@/app/api/tasks/_lib/validation";
import {
    TaskOverdueBadge,
    TaskPriorityBadge,
    TaskStatusBadge,
} from "@/components/event-hub/task-badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { groupOfficerTasks } from "../_lib/helpers";
import type { OfficerDashboardTaskItem } from "../_lib/queries";

interface OfficerTasksCardProps {
    initialTasks: OfficerDashboardTaskItem[];
    renderedAtIso: string;
}

export function OfficerTasksCard({ initialTasks, renderedAtIso }: OfficerTasksCardProps) {
    const router = useRouter();
    const [pendingOverrides, setPendingOverrides] = useState<{
        baseline: OfficerDashboardTaskItem[];
        updates: Record<string, Extract<TaskStatus, "IN_PROGRESS" | "FOR_REVIEW">>;
    } | null>(null);
    const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

    const tasks = useMemo(() => {
        if (!pendingOverrides || pendingOverrides.baseline !== initialTasks) {
            return initialTasks;
        }
        return initialTasks.map((item) => {
            const nextStatus = pendingOverrides.updates[item.id];
            return nextStatus ? { ...item, status: nextStatus } : item;
        });
    }, [initialTasks, pendingOverrides]);

    const referenceDate = useMemo(() => new Date(renderedAtIso), [renderedAtIso]);
    const nowMs = referenceDate.getTime();
    const grouped = useMemo(() => groupOfficerTasks(tasks, referenceDate), [tasks, referenceDate]);

    async function handleStatusTransition(
        task: OfficerDashboardTaskItem,
        nextStatus: Extract<TaskStatus, "IN_PROGRESS" | "FOR_REVIEW">,
    ) {
        if (busyTaskId) return;
        setBusyTaskId(task.id);
        try {
            const res = await fetch(`${ROUTES.api.tasks}/${task.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ status: nextStatus }),
            });
            const payload = (await res.json().catch(() => ({}))) as {
                error?: { message?: string };
            };
            if (!res.ok) {
                toast.error(payload.error?.message ?? "Unable to update task status.");
                return;
            }
            setPendingOverrides((prev) => ({
                baseline: initialTasks,
                updates: {
                    ...(prev?.baseline === initialTasks ? prev.updates : {}),
                    [task.id]: nextStatus,
                },
            }));
            toast.success(
                nextStatus === "IN_PROGRESS"
                    ? `Started "${task.title}".`
                    : `Submitted "${task.title}" for review.`,
            );
            router.refresh();
        } catch {
            toast.error("Network error while updating task status. Check your connection.");
        } finally {
            setBusyTaskId(null);
        }
    }

    const groups: Array<{
        key: string;
        label: string;
        items: OfficerDashboardTaskItem[];
    }> = [
        {
            key: "due-soon",
            label: "Due Soon / Overdue (7 days)",
            items: grouped.dueSoonOrOverdue,
        },
        {
            key: "in-progress",
            label: "In Progress",
            items: grouped.inProgress,
        },
        {
            key: "for-review",
            label: "For Review",
            items: grouped.forReview,
        },
        {
            key: "upcoming",
            label: "To Do (Later / No Deadline)",
            items: grouped.upcomingToDo,
        },
    ].filter((g) => g.items.length > 0);

    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div>
                    <CardTitle>My Assigned Tasks</CardTitle>
                    <CardDescription>
                        Active-term actionable deliverables assigned to you
                    </CardDescription>
                </div>
                <Link
                    href={`${ROUTES.workspace.tasks}?scope=mine`}
                    className="shrink-0 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                >
                    All tasks
                </Link>
            </CardHeader>
            <CardContent>
                {tasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                        <CheckSquare
                            className="size-10 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                        />
                        <p className="text-sm text-muted-foreground">
                            No open active-term tasks assigned to you right now.
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-5">
                        {groups.map((group) => (
                            <div key={group.key} className="flex flex-col gap-2">
                                <div className="flex items-center justify-between border-b border-border pb-1.5">
                                    <h3 className="text-xs font-semibold text-muted-foreground">
                                        {group.label}
                                    </h3>
                                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                        {group.items.length}
                                    </span>
                                </div>
                                <ul className="divide-y divide-border">
                                    {group.items.map((task) => {
                                        const overdue = isTaskOverdue(
                                            task.status,
                                            task.dueAt,
                                            nowMs,
                                        );
                                        const busy = busyTaskId === task.id;
                                        return (
                                            <li
                                                key={task.id}
                                                className="flex flex-col gap-2.5 py-3 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                                            >
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <p className="truncate text-sm font-medium text-foreground">
                                                            {task.title}
                                                        </p>
                                                        <TaskStatusBadge status={task.status} />
                                                        <TaskPriorityBadge
                                                            priority={task.priority}
                                                        />
                                                        {overdue ? <TaskOverdueBadge /> : null}
                                                    </div>
                                                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                                                        {task.event ? (
                                                            <Link
                                                                href={`${ROUTES.workspace.eventDetail(task.event.slug)}?tab=tasks`}
                                                                className="truncate hover:text-foreground hover:underline"
                                                            >
                                                                {task.event.title}
                                                                {task.committee
                                                                    ? ` · ${task.committee.name}`
                                                                    : ""}
                                                            </Link>
                                                        ) : (
                                                            <span>General Task</span>
                                                        )}
                                                        {task.dueAt ? (
                                                            <span className="inline-flex items-center gap-1 font-mono">
                                                                <CalendarClock
                                                                    className="size-3"
                                                                    strokeWidth={1.75}
                                                                    aria-hidden="true"
                                                                />
                                                                {formatManilaTimestamp(task.dueAt)}
                                                            </span>
                                                        ) : (
                                                            <span>No deadline</span>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="flex shrink-0 items-center gap-1.5">
                                                    {task.status === "TO_DO" ? (
                                                        <Button
                                                            type="button"
                                                            variant="secondary"
                                                            size="sm"
                                                            className="min-h-11 sm:min-h-8"
                                                            disabled={busy}
                                                            onClick={() =>
                                                                handleStatusTransition(
                                                                    task,
                                                                    "IN_PROGRESS",
                                                                )
                                                            }
                                                        >
                                                            <ArrowRight
                                                                className="size-3.5"
                                                                strokeWidth={1.75}
                                                                aria-hidden="true"
                                                            />
                                                            <span>Start</span>
                                                        </Button>
                                                    ) : null}
                                                    {task.status === "IN_PROGRESS" ? (
                                                        <Button
                                                            type="button"
                                                            variant="secondary"
                                                            size="sm"
                                                            className="min-h-11 sm:min-h-8"
                                                            disabled={busy}
                                                            onClick={() =>
                                                                handleStatusTransition(
                                                                    task,
                                                                    "FOR_REVIEW",
                                                                )
                                                            }
                                                        >
                                                            <ArrowRight
                                                                className="size-3.5"
                                                                strokeWidth={1.75}
                                                                aria-hidden="true"
                                                            />
                                                            <span>Submit for Review</span>
                                                        </Button>
                                                    ) : null}
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
