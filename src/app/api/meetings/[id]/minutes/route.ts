import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { meetings } from "@/db/schema";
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
import { loadMeetingDetailById, sanitizeNullableRichText } from "../../_lib/queries";
import { updateMeetingMinutesSchema } from "../../_lib/validation";

const uuidSchema = z.string().uuid("Invalid meeting ID.");

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> },
) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const { id } = await context.params;
        const meetingId = uuidSchema.parse(id);

        const body = await request.json().catch(() => null);
        const input = updateMeetingMinutesSchema.parse(body);

        const loaded = await loadMeetingDetailById(db, meetingId);
        if (!loaded) {
            await assertActorCanAttemptMutation(db, session?.user ?? null, "meeting:minutes:edit");
            return apiError(404, "MEETING_NOT_FOUND", "Officer meeting not found.");
        }

        const sanitizedMinutes = sanitizeNullableRichText(input.minutesHtml);
        const now = new Date();
        const ip = getClientIp(request);

        const found = await runAuthorizedTransaction(
            db,
            {
                actorUserId: session?.user.id,
                permission: "meeting:minutes:edit",
                breakGlass: input.breakGlass,
                reason: input.reason,
                academicTermId: loaded.raw.academicTermId,
                academicTermLockMode: "share",
                meetingId,
                meetingLockMode: "update",
            },
            async (tx, { auth, meeting: existing }) => {
                if (!existing) {
                    return false;
                }

                await tx
                    .update(meetings)
                    .set({
                        minutesHtml: sanitizedMinutes,
                        updatedAt: now,
                    })
                    .where(eq(meetings.id, existing.id));

                await writeAuditLog(tx, {
                    actorId: auth.actor.id,
                    action: "MEETING_MINUTES_UPDATED",
                    entityType: "meeting",
                    entityId: existing.id,
                    beforeState: {
                        hasMinutes: Boolean(existing.minutesHtml),
                        minutesLength: existing.minutesHtml?.length ?? 0,
                    },
                    afterState: {
                        hasMinutes: Boolean(sanitizedMinutes),
                        minutesLength: sanitizedMinutes?.length ?? 0,
                    },
                    reason: auth.isBreakGlass ? auth.reason : input.reason?.trim() || null,
                    ipAddress: ip,
                    breakGlass: auth.isBreakGlass,
                    historicalOverride: auth.isHistoricalOverride,
                });
                return true;
            },
        );

        if (!found) {
            return apiError(404, "MEETING_NOT_FOUND", "Officer meeting not found.");
        }

        const refreshed = await loadMeetingDetailById(db, meetingId);
        return apiJson(
            { meeting: refreshed?.dto ?? loaded.dto },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}
