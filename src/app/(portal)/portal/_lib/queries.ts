import "server-only";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db";
import {
    academicTerms,
    announcements,
    attendanceCheckpoints,
    attendanceRecords,
    events,
} from "@/db/schema";
import type { PublicPortalEventDto } from "@/app/api/events/_lib/validation";

export async function loadPortalHomeData(
    db: DbExecutor,
    actorId: string,
    now: Date = new Date(),
) {
    const [activeTerms, upcomingEventRows, recentNotices, myAttendance] = await Promise.all([
        db
            .select({
                id: academicTerms.id,
                code: academicTerms.code,
                name: academicTerms.name,
            })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1),
        db
            .select({
                id: events.id,
                slug: events.slug,
                title: events.title,
                publicSummary: events.publicSummary,
                venue: events.venue,
                targetAudience: events.targetAudience,
                startAt: events.startAt,
                endAt: events.endAt,
                status: events.status,
                termCode: academicTerms.code,
                termName: academicTerms.name,
            })
            .from(events)
            .innerJoin(academicTerms, eq(events.academicTermId, academicTerms.id))
            .where(and(eq(events.status, "PUBLISHED"), gte(events.endAt, now)))
            .orderBy(asc(events.startAt), asc(events.id))
            .limit(3),
        db
            .select({
                id: announcements.id,
                title: announcements.title,
                isPinned: announcements.isPinned,
                publishedAt: announcements.publishedAt,
            })
            .from(announcements)
            .where(
                and(
                    eq(announcements.status, "PUBLISHED"),
                    eq(announcements.audience, "ALL_MEMBERS"),
                ),
            )
            .orderBy(desc(announcements.isPinned), desc(announcements.publishedAt))
            .limit(3),
        db
            .select({
                id: attendanceRecords.id,
                status: attendanceRecords.status,
                eventId: events.id,
            })
            .from(attendanceRecords)
            .innerJoin(
                attendanceCheckpoints,
                eq(attendanceRecords.checkpointId, attendanceCheckpoints.id),
            )
            .innerJoin(events, eq(attendanceCheckpoints.eventId, events.id))
            .where(
                and(
                    eq(attendanceRecords.userId, actorId),
                    inArray(attendanceRecords.status, ["PRESENT", "LATE", "EXCUSED"]),
                    inArray(events.status, ["PUBLISHED", "COMPLETED"]),
                ),
            ),
    ]);

    const upcomingEvents: PublicPortalEventDto[] = upcomingEventRows.map((ev) => ({
        id: ev.id,
        slug: ev.slug,
        title: ev.title,
        publicSummary: ev.publicSummary,
        venue: ev.venue,
        targetAudience: ev.targetAudience,
        startAt: ev.startAt.toISOString(),
        endAt: ev.endAt.toISOString(),
        status: "PUBLISHED",
        academicTerm: {
            code: ev.termCode,
            name: ev.termName,
        },
    }));

    const attendedEventIds = new Set<string>();
    for (const row of myAttendance) {
        if (row.status === "PRESENT" || row.status === "LATE") {
            attendedEventIds.add(row.eventId);
        }
    }

    return {
        activeTerm: activeTerms[0] ?? null,
        upcomingEvents,
        recentNotices,
        myAttendance,
        eventsAttendedCount: attendedEventIds.size,
        checkpointsLoggedCount: myAttendance.length,
    };
}
