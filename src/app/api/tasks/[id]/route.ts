import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Permission } from "@/config/permissions";
import { getDb } from "@/db";
import { documents, eventCommittees, taskAssignees, tasks } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import {
    apiError,
    apiErrorResponse,
    apiJson,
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
import type { PendingPushBatch, PendingPushItem } from "@/lib/notifications/types";
import {
    loadEventTaskProgressSummary,
    loadTaskDetailById,
    validateActiveTermAssignees,
    validateTaskLinkedDocument,
} from "../_lib/queries";
import {
    deleteTaskSchema,
    isPgForeignKeyViolation,
    isReviewerOnlyStatusTransition,
    TASK_ELIGIBLE_EVENT_STATUSES,
    updateTaskSchema,
    type TaskStatus,
} from "../_lib/validation";

const uuidSchema = z.string().uuid("Invalid task ID.");

function resolveTaskPatchAuditAction(
    fromStatus: TaskStatus,
    toStatus: TaskStatus,
    hasMetadataChange: boolean,
): string {
    if (toStatus !== fromStatus) {
        if (toStatus === "DONE") return "TASK_COMPLETED";
        if (fromStatus === "DONE" || (fromStatus === "FOR_REVIEW" && toStatus !== "FOR_REVIEW")) {
            return "TASK_REOPENED";
        }
        if (!hasMetadataChange) return "TASK_STATUS_UPDATED";
    }
    return "TASK_UPDATED";
}

export async function GET(
    _request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        await authorize({ actor: session?.user ?? null }, "event:workspace:view", {}, deps);

        const { id } = await context.params;
        const taskId = uuidSchema.parse(id);

        const loaded = await loadTaskDetailById(db, taskId);
        if (!loaded) {
            return apiError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        if (loaded.eventStatus === "DRAFT" && loaded.eventCreatedBy) {
            await authorize(
                { actor: session?.user ?? null },
                "event:draft:view",
                {
                    ownerUserId: loaded.eventCreatedBy,
                    eventId: loaded.raw.eventId ?? undefined,
                },
                deps,
            );
        }

        return apiJson({ task: loaded.dto }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        // Enforce Layer 0/1 workspace access BEFORE payload parsing or DB lookups
        await authorize(
            { actor: session?.user ?? null },
            "event:workspace:view",
            {},
            deps,
        );

        const { id } = await context.params;
        const taskId = uuidSchema.parse(id);
        const body = await request.json().catch(() => null);
        const input = updateTaskSchema.parse(body);

        const loaded = await loadTaskDetailById(db, taskId);
        if (!loaded) {
            return apiError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        const hasMetadataFields =
            input.title !== undefined ||
            input.description !== undefined ||
            input.priority !== undefined ||
            input.dueAt !== undefined ||
            input.committeeId !== undefined ||
            input.linkedDocumentId !== undefined ||
            input.assigneeIds !== undefined;

        const ip = getClientIp(request);
        const now = new Date();

        let preloadedDocEventId: string | undefined;
        if (
            input.linkedDocumentId !== undefined &&
            input.linkedDocumentId !== null &&
            !loaded.raw.eventId
        ) {
            const [preDoc] = await db
                .select({ eventId: documents.eventId })
                .from(documents)
                .where(eq(documents.id, input.linkedDocumentId))
                .limit(1);
            if (preDoc?.eventId) {
                preloadedDocEventId = preDoc.eventId;
            }
        }

        type PatchOutcome =
            | { kind: "not_found" }
            | {
                  kind: "state_changed";
                  nextSnapshot?: typeof tasks.$inferSelect;
                  nextDocEventId?: string;
              }
            | { kind: "event_not_approved" }
            | { kind: "invalid_scope_general" }
            | { kind: "invalid_scope_target" }
            | { kind: "invalid_assignee"; message: string }
            | { kind: "invalid_document"; message: string }
            | { kind: "unchanged"; dto: typeof loaded.dto; eventId: string | null }
            | { kind: "updated"; id: string; eventId: string | null; pendingPush: PendingPushBatch };

        let currentSnapshot = loaded.raw;
        let outcome: PatchOutcome = { kind: "state_changed" };
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const snapshot = currentSnapshot;
            const currentDocEventLockId = preloadedDocEventId;
            outcome = await runAuthorizedTransaction(
                db,
                {
                    actorUserId: session?.user.id,
                    permission: "event:workspace:view",
                    academicTermId: snapshot.academicTermId,
                    academicTermLockMode: "share",
                    eventId: snapshot.eventId ?? undefined,
                    eventLockMode: "share",
                    extraLocks: {
                        ...(currentDocEventLockId
                            ? { events: [{ id: currentDocEventLockId, mode: "share" as const }] }
                            : {}),
                        users: (input.assigneeIds ?? []).map((uid) => ({
                            id: uid,
                            mode: "share" as const,
                        })),
                    },
                },
                async (tx, { actor: lockedActor, term, event, scope }): Promise<PatchOutcome> => {
                    const candidateCommitteeIds = Array.from(
                        new Set(
                            [snapshot.committeeId, input.committeeId ?? null].filter(
                                (cid): cid is string => Boolean(cid),
                            ),
                        ),
                    ).sort();
                    const lockedCommittees =
                        candidateCommitteeIds.length > 0
                            ? await tx
                                  .select({
                                      id: eventCommittees.id,
                                      eventId: eventCommittees.eventId,
                                      headUserId: eventCommittees.headUserId,
                                  })
                                  .from(eventCommittees)
                                  .where(inArray(eventCommittees.id, candidateCommitteeIds))
                                  .orderBy(asc(eventCommittees.id))
                                  .for("share")
                            : [];

                    const fresh = await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, taskId))
                        .for("update")
                        .limit(1)
                        .then((rows) => (rows.length > 0 ? loadTaskDetailById(tx, taskId) : null));
                    if (!fresh) {
                        return { kind: "not_found" };
                    }
                    const existing = fresh.raw;
                    if (
                        existing.academicTermId !== snapshot.academicTermId ||
                        existing.eventId !== snapshot.eventId
                    ) {
                        return { kind: "state_changed" };
                    }
                    if (
                        existing.committeeId !== null &&
                        !candidateCommitteeIds.includes(existing.committeeId)
                    ) {
                        return { kind: "state_changed", nextSnapshot: existing };
                    }

                    const nextCommitteeId =
                        input.committeeId === undefined ? existing.committeeId : input.committeeId;
                    const committeeChanged = nextCommitteeId !== existing.committeeId;
                    const nextStatus = input.status ?? existing.status;
                    const statusChanged = nextStatus !== existing.status;
                    const reviewerStatusChange =
                        statusChanged && isReviewerOnlyStatusTransition(existing.status, nextStatus);

                    const txDeps = createDrizzleAuthorizeDeps(tx);
                    let freshPermission: Permission;
                    if (committeeChanged) {
                        // Re-scoping a task across committees or to/from Event-Wide is Executive-only
                        freshPermission = "task:general:manage";
                    } else if (hasMetadataFields) {
                        freshPermission = existing.committeeId
                            ? "task:committee:manage"
                            : "task:general:manage";
                    } else if (reviewerStatusChange) {
                        freshPermission = existing.committeeId
                            ? "task:review:complete"
                            : "task:general:manage";
                    } else if (
                        lockedActor.systemRole === "OFFICER" &&
                        existing.committeeId &&
                        existing.eventId &&
                        txDeps.isCommitteeHead &&
                        (await txDeps.isCommitteeHead(
                            lockedActor.id,
                            existing.committeeId,
                            existing.academicTermId,
                            existing.eventId,
                        ))
                    ) {
                        freshPermission = "task:committee:manage";
                    } else {
                        freshPermission = "task:assignee:progress";
                    }

                    const activeAuth = await authorize(
                        {
                            actor: lockedActor,
                            breakGlass: input.breakGlass,
                            reason: input.reason,
                        },
                        freshPermission,
                        {
                            academicTermId: existing.academicTermId,
                            termStatus: term?.status ?? null,
                            eventId: event?.id,
                            eventStatus: event ? event.status : null,
                            committeeId: existing.committeeId ?? undefined,
                            taskId: existing.id,
                        },
                        txDeps,
                    );
                    const { actor, isBreakGlass, reason } = activeAuth;

                    if (event && !TASK_ELIGIBLE_EVENT_STATUSES.has(event.status)) {
                        return { kind: "event_not_approved" };
                    }

                    if (committeeChanged && nextCommitteeId !== null) {
                        if (!existing.eventId) {
                            return { kind: "invalid_scope_general" };
                        }
                        const targetCommittee = lockedCommittees.find(
                            (c) => c.id === nextCommitteeId && c.eventId === existing.eventId,
                        );
                        if (!targetCommittee) {
                            return { kind: "invalid_scope_target" };
                        }
                    }

                    let validatedAssignees: string[] | undefined;
                    if (input.assigneeIds !== undefined) {
                        const check = await validateActiveTermAssignees(
                            tx,
                            input.assigneeIds,
                            existing.academicTermId,
                        );
                        if (!check.ok) {
                            return { kind: "invalid_assignee", message: check.message };
                        }
                        validatedAssignees = check.uniqueIds;
                    }

                    if (input.linkedDocumentId !== undefined && input.linkedDocumentId !== null) {
                        const docCheck = await validateTaskLinkedDocument(tx, {
                            linkedDocumentId: input.linkedDocumentId,
                            academicTermId: existing.academicTermId,
                            eventId: existing.eventId,
                            lockedEventsById: scope.eventsById,
                            preloadedDocEventId: currentDocEventLockId,
                        });
                        if (!docCheck.ok) {
                            if (docCheck.kind === "retry_doc_event_lock") {
                                return {
                                    kind: "state_changed",
                                    nextSnapshot: existing,
                                    nextDocEventId: docCheck.docEventId,
                                };
                            }
                            return { kind: "invalid_document", message: docCheck.message };
                        }
                    }

                    const nextTitle = input.title ?? existing.title;
                    const nextDescription =
                        input.description === undefined ? existing.description : input.description;
                    const nextPriority = input.priority ?? existing.priority;
                    const nextDueAt =
                        input.dueAt === undefined
                            ? existing.dueAt
                            : input.dueAt === null
                              ? null
                              : new Date(input.dueAt);
                    const nextLinkedDocId =
                        input.linkedDocumentId === undefined
                            ? existing.linkedDocumentId
                            : input.linkedDocumentId;

                    // Enforce tasks_completed_pair_chk: completedBy and completedAt always set/cleared together
                    const nextCompletedBy =
                        nextStatus === "DONE"
                            ? existing.status === "DONE"
                                ? existing.completedBy
                                : actor.id
                            : null;
                    const nextCompletedAt =
                        nextStatus === "DONE"
                            ? existing.status === "DONE"
                                ? existing.completedAt
                                : now
                            : null;

                    const prevAssigneeIds = fresh.dto.assignees.map((a) => a.userId).sort();
                    const nextAssigneeIdsSorted =
                        validatedAssignees !== undefined
                            ? [...validatedAssignees].sort()
                            : prevAssigneeIds;
                    const assigneesChanged =
                        validatedAssignees !== undefined &&
                        JSON.stringify(prevAssigneeIds) !== JSON.stringify(nextAssigneeIdsSorted);

                    const changed =
                        nextTitle !== existing.title ||
                        nextDescription !== existing.description ||
                        nextStatus !== existing.status ||
                        nextPriority !== existing.priority ||
                        (nextDueAt?.getTime() ?? null) !== (existing.dueAt?.getTime() ?? null) ||
                        nextCommitteeId !== existing.committeeId ||
                        nextLinkedDocId !== existing.linkedDocumentId ||
                        assigneesChanged;

                    if (!changed) {
                        return { kind: "unchanged", dto: fresh.dto, eventId: existing.eventId };
                    }

                    await tx
                        .update(tasks)
                        .set({
                            title: nextTitle,
                            description: nextDescription,
                            status: nextStatus,
                            priority: nextPriority,
                            dueAt: nextDueAt,
                            committeeId: nextCommitteeId,
                            linkedDocumentId: nextLinkedDocId,
                            completedBy: nextCompletedBy,
                            completedAt: nextCompletedAt,
                            updatedAt: now,
                        })
                        .where(eq(tasks.id, existing.id));

                    if (assigneesChanged && validatedAssignees !== undefined) {
                        await tx.delete(taskAssignees).where(eq(taskAssignees.taskId, existing.id));
                        if (validatedAssignees.length > 0) {
                            await tx.insert(taskAssignees).values(
                                validatedAssignees.map((userId) => ({
                                    taskId: existing.id,
                                    userId,
                                    assignedBy: actor.id,
                                    assignedAt: now,
                                })),
                            );
                        }
                    }

                    await writeAuditLog(tx, {
                        actorId: actor.id,
                        action: resolveTaskPatchAuditAction(
                            existing.status,
                            nextStatus,
                            hasMetadataFields,
                        ),
                        entityType: "task",
                        entityId: existing.id,
                        beforeState: {
                            title: existing.title,
                            status: existing.status,
                            priority: existing.priority,
                            dueAt: existing.dueAt?.toISOString() ?? null,
                            committeeId: existing.committeeId,
                            linkedDocumentId: existing.linkedDocumentId,
                            assigneeIds: prevAssigneeIds,
                            completedBy: existing.completedBy,
                            completedAt: existing.completedAt?.toISOString() ?? null,
                        },
                        afterState: {
                            title: nextTitle,
                            status: nextStatus,
                            priority: nextPriority,
                            dueAt: nextDueAt?.toISOString() ?? null,
                            committeeId: nextCommitteeId,
                            linkedDocumentId: nextLinkedDocId,
                            assigneeIds: nextAssigneeIdsSorted,
                            completedBy: nextCompletedBy,
                            completedAt: nextCompletedAt?.toISOString() ?? null,
                        },
                        reason: isBreakGlass ? reason : input.reason?.trim() || null,
                        ipAddress: ip,
                        breakGlass: isBreakGlass,
                    });

                    const pendingItems: PendingPushItem[] = [];
                    const addedAssigneeIds =
                        validatedAssignees !== undefined
                            ? validatedAssignees.filter((uid) => !prevAssigneeIds.includes(uid))
                            : [];
                    if (addedAssigneeIds.length > 0) {
                        const eligible = await resolveEligibleRecipients(tx, {
                            audience: "OFFICERS_ONLY",
                            targetUserIds: addedAssigneeIds,
                            excludeActorId: actor.id,
                        });
                        const assignedBatch = await createNotificationsInTx(tx, {
                            academicTermId: existing.academicTermId,
                            category: "TASK_ASSIGNED",
                            visibility: "OFFICERS_ONLY",
                            title: "New task assigned",
                            body: event ? `"${nextTitle}" in ${event.title}` : nextTitle,
                            entityType: "task",
                            entityId: existing.id,
                            actorId: actor.id,
                            recipients: eligible.map((recipient) => ({
                                userId: recipient.userId,
                                actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                                    kind: "task",
                                    eventSlug: event?.slug ?? null,
                                }),
                            })),
                        });
                        pendingItems.push(...assignedBatch.items);
                    }

                    if (statusChanged && nextStatus === "FOR_REVIEW") {
                        const committeeHeadId = nextCommitteeId
                            ? lockedCommittees.find((c) => c.id === nextCommitteeId)?.headUserId
                            : undefined;
                        const eligible = committeeHeadId
                            ? await resolveEligibleRecipients(tx, {
                                  audience: "OFFICERS_ONLY",
                                  targetUserIds: [committeeHeadId],
                                  excludeActorId: actor.id,
                              })
                            : nextCommitteeId
                              ? []
                              : await resolveEligibleRecipients(tx, {
                                    audience: "EXECUTIVES_ONLY",
                                    excludeActorId: actor.id,
                                });
                        const reviewBatch = await createNotificationsInTx(tx, {
                            academicTermId: existing.academicTermId,
                            category: "TASK_UPDATED",
                            visibility: "OFFICERS_ONLY",
                            title: "Task ready for review",
                            body: event
                                ? `"${nextTitle}" in ${event.title} is ready for review.`
                                : `"${nextTitle}" is ready for review.`,
                            entityType: "task",
                            entityId: existing.id,
                            actorId: actor.id,
                            recipients: eligible.map((recipient) => ({
                                userId: recipient.userId,
                                actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                                    kind: "task",
                                    eventSlug: event?.slug ?? null,
                                }),
                            })),
                        });
                        pendingItems.push(...reviewBatch.items);
                    } else if (
                        statusChanged &&
                        (nextStatus === "DONE" ||
                            existing.status === "DONE" ||
                            existing.status === "FOR_REVIEW") &&
                        nextAssigneeIdsSorted.length > 0
                    ) {
                        const eligible = await resolveEligibleRecipients(tx, {
                            audience: "OFFICERS_ONLY",
                            targetUserIds: nextAssigneeIdsSorted,
                            excludeActorId: actor.id,
                        });
                        const updateBatch = await createNotificationsInTx(tx, {
                            academicTermId: existing.academicTermId,
                            category: "TASK_UPDATED",
                            visibility: "OFFICERS_ONLY",
                            title: nextStatus === "DONE" ? "Task marked done" : "Task reopened",
                            body:
                                nextStatus === "DONE"
                                    ? `"${nextTitle}" was marked done.`
                                    : `"${nextTitle}" was reopened.`,
                            entityType: "task",
                            entityId: existing.id,
                            actorId: actor.id,
                            recipients: eligible.map((recipient) => ({
                                userId: recipient.userId,
                                actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                                    kind: "task",
                                    eventSlug: event?.slug ?? null,
                                }),
                            })),
                        });
                        pendingItems.push(...updateBatch.items);
                    }

                    return {
                        kind: "updated",
                        id: existing.id,
                        eventId: existing.eventId,
                        pendingPush: { items: pendingItems },
                    };
                },
            );
            if (
                outcome.kind === "state_changed" &&
                (outcome.nextSnapshot || outcome.nextDocEventId)
            ) {
                if (outcome.nextSnapshot) {
                    currentSnapshot = outcome.nextSnapshot;
                }
                if (outcome.nextDocEventId) {
                    preloadedDocEventId = outcome.nextDocEventId;
                }
                continue;
            }
            break;
        }

        if (outcome.kind === "not_found") {
            return apiError(404, "TASK_NOT_FOUND", "Task not found.");
        }
        if (outcome.kind === "state_changed") {
            return apiError(
                409,
                "TASK_STATE_CHANGED",
                "Task changed while the update was pending. Reload and retry.",
            );
        }
        if (outcome.kind === "event_not_approved") {
            return apiError(
                409,
                "EVENT_NOT_APPROVED",
                "Event tasks can only be modified while the event proposal is APPROVED or PUBLISHED.",
            );
        }
        if (outcome.kind === "invalid_scope_general") {
            return apiError(
                400,
                "INVALID_COMMITTEE_SCOPE",
                "General organizational tasks cannot be assigned to an event committee.",
            );
        }
        if (outcome.kind === "invalid_scope_target") {
            return apiError(
                400,
                "INVALID_COMMITTEE_SCOPE",
                "Target committee does not belong to this task's parent event.",
            );
        }
        if (outcome.kind === "invalid_assignee") {
            return apiError(400, "INVALID_TASK_ASSIGNEE", outcome.message);
        }
        if (outcome.kind === "invalid_document") {
            return apiError(400, "INVALID_LINKED_DOCUMENT", outcome.message);
        }

        if (outcome.kind === "unchanged") {
            const unchangedSummary = outcome.eventId
                ? await loadEventTaskProgressSummary(db, outcome.eventId)
                : null;
            return apiJson(
                { task: outcome.dto, ...(unchangedSummary ? { eventSummary: unchangedSummary } : {}) },
                200,
                { "Cache-Control": "no-store" },
            );
        }
        schedulePushDispatch(db, outcome.pendingPush);

        const [refreshed, eventSummary] = await Promise.all([
            loadTaskDetailById(db, outcome.id),
            outcome.eventId
                ? loadEventTaskProgressSummary(db, outcome.eventId)
                : Promise.resolve(null),
        ]);

        return apiJson(
            {
                task: refreshed?.dto ?? loaded.dto,
                ...(eventSummary ? { eventSummary } : {}),
            },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        if (isPgForeignKeyViolation(error)) {
            return apiError(
                400,
                "INVALID_TASK_REFERENCE",
                "Referenced committee, assignee, or document is invalid.",
            );
        }
        return apiErrorResponse(error);
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        await authorize({ actor: session?.user ?? null }, "event:workspace:view", {}, deps);

        const { id } = await context.params;
        const taskId = uuidSchema.parse(id);

        const rawBody = await request.json().catch(() => ({}));
        const input = deleteTaskSchema.parse(rawBody ?? {});

        const loaded = await loadTaskDetailById(db, taskId);
        if (!loaded) {
            return apiError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        const ip = getClientIp(request);

        type DeleteOutcome =
            | { kind: "not_found" }
            | { kind: "state_changed"; nextSnapshot?: typeof tasks.$inferSelect }
            | { kind: "event_not_approved" }
            | { kind: "deleted"; id: string; eventId: string | null };

        let currentSnapshot = loaded.raw;
        let outcome: DeleteOutcome = { kind: "state_changed" };
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const snapshot = currentSnapshot;
            outcome = await runAuthorizedTransaction(
                db,
                {
                    actorUserId: session?.user.id,
                    permission: "event:workspace:view",
                    academicTermId: snapshot.academicTermId,
                    academicTermLockMode: "share",
                    eventId: snapshot.eventId ?? undefined,
                    eventLockMode: "share",
                },
                async (tx, { actor: lockedActor, term, event }): Promise<DeleteOutcome> => {
                    if (snapshot.committeeId) {
                        await tx
                            .select({ id: eventCommittees.id })
                            .from(eventCommittees)
                            .where(eq(eventCommittees.id, snapshot.committeeId))
                            .for("share")
                            .limit(1);
                    }
                    const fresh = await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, snapshot.id))
                        .for("update")
                        .limit(1)
                        .then((rows) =>
                            rows.length > 0 ? loadTaskDetailById(tx, snapshot.id) : null,
                        );
                    if (!fresh) {
                        return { kind: "not_found" };
                    }
                    const current = fresh.raw;
                    if (
                        current.academicTermId !== snapshot.academicTermId ||
                        current.eventId !== snapshot.eventId
                    ) {
                        return { kind: "state_changed" };
                    }
                    if (
                        current.committeeId !== null &&
                        current.committeeId !== snapshot.committeeId
                    ) {
                        return { kind: "state_changed", nextSnapshot: current };
                    }

                    const freshPermission: Permission = current.committeeId
                        ? "task:committee:manage"
                        : "task:general:manage";

                    const activeAuth = await authorize(
                        {
                            actor: lockedActor,
                            breakGlass: input.breakGlass,
                            reason: input.reason,
                        },
                        freshPermission,
                        {
                            academicTermId: current.academicTermId,
                            termStatus: term?.status ?? null,
                            eventId: event?.id,
                            eventStatus: event ? event.status : null,
                            committeeId: current.committeeId ?? undefined,
                            taskId: current.id,
                        },
                        createDrizzleAuthorizeDeps(tx),
                    );
                    const { actor, isBreakGlass, reason } = activeAuth;

                    if (event && !TASK_ELIGIBLE_EVENT_STATUSES.has(event.status)) {
                        return { kind: "event_not_approved" };
                    }

                    await tx.delete(tasks).where(eq(tasks.id, current.id));

                    await writeAuditLog(tx, {
                        actorId: actor.id,
                        action: "TASK_DELETED",
                        entityType: "task",
                        entityId: current.id,
                        beforeState: {
                            title: current.title,
                            status: current.status,
                            priority: current.priority,
                            eventId: current.eventId,
                            committeeId: current.committeeId,
                            assigneeIds: fresh.dto.assignees.map((a) => a.userId),
                        },
                        afterState: null,
                        reason: isBreakGlass ? reason : input.reason?.trim() || null,
                        ipAddress: ip,
                        breakGlass: isBreakGlass,
                    });

                    return { kind: "deleted", id: current.id, eventId: current.eventId };
                },
            );
            if (outcome.kind === "state_changed" && outcome.nextSnapshot) {
                currentSnapshot = outcome.nextSnapshot;
                continue;
            }
            break;
        }

        if (outcome.kind === "not_found") {
            return apiError(404, "TASK_NOT_FOUND", "Task not found.");
        }
        if (outcome.kind === "state_changed") {
            return apiError(
                409,
                "TASK_STATE_CHANGED",
                "Task changed while the deletion was pending. Reload and retry.",
            );
        }
        if (outcome.kind === "event_not_approved") {
            return apiError(
                409,
                "EVENT_NOT_APPROVED",
                "Event tasks can only be modified while the event proposal is APPROVED or PUBLISHED.",
            );
        }

        const eventSummary = outcome.eventId
            ? await loadEventTaskProgressSummary(db, outcome.eventId)
            : null;

        return apiJson(
            {
                deletedTaskId: outcome.id,
                ...(eventSummary ? { eventSummary } : {}),
            },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}
