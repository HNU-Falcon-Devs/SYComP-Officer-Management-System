import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { attendanceCheckpoints, attendanceRecords, users } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
import { writeAuditLog } from "@/lib/audit";
import {
    confirmScanSchema,
    isTargetActiveOfficerForTerm,
    loadCheckpointContext,
    validateScanWindowAndParentLock,
    type AttendanceRecordDto,
    type CheckpointContext,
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

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const body = await request.json().catch(() => null);
        const input = confirmScanSchema.parse(body);

        const ctx = await loadCheckpointContext(db, input.checkpointId);
        if (!ctx) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:scan");
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }

        const [target] = await db
            .select({ id: users.id })
            .from(users)
            .where(sql`lower(${users.studentIdNumber}) = ${input.studentIdNumber.toLowerCase()}`)
            .limit(1);

        if (!target) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:scan");
            return apiError(404, "STUDENT_NOT_FOUND", "Student ID not found in active masterlist.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        try {
            const outcome = await runAuthorizedTransaction(
                db,
                {
                    actorUserId: session?.user.id,
                    permission: "attendance:scan",
                    breakGlass: input.breakGlass,
                    reason: input.reason,
                    academicTermId: ctx.term.id,
                    academicTermLockMode: "share",
                    eventId: ctx.event?.id,
                    eventLockMode: ctx.event ? "share" : undefined,
                    meetingId: ctx.meeting?.id,
                    meetingLockMode: ctx.meeting ? "share" : undefined,
                    targetUserId: target.id,
                    targetUserLockMode: "share",
                },
                async (tx, { auth, term, event, meeting, targetUser }) => {
                    if (
                        !term ||
                        !targetUser ||
                        (ctx.event && !event) ||
                        (ctx.meeting && !meeting)
                    ) {
                        return { kind: "not_found" as const };
                    }

                    const [checkpoint] = await tx
                        .select()
                        .from(attendanceCheckpoints)
                        .where(eq(attendanceCheckpoints.id, ctx.checkpoint.id))
                        .for("share")
                        .limit(1);

                    if (!checkpoint) {
                        return { kind: "not_found" as const };
                    }

                    const lockedCtx: CheckpointContext = {
                        checkpoint,
                        term: {
                            id: term.id,
                            code: term.code,
                            name: term.name,
                            status: term.status,
                        },
                        event: event
                            ? { id: event.id, title: event.title, status: event.status }
                            : null,
                        meeting: meeting
                            ? { id: meeting.id, title: meeting.title, status: meeting.status }
                            : null,
                    };

                    const windowCheck = validateScanWindowAndParentLock(
                        lockedCtx,
                        auth.actor.systemRole,
                    );
                    if (!windowCheck.ok) {
                        throw new AuthorizationError(
                            windowCheck.status,
                            windowCheck.code,
                            windowCheck.message,
                        );
                    }

                    const targetIsOfficer = await isTargetActiveOfficerForTerm(
                        tx,
                        targetUser,
                        term.id,
                    );

                    if (
                        auth.actor.systemRole === "OFFICER" &&
                        (targetUser.id === auth.actor.id ||
                            targetIsOfficer ||
                            checkpoint.audienceScope === "OFFICERS_ONLY")
                    ) {
                        throw new AuthorizationError(
                            403,
                            "OFFICER_SCAN_RESTRICTED",
                            "Regular officers cannot scan active Officers or Executives (BR-ATT-05).",
                        );
                    }

                    if (checkpoint.audienceScope === "OFFICERS_ONLY" && !targetIsOfficer) {
                        throw new AuthorizationError(
                            400,
                            "AUDIENCE_MISMATCH",
                            "Checkpoint is restricted to active Officers and Executives.",
                        );
                    }

                    if (checkpoint.audienceScope === "GENERAL_MEMBERS" && targetIsOfficer) {
                        throw new AuthorizationError(
                            400,
                            "AUDIENCE_MISMATCH",
                            "Checkpoint is restricted to General Members.",
                        );
                    }

                    const [inserted] = await tx
                        .insert(attendanceRecords)
                        .values({
                            checkpointId: checkpoint.id,
                            userId: targetUser.id,
                            status: "PRESENT",
                            recordedVia: "QR_SCAN",
                            recordedBy: auth.actor.id,
                            recordedAt: now,
                        })
                        .returning();

                    if (auth.isBreakGlass) {
                        await writeAuditLog(tx, {
                            actorId: auth.actor.id,
                            action: "ATTENDANCE_SCAN_BREAK_GLASS",
                            entityType: "attendance_record",
                            entityId: inserted.id,
                            beforeState: null,
                            afterState: {
                                checkpointId: checkpoint.id,
                                userId: targetUser.id,
                                status: inserted.status,
                                recordedVia: inserted.recordedVia,
                            },
                            reason: auth.reason,
                            ipAddress: ip,
                            breakGlass: true,
                        });
                    }

                    return {
                        kind: "ok" as const,
                        actor: auth.actor,
                        checkpoint,
                        targetUser,
                        inserted,
                    };
                },
            );

            if (outcome.kind === "not_found") {
                return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
            }

            const dto: AttendanceRecordDto = {
                id: outcome.inserted.id,
                checkpointId: outcome.inserted.checkpointId,
                checkpointLabel: outcome.checkpoint.label,
                userId: outcome.targetUser.id,
                studentIdNumber: outcome.targetUser.studentIdNumber,
                fullName: outcome.targetUser.fullName,
                systemRole: outcome.targetUser.systemRole,
                status: outcome.inserted.status,
                recordedVia: outcome.inserted.recordedVia,
                recordedAt: outcome.inserted.recordedAt.toISOString(),
                recordedBy: {
                    id: outcome.actor.id,
                    studentIdNumber: outcome.actor.studentIdNumber,
                    fullName: outcome.actor.fullName,
                },
                lastEditedBy: null,
                lastEditedAt: null,
                editReason: null,
            };

            return apiJson({ record: dto }, 201, { "Cache-Control": "no-store" });
        } catch (err) {
            if (isPgUniqueViolation(err)) {
                const [existing] = await db
                    .select({
                        id: attendanceRecords.id,
                        status: attendanceRecords.status,
                        recordedAt: attendanceRecords.recordedAt,
                        recordedVia: attendanceRecords.recordedVia,
                    })
                    .from(attendanceRecords)
                    .where(
                        and(
                            eq(attendanceRecords.checkpointId, ctx.checkpoint.id),
                            eq(attendanceRecords.userId, target.id),
                        ),
                    )
                    .limit(1);

                return apiError(
                    409,
                    "ALREADY_LOGGED",
                    "Attendance has already been recorded for this checkpoint.",
                    existing
                        ? {
                              existingRecord: {
                                  id: existing.id,
                                  status: existing.status,
                                  recordedAt: existing.recordedAt.toISOString(),
                                  recordedVia: existing.recordedVia,
                              },
                          }
                        : undefined,
                );
            }
            throw err;
        }
    } catch (error) {
        return apiErrorResponse(error);
    }
}
