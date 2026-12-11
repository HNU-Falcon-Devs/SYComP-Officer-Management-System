import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type DbTransaction } from "@/db";
import { eventCommitteeMembers, eventCommittees } from "@/db/schema";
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
import { runAuthorizedTransaction, type AuthorizeInTransactionResult } from "@/lib/auth/tx-guards";
import {
    isEligibleActiveTermOfficer,
    loadEventCommittees,
    loadEventDetailByIdOrSlug,
} from "../../../../_lib/queries";
import {
    COMMITTEE_ELIGIBLE_EVENT_STATUSES,
    committeeMemberMutationSchema,
} from "../../../../_lib/validation";

const uuidSchema = z.string().uuid("Invalid committee ID.");

/**
 * Locks the committee row after the governance scope and evaluates full mutation
 * authority against the synchronized rows. Returns null when the event or committee is missing.
 */
async function lockCommitteeAndAuthorize(
    tx: DbTransaction,
    ctx: AuthorizeInTransactionResult,
    committeeId: string,
    input: { breakGlass?: boolean; reason?: string | null },
) {
    const event = ctx.event;
    if (!event) {
        await assertActorCanAttemptMutation(tx, ctx.actor, "committee:members:manage");
        return null;
    }
    const [committee] = await tx
        .select()
        .from(eventCommittees)
        .where(and(eq(eventCommittees.id, committeeId), eq(eventCommittees.eventId, event.id)))
        .for("update")
        .limit(1);
    const auth = await authorize(
        { actor: ctx.actor, breakGlass: input.breakGlass, reason: input.reason },
        "committee:members:manage",
        {
            termStatus: ctx.term?.status,
            eventStatus: event.status,
            academicTermId: event.academicTermId,
            eventId: event.id,
            committeeId: committee?.id ?? committeeId,
        },
        createDrizzleAuthorizeDeps(tx),
    );
    if (!committee) {
        return null;
    }
    return { event, committee, auth };
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string; committeeId: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        await authorize(
            { actor: session?.user ?? null },
            "event:workspace:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );

        const { id, committeeId: rawCommitteeId } = await context.params;
        const committeeId = uuidSchema.parse(rawCommitteeId);
        const body = await request.json().catch(() => null);
        const input = committeeMemberMutationSchema.parse(body);

        const loaded = await loadEventDetailByIdOrSlug(db, id);
        if (!loaded) {
            return apiError(404, "COMMITTEE_NOT_FOUND", "Event or committee not found.");
        }

        return await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "event:workspace:view",
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                eventId: loaded.raw.id,
                eventLockMode: "share",
                extraLocks: { users: [{ id: input.userId, mode: "share" }] },
            },
            async (tx, ctx) => {
                const locked = await lockCommitteeAndAuthorize(tx, ctx, committeeId, input);
                if (!locked) {
                    return apiError(404, "COMMITTEE_NOT_FOUND", "Event or committee not found.");
                }
                const { event, committee, auth } = locked;
                const { actor, isBreakGlass, reason } = auth;

                if (!COMMITTEE_ELIGIBLE_EVENT_STATUSES.has(event.status)) {
                    return apiError(
                        409,
                        "EVENT_NOT_APPROVED",
                        "Committee rosters can only be modified while an event is APPROVED or PUBLISHED.",
                    );
                }

                if (input.userId === committee.headUserId) {
                    return apiError(
                        400,
                        "HEAD_CANNOT_BE_MEMBER",
                        "The Committee Head is already assigned to lead this committee and cannot be added as a member (BR-COM-04).",
                    );
                }

                const memberCheck = await isEligibleActiveTermOfficer(
                    tx,
                    input.userId,
                    event.academicTermId,
                );
                if (!memberCheck.eligible) {
                    return apiError(
                        400,
                        "INVALID_COMMITTEE_MEMBER",
                        memberCheck.reason ?? "Committee members must be active Officers or Executives.",
                    );
                }

                const now = new Date();
                const ip = getClientIp(request);

                await tx.insert(eventCommitteeMembers).values({
                    committeeId: committee.id,
                    userId: input.userId,
                    addedBy: actor.id,
                    addedAt: now,
                });

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "COMMITTEE_MEMBER_ADDED",
                    entityType: "event_committee",
                    entityId: committee.id,
                    beforeState: null,
                    afterState: {
                        eventId: event.id,
                        committeeId: committee.id,
                        userId: input.userId,
                    },
                    reason: isBreakGlass ? reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: isBreakGlass,
                });

                const committees = await loadEventCommittees(tx, event.id, event.academicTermId);
                return apiJson(
                    { committee: committees.find((c) => c.id === committee.id) ?? null, committees },
                    201,
                    { "Cache-Control": "no-store" },
                );
            },
        );
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            return apiError(
                409,
                "COMMITTEE_MEMBER_EXISTS",
                "Officer is already a member of this committee.",
            );
        }
        return apiErrorResponse(error);
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string; committeeId: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        await authorize(
            { actor: session?.user ?? null },
            "event:workspace:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );

        const { id, committeeId: rawCommitteeId } = await context.params;
        const committeeId = uuidSchema.parse(rawCommitteeId);
        const body = await request.json().catch(() => null);
        const input = committeeMemberMutationSchema.parse(body);

        const loaded = await loadEventDetailByIdOrSlug(db, id);
        if (!loaded) {
            return apiError(404, "COMMITTEE_NOT_FOUND", "Event or committee not found.");
        }

        return await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "event:workspace:view",
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                eventId: loaded.raw.id,
                eventLockMode: "share",
            },
            async (tx, ctx) => {
                const locked = await lockCommitteeAndAuthorize(tx, ctx, committeeId, input);
                if (!locked) {
                    return apiError(404, "COMMITTEE_NOT_FOUND", "Event or committee not found.");
                }
                const { event, committee, auth } = locked;
                const { actor, isBreakGlass, reason } = auth;

                if (!COMMITTEE_ELIGIBLE_EVENT_STATUSES.has(event.status)) {
                    return apiError(
                        409,
                        "EVENT_NOT_APPROVED",
                        "Committee rosters can only be modified while an event is APPROVED or PUBLISHED.",
                    );
                }

                const ip = getClientIp(request);

                const deleted = await tx
                    .delete(eventCommitteeMembers)
                    .where(
                        and(
                            eq(eventCommitteeMembers.committeeId, committee.id),
                            eq(eventCommitteeMembers.userId, input.userId),
                        ),
                    )
                    .returning({ userId: eventCommitteeMembers.userId });

                if (deleted.length === 0) {
                    return apiError(404, "COMMITTEE_MEMBER_NOT_FOUND", "Member is not on this committee.");
                }

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "COMMITTEE_MEMBER_REMOVED",
                    entityType: "event_committee",
                    entityId: committee.id,
                    beforeState: {
                        eventId: event.id,
                        committeeId: committee.id,
                        userId: input.userId,
                    },
                    afterState: null,
                    reason: isBreakGlass ? reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: isBreakGlass,
                });

                const committees = await loadEventCommittees(tx, event.id, event.academicTermId);
                return apiJson(
                    { committee: committees.find((c) => c.id === committee.id) ?? null, committees },
                    200,
                    { "Cache-Control": "no-store" },
                );
            },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}
