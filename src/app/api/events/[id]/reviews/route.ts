import { getDb } from "@/db";
import { eventProposalReviews } from "@/db/schema";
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
import { loadEventDetailByIdOrSlug, loadEventProposalReviews } from "../../_lib/queries";
import { createReviewCommentSchema } from "../../_lib/validation";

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

        const reviews = await loadEventProposalReviews(db, loaded.raw.id);
        return apiJson({ reviews }, 200, { "Cache-Control": "no-store" });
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
        const input = createReviewCommentSchema.parse(body);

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
                permission: "event:review:comment",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                eventId: loaded.raw.id,
                eventLockMode: "share",
            },
            async (tx, { auth, actor: lockedActor, event: current }) => {
                if (!current) {
                    return { kind: "not_found" as const };
                }
                if (current.status === "DRAFT") {
                    await authorize(
                        { actor: lockedActor },
                        "event:draft:view",
                        { ownerUserId: current.createdBy, eventId: current.id },
                        createDrizzleAuthorizeDeps(tx),
                    );
                }

                const { actor, isBreakGlass, reason } = auth;
                const [inserted] = await tx
                    .insert(eventProposalReviews)
                    .values({
                        eventId: current.id,
                        reviewerId: actor.id,
                        decisionType: "COMMENT",
                        feedbackNote: input.feedbackNote,
                        revisionNumber: current.revisionCount,
                        createdAt: now,
                    })
                    .returning({ id: eventProposalReviews.id });

                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "EVENT_REVIEW_COMMENTED",
                    entityType: "event_proposal_review",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        eventId: current.id,
                        decisionType: "COMMENT",
                        revisionNumber: current.revisionCount,
                    },
                    reason: isBreakGlass ? reason : null,
                    ipAddress: ip,
                    breakGlass: isBreakGlass,
                });

                return { kind: "created" as const };
            },
        );

        if (outcome.kind === "not_found") {
            return apiError(404, "EVENT_NOT_FOUND", "Event not found.");
        }

        const reviews = await loadEventProposalReviews(db, loaded.raw.id);
        return apiJson({ reviews }, 201, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
