import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { academicTerms, masterlistImports, pushSubscriptions, userSessions, users } from "@/db/schema";
import {
    buildMasterlistPreview,
    hashRowsWithBoundedConcurrency,
    MasterlistParseError,
    MAX_MASTERLIST_ROWS,
} from "@/lib/admin/masterlist";
import { writeAuditLog } from "@/lib/audit";
import { AuthorizationError } from "@/lib/auth/authorize";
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

const commitRowSchema = z.object({
    rowNumber: z.number().int().positive(),
    studentIdNumber: z.string().max(64),
    firstName: z.string().max(120),
    middleName: z.string().max(120).nullable(),
    lastName: z.string().max(120),
    fullName: z.string().max(260),
});

const commitSchema = z.object({
    sourceFilename: z.string().trim().min(1).max(255),
    rows: z.array(commitRowSchema).min(1).max(MAX_MASTERLIST_ROWS),
    flagMissingAsNeedsReview: z.boolean().default(true),
});

const INSERT_CHUNK_SIZE = 200;

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        await assertActorCanAttemptMutation(db, session?.user ?? null, "masterlist:import");

        const body = await request.json().catch(() => null);
        const input = commitSchema.parse(body);

        const [activeTerm] = await db
            .select({ id: academicTerms.id, code: academicTerms.code })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            return apiError(
                409,
                "NO_ACTIVE_TERM",
                "An ACTIVE academic term is required before committing a masterlist.",
            );
        }

        const preview = await buildMasterlistPreview(db, input.rows, input.sourceFilename);
        if (preview.hasBlockingErrors) {
            return apiError(
                400,
                "MASTERLIST_HAS_BLOCKING_WARNINGS",
                "Resolve duplicate, malformed, or formula-prefixed rows before committing.",
                { warnings: preview.warnings.filter((w) => w.blocking) },
            );
        }

        // Hash default passwords outside the DB transaction with bounded concurrency
        const hashedRows = await hashRowsWithBoundedConcurrency(preview.toCreate, 8);
        const missingToFlag = input.flagMissingAsNeedsReview
            ? preview.missingFromMasterlist
            : [];
        const missingIds = missingToFlag.map((m) => m.userId);
        const now = new Date();
        const ip = getClientIp(request);

        const committed = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "masterlist:import",
                academicTermId: activeTerm.id,
                academicTermLockMode: "share",
                extraLocks:
                    missingIds.length > 0
                        ? { users: missingIds.map((id) => ({ id, mode: "update" as const })) }
                        : undefined,
            },
            async (tx, { actor, term }) => {
                if (!term || term.status !== "ACTIVE") {
                    throw new AuthorizationError(
                        409,
                        "NO_ACTIVE_TERM",
                        "An ACTIVE academic term is required before committing a masterlist.",
                    );
                }

                let createdCount = 0;

                for (let i = 0; i < hashedRows.length; i += INSERT_CHUNK_SIZE) {
                    const chunk = hashedRows.slice(i, i + INSERT_CHUNK_SIZE);
                    const inserted = await tx
                        .insert(users)
                        .values(
                            chunk.map((row) => ({
                                studentIdNumber: row.studentIdNumber,
                                firstName: row.firstName,
                                middleName: row.middleName,
                                lastName: row.lastName,
                                fullName: row.fullName,
                                passwordHash: row.passwordHash,
                                mustChangePassword: true,
                                systemRole: "MEMBER" as const,
                                accountStatus: "ACTIVE" as const,
                                createdAt: now,
                                updatedAt: now,
                            })),
                        )
                        .onConflictDoNothing({ target: users.studentIdNumber })
                        .returning({ id: users.id });

                    createdCount += inserted.length;
                }

                if (missingIds.length > 0) {
                    const flaggedRows = await tx
                        .update(users)
                        .set({
                            accountStatus: "NEEDS_REVIEW",
                            statusReason: "MISSING_FROM_MASTERLIST",
                            updatedAt: now,
                        })
                        .where(
                            and(
                                inArray(users.id, missingIds),
                                eq(users.accountStatus, "ACTIVE"),
                            ),
                        )
                        .returning({ id: users.id });

                    const flaggedUserIds = flaggedRows.map((row) => row.id);
                    for (let i = 0; i < flaggedUserIds.length; i += INSERT_CHUNK_SIZE) {
                        const chunk = flaggedUserIds.slice(i, i + INSERT_CHUNK_SIZE);
                        await tx
                            .update(userSessions)
                            .set({ revokedAt: now })
                            .where(
                                and(
                                    inArray(userSessions.userId, chunk),
                                    isNull(userSessions.revokedAt),
                                ),
                            );
                        await tx
                            .delete(pushSubscriptions)
                            .where(inArray(pushSubscriptions.userId, chunk));
                    }
                }

                const flaggedReviewCount = preview.warnings.length + missingToFlag.length;
                const reportSummary = {
                    warnings: preview.warnings,
                    flaggedMissing: missingToFlag,
                };

                const [importRecord] = await tx
                    .insert(masterlistImports)
                    .values({
                        academicTermId: term.id,
                        uploadedBy: actor.id,
                        sourceFilename: input.sourceFilename,
                        totalRows: preview.totalRows,
                        createdCount,
                        skippedExistingCount: preview.existingActive.length,
                        flaggedReviewCount,
                        reportSummary,
                        createdAt: now,
                    })
                    .returning();

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "MASTERLIST_IMPORTED",
                    entityType: "masterlist_import",
                    entityId: importRecord.id,
                    afterState: {
                        academicTermId: term.id,
                        sourceFilename: input.sourceFilename,
                        totalRows: preview.totalRows,
                        createdCount,
                        skippedExistingCount: preview.existingActive.length,
                        flaggedReviewCount,
                    },
                    ipAddress: ip,
                });

                return importRecord;
            },
        );

        return apiJson(
            {
                importRecord: {
                    ...committed,
                    createdAt: committed.createdAt.toISOString(),
                },
            },
            201,
        );
    } catch (error) {
        if (error instanceof MasterlistParseError) {
            return apiError(error.status, error.code, error.message);
        }
        return apiErrorResponse(error);
    }
}
