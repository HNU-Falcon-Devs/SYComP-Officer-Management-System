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

        const preAppointments = await db
            .select({
                userId: officerAppointments.userId,
                grantedSystemRole: officerAppointments.grantedSystemRole,
            })
            .from(officerAppointments)
            .where(
                and(
                    eq(officerAppointments.academicTermId, termId),
                    eq(officerAppointments.isCurrent, true),
                ),
            );

        const hasSuperAdminAppt = preAppointments.some(
            (a) => a.grantedSystemRole === "SUPER_ADMIN",
        );
        const activeSuperAdminRows = hasSuperAdminAppt
            ? await db
                  .select({ id: users.id })
                  .from(users)
                  .where(
                      and(
                          eq(users.systemRole, "SUPER_ADMIN"),
                          eq(users.accountStatus, "ACTIVE"),
                      ),
                  )
            : [];

        const preUserIds = Array.from(
            new Set([
                ...preAppointments.map((a) => a.userId),
                ...activeSuperAdminRows.map((u) => u.id),
            ]),
        );

        const now = new Date();
        const ip = getClientIp(request);

        const result = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "term:manage",
                academicTermId: termId,
                academicTermLockMode: "update",
                actorLockMode: "update",
                extraLocks:
                    preUserIds.length > 0
                        ? { users: preUserIds.map((id) => ({ id, mode: "update" as const })) }
                        : undefined,
            },
            async (tx, { actor, term, scope }) => {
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
                const missingUserIds = uniqueUserIds.filter((uid) => !scope.usersById.has(uid));
                if (missingUserIds.length > 0) {
                    await tx
                        .select({ id: users.id })
                        .from(users)
                        .where(inArray(users.id, missingUserIds))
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
