import { randomUUID } from "node:crypto";
import { eq, inArray, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbConnection } from "@/db";
import { seedDatabase } from "@/db/seed";
import {
    academicTerms,
    attendanceCheckpoints,
    attendanceRecords,
    events,
    users,
} from "@/db/schema";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { loadPortalHomeData } from "./_lib/queries";

const directUrl = process.env.DIRECT_DATABASE_URL;

describe.skipIf(!directUrl)("Portal Home ongoing events & verified attendance summary", () => {
    let conn: DbConnection;
    let activeTermId: string;
    const createdUserIds: string[] = [];
    const createdEventIds: string[] = [];
    const createdCheckpointIds: string[] = [];

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [activeTerm] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);
        if (!activeTerm) {
            throw new Error("Expected an ACTIVE academic term for Portal Home DB tests.");
        }
        activeTermId = activeTerm.id;
    });

    afterAll(async () => {
        if (!conn) return;
        const ownedUserIds = Array.from(new Set(createdUserIds));
        const ownedEventIds = Array.from(new Set(createdEventIds));
        const ownedCheckpointIds = Array.from(new Set(createdCheckpointIds));

        if (
            ownedUserIds.length > 0 ||
            ownedEventIds.length > 0 ||
            ownedCheckpointIds.length > 0
        ) {
            await conn.db.transaction(async (tx) => {
                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "attendance_records" DISABLE TRIGGER "attendance_records_no_hard_delete_trg";
                        ALTER TABLE "events" DISABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "users" DISABLE TRIGGER "users_no_hard_delete_trg";
                    `),
                );

                const attPreds = [
                    ...(ownedCheckpointIds.length > 0
                        ? [inArray(attendanceRecords.checkpointId, ownedCheckpointIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(attendanceRecords.userId, ownedUserIds),
                              inArray(attendanceRecords.recordedBy, ownedUserIds),
                          ]
                        : []),
                ];
                if (attPreds.length > 0) {
                    await tx.delete(attendanceRecords).where(or(...attPreds));
                }
                if (ownedCheckpointIds.length > 0) {
                    await tx
                        .delete(attendanceCheckpoints)
                        .where(inArray(attendanceCheckpoints.id, ownedCheckpointIds));
                }
                if (ownedEventIds.length > 0) {
                    await tx.delete(events).where(inArray(events.id, ownedEventIds));
                }
                if (ownedUserIds.length > 0) {
                    await tx.delete(users).where(inArray(users.id, ownedUserIds));
                }

                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "attendance_records" ENABLE TRIGGER "attendance_records_no_hard_delete_trg";
                        ALTER TABLE "events" ENABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "users" ENABLE TRIGGER "users_no_hard_delete_trg";
                    `),
                );
            });
        }
        await conn.client.end();
    });

    it("counts only PRESENT/LATE/EXCUSED checkpoints on PUBLISHED/COMPLETED events and keeps ongoing PUBLISHED events visible", async () => {
        const suffix = randomUUID().slice(0, 8);
        const studentId = `PH-${suffix}`;
        const passwordHash = await hashPassword(normalizeDefaultPassword("Portal", studentId));
        const [member, recorder] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: studentId,
                    firstName: "Portal",
                    lastName: suffix,
                    fullName: `Portal ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "MEMBER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `PHE-${suffix}`,
                    firstName: "Recorder",
                    lastName: suffix,
                    fullName: `Recorder ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(member.id, recorder.id);

        // Anchor far in the future so pre-existing seeded events do not crowd out limit(3)
        const now = new Date("2099-06-15T12:00:00Z");

        const insertedEvents = await conn.db
            .insert(events)
            .values([
                {
                    academicTermId: activeTermId,
                    title: `Ongoing Published ${suffix}`,
                    slug: `ongoing-pub-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Live event</p>",
                    publicSummary: "Live ongoing event.",
                    venue: "HNU Main Hall",
                    startAt: new Date("2099-06-15T08:00:00Z"),
                    endAt: new Date("2099-06-15T17:00:00Z"),
                    status: "PUBLISHED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                    publishedBy: recorder.id,
                    publishedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Upcoming Published ${suffix}`,
                    slug: `upcoming-pub-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Future event</p>",
                    publicSummary: "Upcoming event.",
                    venue: "HNU Lab",
                    startAt: new Date("2099-06-16T08:00:00Z"),
                    endAt: new Date("2099-06-16T12:00:00Z"),
                    status: "PUBLISHED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                    publishedBy: recorder.id,
                    publishedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Ended Published ${suffix}`,
                    slug: `ended-pub-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Ended event</p>",
                    publicSummary: "Ended event.",
                    venue: "HNU Room 101",
                    startAt: new Date("2099-06-15T06:00:00Z"),
                    endAt: new Date("2099-06-15T11:00:00Z"),
                    status: "PUBLISHED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                    publishedBy: recorder.id,
                    publishedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Ongoing Approved ${suffix}`,
                    slug: `ongoing-app-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Unpublished approved event</p>",
                    startAt: new Date("2099-06-15T09:00:00Z"),
                    endAt: new Date("2099-06-15T18:00:00Z"),
                    status: "APPROVED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Completed Archive ${suffix}`,
                    slug: `completed-arch-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Completed event</p>",
                    publicSummary: "Completed event.",
                    venue: "HNU Gym",
                    startAt: new Date("2099-06-15T09:00:00Z"),
                    endAt: new Date("2099-06-15T18:00:00Z"),
                    status: "COMPLETED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                    publishedBy: recorder.id,
                    publishedAt: now,
                    completedBy: recorder.id,
                    completedAt: now,
                },
            ])
            .returning();
        for (const ev of insertedEvents) {
            createdEventIds.push(ev.id);
        }
        const [ongoingPub, upcomingPub, endedPub, ongoingApproved, completedEv] = insertedEvents;

        const checkpoints = await conn.db
            .insert(attendanceCheckpoints)
            .values([
                {
                    eventId: ongoingPub.id,
                    label: "AM In",
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: ongoingPub.id,
                    label: "AM Out",
                    audienceScope: "ALL",
                    sortOrder: 2,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: completedEv.id,
                    label: "PM In",
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: completedEv.id,
                    label: "PM Out",
                    audienceScope: "ALL",
                    sortOrder: 2,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: ongoingApproved.id,
                    label: "Unpublished In",
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
            ])
            .returning();
        for (const cp of checkpoints) {
            createdCheckpointIds.push(cp.id);
        }

        await conn.db.insert(attendanceRecords).values([
            {
                checkpointId: checkpoints[0].id,
                userId: member.id,
                status: "PRESENT",
                recordedVia: "QR_SCAN",
                recordedBy: recorder.id,
            },
            {
                checkpointId: checkpoints[1].id,
                userId: member.id,
                status: "ABSENT",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: recorder.id,
                lastEditedBy: recorder.id,
                lastEditedAt: now,
                editReason: "Did not sign out",
            },
            {
                checkpointId: checkpoints[2].id,
                userId: member.id,
                status: "LATE",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: recorder.id,
                lastEditedBy: recorder.id,
                lastEditedAt: now,
                editReason: "Arrived 15 minutes late",
            },
            {
                checkpointId: checkpoints[3].id,
                userId: member.id,
                status: "EXCUSED",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: recorder.id,
                lastEditedBy: recorder.id,
                lastEditedAt: now,
                editReason: "Approved academic competition excuse",
            },
            {
                checkpointId: checkpoints[4].id,
                userId: member.id,
                status: "PRESENT",
                recordedVia: "QR_SCAN",
                recordedBy: recorder.id,
            },
        ]);

        const home = await loadPortalHomeData(conn.db, member.id, now);
        const eventIds = home.upcomingEvents.map((e) => e.id);

        expect(eventIds).toContain(ongoingPub.id);
        expect(eventIds).toContain(upcomingPub.id);
        expect(eventIds).not.toContain(endedPub.id);
        expect(eventIds).not.toContain(ongoingApproved.id);
        expect(eventIds).not.toContain(completedEv.id);

        // Verified attendance excludes ABSENT and excludes unpublished (APPROVED) events
        expect(home.myAttendance).toHaveLength(3);
        expect(home.myAttendance.map((r) => r.status).sort()).toEqual([
            "EXCUSED",
            "LATE",
            "PRESENT",
        ]);
    });
});
