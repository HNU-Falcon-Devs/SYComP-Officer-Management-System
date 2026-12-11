import { getDb } from "@/db";
import { eventCommittees } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
import { writeAuditLog } from "@/lib/audit";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import {
    apiError,
    apiErrorResponse,
    apiJson,
    assertSameOrigin,
    getClientIp,
    getServerSession,
} from "@/lib/auth/server";
import { runAuthorizedTransaction } from "@/lib/auth/tx-guards";
import {
    isEligibleActiveTermOfficer,
    loadEligibleOfficersForTerm,
    loadEventCommittees,
    loadEventDetailByIdOrSlug,
} from "../../_lib/queries";
import { COMMITTEE_ELIGIBLE_EVENT_STATUSES, createCommitteeSchema } from "../../_lib/validation";

export async function GET(
    _request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);

        await authorize({ actor: session?.user ?? null }, "event:workspace:view", {}, deps);

        const { id } = await context.params;
        const loaded = await loadEventDetailByIdOrSlug(db, id);
        if (!loaded) {
            return apiError(404, "EVENT_NOT_FOUND", "Event not found.");
        }

        if (loaded.raw.status === "DRAFT") {
            await authorize(
                { actor: session?.user ?? null },
                "event:draft:view",
                { ownerUserId: loaded.raw.createdBy, eventId: loaded.raw.id },
                deps,
            );
        }

        const [committees, eligibleOfficers] = await Promise.all([
            loadEventCommittees(db, loaded.raw.id, loaded.raw.academicTermId),
            loadEligibleOfficersForTerm(db, loaded.raw.academicTermId),
        ]);

        return apiJson({ committees, eligibleOfficers }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> },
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

        const body = await request.json().catch(() => null);
        const input = createCommitteeSchema.parse(body);

        const { id } = await context.params;
        const loaded = await loadEventDetailByIdOrSlug(db, id);
        if (!loaded) {
            return apiError(404, "EVENT_NOT_FOUND", "Event not found.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "committee:manage",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                eventId: loaded.raw.id,
                eventLockMode: "share",
                extraLocks: { users: [{ id: input.headUserId, mode: "share" }] },
            },
            async (tx, { auth, event: current }) => {
                if (!current) {
                    return { kind: "event_not_found" as const };
                }
                const { actor, isBreakGlass, reason } = auth;

                if (!COMMITTEE_ELIGIBLE_EVENT_STATUSES.has(current.status)) {
                    return { kind: "not_approved" as const };
                }

                const headCheck = await isEligibleActiveTermOfficer(
                    tx,
                    input.headUserId,
                    current.academicTermId,
                );
                if (!headCheck.eligible) {
                    return { kind: "invalid_head" as const, reason: headCheck.reason };
                }

                const [inserted] = await tx
                    .insert(eventCommittees)
                    .values({
                        eventId: current.id,
                        name: input.name,
                        description: input.description ?? null,
                        headUserId: input.headUserId,
                        createdBy: actor.id,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning({ id: eventCommittees.id });

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "COMMITTEE_CREATED",
                    entityType: "event_committee",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        eventId: current.id,
                        name: input.name,
                        description: input.description ?? null,
                        head_user_id: input.headUserId,
                    },
                    reason: isBreakGlass ? reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: isBreakGlass,
                });

                return { kind: "created" as const, id: inserted.id };
            },
        );

        if (outcome.kind === "event_not_found") {
            return apiError(404, "EVENT_NOT_FOUND", "Event not found.");
        }
        if (outcome.kind === "not_approved") {
            return apiError(
                409,
                "EVENT_NOT_APPROVED",
                "Committees can only be created once an event proposal is APPROVED or PUBLISHED (BR-COM-01).",
            );
        }
        if (outcome.kind === "invalid_head") {
            return apiError(
                400,
                "INVALID_COMMITTEE_HEAD",
                outcome.reason ?? "Committee Head must be an active Officer or Executive.",
            );
        }
        const createdId = outcome.id;

        const committees = await loadEventCommittees(db, loaded.raw.id, loaded.raw.academicTermId);
        const created = committees.find((c) => c.id === createdId) ?? null;

        return apiJson({ committee: created, committees }, 201, { "Cache-Control": "no-store" });
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            return apiError(
                409,
                "COMMITTEE_NAME_CONFLICT",
                "A committee with this name already exists for this event.",
            );
        }
        return apiErrorResponse(error);
    }
}
