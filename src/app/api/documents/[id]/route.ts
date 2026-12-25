import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { documents } from "@/db/schema";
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
import { loadDocumentByIdWithContext } from "@/lib/drive/queries";
import {
    ALLOWED_DOCUMENT_TRANSITIONS,
    isApprovalOrArchiveTransition,
    updateDocumentSchema,
    type DocumentStatus,
} from "@/lib/drive/validation";

const uuidSchema = z.string().uuid("Invalid document ID.");

function resolveAuditAction(from: DocumentStatus, to: DocumentStatus): string {
    if (from !== to) {
        if (to === "APPROVED") return "DOCUMENT_APPROVED";
        if (to === "ARCHIVED") return "DOCUMENT_ARCHIVED";
        if (from === "SUBMITTED" && to === "FOR_REVIEW") return "DOCUMENT_RETURNED_FOR_REVISION";
    }
    return "DOCUMENT_UPDATED";
}

export async function GET(
    _request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);
        await authorize(
            { actor: session?.user ?? null },
            "document:view",
            {},
            deps,
        );

        const { id } = await context.params;
        const documentId = uuidSchema.parse(id);

        const loaded = await loadDocumentByIdWithContext(db, documentId);
        if (!loaded) {
            return apiError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
        }

        if (loaded.eventStatus === "DRAFT") {
            await authorize(
                { actor: session?.user ?? null },
                "event:draft:view",
                {
                    ownerUserId: loaded.eventCreatedBy,
                    eventId: loaded.raw.eventId ?? undefined,
                    academicTermId: loaded.raw.academicTermId,
                },
                deps,
            );
        }

        return apiJson({ document: loaded.dto }, 200, { "Cache-Control": "no-store" });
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
        const { id } = await context.params;
        const documentId = uuidSchema.parse(id);

        const body = await request.json().catch(() => null);
        const input = updateDocumentSchema.parse(body);

        const loaded = await loadDocumentByIdWithContext(db, documentId);
        if (!loaded) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "document:upload");
            return apiError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
        }

        const currentStatus = loaded.raw.status;
        const requestedStatus = input.status ?? currentStatus;
        const requiresApprovePermission =
            isApprovalOrArchiveTransition(currentStatus, requestedStatus) ||
            currentStatus === "APPROVED" ||
            currentStatus === "ARCHIVED";
        const initialPermission = requiresApprovePermission
            ? ("document:approve" as const)
            : ("document:upload" as const);

        const now = new Date();
        const ip = getClientIp(request);

        const txResult = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: initialPermission,
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                eventId: loaded.raw.eventId ?? undefined,
                eventLockMode: "share",
                meetingId: loaded.raw.meetingId ?? undefined,
                meetingLockMode: "share",
                resource: {
                    eventStatus: loaded.raw.eventId ? undefined : null,
                    meetingStatus: loaded.raw.meetingId ? undefined : null,
                },
            },
            async (tx, { auth, actor: rawActor, term, event, meeting }) => {
                const [existing] = await tx
                    .select()
                    .from(documents)
                    .where(eq(documents.id, documentId))
                    .for("update")
                    .limit(1);

                if (!existing) {
                    return { kind: "not_found" as const };
                }

                if (event?.status === "DRAFT") {
                    await authorize(
                        { actor: rawActor },
                        "event:draft:view",
                        {
                            ownerUserId: event.createdBy,
                            eventId: event.id,
                            academicTermId: event.academicTermId,
                        },
                        createDrizzleAuthorizeDeps(tx),
                    );
                }

                const nextStatus = input.status ?? existing.status;
                const freshRequiresApprove =
                    isApprovalOrArchiveTransition(existing.status, nextStatus) ||
                    existing.status === "APPROVED" ||
                    existing.status === "ARCHIVED";

                let activeAuth = auth;
                if (initialPermission === "document:upload" && freshRequiresApprove) {
                    activeAuth = await authorize(
                        {
                            actor: rawActor,
                            breakGlass: input.breakGlass,
                            reason: input.reason,
                        },
                        "document:approve",
                        {
                            academicTermId: existing.academicTermId,
                            termStatus: term?.status ?? null,
                            eventId: event?.id,
                            eventStatus: event ? event.status : null,
                            meetingId: meeting?.id,
                            meetingStatus: meeting ? meeting.status : null,
                        },
                        createDrizzleAuthorizeDeps(tx),
                    );
                }

                if (existing.status === "ARCHIVED") {
                    return { kind: "archived" as const };
                }

                const nextTitle = input.title ?? existing.title;

                if (
                    nextStatus !== existing.status &&
                    !ALLOWED_DOCUMENT_TRANSITIONS[existing.status].includes(nextStatus)
                ) {
                    return { kind: "invalid_transition" as const };
                }

                const titleChanged = nextTitle !== existing.title;
                const statusChanged = nextStatus !== existing.status;

                if (!titleChanged && !statusChanged) {
                    return { kind: "unchanged" as const };
                }

                const transitioningToApproved = statusChanged && nextStatus === "APPROVED";
                const nextApprovedBy = transitioningToApproved
                    ? activeAuth.actor.id
                    : existing.approvedBy;
                const nextApprovedAt = transitioningToApproved ? now : existing.approvedAt;

                const [updated] = await tx
                    .update(documents)
                    .set({
                        title: nextTitle,
                        status: nextStatus,
                        approvedBy: nextApprovedBy,
                        approvedAt: nextApprovedAt,
                        updatedAt: now,
                    })
                    .where(eq(documents.id, existing.id))
                    .returning();

                await writeAuditLog(tx, {
                    actorId: activeAuth.actor.id,
                    action: resolveAuditAction(existing.status, updated.status),
                    entityType: "document",
                    entityId: updated.id,
                    beforeState: {
                        title: existing.title,
                        status: existing.status,
                        approvedBy: existing.approvedBy,
                        approvedAt: existing.approvedAt?.toISOString() ?? null,
                    },
                    afterState: {
                        title: updated.title,
                        status: updated.status,
                        approvedBy: updated.approvedBy,
                        approvedAt: updated.approvedAt?.toISOString() ?? null,
                    },
                    reason: activeAuth.isBreakGlass
                        ? activeAuth.reason
                        : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: activeAuth.isBreakGlass,
                    historicalOverride: activeAuth.isHistoricalOverride,
                });

                return { kind: "updated" as const };
            },
        );

        if (txResult.kind === "not_found") {
            return apiError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
        }
        if (txResult.kind === "archived" || txResult.kind === "invalid_transition") {
            return apiError(
                409,
                "INVALID_DOCUMENT_TRANSITION",
                "Document state transition is no longer valid.",
            );
        }

        const refreshed = await loadDocumentByIdWithContext(db, documentId);
        return apiJson(
            { document: refreshed?.dto ?? loaded.dto },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}
