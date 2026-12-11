import "server-only";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db";
import {
    academicTerms,
    announcements,
    attendanceCheckpoints,
    attendanceRecords,
    events,
} from "@/db/schema";

export async function loadPortalHomeData(
    db: DbExecutor,
    actorId: string,
    now: Date = new Date(),
) {
    const [activeTerms, upcomingEvents, recentNotices, myAttendance] = await Promise.all([
        db
            .select({ code: academicTerms.code, name: academicTerms.name })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1),
        db
            .select({
                id: events.id,
                title: events.title,
                venue: events.venue,
                startAt: events.startAt,
                endAt: events.endAt,
                status: events.status,
            })
            .from(events)
            .where(and(eq(events.status, "PUBLISHED"), gte(events.endAt, now)))
            .orderBy(events.startAt)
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
            .select({ id: attendanceRecords.id, status: attendanceRecords.status })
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

    return {
        activeTerm: activeTerms[0] ?? null,
        upcomingEvents,
        recentNotices,
        myAttendance,
    };
}
