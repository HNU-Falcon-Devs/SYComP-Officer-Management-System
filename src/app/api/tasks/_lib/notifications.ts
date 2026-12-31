import "server-only";
import type { DbExecutor } from "@/db";
import {
    resolveEligibleRecipients,
    resolveNotificationActionUrl,
} from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import type { NotificationAudienceScope, PendingPushBatch } from "@/lib/notifications/types";

interface NotifyTaskRecipientsInput {
    academicTermId: string;
    taskId: string;
    eventSlug: string | null;
    actorId: string;
    category: "TASK_ASSIGNED" | "TASK_UPDATED";
    audience: NotificationAudienceScope;
    targetUserIds?: readonly string[];
    title: string;
    body: string;
}

export async function notifyTaskRecipientsInTx(
    tx: DbExecutor,
    input: NotifyTaskRecipientsInput,
): Promise<PendingPushBatch> {
    const eligible = await resolveEligibleRecipients(tx, {
        audience: input.audience,
        targetUserIds: input.targetUserIds,
        excludeActorId: input.actorId,
    });
    return createNotificationsInTx(tx, {
        academicTermId: input.academicTermId,
        category: input.category,
        visibility: "OFFICERS_ONLY",
        title: input.title,
        body: input.body,
        entityType: "task",
        entityId: input.taskId,
        actorId: input.actorId,
        recipients: eligible.map((recipient) => ({
            userId: recipient.userId,
            actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                kind: "task",
                eventSlug: input.eventSlug,
            }),
        })),
    });
}

export function notifyTaskAssignedInTx(
    tx: DbExecutor,
    input: {
        academicTermId: string;
        taskId: string;
        taskTitle: string;
        event?: { title: string; slug: string } | null;
        assigneeIds: readonly string[];
        actorId: string;
    },
): Promise<PendingPushBatch> {
    if (input.assigneeIds.length === 0) {
        return Promise.resolve({ items: [] });
    }
    return notifyTaskRecipientsInTx(tx, {
        academicTermId: input.academicTermId,
        taskId: input.taskId,
        eventSlug: input.event?.slug ?? null,
        actorId: input.actorId,
        category: "TASK_ASSIGNED",
        audience: "OFFICERS_ONLY",
        targetUserIds: input.assigneeIds,
        title: "New task assigned",
        body: input.event ? `"${input.taskTitle}" in ${input.event.title}` : input.taskTitle,
    });
}
