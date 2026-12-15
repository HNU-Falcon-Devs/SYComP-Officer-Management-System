import { isUuidString } from "@/app/api/events/_lib/validation";
import { TASK_STATUSES, type TaskStatus } from "@/app/api/tasks/_lib/validation";

const VALID_TASK_STATUSES = new Set<string>(TASK_STATUSES);

export type RawSearchParams = Record<string, string | string[] | undefined>;

export interface ParsedTasksPageFilters {
    scope: "mine" | "all";
    termId: string | undefined;
    status: TaskStatus | undefined;
    overdueOnly: boolean;
    actionableOnly: boolean;
    eventId: string | undefined;
}

function asScalar(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

export function parseTasksPageFilters(
    rawParams: RawSearchParams | undefined,
    options: {
        defaultScope: "mine" | "all";
        terms: ReadonlyArray<{ id: string }>;
        events: ReadonlyArray<{ id: string; academicTermId: string }>;
    },
): ParsedTasksPageFilters {
    const rawScope = asScalar(rawParams?.scope);
    const rawTermId = asScalar(rawParams?.termId);
    const rawStatus = asScalar(rawParams?.status);
    const rawOverdueOnly = asScalar(rawParams?.overdueOnly);
    const rawActionableOnly = asScalar(rawParams?.actionableOnly);
    const rawEventId = asScalar(rawParams?.eventId);

    const scope: "mine" | "all" =
        rawScope === "mine" || rawScope === "all" ? rawScope : options.defaultScope;
    const termId =
        rawTermId && isUuidString(rawTermId) && options.terms.some((t) => t.id === rawTermId)
            ? rawTermId
            : undefined;
    const status: TaskStatus | undefined =
        rawStatus && VALID_TASK_STATUSES.has(rawStatus) ? (rawStatus as TaskStatus) : undefined;
    const overdueOnly = rawOverdueOnly === "true";
    const actionableOnly = rawActionableOnly === "true";
    const eventId =
        rawEventId &&
        isUuidString(rawEventId) &&
        options.events.some(
            (ev) => ev.id === rawEventId && (!termId || ev.academicTermId === termId),
        )
            ? rawEventId
            : undefined;

    return { scope, termId, status, overdueOnly, actionableOnly, eventId };
}
