import { and, eq } from "drizzle-orm";
import { ROUTES } from "@/config/routes";
import { getDb } from "@/db";
import { announcements, notifications } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { authorize, AuthorizationError, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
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
import { resolveEligibleRecipients, visibilityForAudience } from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import type { PendingPushBatch } from "@/lib/notifications/types";
import {
    htmlToPlainTextSummary,
    normalizePlainTextSummary,
} from "@/lib/notifications/validation";
import {
    announcementAuditState,
    announcementDto,
    announcementMutationVisibility,
    loadAnnouncement,
} from "../_lib/queries";
import {
    announcementIdSchema,
    resolveBreakGlassFlag,
    updateAnnouncementSchema,
} from "../_lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user },
            "announcement:officers:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );
        const id = announcementIdSchema.parse((await context.params).id);
        const row = await loadAnnouncement(db, actor, id);
        return row
            ? apiJson({ announcement: announcementDto(row) }, 200, { "Cache-Control": "no-store" })
            : apiError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function PATCH(request: Request, context: Context) {
    try {
        assertSameOrigin(request);
        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user },
            "announcement:officers:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );
        const id = announcementIdSchema.parse((await context.params).id);
        const input = updateAnnouncementSchema.parse(await request.json().catch(() => null));
        const [loaded] = await db
            .select({
                academicTermId: announcements.academicTermId,
                eventId: announcements.eventId,
            })
            .from(announcements)
            .where(
                and(eq(announcements.id, id), announcementMutationVisibility(actor, input.action)),
            )
            .limit(1);
        if (!loaded) return apiError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");

        const updated = await runAuthorizedTransaction(
            db,
            {
                actorUserId: actor.id,
                permission: "announcement:officers:view",
                academicTermId: loaded.academicTermId,
                eventId: loaded.eventId ?? undefined,
            },
            async (tx, { actor: lockedActor, auth: baseAuth, term, event }) => {
                const [row] = await tx
                    .select()
                    .from(announcements)
                    .where(
                        and(
                            eq(announcements.id, id),
                            announcementMutationVisibility(baseAuth.actor, input.action),
                        ),
                    )
                    .for("update")
                    .limit(1);
                if (!row)
                    throw new AuthorizationError(
                        403,
                        "FORBIDDEN",
                        "Announcement is outside your scope.",
                    );
                if (
                    row.academicTermId !== loaded.academicTermId ||
                    row.eventId !== loaded.eventId
                ) {
                    throw new AuthorizationError(
                        409,
                        "ANNOUNCEMENT_CHANGED",
                        "The announcement association changed. Reload before trying again.",
                    );
                }
                const editingDraft = input.action === "EDIT" && row.status === "DRAFT";
                const auth = await authorize(
                    {
                        actor: lockedActor,
                        breakGlass: resolveBreakGlassFlag(input),
                        reason: input.reason,
                    },
                    editingDraft ? "announcement:draft" : "announcement:publish",
                    {
                        academicTermId: row.academicTermId,
                        termStatus: term?.status,
                        eventId: row.eventId ?? undefined,
                        eventStatus: row.eventId ? event?.status : null,
                    },
                    createDrizzleAuthorizeDeps(tx),
                );
                if (editingDraft && row.authoredBy !== lockedActor.id) {
                    throw new AuthorizationError(
                        403,
                        "DRAFT_AUTHOR_REQUIRED",
                        "Only the author may edit this draft.",
                    );
                }
                if (row.status === "ARCHIVED")
                    throw new AuthorizationError(
                        409,
                        "RESOURCE_LOCKED",
                        "Archived announcements are permanent read-only records.",
                    );
                if (row.updatedAt.toISOString() !== input.expectedUpdatedAt) {
                    throw new AuthorizationError(
                        409,
                        "ANNOUNCEMENT_CHANGED",
                        "This announcement changed. Reload before trying again.",
                    );
                }
                if (
                    input.action !== "EDIT" &&
                    (input.action === "PUBLISH"
                        ? row.status !== "DRAFT"
                        : row.status !== "PUBLISHED")
                ) {
                    throw new AuthorizationError(
                        409,
                        "INVALID_TRANSITION",
                        "This action is unavailable in the current announcement state.",
                    );
                }
                if (
                    input.action === "PUBLISH" &&
                    event &&
                    !["APPROVED", "PUBLISHED"].includes(event.status)
                ) {
                    throw new AuthorizationError(
                        409,
                        "INVALID_EVENT",
                        "The associated event must be approved or published.",
                    );
                }
                const publishingPublicNotice =
                    (input.action === "PUBLISH" && row.audience === "ALL_MEMBERS") ||
                    (input.action === "EDIT" &&
                        row.status === "PUBLISHED" &&
                        row.audience === "OFFICERS_ONLY" &&
                        input.audience === "ALL_MEMBERS");
                if (publishingPublicNotice && event && event.status !== "PUBLISHED") {
                    throw new AuthorizationError(
                        409,
                        "EVENT_NOT_PUBLISHED",
                        "Publish the associated event before making this announcement visible to all members.",
                    );
                }
                const now = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
                const changes: Partial<typeof announcements.$inferInsert> = { updatedAt: now };
                let action: string;
                switch (input.action) {
                    case "EDIT":
                        Object.assign(changes, {
                            title: input.title,
                            bodyHtml: input.bodyHtml,
                            audience: input.audience,
                        });
                        action = editingDraft
                            ? "ANNOUNCEMENT_DRAFT_UPDATED"
                            : "ANNOUNCEMENT_CONTENT_UPDATED";
                        break;
                    case "PUBLISH":
                        Object.assign(changes, {
                            status: "PUBLISHED",
                            publishedBy: lockedActor.id,
                            publishedAt: now,
                        });
                        action = "ANNOUNCEMENT_PUBLISHED";
                        break;
                    case "ARCHIVE":
                        Object.assign(changes, { status: "ARCHIVED", isPinned: false });
                        action = "ANNOUNCEMENT_ARCHIVED";
                        break;
                    default:
                        if (row.isPinned === (input.action === "PIN")) {
                            throw new AuthorizationError(
                                409,
                                "INVALID_TRANSITION",
                                "The announcement already has this pin state.",
                            );
                        }
                        changes.isPinned = input.action === "PIN";
                        action =
                            input.action === "PIN"
                                ? "ANNOUNCEMENT_PINNED"
                                : "ANNOUNCEMENT_UNPINNED";
                }
                const [result] = await tx
                    .update(announcements)
                    .set(changes)
                    .where(
                        and(
                            eq(announcements.id, id),
                            announcementMutationVisibility(baseAuth.actor, input.action),
                            editingDraft ? eq(announcements.authoredBy, lockedActor.id) : undefined,
                        ),
                    )
                    .returning();
                const changedFields = Object.keys(changes).filter(
                    (key) => row[key as keyof typeof row] !== result[key as keyof typeof result],
                );
                await writeAuditLog(tx, {
                    actorId: lockedActor.id,
                    action,
                    entityType: "announcement",
                    entityId: id,
                    beforeState: announcementAuditState(row, changedFields),
                    afterState: announcementAuditState(result, changedFields),
                    reason: auth.reason,
                    breakGlass: auth.isBreakGlass,
                    ipAddress: getClientIp(request),
                });

                let pendingPush: PendingPushBatch = { items: [] };
                const narrowedToOfficersOnly =
                    input.action === "EDIT" &&
                    row.status === "PUBLISHED" &&
                    row.audience === "ALL_MEMBERS" &&
                    result.audience === "OFFICERS_ONLY";
                const widenedToAllMembers =
                    input.action === "EDIT" &&
                    row.status === "PUBLISHED" &&
                    row.audience === "OFFICERS_ONLY" &&
                    result.audience === "ALL_MEMBERS";
                if (narrowedToOfficersOnly) {
                    await tx
                        .update(notifications)
                        .set({ visibility: "OFFICERS_ONLY" })
                        .where(
                            and(
                                eq(notifications.entityType, "announcement"),
                                eq(notifications.entityId, result.id),
                            ),
                        );
                } else if (input.action === "PUBLISH" || widenedToAllMembers) {
                    if (widenedToAllMembers) {
                        // Refresh copy alongside visibility so previously redacted text cannot reappear.
                        await tx
                            .update(notifications)
                            .set({
                                visibility: "ALL_MEMBERS",
                                title:
                                    normalizePlainTextSummary(result.title, 160) ||
                                    "ANNOUNCEMENT_PUBLISHED",
                                body: htmlToPlainTextSummary(result.bodyHtml, 320),
                            })
                            .where(
                                and(
                                    eq(notifications.entityType, "announcement"),
                                    eq(notifications.entityId, result.id),
                                ),
                            );
                    }
                    const targetAudience = widenedToAllMembers ? "ALL_MEMBERS" : result.audience;
                    const eligible = await resolveEligibleRecipients(tx, {
                        audience: targetAudience,
                        excludeActorId: lockedActor.id,
                    });
                    pendingPush = await createNotificationsInTx(tx, {
                        academicTermId: result.academicTermId,
                        category: "ANNOUNCEMENT_PUBLISHED",
                        visibility: visibilityForAudience(targetAudience),
                        title: result.title,
                        bodyHtml: result.bodyHtml,
                        entityType: "announcement",
                        entityId: result.id,
                        actorId: lockedActor.id,
                        dedupeKey: `announcement:${result.id}:published`,
                        recipients: eligible.map((recipient) => ({
                            userId: recipient.userId,
                            actionUrl:
                                recipient.systemRole === "MEMBER"
                                    ? ROUTES.portal.announcements
                                    : `${ROUTES.workspace.announcements}/${result.id}`,
                        })),
                    });
                }

                return {
                    announcement: {
                        ...result,
                        termStatus: term?.status,
                        eventStatus: event?.status ?? null,
                        eventTitle: event?.title ?? null,
                        eventSlug: event?.slug ?? null,
                    },
                    pendingPush,
                };
            },
        );
        schedulePushDispatch(db, updated.pendingPush);
        return apiJson({ announcement: announcementDto(updated.announcement) }, 200, {
            "Cache-Control": "no-store",
        });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
