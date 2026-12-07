import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
    academicTerms,
    documents,
    eventCommittees,
    events,
    taskAssignees,
    tasks,
} from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import {
    apiError,
    apiErrorResponse,
    apiJson,
    assertActorCanAttemptMutation,
    assertSameOrigin,
    getClientIp,
    getServerSession,
} from "@/lib/auth/server";
import { runAuthorizedTransaction } from "@/lib/auth/tx-guards";
import {
    loadEventTaskProgressSummary,
    loadTaskDetailById,
    queryTasksList,
    validateActiveTermAssignees,
} from "./_lib/queries";
import {
    createTaskSchema,
    isPgForeignKeyViolation,
    parseTasksSearchParams,
    TASK_ELIGIBLE_EVENT_STATUSES,
    tasksListQuerySchema,
} from "./_lib/validation";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "event:workspace:view",
            {},
            deps,
        );

        const url = new URL(request.url);
        const query = tasksListQuerySchema.parse(parseTasksSearchParams(url.searchParams));

        if (query.eventId) {
            const [parent] = await db
                .select({
                    status: events.status,
                    createdBy: events.createdBy,
                    academicTermId: events.academicTermId,
                })
                .from(events)
                .where(eq(events.id, query.eventId))
                .limit(1);
            if (parent?.status === "DRAFT") {
                await authorize(
                    { actor: session?.user ?? null },
                    "event:draft:view",
                    {
                        ownerUserId: parent.createdBy,
                        eventId: query.eventId,
                        academicTermId: parent.academicTermId,
                    },
                    deps,
                );
            }
        }

        const [listResult, eventSummary] = await Promise.all([
            queryTasksList(db, actor, query),
            query.eventId
                ? loadEventTaskProgressSummary(db, query.eventId)
                : Promise.resolve(null),
        ]);

        return apiJson(
            {
                items: listResult.items,
                pagination: {
                    page: query.page,
                    limit: query.limit,
                    total: listResult.total,
                },
                ...(eventSummary ? { eventSummary } : {}),
            },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        // Enforce base Layer 0/1 workspace access BEFORE parsing body or querying DB
        await authorize({ actor: session?.user ?? null }, "event:workspace:view", {}, deps);

        const body = await request.json().catch(() => null);
        const input = createTaskSchema.parse(body);

        const permission = input.committeeId ? "task:committee:manage" : "task:general:manage";

        let academicTermId: string;
        if (input.eventId) {
            const [ev] = await db
                .select({ academicTermId: events.academicTermId })
                .from(events)
                .where(eq(events.id, input.eventId))
                .limit(1);

            if (!ev) {
                await assertActorCanAttemptMutation(db, session?.user ?? null, permission);
                return apiError(404, "EVENT_NOT_FOUND", "Target event was not found.");
            }
            academicTermId = ev.academicTermId;
        } else {
            const [activeTerm] = await db
                .select({ id: academicTerms.id })
                .from(academicTerms)
                .where(eq(academicTerms.status, "ACTIVE"))
                .limit(1);

            if (!activeTerm) {
                await assertActorCanAttemptMutation(db, session?.user ?? null, permission);
                return apiError(
                    409,
                    "NO_ACTIVE_TERM",
                    "An ACTIVE academic term is required before creating organizational tasks.",
                );
            }
            academicTermId = activeTerm.id;
        }

        const dueAt = input.dueAt ? new Date(input.dueAt) : null;
        const now = new Date();
        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission,
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId,
                academicTermLockMode: "share",
                eventId: input.eventId ?? undefined,
                eventLockMode: "share",
                extraLocks: { users: input.assigneeIds.map((id) => ({ id, mode: "share" as const })) },
                resource: {
                    committeeId: input.committeeId ?? undefined,
                    eventStatus: input.eventId ? undefined : null,
                },
            },
            async (tx, { auth, actor: lockedActor, term, event }) => {
                const { actor, isBreakGlass, reason } = auth;

                if (input.eventId && !event) {
                    return { kind: "event_not_found" as const };
                }

                if (input.committeeId && event) {
                    const [committee] = await tx
                        .select({ id: eventCommittees.id })
                        .from(eventCommittees)
                        .where(
                            and(
                                eq(eventCommittees.id, input.committeeId),
                                eq(eventCommittees.eventId, event.id),
                            ),
                        )
                        .for("share")
                        .limit(1);
                    if (!committee) {
                        return { kind: "committee_not_found" as const };
                    }
                    await authorize(
                        {
                            actor: lockedActor,
                            breakGlass: input.breakGlass,
                            reason: input.reason,
                        },
                        permission,
                        {
                            academicTermId,
                            termStatus: term?.status ?? null,
                            eventId: event.id,
                            eventStatus: event.status,
                            committeeId: committee.id,
                        },
                        createDrizzleAuthorizeDeps(tx),
                    );
                }

                if (event && !TASK_ELIGIBLE_EVENT_STATUSES.has(event.status) && !isBreakGlass) {
                    return { kind: "event_not_approved" as const };
                }

                const assigneeCheck = await validateActiveTermAssignees(
                    tx,
                    input.assigneeIds,
                    academicTermId,
                );
                if (!assigneeCheck.ok) {
                    return { kind: "invalid_assignee" as const, message: assigneeCheck.message };
                }

                if (input.linkedDocumentId) {
                    const [doc] = await tx
                        .select({ id: documents.id })
                        .from(documents)
                        .where(eq(documents.id, input.linkedDocumentId))
                        .limit(1);
                    if (!doc) {
                        return { kind: "invalid_document" as const };
                    }
                }

                const [inserted] = await tx
                    .insert(tasks)
                    .values({
                        academicTermId,
                        eventId: input.eventId ?? null,
                        committeeId: input.committeeId ?? null,
                        title: input.title,
                        description: input.description ?? null,
                        status: "TO_DO",
                        priority: input.priority,
                        dueAt,
                        linkedDocumentId: input.linkedDocumentId ?? null,
                        createdBy: actor.id,
                        completedBy: null,
                        completedAt: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning({ id: tasks.id });

                if (assigneeCheck.uniqueIds.length > 0) {
                    await tx.insert(taskAssignees).values(
                        assigneeCheck.uniqueIds.map((userId) => ({
                            taskId: inserted.id,
                            userId,
                            assignedBy: actor.id,
                            assignedAt: now,
                        })),
                    );
                }

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "TASK_CREATED",
                    entityType: "task",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        academicTermId,
                        eventId: input.eventId ?? null,
                        committeeId: input.committeeId ?? null,
                        title: input.title,
                        status: "TO_DO",
                        priority: input.priority,
                        dueAt: dueAt?.toISOString() ?? null,
                        linkedDocumentId: input.linkedDocumentId ?? null,
                        assigneeIds: assigneeCheck.uniqueIds,
                    },
                    reason: isBreakGlass ? reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: isBreakGlass,
                });

                return { kind: "created" as const, id: inserted.id };
            },
        );

        if (outcome.kind === "event_not_found") {
            return apiError(404, "EVENT_NOT_FOUND", "Target event was not found.");
        }
        if (outcome.kind === "committee_not_found") {
            return apiError(
                404,
                "COMMITTEE_NOT_FOUND",
                "Committee does not belong to the specified event.",
            );
        }
        if (outcome.kind === "event_not_approved") {
            return apiError(
                409,
                "EVENT_NOT_APPROVED",
                "Event tasks can only be created once the event proposal is APPROVED or PUBLISHED.",
            );
        }
        if (outcome.kind === "invalid_assignee") {
            return apiError(400, "INVALID_TASK_ASSIGNEE", outcome.message);
        }
        if (outcome.kind === "invalid_document") {
            return apiError(400, "INVALID_LINKED_DOCUMENT", "Linked document was not found.");
        }
        const createdId = outcome.id;

        const [loaded, eventSummary] = await Promise.all([
            loadTaskDetailById(db, createdId),
            input.eventId
                ? loadEventTaskProgressSummary(db, input.eventId)
                : Promise.resolve(null),
        ]);

        return apiJson(
            {
                task: loaded?.dto,
                ...(eventSummary ? { eventSummary } : {}),
            },
            201,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        if (isPgForeignKeyViolation(error)) {
            return apiError(
                400,
                "INVALID_TASK_REFERENCE",
                "Referenced event, committee, assignee, or document is invalid.",
            );
        }
        return apiErrorResponse(error);
    }
}
