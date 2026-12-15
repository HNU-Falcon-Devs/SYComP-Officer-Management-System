import {
    EVENT_STATUSES,
    isUuidString,
    type EventStatus,
} from "@/app/api/events/_lib/validation";
import type { EventsFilterView } from "../_components/events-workspace";

const VALID_VIEWS = new Set<EventsFilterView>(["all", "proposals", "active", "archived"]);
const VALID_STATUSES = new Set<string>(EVENT_STATUSES);

export type RawSearchParams = Record<string, string | string[] | undefined>;

export interface ParsedEventsPageFilters {
    view: EventsFilterView;
    termId: string | undefined;
    status: EventStatus | undefined;
    q: string | undefined;
}

function asScalar(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

export function parseEventsPageFilters(
    rawParams: RawSearchParams | undefined,
    terms: ReadonlyArray<{ id: string }>,
): ParsedEventsPageFilters {
    const rawView = asScalar(rawParams?.view);
    const rawStatus = asScalar(rawParams?.status);
    const rawTermId = asScalar(rawParams?.termId);
    const rawQ = asScalar(rawParams?.q);

    const view: EventsFilterView =
        rawView && VALID_VIEWS.has(rawView as EventsFilterView)
            ? (rawView as EventsFilterView)
            : "all";
    const status: EventStatus | undefined =
        rawStatus && VALID_STATUSES.has(rawStatus) ? (rawStatus as EventStatus) : undefined;
    const termId =
        rawTermId && isUuidString(rawTermId) && terms.some((t) => t.id === rawTermId)
            ? rawTermId
            : undefined;
    const trimmedQ = rawQ?.trim();
    const q = trimmedQ ? trimmedQ.slice(0, 120) : undefined;

    return { view, termId, status, q };
}
