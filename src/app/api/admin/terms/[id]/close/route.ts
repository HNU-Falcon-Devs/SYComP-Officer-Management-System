import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { academicTerms, officerAppointments, users } from "@/db/schema";
import { recomputeUserSystemRole } from "@/lib/admin/role-sync";
import { writeAuditLog } from "@/lib/audit";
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

const uuidSchema = z.string().uuid("Invalid term ID.");

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const { id } = await context.params;
        const termId = uuidSchema.parse(id);

        const [preTerm] = await db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.id, termId))
            .limit(1);

        if (!preTerm) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "term:manage");
            return apiError(404, "TERM_NOT_FOUND", "Academic term not found.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        const result = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "term:manage",
                academicTermId: termId,
                academicTermLockMode: "update",
            },
            async (tx, { actor, term }) => {
                if (!term) {
                    return { kind: "not_found" as const };
                }
                if (term.status !== "ACTIVE") {
                    return { kind: "invalid_status" as const, status: term.status };
                }

                const endedAppts = await tx
                    .update(officerAppointments)
                    .set({ isCurrent: false, endedAt: now, updatedAt: now })
                    .where(
                        and(
                            eq(officerAppointments.academicTermId, term.id),
                            eq(officerAppointments.isCurrent, true),
                        ),
                    )
                    .returning({ userId: officerAppointments.userId });

                const [closedTerm] = await tx
                    .update(academicTerms)
                    .set({ status: "CLOSED", closedAt: now, updatedAt: now })
                    .where(eq(academicTerms.id, term.id))
                    .returning();

                const uniqueUserIds = Array.from(new Set(endedAppts.map((a) => a.userId))).sort();
                if (uniqueUserIds.length > 0) {
                    await tx
                        .select({ id: users.id })
                        .from(users)
                        .where(inArray(users.id, uniqueUserIds))
                        .orderBy(asc(users.id))
                        .for("update");
                }

                let downgradedCount = 0;
                for (const uid of uniqueUserIds) {
                    const sync = await recomputeUserSystemRole(tx, uid, null, now);
                    if (sync?.downgraded) {
                        downgradedCount++;
                    }
                }

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "TERM_CLOSED",
                    entityType: "academic_term",
                    entityId: closedTerm.id,
                    beforeState: { status: "ACTIVE" },
                    afterState: {
                        status: "CLOSED",
                        endedAppointmentsCount: endedAppts.length,
                        downgradedCount,
                    },
                    ipAddress: ip,
                });

                return {
                    kind: "ok" as const,
                    closedTerm,
                    endedAppointmentsCount: endedAppts.length,
                    downgradedCount,
                };
            },
        );

        if (result.kind === "not_found") {
            return apiError(404, "TERM_NOT_FOUND", "Academic term not found.");
        }
        if (result.kind === "invalid_status") {
            return apiError(
                409,
                "INVALID_TERM_STATE",
                `Only ACTIVE terms can be closed (current status: ${result.status}).`,
            );
        }

        return apiJson({
            term: {
                id: result.closedTerm.id,
                code: result.closedTerm.code,
                status: result.closedTerm.status,
                closedAt: result.closedTerm.closedAt?.toISOString() ?? null,
            },
            endedAppointmentsCount: result.endedAppointmentsCount,
            downgradedCount: result.downgradedCount,
        });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
