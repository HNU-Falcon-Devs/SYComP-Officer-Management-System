import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import {
    hasActiveTermOfficerAppointment,
    loadEventsPageMeta,
    queryEventsList,
} from "@/app/api/events/_lib/queries";
import { EVENTS_DEFAULT_LIMIT } from "@/app/api/events/_lib/validation";
import { EventsWorkspace } from "./_components/events-workspace";
import { parseEventsPageFilters, type RawSearchParams } from "./_lib/search-params";

interface EventsPageProps {
    searchParams?: Promise<RawSearchParams>;
}

export default async function EventsPage({ searchParams }: EventsPageProps) {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();

    const [rawParams, meta] = await Promise.all([
        searchParams ?? Promise.resolve({} as RawSearchParams),
        loadEventsPageMeta(db),
    ]);

    const { view, termId, status, q } = parseEventsPageFilters(rawParams, meta.terms);
    const workspaceKey = JSON.stringify([view, termId ?? null, status ?? null, q ?? null]);

    const [listResult, hasActiveAppointment] = await Promise.all([
        queryEventsList(db, actor, {
            view: view !== "all" ? view : undefined,
            termId,
            status,
            q,
            page: 1,
            limit: EVENTS_DEFAULT_LIMIT,
        }),
        actor.systemRole === "SUPER_ADMIN" && meta.activeTerm
            ? hasActiveTermOfficerAppointment(db, actor.id, meta.activeTerm.id)
            : Promise.resolve(true),
    ]);
    const requiresBreakGlass =
        actor.systemRole === "SUPER_ADMIN" && Boolean(meta.activeTerm) && !hasActiveAppointment;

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
                key={workspaceKey}
                initialItems={listResult.items}
                initialTotal={listResult.total}
                terms={meta.terms}
                activeTerm={meta.activeTerm}
                requiresBreakGlass={requiresBreakGlass}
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
