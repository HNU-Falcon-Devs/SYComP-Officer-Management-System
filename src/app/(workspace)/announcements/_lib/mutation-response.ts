import { z } from "zod";
import type { AnnouncementDto } from "@/app/api/announcements/_lib/validation";

const announcement = z.object({
    readOnlyReason: z.string().nullable(),
    id: z.uuid(),
    academicTermId: z.uuid(),
    eventId: z.uuid().nullable(),
    eventTitle: z.string().nullable(),
    eventSlug: z.string().nullable(),
    title: z.string().trim().min(1),
    bodyHtml: z.string().min(1),
    audience: z.enum(["ALL_MEMBERS", "OFFICERS_ONLY"]),
    status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]),
    isPinned: z.boolean(),
    authoredBy: z.uuid(),
    publishedBy: z.uuid().nullable(),
    publishedAt: z.iso.datetime().nullable(),
    updatedAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
});
const successEnvelope = z.object({ data: z.object({ announcement }) }).strict();
const errorEnvelope = z
    .object({
        error: z.object({
            code: z.string().min(1),
            message: z.string().min(1),
            details: z
                .object({ issues: z.array(z.object({ message: z.string() })).optional() })
                .optional(),
        }),
    })
    .strict();

type Result =
    | { ok: true; announcement: AnnouncementDto }
    | { ok: false; error: { message: string; code?: string } };

export const unverifiedMutation = {
    ok: false,
    error: {
        code: "ANNOUNCEMENT_RESPONSE_UNVERIFIED",
        message:
            "The save could not be verified. Check the announcements list, including Drafts, before retrying.",
    },
} as const;

export async function readAnnouncementResponse(
    response: Response,
    expectedId?: string,
): Promise<Result> {
    // A timeout or gateway failure can follow a successful commit.
    if (
        !response.ok &&
        (response.status < 400 || response.status === 408 || response.status >= 500)
    ) {
        return unverifiedMutation;
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const parsed = errorEnvelope.safeParse(body);
        if (!parsed.success) return unverifiedMutation;
        const { code, message, details } = parsed.data.error;
        return {
            ok: false,
            error: {
                code,
                message: details?.issues?.map((issue) => issue.message).join(" ") || message,
            },
        };
    }
    const parsed = successEnvelope.safeParse(body);
    if (!parsed.success || (expectedId && parsed.data.data.announcement.id !== expectedId)) {
        return unverifiedMutation;
    }
    return { ok: true, announcement: parsed.data.data.announcement };
}
