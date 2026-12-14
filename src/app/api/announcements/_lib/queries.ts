import "server-only";
import { and, desc, eq, getTableColumns, or, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db";
import { academicTerms, announcements, events } from "@/db/schema";
import type { SessionActorDto } from "@/lib/auth/dto";
import type { AnnouncementDto, AnnouncementListQuery } from "./validation";

export const ANNOUNCEMENTS_PAGE_SIZE = 20;

export function announcementVisibility(actor: SessionActorDto) {
    if (actor.accountStatus !== "ACTIVE" || actor.systemRole === "MEMBER") return sql`false`;
    return or(
        and(
            eq(announcements.status, "DRAFT"),
            actor.systemRole === "EXECUTIVE" ? sql`true` : eq(announcements.authoredBy, actor.id),
        ),
        and(
            or(eq(announcements.status, "PUBLISHED"), eq(announcements.status, "ARCHIVED")),
            or(
                eq(announcements.audience, "ALL_MEMBERS"),
                eq(announcements.audience, "OFFICERS_ONLY"),
            ),
        ),
    );
}

// An audited publishing override never grants Super Admin draft browsing or editing.
export function announcementMutationVisibility(actor: SessionActorDto, action: string) {
    return or(
        announcementVisibility(actor),
        actor.accountStatus === "ACTIVE" &&
            actor.systemRole === "SUPER_ADMIN" &&
            action === "PUBLISH"
            ? eq(announcements.status, "DRAFT")
            : undefined,
    );
}

type AnnouncementWithScope = typeof announcements.$inferSelect & {
    termStatus?: (typeof academicTerms.$inferSelect)["status"];
    eventStatus?: (typeof events.$inferSelect)["status"] | null;
    eventTitle?: string | null;
    eventSlug?: string | null;
};

export function announcementAuditState(
    row: typeof announcements.$inferSelect,
    changedFields: string[],
) {
    return {
        academicTermId: row.academicTermId,
        eventId: row.eventId,
        authoredBy: row.authoredBy,
        audience: row.audience,
        status: row.status,
        isPinned: row.isPinned,
        publishedBy: row.publishedBy,
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        changedFields,
    };
}

export function announcementDto(row: AnnouncementWithScope): AnnouncementDto {
    const { termStatus, eventStatus, eventTitle, eventSlug, ...announcement } = row;
    const showEvent = Boolean(row.eventId && eventStatus && eventStatus !== "DRAFT");
    const readOnlyReason =
        row.status === "ARCHIVED"
            ? "Archived announcements are permanent read-only records."
            : termStatus === "CLOSED"
              ? "This academic term is closed. This announcement is permanently read-only."
              : eventStatus === "COMPLETED" || eventStatus === "REJECTED"
                ? `The associated event is ${eventStatus.toLowerCase()}. This announcement is permanently read-only.`
                : null;
    return {
        ...announcement,
        eventTitle: showEvent ? (eventTitle ?? null) : null,
        eventSlug: showEvent ? (eventSlug ?? null) : null,
        readOnlyReason,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        publishedAt: row.publishedAt?.toISOString() ?? null,
    };
}

export async function queryAnnouncements(
    db: DbExecutor,
    actor: SessionActorDto,
    query: AnnouncementListQuery,
) {
    const where = and(
        announcementVisibility(actor),
        eq(announcements.status, query.status),
        query.audience ? eq(announcements.audience, query.audience) : undefined,
    );
    const [rows, counts] = await Promise.all([
        db
            .select({
                ...getTableColumns(announcements),
                termStatus: academicTerms.status,
                eventStatus: events.status,
                eventTitle: events.title,
                eventSlug: events.slug,
            })
            .from(announcements)
            .innerJoin(academicTerms, eq(academicTerms.id, announcements.academicTermId))
            .leftJoin(events, eq(events.id, announcements.eventId))
            .where(where)
            .orderBy(
                desc(announcements.isPinned),
                desc(announcements.publishedAt),
                desc(announcements.createdAt),
                desc(announcements.id),
            )
            .limit(ANNOUNCEMENTS_PAGE_SIZE)
            .offset((query.page - 1) * ANNOUNCEMENTS_PAGE_SIZE),
        db
            .select({ total: sql<number>`count(*)::int` })
            .from(announcements)
            .where(where),
    ]);
    return { items: rows.map(announcementDto), total: counts[0].total };
}

export async function loadAnnouncement(db: DbExecutor, actor: SessionActorDto, id: string) {
    const [row] = await db
        .select({
            ...getTableColumns(announcements),
            termStatus: academicTerms.status,
            eventStatus: events.status,
            eventTitle: events.title,
            eventSlug: events.slug,
        })
        .from(announcements)
        .innerJoin(academicTerms, eq(academicTerms.id, announcements.academicTermId))
        .leftJoin(events, eq(events.id, announcements.eventId))
        .where(and(eq(announcements.id, id), announcementVisibility(actor)))
        .limit(1);
    return row;
}
