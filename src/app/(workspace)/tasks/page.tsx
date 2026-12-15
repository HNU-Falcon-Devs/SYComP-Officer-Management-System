import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { isUuidString } from "@/app/api/events/_lib/validation";
import { loadTasksWorkspaceMeta, queryTasksList } from "@/app/api/tasks/_lib/queries";
import {
    TASK_STATUSES,
    TASKS_DEFAULT_LIMIT,
    type TaskStatus,
} from "@/app/api/tasks/_lib/validation";
import { TasksWorkspace } from "./_components/tasks-workspace";

const VALID_TASK_STATUSES = new Set<string>(TASK_STATUSES);

interface TasksPageProps {
    searchParams?: Promise<{
        scope?: string;
        termId?: string;
        status?: string;
        overdueOnly?: string;
        eventId?: string;
    }>;
}

export default async function TasksPage({ searchParams }: TasksPageProps) {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();

    const defaultScope = actor.systemRole === "OFFICER" ? "mine" : "all";
    const [rawParams, meta] = await Promise.all([
        searchParams ?? Promise.resolve({}),
        loadTasksWorkspaceMeta(db, actor.id),
    ]);

    const params = rawParams as {
        scope?: string;
        termId?: string;
        status?: string;
        overdueOnly?: string;
        eventId?: string;
    };

    const scope: "mine" | "all" =
        params.scope === "mine" || params.scope === "all" ? params.scope : defaultScope;
    const termId =
        params.termId &&
        isUuidString(params.termId) &&
        meta.terms.some((t) => t.id === params.termId)
            ? params.termId
            : undefined;
    const status: TaskStatus | undefined =
        params.status && VALID_TASK_STATUSES.has(params.status)
            ? (params.status as TaskStatus)
            : undefined;
    const overdueOnly = params.overdueOnly === "true";
    const eventId =
        params.eventId &&
        isUuidString(params.eventId) &&
        meta.events.some(
            (ev) => ev.id === params.eventId && (!termId || ev.academicTermId === termId),
        )
            ? params.eventId
            : undefined;

    const listResult = await queryTasksList(db, actor, {
        scope,
        termId,
        status,
        eventId,
        generalOnly: false,
        overdueOnly,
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
                    eventId: eventId ?? "",
                }}
            />
        </div>
    );
}
