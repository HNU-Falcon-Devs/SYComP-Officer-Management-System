import { z } from "zod";
import { getDb } from "@/db";
import { attendanceCheckpoints } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
import { writeAuditLog } from "@/lib/audit";
import {
    CHECKPOINT_STATUSES,
    createCheckpointSchema,
    loadCheckpointsWithCounts,
    loadOpenScannerCheckpoints,
    resolveParentContext,
    toCheckpointDto,
} from "@/lib/attendance/validation";
import { authorize, AuthorizationError, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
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

const listQuerySchema = z.object({
    eventId: z.string().uuid("Invalid event ID.").optional(),
    meetingId: z.string().uuid("Invalid meeting ID.").optional(),
    status: z.enum(CHECKPOINT_STATUSES).optional(),
    forScanner: z.enum(["true", "false"]).optional(),
});

const PRE_APPROVAL_EVENT_STATUSES = new Set(["DRAFT", "PENDING_REVIEW", "NEEDS_REVISION"]);

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "attendance:export",
            {},
            createDrizzleAuthorizeDeps(db),
        );

        const url = new URL(request.url);
        const query = listQuerySchema.parse({
            eventId: url.searchParams.get("eventId") || undefined,
            meetingId: url.searchParams.get("meetingId") || undefined,
            status: url.searchParams.get("status") || undefined,
            forScanner: url.searchParams.get("forScanner") || undefined,
        });

        const checkpoints =
            query.forScanner === "true"
                ? await loadOpenScannerCheckpoints(db, actor.systemRole)
                : await loadCheckpointsWithCounts(db, {
                      eventId: query.eventId,
                      meetingId: query.meetingId,
                      status: query.status,
                  });

        return apiJson({ checkpoints }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const body = await request.json().catch(() => null);
        const input = createCheckpointSchema.parse(body);

        const parent = await resolveParentContext(db, {
            eventId: input.eventId,
            meetingId: input.meetingId,
        });

        if (!parent) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "checkpoint:manage");
            return apiError(404, "PARENT_NOT_FOUND", "Target event or meeting was not found.");
        }

        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "checkpoint:manage",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: parent.academicTermId,
                academicTermLockMode: "share",
                eventId: input.eventId,
                eventLockMode: input.eventId ? "share" : undefined,
                meetingId: input.meetingId,
                meetingLockMode: input.meetingId ? "share" : undefined,
            },
            async (tx, { auth, term, event, meeting }) => {
                if (!term || (input.eventId && !event) || (input.meetingId && !meeting)) {
                    return { kind: "not_found" as const };
                }

                if (
                    meeting &&
                    input.audienceScope &&
                    input.audienceScope !== "OFFICERS_ONLY"
                ) {
                    throw new AuthorizationError(
                        400,
                        "INVALID_MEETING_AUDIENCE",
                        "Meeting attendance checkpoints must use OFFICERS_ONLY audience scope.",
                    );
                }

                if (event && PRE_APPROVAL_EVENT_STATUSES.has(event.status)) {
                    throw new AuthorizationError(
                        409,
                        "EVENT_NOT_APPROVED",
                        "Checkpoints can only be configured once an event proposal is APPROVED.",
                    );
                }

                const resolvedAudienceScope = meeting
                    ? "OFFICERS_ONLY"
                    : (input.audienceScope ?? "ALL");

                const [inserted] = await tx
                    .insert(attendanceCheckpoints)
                    .values({
                        eventId: event?.id ?? null,
                        meetingId: meeting?.id ?? null,
                        label: input.label,
                        audienceScope: resolvedAudienceScope,
                        sortOrder: input.sortOrder,
                        opensAt: input.opensAt ? new Date(input.opensAt) : null,
                        closesAt: input.closesAt ? new Date(input.closesAt) : null,
                        status: "SCHEDULED",
                        createdBy: auth.actor.id,
                    })
                    .returning();

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: "CHECKPOINT_CREATED",
                    entityType: "attendance_checkpoint",
                    entityId: inserted.id,
                    beforeState: null,
                    afterState: {
                        eventId: inserted.eventId,
                        meetingId: inserted.meetingId,
                        label: inserted.label,
                        audienceScope: inserted.audienceScope,
                        sortOrder: inserted.sortOrder,
                        status: inserted.status,
                    },
                    reason: auth.isBreakGlass ? auth.reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: auth.isBreakGlass,
                });

                return {
                    kind: "ok" as const,
                    created: inserted,
                    parentKind: event ? ("EVENT" as const) : ("MEETING" as const),
                    parentTitle: event?.title ?? meeting?.title ?? parent.parentTitle,
                    termCode: term.code,
                };
            },
        );

        if (outcome.kind === "not_found") {
            return apiError(404, "PARENT_NOT_FOUND", "Target event or meeting was not found.");
        }

        return apiJson(
            {
                checkpoint: toCheckpointDto(outcome.created, {
                    parentKind: outcome.parentKind,
                    parentTitle: outcome.parentTitle,
                    termCode: outcome.termCode,
                    recordCount: 0,
                }),
            },
            201,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        if (isPgUniqueViolation(error)) {
            return apiError(
                409,
                "CHECKPOINT_CONFLICT",
                "A checkpoint with that label already exists for this event or meeting.",
            );
        }
        return apiErrorResponse(error);
    }
}
