import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { loadTasksWorkspaceMeta, queryTasksList } from "@/app/api/tasks/_lib/queries";
import { TASKS_DEFAULT_LIMIT } from "@/app/api/tasks/_lib/validation";
import { TasksWorkspace } from "./_components/tasks-workspace";
import { parseTasksPageFilters, type RawSearchParams } from "./_lib/search-params";

interface TasksPageProps {
    searchParams?: Promise<RawSearchParams>;
}

export default async function TasksPage({ searchParams }: TasksPageProps) {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();

    const defaultScope = actor.systemRole === "OFFICER" ? "mine" : "all";
    const [rawParams, meta] = await Promise.all([
        searchParams ?? Promise.resolve({} as RawSearchParams),
        loadTasksWorkspaceMeta(db, actor.id),
    ]);

    const { scope, termId, status, overdueOnly, actionableOnly, eventId } = parseTasksPageFilters(
        rawParams,
        {
            defaultScope,
            terms: meta.terms,
            events: meta.events,
        },
    );
    const workspaceKey = JSON.stringify([
        scope,
        termId ?? null,
        status ?? null,
        overdueOnly,
        actionableOnly,
        eventId ?? null,
    ]);

    const listResult = await queryTasksList(db, actor, {
        scope,
        termId,
        status,
        eventId,
        generalOnly: false,
        overdueOnly,
        actionableOnly,
        page: 1,
        limit: TASKS_DEFAULT_LIMIT,
    });

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">My Tasks &amp; Deliverables</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Consolidated personal officer task queue and organizational/event committee
                    deliverable board.
                </p>
            </div>
            <TasksWorkspace
                key={workspaceKey}
                actorId={actor.id}
                userRole={actor.systemRole}
                defaultScope={scope}
                initialItems={listResult.items}
                initialTotal={listResult.total}
                initialSummary={listResult.summary}
                terms={meta.terms}
                activeTerm={meta.activeTerm}
                events={meta.events}
                committees={meta.committees}
                eligibleOfficers={meta.eligibleOfficers}
                documents={meta.documents}
                initialFilters={{
                    termId: termId ?? "",
                    status: status ?? "",
                    overdueOnly,
                    actionableOnly,
                    eventId: eventId ?? "",
                }}
            />
        </div>
    );
}
