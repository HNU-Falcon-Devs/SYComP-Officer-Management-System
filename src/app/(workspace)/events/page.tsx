import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { loadEventsPageMeta, queryEventsList } from "@/app/api/events/_lib/queries";
import {
    EVENT_STATUSES,
    EVENTS_DEFAULT_LIMIT,
    isUuidString,
    type EventStatus,
} from "@/app/api/events/_lib/validation";
import { EventsWorkspace, type EventsFilterView } from "./_components/events-workspace";

const VALID_VIEWS = new Set<EventsFilterView>(["all", "proposals", "active", "archived"]);
const VALID_STATUSES = new Set<string>(EVENT_STATUSES);

interface EventsPageProps {
    searchParams?: Promise<{
        view?: string;
        termId?: string;
        status?: string;
        q?: string;
    }>;
}

export default async function EventsPage({ searchParams }: EventsPageProps) {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();

    const [rawParams, meta] = await Promise.all([
        searchParams ?? Promise.resolve({}),
        loadEventsPageMeta(db),
    ]);

    const params = rawParams as {
        view?: string;
        termId?: string;
        status?: string;
        q?: string;
    };

    const view: EventsFilterView =
        params.view && VALID_VIEWS.has(params.view as EventsFilterView)
            ? (params.view as EventsFilterView)
            : "all";
    const status: EventStatus | undefined =
        params.status && VALID_STATUSES.has(params.status)
            ? (params.status as EventStatus)
            : undefined;
    const termId =
        params.termId &&
        isUuidString(params.termId) &&
        meta.terms.some((t) => t.id === params.termId)
            ? params.termId
            : undefined;
    const q = params.q?.trim() ? params.q.trim().slice(0, 120) : undefined;

    const listResult = await queryEventsList(db, actor, {
        view: view !== "all" ? view : undefined,
        termId,
        status,
        q,
        page: 1,
        limit: EVENTS_DEFAULT_LIMIT,
    });

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">Events &amp; Proposals</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Collaborative officer proposal board, Executive approval workflow, event-scoped
                    committees, and live calendar publishing.
                </p>
            </div>
            <EventsWorkspace
                initialItems={listResult.items}
                initialTotal={listResult.total}
                terms={meta.terms}
                activeTerm={meta.activeTerm}
                initialFilters={{
                    view,
                    termId: termId ?? "",
                    status: status ?? "",
                    q: q ?? "",
                }}
            />
        </div>
    );
}
