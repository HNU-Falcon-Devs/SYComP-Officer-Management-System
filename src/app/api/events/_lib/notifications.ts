import "server-only";
import type { DbExecutor } from "@/db";
import {
    resolveEligibleRecipients,
    resolveNotificationActionUrl,
} from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import type { PendingPushBatch } from "@/lib/notifications/types";

export async function notifyProposalSubmittedInTx(
    tx: DbExecutor,
    input: {
        academicTermId: string;
        eventId: string;
        slug: string;
        eventTitle: string;
        actorId: string;
        resubmitted?: boolean;
    },
): Promise<PendingPushBatch> {
    const eligible = await resolveEligibleRecipients(tx, {
        audience: "EXECUTIVES_ONLY",
        excludeActorId: input.actorId,
    });
    return createNotificationsInTx(tx, {
        academicTermId: input.academicTermId,
        category: "PROPOSAL_SUBMITTED",
        visibility: "OFFICERS_ONLY",
        title: input.resubmitted ? "Event proposal resubmitted" : "Event proposal submitted",
        body: input.eventTitle,
        entityType: "event",
        entityId: input.eventId,
        actorId: input.actorId,
        recipients: eligible.map((recipient) => ({
            userId: recipient.userId,
            actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                kind: "event",
                slug: input.slug,
                tab: "overview",
            }),
        })),
    });
}
