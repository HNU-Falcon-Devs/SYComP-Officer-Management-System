import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { documents, documentTypes } from "@/db/schema";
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
import { validateExternalDriveUrl } from "@/lib/drive/classifier";
import { loadDocumentByIdWithContext, resolveDocumentTargetContext } from "@/lib/drive/queries";
import { externalDocumentSchema } from "@/lib/drive/validation";
import { consumeRateLimit } from "@/lib/security/rate-limit";

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const body = await request.json().catch(() => null);
        const input = externalDocumentSchema.parse(body);

        const targetCtx = await resolveDocumentTargetContext(db, {
            eventId: input.eventId,
            meetingId: input.meetingId,
        });

        if (!targetCtx.ok) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "document:upload");
            return apiError(targetCtx.status, targetCtx.code, targetCtx.message);
        }

        const deps = createDrizzleAuthorizeDeps(db);
        const { actor } = await authorize(
            {
                actor: session?.user ?? null,
            },
            "document:upload",
            {
                termStatus: targetCtx.academicTerm.status,
                eventId: targetCtx.event?.id,
                eventStatus: targetCtx.event ? targetCtx.event.status : null,
                meetingId: targetCtx.meeting?.id,
                meetingStatus: targetCtx.meeting ? targetCtx.meeting.status : null,
                academicTermId: targetCtx.academicTerm.id,
            },
            deps,
        );

        if (targetCtx.event?.status === "DRAFT") {
            await authorize(
                { actor: session?.user ?? null },
                "event:draft:view",
                {
                    ownerUserId: targetCtx.event.createdBy,
                    eventId: targetCtx.event.id,
                    academicTermId: targetCtx.academicTerm.id,
                },
                deps,
            );
        }

        const now = new Date();
        const rateLimit = await consumeRateLimit(db, {
            key: `doc:external:user:${actor.id}`,
            limit: 30,
            windowMs: 15 * 60 * 1000,
            now,
        });
        if (!rateLimit.allowed) {
            const retryAfter = Math.max(
                1,
                Math.ceil((rateLimit.resetAt.getTime() - now.getTime()) / 1000),
            );
            return apiError(
                429,
                "RATE_LIMITED",
                "Too many document link requests. Please try again later.",
                undefined,
                { "Retry-After": String(retryAfter) },
            );
        }

        const [docType] = await db
            .select()
            .from(documentTypes)
            .where(eq(documentTypes.id, input.documentTypeId))
            .limit(1);

        if (!docType) {
            return apiError(404, "DOCUMENT_TYPE_NOT_FOUND", "Document type not found.");
        }
        if (!docType.isActive) {
            return apiError(
                409,
                "DOCUMENT_TYPE_INACTIVE",
                "Selected document type is inactive and cannot accept new documents.",
            );
        }

        const urlCheck = validateExternalDriveUrl(input.webViewLink);
        if (!urlCheck.ok) {
            return apiError(400, "INVALID_EXTERNAL_URL", urlCheck.message);
        }

        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "document:upload",
                academicTermId: targetCtx.academicTerm.id,
                academicTermLockMode: "share",
                eventId: targetCtx.event?.id,
                eventLockMode: "share",
                meetingId: targetCtx.meeting?.id,
                meetingLockMode: "share",
                resource: {
                    eventStatus: targetCtx.event ? undefined : null,
                    meetingStatus: targetCtx.meeting ? undefined : null,
                },
            },
            async (tx, { auth, actor: rawActor, term, event, meeting }) => {
                if (!term) {
                    return { kind: "term_not_found" as const };
                }
                if (targetCtx.event && !event) {
                    return { kind: "event_not_found" as const };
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
                if (targetCtx.meeting && !meeting) {
                    return { kind: "meeting_not_found" as const };
                }

                const [freshDocType] = await tx
                    .select()
                    .from(documentTypes)
                    .where(eq(documentTypes.id, docType.id))
                    .limit(1);

                if (!freshDocType) {
                    return { kind: "doc_type_not_found" as const };
                }
                if (!freshDocType.isActive) {
                    return { kind: "doc_type_inactive" as const };
                }

                const [inserted] = await tx
                    .insert(documents)
                    .values({
                        academicTermId: term.id,
                        documentTypeId: freshDocType.id,
                        eventId: event?.id ?? null,
                        meetingId: meeting?.id ?? null,
                        isProposalAttachment: input.isProposalAttachment,
                        title: input.title,
                        status: input.initialStatus,
                        storageMode: "EXTERNAL_LINK",
                        driveFileId: null,
                        driveFolderCacheId: null,
                        webViewLink: urlCheck.normalizedUrl,
                        originalFilename: null,
                        mimeType: null,
                        fileSizeBytes: null,
                        uploadedBy: auth.actor.id,
                        approvedBy: null,
                        approvedAt: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning({ id: documents.id });

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: "DOCUMENT_EXTERNAL_LINKED",
                    entityType: "document",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        title: input.title,
                        documentTypeId: freshDocType.id,
                        eventId: event?.id ?? null,
                        meetingId: meeting?.id ?? null,
                        isProposalAttachment: input.isProposalAttachment,
                        status: input.initialStatus,
                        storageMode: "EXTERNAL_LINK",
                        webViewLink: urlCheck.normalizedUrl,
                    },
                    reason: input.reason?.trim() || null,
                    ipAddress: ip,
                });

                return { kind: "ok" as const, insertedId: inserted.id };
            },
        );

        if (outcome.kind === "term_not_found") {
            return apiError(409, "NO_ACTIVE_TERM", "Academic term not found.");
        }
        if (outcome.kind === "event_not_found") {
            return apiError(404, "EVENT_NOT_FOUND", "Target event not found.");
        }
        if (outcome.kind === "meeting_not_found") {
            return apiError(404, "MEETING_NOT_FOUND", "Target meeting not found.");
        }
        if (outcome.kind === "doc_type_not_found") {
            return apiError(404, "DOCUMENT_TYPE_NOT_FOUND", "Document type not found.");
        }
        if (outcome.kind === "doc_type_inactive") {
            return apiError(
                409,
                "DOCUMENT_TYPE_INACTIVE",
                "Selected document type is inactive and cannot accept new documents.",
            );
        }

        const loaded = await loadDocumentByIdWithContext(db, outcome.insertedId);
        return apiJson({ document: loaded?.dto }, 201, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
