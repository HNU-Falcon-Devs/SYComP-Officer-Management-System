import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { attendanceCheckpoints, attendanceRecords } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
import { writeAuditLog } from "@/lib/audit";
import {
    loadCheckpointContext,
    toCheckpointDto,
    updateCheckpointSchema,
} from "@/lib/attendance/validation";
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

const uuidSchema = z.string().uuid("Invalid checkpoint ID.");

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const { id } = await context.params;
        const checkpointId = uuidSchema.parse(id);

        const body = await request.json().catch(() => null);
        const input = updateCheckpointSchema.parse(body);

        const ctx = await loadCheckpointContext(db, checkpointId);
        if (!ctx) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "checkpoint:manage");
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "checkpoint:manage",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: ctx.term.id,
                academicTermLockMode: "share",
                eventId: ctx.event?.id,
                eventLockMode: ctx.event ? "share" : undefined,
                meetingId: ctx.meeting?.id,
                meetingLockMode: ctx.meeting ? "share" : undefined,
            },
            async (tx, { auth, term, event, meeting }) => {
                const [existing] = await tx
                    .select()
                    .from(attendanceCheckpoints)
                    .where(eq(attendanceCheckpoints.id, checkpointId))
                    .for("update")
                    .limit(1);

                if (
                    !existing ||
                    !term ||
                    (existing.eventId && !event) ||
                    (existing.meetingId && !meeting)
                ) {
                    return { kind: "not_found" as const };
                }

                if (
                    existing.meetingId !== null &&
                    input.audienceScope !== undefined &&
                    input.audienceScope !== "OFFICERS_ONLY"
                ) {
                    throw new AuthorizationError(
                        400,
                        "INVALID_MEETING_AUDIENCE",
                        "Meeting attendance checkpoints must use OFFICERS_ONLY audience scope.",
                    );
                }

                const nextOpensAt =
                    input.opensAt === undefined
                        ? existing.opensAt
                        : input.opensAt === null
                          ? null
                          : new Date(input.opensAt);
                const nextClosesAt =
                    input.closesAt === undefined
                        ? existing.closesAt
                        : input.closesAt === null
                          ? null
                          : new Date(input.closesAt);

                if (
                    nextOpensAt &&
                    nextClosesAt &&
                    nextClosesAt.getTime() < nextOpensAt.getTime()
                ) {
                    throw new AuthorizationError(
                        400,
                        "INVALID_WINDOW",
                        "Closing time must be on or after opening time.",
                    );
                }

                if (input.status === "OPEN") {
                    if (event && event.status !== "PUBLISHED") {
                        throw new AuthorizationError(
                            409,
                            "EVENT_NOT_PUBLISHED",
                            "Event checkpoints can only be opened once the event is PUBLISHED.",
                        );
                    }
                    if (
                        meeting &&
                        meeting.status !== "SCHEDULED" &&
                        meeting.status !== "ONGOING"
                    ) {
                        throw new AuthorizationError(
                            409,
                            "MEETING_NOT_ACTIVE",
                            "Meeting checkpoints can only be opened for SCHEDULED or ONGOING meetings.",
                        );
                    }
                }

                const nextLabel = input.label ?? existing.label;
                const nextScope = input.audienceScope ?? existing.audienceScope;
                const nextSort = input.sortOrder ?? existing.sortOrder;
                const nextStatus = input.status ?? existing.status;

                const statusChanged = nextStatus !== existing.status;
                const metaChanged =
                    nextLabel !== existing.label ||
                    nextScope !== existing.audienceScope ||
                    nextSort !== existing.sortOrder ||
                    (nextOpensAt?.getTime() ?? null) !== (existing.opensAt?.getTime() ?? null) ||
                    (nextClosesAt?.getTime() ?? null) !== (existing.closesAt?.getTime() ?? null);

                let saved = existing;
                if (statusChanged || metaChanged) {
                    const [updatedRow] = await tx
                        .update(attendanceCheckpoints)
                        .set({
                            label: nextLabel,
                            audienceScope: nextScope,
                            sortOrder: nextSort,
                            opensAt: nextOpensAt,
                            closesAt: nextClosesAt,
                            status: nextStatus,
                            updatedAt: now,
                        })
                        .where(eq(attendanceCheckpoints.id, existing.id))
                        .returning();

                    saved = updatedRow;

                    await writeAuditLog(tx, {
                        actorId: auth.actor.id,
                        action: statusChanged ? "CHECKPOINT_STATE_CHANGED" : "CHECKPOINT_UPDATED",
                        entityType: "attendance_checkpoint",
                        entityId: saved.id,
                        beforeState: {
                            label: existing.label,
                            audienceScope: existing.audienceScope,
                            sortOrder: existing.sortOrder,
                            opensAt: existing.opensAt?.toISOString() ?? null,
                            closesAt: existing.closesAt?.toISOString() ?? null,
                            status: existing.status,
                        },
                        afterState: {
                            label: saved.label,
                            audienceScope: saved.audienceScope,
                            sortOrder: saved.sortOrder,
                            opensAt: saved.opensAt?.toISOString() ?? null,
                            closesAt: saved.closesAt?.toISOString() ?? null,
                            status: saved.status,
                        },
                        reason: auth.isBreakGlass ? auth.reason : input.reason?.trim() || null,
                        ipAddress: ip,
                        breakGlass: auth.isBreakGlass,
                    });
                }

                const [{ total }] = await tx
                    .select({ total: count() })
                    .from(attendanceRecords)
                    .where(eq(attendanceRecords.checkpointId, saved.id));

                return {
                    kind: "ok" as const,
                    checkpoint: saved,
                    parentKind: event ? ("EVENT" as const) : ("MEETING" as const),
                    parentTitle: event?.title ?? meeting?.title ?? "Session",
                    termCode: term.code,
                    recordCount: Number(total),
                };
            },
        );

        if (outcome.kind === "not_found") {
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }

        return apiJson(
            {
                checkpoint: toCheckpointDto(outcome.checkpoint, {
                    parentKind: outcome.parentKind,
                    parentTitle: outcome.parentTitle,
                    termCode: outcome.termCode,
                    recordCount: outcome.recordCount,
                }),
            },
            200,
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
