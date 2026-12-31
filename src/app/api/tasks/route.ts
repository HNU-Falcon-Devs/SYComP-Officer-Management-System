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
import { schedulePushDispatch } from "@/lib/notifications/push";
import {
    resolveEligibleRecipients,
    resolveNotificationActionUrl,
} from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import type { PendingPushBatch } from "@/lib/notifications/types";
import {
    loadEventTaskProgressSummary,
    loadTaskDetailById,
    queryTasksList,
    validateActiveTermAssignees,
    validateTaskLinkedDocument,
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
                summary: listResult.summary,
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

        let preloadedDocEventId: string | undefined;
        if (input.linkedDocumentId && !input.eventId) {
            const [preDoc] = await db
                .select({ eventId: documents.eventId })
                .from(documents)
                .where(eq(documents.id, input.linkedDocumentId))
                .limit(1);
            if (preDoc?.eventId) {
                preloadedDocEventId = preDoc.eventId;
            }
        }

        type CreateOutcome =
            | { kind: "event_not_found" }
            | { kind: "committee_not_found" }
            | { kind: "event_not_approved" }
            | { kind: "invalid_assignee"; message: string }
            | { kind: "invalid_document"; message: string }
            | { kind: "retry_doc_event_lock"; docEventId: string }
            | { kind: "created"; id: string; pendingPush: PendingPushBatch };

        let outcome: CreateOutcome = {
            kind: "invalid_document",
            message: "Linked document was not found.",
        };
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const currentDocEventLockId = preloadedDocEventId;
            outcome = await runAuthorizedTransaction(
                db,
                {
                    actorUserId: session?.user.id,
                    permission: "event:workspace:view",
                    academicTermId,
                    academicTermLockMode: "share",
                    eventId: input.eventId ?? undefined,
                    eventLockMode: "share",
                    extraLocks: {
                        ...(currentDocEventLockId
                            ? { events: [{ id: currentDocEventLockId, mode: "share" as const }] }
                            : {}),
                        users: input.assigneeIds.map((id) => ({ id, mode: "share" as const })),
                    },
                },
                async (tx, { actor: lockedActor, term, event, scope }): Promise<CreateOutcome> => {
                    if (input.eventId && !event) {
                        await assertActorCanAttemptMutation(tx, lockedActor, permission);
                        return { kind: "event_not_found" };
                    }

                    let committee: { id: string } | undefined;
                    if (input.committeeId && event) {
                        [committee] = await tx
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
                    }

                    const activeAuth = await authorize(
                        {
                            actor: lockedActor,
                            breakGlass: input.breakGlass,
                            reason: input.reason,
                        },
                        permission,
                        {
                            academicTermId,
                            termStatus: term?.status ?? null,
                            eventId: event?.id,
                            eventStatus: event ? event.status : null,
                            committeeId: input.committeeId ?? undefined,
                        },
                        createDrizzleAuthorizeDeps(tx),
                    );
                    const { actor, isBreakGlass, reason } = activeAuth;

                    if (input.committeeId && !committee) {
                        return { kind: "committee_not_found" };
                    }

                    if (event && !TASK_ELIGIBLE_EVENT_STATUSES.has(event.status)) {
                        return { kind: "event_not_approved" };
                    }

                    const assigneeCheck = await validateActiveTermAssignees(
                        tx,
                        input.assigneeIds,
                        academicTermId,
                    );
                    if (!assigneeCheck.ok) {
                        return { kind: "invalid_assignee", message: assigneeCheck.message };
                    }

                    if (input.linkedDocumentId) {
                        const docCheck = await validateTaskLinkedDocument(tx, {
                            linkedDocumentId: input.linkedDocumentId,
                            academicTermId,
                            eventId: input.eventId ?? null,
                            lockedEventsById: scope.eventsById,
                            preloadedDocEventId: currentDocEventLockId,
                        });
                        if (!docCheck.ok) {
                            if (docCheck.kind === "retry_doc_event_lock") {
                                return {
                                    kind: "retry_doc_event_lock",
                                    docEventId: docCheck.docEventId,
                                };
                            }
                            return { kind: "invalid_document", message: docCheck.message };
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

                    let pendingPush: PendingPushBatch = { items: [] };
                    if (assigneeCheck.uniqueIds.length > 0) {
                        const eligible = await resolveEligibleRecipients(tx, {
                            audience: "OFFICERS_ONLY",
                            targetUserIds: assigneeCheck.uniqueIds,
                            excludeActorId: actor.id,
                        });
                        pendingPush = await createNotificationsInTx(tx, {
                            academicTermId,
                            category: "TASK_ASSIGNED",
                            visibility: "OFFICERS_ONLY",
                            title: "New task assigned",
                            body: event ? `"${input.title}" in ${event.title}` : input.title,
                            entityType: "task",
                            entityId: inserted.id,
                            actorId: actor.id,
                            recipients: eligible.map((recipient) => ({
                                userId: recipient.userId,
                                actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                                    kind: "task",
                                    eventSlug: event?.slug ?? null,
                                }),
                            })),
                        });
                    }

                    return { kind: "created", id: inserted.id, pendingPush };
                },
            );
            if (outcome.kind === "retry_doc_event_lock") {
                preloadedDocEventId = outcome.docEventId;
                continue;
            }
            break;
        }

        if (outcome.kind === "retry_doc_event_lock") {
            return apiError(
                409,
                "TASK_STATE_CHANGED",
                "Linked document changed while the task was being created. Retry.",
            );
        }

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
            return apiError(400, "INVALID_LINKED_DOCUMENT", outcome.message);
        }
        const createdId = outcome.id;
        schedulePushDispatch(db, outcome.pendingPush);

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
