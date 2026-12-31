import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { academicTerms, events } from "@/db/schema";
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
import { schedulePushDispatch } from "@/lib/notifications/push";
import {
    resolveEligibleRecipients,
    resolveNotificationActionUrl,
} from "@/lib/notifications/recipients";
import { createNotificationsInTx } from "@/lib/notifications/service";
import type { PendingPushBatch } from "@/lib/notifications/types";
import { sanitizeRichText } from "@/lib/security/sanitize";
import {
    generateUniqueEventSlug,
    hasEventSlugConflict,
    loadEventDetailByIdOrSlug,
    queryEventsList,
} from "./_lib/queries";
import {
    createEventSchema,
    eventsListQuerySchema,
    parseEventsSearchParams,
    stripHtmlToPlainText,
} from "./_lib/validation";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "event:workspace:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );

        const url = new URL(request.url);
        const query = eventsListQuerySchema.parse(parseEventsSearchParams(url.searchParams));
        const { items, total } = await queryEventsList(db, actor, query);

        return apiJson(
            {
                items,
                pagination: {
                    page: query.page,
                    limit: query.limit,
                    total,
                },
            },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function POST(request: Request) {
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
        const input = createEventSchema.parse(body);

        const [activeTerm] = await db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            return apiError(
                409,
                "NO_ACTIVE_TERM",
                "An ACTIVE academic term is required before creating event proposals.",
            );
        }

        const startAt = new Date(input.startAt);
        const endAt = new Date(input.endAt);
        const initialStatus = input.submitImmediately ? "PENDING_REVIEW" : "DRAFT";
        const now = new Date();
        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "event:proposal:create",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: activeTerm.id,
                academicTermLockMode: "share",
            },
            async (tx, { auth, term }) => {
                if (term?.status !== "ACTIVE") {
                    return { kind: "no_active_term" as const };
                }

                const sanitizedDescription = sanitizeRichText(input.descriptionHtml);
                if (stripHtmlToPlainText(sanitizedDescription).length === 0) {
                    return { kind: "empty_description" as const };
                }

                if (input.slug && (await hasEventSlugConflict(tx, input.slug))) {
                    return { kind: "slug_conflict" as const };
                }

                const slug = await generateUniqueEventSlug(tx, input.title, input.slug);

                const [inserted] = await tx
                    .insert(events)
                    .values({
                        academicTermId: activeTerm.id,
                        title: input.title,
                        slug,
                        descriptionHtml: sanitizedDescription,
                        publicSummary: input.publicSummary ?? null,
                        venue: input.venue ?? null,
                        targetAudience: input.targetAudience ?? null,
                        startAt,
                        endAt,
                        status: initialStatus,
                        revisionCount: 0,
                        createdBy: auth.actor.id,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning({ id: events.id });

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: input.submitImmediately ? "EVENT_SUBMITTED" : "EVENT_PROPOSAL_CREATED",
                    entityType: "event",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        academicTermId: activeTerm.id,
                        title: input.title,
                        slug,
                        venue: input.venue ?? null,
                        targetAudience: input.targetAudience ?? null,
                        startAt: startAt.toISOString(),
                        endAt: endAt.toISOString(),
                        status: initialStatus,
                    },
                    reason: auth.isBreakGlass ? auth.reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: auth.isBreakGlass,
                    historicalOverride: auth.isHistoricalOverride,
                });

                let pendingPush: PendingPushBatch = { items: [] };
                if (input.submitImmediately) {
                    const eligible = await resolveEligibleRecipients(tx, {
                        audience: "EXECUTIVES_ONLY",
                        excludeActorId: auth.actor.id,
                    });
                    pendingPush = await createNotificationsInTx(tx, {
                        academicTermId: activeTerm.id,
                        category: "PROPOSAL_SUBMITTED",
                        visibility: "OFFICERS_ONLY",
                        title: "Event proposal submitted",
                        body: input.title,
                        entityType: "event",
                        entityId: inserted.id,
                        actorId: auth.actor.id,
                        recipients: eligible.map((recipient) => ({
                            userId: recipient.userId,
                            actionUrl: resolveNotificationActionUrl(recipient.systemRole, {
                                kind: "event",
                                slug,
                                tab: "overview",
                            }),
                        })),
                    });
                }

                return { kind: "created" as const, id: inserted.id, pendingPush };
            },
        );

        if (outcome.kind === "no_active_term") {
            return apiError(
                409,
                "NO_ACTIVE_TERM",
                "An ACTIVE academic term is required before creating event proposals.",
            );
        }
        if (outcome.kind === "empty_description") {
            return apiError(
                400,
                "EMPTY_DESCRIPTION",
                "Proposal description must contain readable text after HTML sanitization.",
            );
        }
        if (outcome.kind === "slug_conflict") {
            return apiError(
                409,
                "EVENT_SLUG_CONFLICT",
                "An event with this slug already exists.",
            );
        }
        schedulePushDispatch(db, outcome.pendingPush);

        const createdId = outcome.id;

        const loaded = await loadEventDetailByIdOrSlug(db, createdId);
        return apiJson({ event: loaded?.dto }, 201, { "Cache-Control": "no-store" });
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            return apiError(
                409,
                "EVENT_SLUG_CONFLICT",
                "An event with this slug already exists in the active academic term.",
            );
        }
        return apiErrorResponse(error);
    }
}
