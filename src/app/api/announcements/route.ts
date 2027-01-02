import { getDb } from "@/db";
import { announcements } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { authorize, AuthorizationError, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import {
    apiErrorResponse,
    apiJson,
    assertSameOrigin,
    getClientIp,
    getServerSession,
} from "@/lib/auth/server";
import { runAuthorizedTransaction } from "@/lib/auth/tx-guards";
import { announcementAuditState, announcementDto, queryAnnouncements } from "./_lib/queries";
import {
    announcementListSchema,
    createAnnouncementSchema,
    resolveBreakGlassFlag,
} from "./_lib/validation";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user },
            "announcement:officers:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );
        const query = announcementListSchema.parse(
            Object.fromEntries(new URL(request.url).searchParams),
        );
        return apiJson(await queryAnnouncements(db, actor, query), 200, {
            "Cache-Control": "no-store",
        });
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
            { actor: session?.user },
            "announcement:officers:view",
            {},
            createDrizzleAuthorizeDeps(db),
        );
        const input = createAnnouncementSchema.parse(await request.json().catch(() => null));
        const row = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "announcement:draft",
                academicTermId: input.academicTermId,
                eventId: input.eventId ?? undefined,
                resource: { eventStatus: null },
                breakGlass: resolveBreakGlassFlag(input),
                reason: input.reason,
            },
            async (tx, { actor, term, event, auth }) => {
                if (!term || term.status !== "ACTIVE") {
                    throw new AuthorizationError(
                        409,
                        "RESOURCE_LOCKED",
                        "Select an active academic term.",
                    );
                }
                if (
                    input.eventId &&
                    (!event || !["APPROVED", "PUBLISHED"].includes(event.status))
                ) {
                    throw new AuthorizationError(
                        400,
                        "INVALID_EVENT",
                        "Select an approved or published event in this term.",
                    );
                }
                const [created] = await tx
                    .insert(announcements)
                    .values({
                        academicTermId: term.id,
                        eventId: event?.id ?? null,
                        title: input.title,
                        bodyHtml: input.bodyHtml,
                        audience: input.audience,
                        authoredBy: actor.id,
                    })
                    .returning();
                await writeAuditLog(tx, {
                    actorId: actor.id,
                    action: "ANNOUNCEMENT_DRAFT_CREATED",
                    entityType: "announcement",
                    entityId: created.id,
                    afterState: announcementAuditState(created, [
                        "academicTermId",
                        "eventId",
                        "title",
                        "bodyHtml",
                        "audience",
                        "status",
                        "authoredBy",
                        "createdAt",
                        "updatedAt",
                    ]),
                    breakGlass: auth.isBreakGlass,
                    reason: auth.reason,
                    ipAddress: getClientIp(request),
                });
                return {
                    ...created,
                    termStatus: term.status,
                    eventStatus: event?.status ?? null,
                    eventTitle: event?.title ?? null,
                    eventSlug: event?.slug ?? null,
                };
            },
        );
        return apiJson({ announcement: announcementDto(row) }, 201, {
            "Cache-Control": "no-store",
        });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
