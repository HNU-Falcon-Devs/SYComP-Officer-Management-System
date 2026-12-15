export const DUE_SOON_WINDOW_MS = 7 * 86_400_000;

export interface OfficerTaskLike {
    id: string;
    status: "TO_DO" | "IN_PROGRESS" | "FOR_REVIEW";
    dueAt: string | null;
}

export interface GroupedOfficerTasks<T extends OfficerTaskLike> {
    dueSoonOrOverdue: T[];
    inProgress: T[];
    forReview: T[];
    upcomingToDo: T[];
}

export function isDashboardTaskOverdue(
    task: Pick<OfficerTaskLike, "status" | "dueAt">,
    nowMs: number,
): boolean {
    if (!task.dueAt) return false;
    const dueMs = Date.parse(task.dueAt);
    return !Number.isNaN(dueMs) && dueMs < nowMs;
}

export function groupOfficerTasks<T extends OfficerTaskLike>(
    tasks: readonly T[],
    now: Date = new Date(),
): GroupedOfficerTasks<T> {
    const nowMs = now.getTime();
    const dueSoonCutoffMs = nowMs + DUE_SOON_WINDOW_MS;

    const dueSoonOrOverdue: T[] = [];
    const inProgress: T[] = [];
    const forReview: T[] = [];
    const upcomingToDo: T[] = [];

    for (const task of tasks) {
        if (task.status === "FOR_REVIEW") {
            forReview.push(task);
            continue;
        }
        const dueMs = task.dueAt ? Date.parse(task.dueAt) : Number.NaN;
        if (!Number.isNaN(dueMs) && dueMs <= dueSoonCutoffMs) {
            dueSoonOrOverdue.push(task);
            continue;
        }
        if (task.status === "IN_PROGRESS") {
            inProgress.push(task);
        } else {
            upcomingToDo.push(task);
        }
    }

    dueSoonOrOverdue.sort((a, b) => Date.parse(a.dueAt ?? "") - Date.parse(b.dueAt ?? ""));

    return {
        dueSoonOrOverdue,
        inProgress,
        forReview,
        upcomingToDo,
    };
}

export function formatCommitteeCompletion(done: number, total: number): {
    percent: number | null;
    label: string;
} {
    if (total === 0) {
        return { percent: null, label: "No tasks yet (0/0)" };
    }
    const percent = Math.round((done / total) * 100);
    return { percent, label: `${done}/${total} done (${percent}%)` };
}
