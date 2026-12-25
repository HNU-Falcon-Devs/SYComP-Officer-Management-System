import { eq, sql } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { documents } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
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
    DRIVE_ACTOR_ID_PROP,
    DRIVE_UPLOAD_NONCE_PROP,
    DriveServiceError,
    getDriveProvider,
    type DriveProvider,
} from "@/lib/drive/adapter";
import { ALLOWED_UPLOAD_EXTENSION_MIMES, verifyFileMagicBytes } from "@/lib/drive/classifier";
import { cleanupOrphanedDriveFile, verifyUploadIntentToken } from "@/lib/drive/client";
import { buildDrivePermissionPayload } from "@/lib/drive/permissions";
import { loadDocumentByIdWithContext, resolveDocumentTargetContext } from "@/lib/drive/queries";
import { uploadFinalizeSchema } from "@/lib/drive/validation";
import { consumeRateLimit } from "@/lib/security/rate-limit";

export async function POST(request: Request) {
    const db = getDb();
    const ip = getClientIp(request);

    let cleanupDriveFileId: string | null = null;
    let cleanupProvider: DriveProvider | null = null;
    let cleanupActorId: string | null = null;

    try {
        assertSameOrigin(request);

        const session = await getServerSession(db);
        const body = await request.json().catch(() => null);
        const input = uploadFinalizeSchema.parse(body);

        await assertActorCanAttemptMutation(db, session?.user ?? null, "document:upload");
        const sessionUserId = session!.user.id;

        const env = getEnv();
        const now = new Date();
        const intentResult = verifyUploadIntentToken(
            input.uploadIntentToken,
            env.UPLOAD_INTENT_SECRET,
            now.getTime(),
        );
        if (!intentResult.ok) {
            return apiError(400, "INVALID_UPLOAD_INTENT", intentResult.message);
        }

        const intent = intentResult.payload;
        if (intent.actorId !== sessionUserId) {
            return apiError(
                403,
                "FORBIDDEN",
                "Upload intent token does not belong to the authenticated user.",
            );
        }

        const [existingDoc] = await db
            .select({ id: documents.id })
            .from(documents)
            .where(eq(documents.driveFileId, input.driveFileId))
            .limit(1);

        if (existingDoc) {
            return apiError(
                409,
                "DUPLICATE_DRIVE_FILE",
                "This Google Drive file has already been registered.",
            );
        }

        const rateLimit = await consumeRateLimit(db, {
            key: `doc:upload-finalize:user:${sessionUserId}`,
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
                "Too many document upload finalizations. Please try again later.",
                undefined,
                { "Retry-After": String(retryAfter) },
            );
        }

        const provider = getDriveProvider(env);
        const meta = await provider.getFileMetadata(input.driveFileId);
        if (!meta || meta.trashed) {
            return apiError(
                404,
                "DRIVE_FILE_NOT_FOUND",
                "Uploaded file was not found in Google Drive.",
            );
        }

        if (
            meta.mimeType === "application/vnd.google-apps.folder" ||
            !meta.parents.includes(intent.parentDriveFolderId)
        ) {
            return apiError(
                400,
                "INVALID_DRIVE_PARENT",
                "Uploaded file parent folder does not match the authorized Drive path.",
            );
        }

        const fileUploadNonce = meta.appProperties?.[DRIVE_UPLOAD_NONCE_PROP];
        const fileActorId = meta.appProperties?.[DRIVE_ACTOR_ID_PROP];
        if (
            !fileUploadNonce ||
            !fileActorId ||
            fileUploadNonce !== intent.uploadNonce ||
            fileActorId !== sessionUserId
        ) {
            return apiError(
                403,
                "UPLOAD_INTENT_MISMATCH",
                "Uploaded Drive file does not match this upload session.",
            );
        }

        cleanupActorId = sessionUserId;
        cleanupProvider = provider;
        cleanupDriveFileId = meta.id;

        const targetCtx = await resolveDocumentTargetContext(db, {
            eventId: intent.eventId,
            meetingId: intent.meetingId,
        });
        if (!targetCtx.ok) {
            await cleanupOrphanedDriveFile(db, provider, {
                driveFileId: meta.id,
                actorId: sessionUserId,
                ipAddress: ip,
                cause: targetCtx.code,
            });
            cleanupDriveFileId = null;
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

        if (!Number.isFinite(meta.size) || meta.size <= 0 || meta.size > env.MAX_UPLOAD_SIZE_BYTES) {
            const status = meta.size > env.MAX_UPLOAD_SIZE_BYTES ? 413 : 400;
            const code = meta.size > env.MAX_UPLOAD_SIZE_BYTES ? "FILE_TOO_LARGE" : "EMPTY_FILE";
            await cleanupOrphanedDriveFile(db, provider, {
                driveFileId: meta.id,
                actorId: actor.id,
                ipAddress: ip,
                cause: code,
            });
            cleanupDriveFileId = null;
            return apiError(
                status,
                code,
                code === "FILE_TOO_LARGE"
                    ? "Uploaded file exceeds the maximum allowed size."
                    : "Uploaded file is empty.",
            );
        }

        const normalizedDriveMime = meta.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
        const allowedMimes = ALLOWED_UPLOAD_EXTENSION_MIMES[intent.expectedExtension];
        if (!allowedMimes || !allowedMimes.includes(normalizedDriveMime)) {
            await cleanupOrphanedDriveFile(db, provider, {
                driveFileId: meta.id,
                actorId: actor.id,
                ipAddress: ip,
                cause: "INVALID_FILE_TYPE",
            });
            cleanupDriveFileId = null;
            return apiError(
                400,
                "INVALID_FILE_TYPE",
                "Uploaded Drive file MIME type does not match the allowed format.",
            );
        }

        const headerBytes = await provider.readFileHeaderBytes(meta.id, 64);
        if (!headerBytes || !verifyFileMagicBytes(intent.expectedExtension, headerBytes)) {
            await cleanupOrphanedDriveFile(db, provider, {
                driveFileId: meta.id,
                actorId: actor.id,
                ipAddress: ip,
                cause: "INVALID_FILE_SIGNATURE",
            });
            cleanupDriveFileId = null;
            return apiError(
                400,
                "INVALID_FILE_SIGNATURE",
                "Uploaded file content signature does not match the declared file type.",
            );
        }

        const permissionPayload = buildDrivePermissionPayload({
            shareMode: env.DRIVE_SHARE_MODE,
            universityEmailDomain: env.UNIVERSITY_EMAIL_DOMAIN,
        });
        await provider.setFilePermission(meta.id, permissionPayload);

        const canonicalMimeType = allowedMimes[0];
        const insertedId = await runAuthorizedTransaction(
            db,
            {
                actorUserId: sessionUserId,
                permission: "document:upload",
                academicTermId: intent.academicTermId,
                academicTermLockMode: "share",
                eventId: intent.eventId ?? undefined,
                eventLockMode: "share",
                meetingId: intent.meetingId ?? undefined,
                meetingLockMode: "share",
                resource: {
                    eventStatus: intent.eventId ? undefined : null,
                    meetingStatus: intent.meetingId ? undefined : null,
                },
            },
            async (tx, { auth, actor: rawActor, term, event, meeting }) => {
                if (!term) {
                    throw new DriveServiceError(404, "NO_ACTIVE_TERM", "Academic term not found.");
                }
                if (intent.eventId && !event) {
                    throw new DriveServiceError(404, "EVENT_NOT_FOUND", "Target event not found.");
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
                if (intent.meetingId && !meeting) {
                    throw new DriveServiceError(
                        404,
                        "MEETING_NOT_FOUND",
                        "Target meeting not found.",
                    );
                }

                await tx.execute(
                    sql`SELECT pg_advisory_xact_lock(hashtext(${`drive_file:${meta.id}`}))`,
                );

                const [duplicateCheck] = await tx
                    .select({ id: documents.id })
                    .from(documents)
                    .where(eq(documents.driveFileId, meta.id))
                    .limit(1);

                if (duplicateCheck) {
                    cleanupDriveFileId = null;
                    throw new DriveServiceError(
                        409,
                        "DUPLICATE_DRIVE_FILE",
                        "This Google Drive file has already been registered.",
                    );
                }

                const [inserted] = await tx
                    .insert(documents)
                    .values({
                        academicTermId: intent.academicTermId,
                        documentTypeId: intent.documentTypeId,
                        eventId: intent.eventId,
                        meetingId: intent.meetingId,
                        isProposalAttachment: intent.isProposalAttachment,
                        title: intent.title,
                        status: intent.initialStatus,
                        storageMode: "DRIVE_UPLOAD",
                        driveFileId: meta.id,
                        driveFolderCacheId: intent.driveFolderCacheId,
                        webViewLink: meta.webViewLink,
                        originalFilename: intent.expectedFilename,
                        mimeType: canonicalMimeType,
                        fileSizeBytes: meta.size,
                        uploadedBy: auth.actor.id,
                        approvedBy: null,
                        approvedAt: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning({ id: documents.id });

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: "DOCUMENT_UPLOADED",
                    entityType: "document",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        title: intent.title,
                        documentTypeId: intent.documentTypeId,
                        eventId: intent.eventId,
                        meetingId: intent.meetingId,
                        isProposalAttachment: intent.isProposalAttachment,
                        status: intent.initialStatus,
                        storageMode: "DRIVE_UPLOAD",
                        driveFileId: meta.id,
                        mimeType: canonicalMimeType,
                        fileSizeBytes: meta.size,
                        driveShareMode: env.DRIVE_SHARE_MODE,
                    },
                    reason: input.reason?.trim() || null,
                    ipAddress: ip,
                });

                return inserted.id;
            },
        );

        cleanupDriveFileId = null;

        const loaded = await loadDocumentByIdWithContext(db, insertedId);
        return apiJson({ document: loaded?.dto }, 201, { "Cache-Control": "no-store" });
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            cleanupDriveFileId = null;
            return apiError(409, "DOCUMENT_CONFLICT", "Document record conflict.");
        }

        if (cleanupDriveFileId && cleanupProvider) {
            const cause =
                error instanceof DriveServiceError
                    ? error.code
                    : error instanceof Error
                      ? error.message
                      : "UPLOAD_FINALIZE_FAILED";
            await cleanupOrphanedDriveFile(db, cleanupProvider, {
                driveFileId: cleanupDriveFileId,
                actorId: cleanupActorId,
                ipAddress: ip,
                cause,
            });
        }

        if (error instanceof DriveServiceError) {
            if (error.code === "DUPLICATE_DRIVE_FILE") {
                return apiError(409, error.code, error.message);
            }
            return apiError(error.status, error.code, error.message);
        }
        return apiErrorResponse(error);
    }
}
