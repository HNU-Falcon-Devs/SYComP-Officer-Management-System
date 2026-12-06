import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { academicTerms, officerAppointments, users } from "@/db/schema";
import { recomputeUserSystemRole } from "@/lib/admin/role-sync";
import { isPgUniqueViolation } from "@/lib/admin/settings";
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

        const [preTarget] = await db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.id, termId))
            .limit(1);

        if (!preTarget) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "term:manage");
            return apiError(404, "TERM_NOT_FOUND", "Academic term not found.");
        }

        const [preOutgoing] = await db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        const hasDistinctOutgoing = Boolean(preOutgoing && preOutgoing.id !== termId);
        const preTermIds = hasDistinctOutgoing ? [termId, preOutgoing!.id] : [termId];

        const preAppointments = await db
            .select({
                academicTermId: officerAppointments.academicTermId,
                userId: officerAppointments.userId,
                grantedSystemRole: officerAppointments.grantedSystemRole,
            })
            .from(officerAppointments)
            .where(
                and(
                    inArray(officerAppointments.academicTermId, preTermIds),
                    eq(officerAppointments.isCurrent, true),
                ),
            );

        const hasOutgoingSuperAdmin =
            hasDistinctOutgoing &&
            preAppointments.some(
                (a) =>
                    a.academicTermId === preOutgoing!.id &&
                    a.grantedSystemRole === "SUPER_ADMIN",
            );

        const activeSuperAdminRows = hasOutgoingSuperAdmin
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
                    hasDistinctOutgoing || preUserIds.length > 0
                        ? {
                              ...(hasDistinctOutgoing
                                  ? {
                                        academicTerms: [
                                            { id: preOutgoing!.id, mode: "update" as const },
                                        ],
                                    }
                                  : {}),
                              ...(preUserIds.length > 0
                                  ? {
                                        users: preUserIds.map((id) => ({
                                            id,
                                            mode: "update" as const,
                                        })),
                                    }
                                  : {}),
                          }
                        : undefined,
            },
            async (tx, { actor, term, scope }) => {
                if (!term) {
                    return { kind: "not_found" as const };
                }
                if (term.status !== "DRAFT") {
                    return { kind: "invalid_status" as const, status: term.status };
                }

                const preOutgoingRow =
                    preOutgoing && preOutgoing.id !== term.id
                        ? scope.termsById.get(preOutgoing.id)
                        : undefined;
                const outgoingTerm =
                    preOutgoingRow?.status === "ACTIVE" ? preOutgoingRow : undefined;

                const affectedUserIds = new Set<string>();
                let endedAppointmentsCount = 0;

                if (outgoingTerm) {
                    const outgoingAppts = await tx
                        .update(officerAppointments)
                        .set({ isCurrent: false, endedAt: now, updatedAt: now })
                        .where(
                            and(
                                eq(officerAppointments.academicTermId, outgoingTerm.id),
                                eq(officerAppointments.isCurrent, true),
                            ),
                        )
                        .returning({ userId: officerAppointments.userId });

                    endedAppointmentsCount = outgoingAppts.length;
                    for (const appt of outgoingAppts) {
                        affectedUserIds.add(appt.userId);
                    }

                    await tx
                        .update(academicTerms)
                        .set({ status: "CLOSED", closedAt: now, updatedAt: now })
                        .where(eq(academicTerms.id, outgoingTerm.id));

                    await writeAuditLog(tx, {
                        actorId: actor.id,
                        action: "TERM_CLOSED",
                        entityType: "academic_term",
                        entityId: outgoingTerm.id,
                        beforeState: { status: "ACTIVE" },
                        afterState: { status: "CLOSED", endedAppointmentsCount },
                        ipAddress: ip,
                    });
                }

                // Activate target DRAFT term BEFORE recomputing roles so pre-staged appointments promote cleanly
                const [activatedTerm] = await tx
                    .update(academicTerms)
                    .set({ status: "ACTIVE", activatedAt: now, updatedAt: now })
                    .where(eq(academicTerms.id, term.id))
                    .returning();

                const incomingAppts = await tx
                    .select({ userId: officerAppointments.userId })
                    .from(officerAppointments)
                    .where(
                        and(
                            eq(officerAppointments.academicTermId, activatedTerm.id),
                            eq(officerAppointments.isCurrent, true),
                        ),
                    );

                for (const appt of incomingAppts) {
                    affectedUserIds.add(appt.userId);
                }

                const sortedAffectedIds = Array.from(affectedUserIds).sort();
                const missingAffectedIds = sortedAffectedIds.filter(
                    (uid) => !scope.usersById.has(uid),
                );
                if (missingAffectedIds.length > 0) {
                    await tx
                        .select({ id: users.id })
                        .from(users)
                        .where(inArray(users.id, missingAffectedIds))
                        .orderBy(asc(users.id))
                        .for("update");
                }

                let downgradedCount = 0;
                for (const uid of sortedAffectedIds) {
                    const sync = await recomputeUserSystemRole(tx, uid, activatedTerm.id, now);
                    if (sync?.downgraded) {
                        downgradedCount++;
                    }
                }

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "TERM_ACTIVATED",
                    entityType: "academic_term",
                    entityId: activatedTerm.id,
                    beforeState: { status: "DRAFT" },
                    afterState: {
                        status: "ACTIVE",
                        closedTermId: outgoingTerm?.id ?? null,
                        endedAppointmentsCount,
                        downgradedCount,
                    },
                    ipAddress: ip,
                });

                return {
                    kind: "ok" as const,
                    activatedTerm,
                    closedTermId: outgoingTerm?.id ?? null,
                    endedAppointmentsCount,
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
                `Only DRAFT terms can be activated (current status: ${result.status}).`,
            );
        }

        return apiJson({
            term: {
                id: result.activatedTerm.id,
                code: result.activatedTerm.code,
                name: result.activatedTerm.name,
                status: result.activatedTerm.status,
                activatedAt: result.activatedTerm.activatedAt?.toISOString() ?? null,
            },
            rollover: {
                closedTermId: result.closedTermId,
                endedAppointmentsCount: result.endedAppointmentsCount,
                downgradedCount: result.downgradedCount,
            },
        });
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            return apiError(
                409,
                "INVALID_TERM_STATE",
                "Another academic term is already ACTIVE.",
            );
        }
        return apiErrorResponse(error);
    }
}
