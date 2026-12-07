import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { attendanceCheckpoints, attendanceRecords, users } from "@/db/schema";
import { isPgUniqueViolation } from "@/lib/admin/settings";
import { writeAuditLog } from "@/lib/audit";
import {
    isTargetActiveOfficerForTerm,
    loadCheckpointContext,
    manualOverrideCreateSchema,
    manualOverridePatchSchema,
    type AttendanceRecordDto,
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
        const input = manualOverrideCreateSchema.parse(body);

        const ctx = await loadCheckpointContext(db, input.checkpointId);
        if (!ctx) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:override");
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }

        const [target] = await db
            .select({ id: users.id })
            .from(users)
            .where(sql`lower(${users.studentIdNumber}) = ${input.studentIdNumber.toLowerCase()}`)
            .limit(1);

        if (!target) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:override");
            return apiError(404, "STUDENT_NOT_FOUND", "Student ID not found in active masterlist.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        try {
            const outcome = await runAuthorizedTransaction(
                db,
                {
                    actorUserId: session?.user.id,
                    permission: "attendance:override",
                    breakGlass: input.breakGlass,
                    reason: input.editReason,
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

                    const targetIsOfficer = await isTargetActiveOfficerForTerm(
                        tx,
                        targetUser,
                        term.id,
                    );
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
                            status: input.status,
                            recordedVia: "MANUAL_EXECUTIVE",
                            recordedBy: auth.actor.id,
                            recordedAt: now,
                            editReason: input.editReason,
                        })
                        .returning();

                    await writeAuditLog(tx, {
                        actorId: auth.actor.id,
                        action: "ATTENDANCE_MANUAL_CREATED",
                        entityType: "attendance_record",
                        entityId: inserted.id,
                        beforeState: null,
                        afterState: {
                            checkpointId: checkpoint.id,
                            userId: targetUser.id,
                            status: inserted.status,
                            recordedVia: inserted.recordedVia,
                        },
                        reason: input.editReason,
                        ipAddress: ip,
                        breakGlass: auth.isBreakGlass,
                        historicalOverride: auth.isHistoricalOverride,
                    });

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
                editReason: outcome.inserted.editReason,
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
                    "An attendance record already exists for this student at this checkpoint. Use PATCH to override it.",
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

export async function PATCH(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const body = await request.json().catch(() => null);
        const input = manualOverridePatchSchema.parse(body);

        const [recordRow] = await db
            .select()
            .from(attendanceRecords)
            .where(eq(attendanceRecords.id, input.recordId))
            .limit(1);

        if (!recordRow) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:override");
            return apiError(404, "RECORD_NOT_FOUND", "Attendance record not found.");
        }

        const ctx = await loadCheckpointContext(db, recordRow.checkpointId);
        if (!ctx) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "attendance:override");
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }

        const now = new Date();
        const ip = getClientIp(request);

        const outcome = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "attendance:override",
                breakGlass: input.breakGlass,
                reason: input.editReason,
                academicTermId: ctx.term.id,
                academicTermLockMode: "share",
                eventId: ctx.event?.id,
                eventLockMode: ctx.event ? "share" : undefined,
                meetingId: ctx.meeting?.id,
                meetingLockMode: ctx.meeting ? "share" : undefined,
            },
            async (tx, { auth, term, event, meeting }) => {
                if (!term || (ctx.event && !event) || (ctx.meeting && !meeting)) {
                    return { kind: "checkpoint_not_found" as const };
                }

                const [checkpoint] = await tx
                    .select({ id: attendanceCheckpoints.id, label: attendanceCheckpoints.label })
                    .from(attendanceCheckpoints)
                    .where(eq(attendanceCheckpoints.id, ctx.checkpoint.id))
                    .for("share")
                    .limit(1);

                if (!checkpoint) {
                    return { kind: "checkpoint_not_found" as const };
                }

                const [existing] = await tx
                    .select()
                    .from(attendanceRecords)
                    .where(eq(attendanceRecords.id, recordRow.id))
                    .for("update")
                    .limit(1);

                if (!existing) {
                    return { kind: "record_not_found" as const };
                }

                const [saved] = await tx
                    .update(attendanceRecords)
                    .set({
                        status: input.status,
                        lastEditedBy: auth.actor.id,
                        lastEditedAt: now,
                        editReason: input.editReason,
                        updatedAt: now,
                    })
                    .where(eq(attendanceRecords.id, existing.id))
                    .returning();

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: "ATTENDANCE_OVERRIDDEN",
                    entityType: "attendance_record",
                    entityId: saved.id,
                    beforeState: {
                        status: existing.status,
                        editReason: existing.editReason,
                    },
                    afterState: {
                        checkpointId: existing.checkpointId,
                        userId: existing.userId,
                        status: saved.status,
                        editReason: saved.editReason,
                    },
                    reason: input.editReason,
                    ipAddress: ip,
                    breakGlass: auth.isBreakGlass,
                    historicalOverride: auth.isHistoricalOverride,
                });

                return {
                    kind: "ok" as const,
                    saved,
                    checkpointLabel: checkpoint.label,
                };
            },
        );

        if (outcome.kind === "checkpoint_not_found") {
            return apiError(404, "CHECKPOINT_NOT_FOUND", "Attendance checkpoint not found.");
        }
        if (outcome.kind === "record_not_found") {
            return apiError(404, "RECORD_NOT_FOUND", "Attendance record not found.");
        }

        const updated = outcome.saved;
        const actorIds = Array.from(
            new Set([updated.userId, updated.recordedBy, updated.lastEditedBy].filter(Boolean) as string[]),
        );
        const userRows = await db
            .select({
                id: users.id,
                studentIdNumber: users.studentIdNumber,
                fullName: users.fullName,
                systemRole: users.systemRole,
            })
            .from(users)
            .where(inArray(users.id, actorIds));
        const userMap = new Map(userRows.map((u) => [u.id, u]));
        const subject = userMap.get(updated.userId);
        const recorder = userMap.get(updated.recordedBy);
        const editor = updated.lastEditedBy ? userMap.get(updated.lastEditedBy) : null;

        const dto: AttendanceRecordDto = {
            id: updated.id,
            checkpointId: updated.checkpointId,
            checkpointLabel: outcome.checkpointLabel,
            userId: updated.userId,
            studentIdNumber: subject?.studentIdNumber ?? "",
            fullName: subject?.fullName ?? "",
            systemRole: subject?.systemRole ?? "MEMBER",
            status: updated.status,
            recordedVia: updated.recordedVia,
            recordedAt: updated.recordedAt.toISOString(),
            recordedBy: recorder
                ? {
                      id: recorder.id,
                      studentIdNumber: recorder.studentIdNumber,
                      fullName: recorder.fullName,
                  }
                : null,
            lastEditedBy: editor
                ? {
                      id: editor.id,
                      studentIdNumber: editor.studentIdNumber,
                      fullName: editor.fullName,
                  }
                : null,
            lastEditedAt: updated.lastEditedAt ? updated.lastEditedAt.toISOString() : null,
            editReason: updated.editReason,
        };

        return apiJson({ record: dto }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
        return apiErrorResponse(error);
    }
}
