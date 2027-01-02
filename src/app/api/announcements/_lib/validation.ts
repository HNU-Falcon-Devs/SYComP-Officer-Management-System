import { z } from "zod";
import { sanitizeRichText } from "@/lib/security/sanitize";

export const announcementIdSchema = z.string().uuid();
export const announcementStatusSchema = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]);
export const audienceSchema = z.enum(["ALL_MEMBERS", "OFFICERS_ONLY"]);

const content = {
    title: z.string().trim().min(1, "Title is required.").max(200),
    bodyHtml: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .transform(sanitizeRichText)
        .refine(
            (html) =>
                html
                    .replace(/<[^>]*>/g, "")
                    .replace(/&(?:nbsp|#160|#x0*a0);/gi, " ")
                    .trim().length > 0,
            "Announcement content is required after sanitization.",
        ),
    audience: audienceSchema,
};
const override = {
    breakGlass: z.boolean().optional(),
    break_glass: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
};

function validateBreakGlassAliases(
    input: { breakGlass?: boolean; break_glass?: boolean },
    ctx: z.RefinementCtx,
) {
    if (
        input.breakGlass !== undefined &&
        input.break_glass !== undefined &&
        input.breakGlass !== input.break_glass
    ) {
        ctx.addIssue({
            code: "custom",
            path: ["breakGlass"],
            message: "Conflicting breakGlass and break_glass values.",
        });
    }
}

export function resolveBreakGlassFlag(input: {
    breakGlass?: boolean;
    break_glass?: boolean;
}): boolean | undefined {
    return input.breakGlass ?? input.break_glass;
}

export const createAnnouncementSchema = z
    .object({
        ...content,
        academicTermId: announcementIdSchema,
        eventId: announcementIdSchema.nullable().default(null),
        ...override,
    })
    .strict()
    .superRefine(validateBreakGlassAliases);

const version = { expectedUpdatedAt: z.iso.datetime(), ...override };
export const updateAnnouncementSchema = z
    .discriminatedUnion("action", [
        z.object({ action: z.literal("EDIT"), ...content, ...version }).strict(),
        z.object({ action: z.enum(["PUBLISH", "ARCHIVE", "PIN", "UNPIN"]), ...version }).strict(),
    ])
    .superRefine(validateBreakGlassAliases);

export const announcementListSchema = z.object({
    status: announcementStatusSchema.default("PUBLISHED"),
    audience: z.preprocess(
        (value) => (value === "" ? undefined : value),
        audienceSchema.optional(),
    ),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type AnnouncementListQuery = z.infer<typeof announcementListSchema>;
export type AnnouncementUpdate = z.infer<typeof updateAnnouncementSchema>;

export interface AnnouncementDto {
    readOnlyReason: string | null;
    id: string;
    academicTermId: string;
    eventId: string | null;
    eventTitle: string | null;
    eventSlug: string | null;
    title: string;
    bodyHtml: string;
    audience: "ALL_MEMBERS" | "OFFICERS_ONLY";
    status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
    isPinned: boolean;
    authoredBy: string;
    publishedBy: string | null;
    publishedAt: string | null;
    updatedAt: string;
    createdAt: string;
}
