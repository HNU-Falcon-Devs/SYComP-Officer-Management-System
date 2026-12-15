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

    async function cleanupPortalHomeFixturesAndClose(
        targetConn: DbConnection | undefined,
        owned: {
            userIds: string[];
            eventIds: string[];
            checkpointIds: string[];
        },
    ): Promise<void> {
        if (!targetConn) return;
        const errors: unknown[] = [];
        try {
            const ownedUserIds = Array.from(new Set(owned.userIds));
            const ownedEventIds = Array.from(new Set(owned.eventIds));
            const ownedCheckpointIds = Array.from(new Set(owned.checkpointIds));

            if (
                ownedUserIds.length > 0 ||
                ownedEventIds.length > 0 ||
                ownedCheckpointIds.length > 0
            ) {
                await targetConn.db.transaction(async (tx) => {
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
        } catch (cleanupError) {
            errors.push(cleanupError);
        } finally {
            try {
                await targetConn.client.end({ timeout: 5 });
            } catch (endError) {
                errors.push(endError);
            }
        }
        if (errors.length === 1) {
            throw errors[0];
        }
        if (errors.length > 1) {
            throw new AggregateError(
                errors,
                "Portal Home fixture cleanup and database connection shutdown failed.",
            );
        }
    }

    afterAll(async () => {
        await cleanupPortalHomeFixturesAndClose(conn, {
            userIds: createdUserIds,
            eventIds: createdEventIds,
            checkpointIds: createdCheckpointIds,
        });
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
        expect(home.checkpointsLoggedCount).toBe(3);
        expect(home.myAttendance.map((r) => r.status).sort()).toEqual([
            "EXCUSED",
            "LATE",
            "PRESENT",
        ]);
        // D02: distinct events with PRESENT or LATE (ongoingPub has PRESENT, completedEv has LATE + EXCUSED -> 2 distinct events)
        expect(home.eventsAttendedCount).toBe(2);

        // Public-only DTO verification on upcomingEvents
        const ongoingDto = home.upcomingEvents.find((e) => e.id === ongoingPub.id);
        expect(ongoingDto).toBeDefined();
        expect(ongoingDto?.publicSummary).toBe("Live ongoing event.");
        expect(ongoingDto?.academicTerm.code).toBeTruthy();
        expect("descriptionHtml" in (ongoingDto as unknown as Record<string, unknown>)).toBe(false);
        expect("createdBy" in (ongoingDto as unknown as Record<string, unknown>)).toBe(false);
    });

    it("counts distinct PRESENT/LATE events without counting EXCUSED-only events or double-counting multi-checkpoint events (D02)", async () => {
        const suffix = randomUUID().slice(0, 8);
        const studentId = `PHD2-${suffix}`;
        const passwordHash = await hashPassword(normalizeDefaultPassword("Member", studentId));
        const [member, recorder] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: studentId,
                    firstName: "Member",
                    lastName: suffix,
                    fullName: `Member ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "MEMBER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `PHD2E-${suffix}`,
                    firstName: "Exec",
                    lastName: suffix,
                    fullName: `Exec ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(member.id, recorder.id);

        const now = new Date("2099-08-15T12:00:00Z");
        const insertedEvents = await conn.db
            .insert(events)
            .values([
                {
                    academicTermId: activeTermId,
                    title: `Multi-CP Event ${suffix}`,
                    slug: `multi-cp-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Internal details</p>",
                    publicSummary: "Two attended checkpoints",
                    venue: "HNU Hall",
                    startAt: new Date("2099-08-15T08:00:00Z"),
                    endAt: new Date("2099-08-15T17:00:00Z"),
                    status: "PUBLISHED",
                    createdBy: recorder.id,
                    approvedBy: recorder.id,
                    approvedAt: now,
                    publishedBy: recorder.id,
                    publishedAt: now,
                },
                {
                    academicTermId: activeTermId,
                    title: `Excused Only Event ${suffix}`,
                    slug: `excused-only-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Internal details</p>",
                    publicSummary: "Excused only",
                    venue: "HNU Gym",
                    startAt: new Date("2099-08-16T08:00:00Z"),
                    endAt: new Date("2099-08-16T12:00:00Z"),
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
        for (const ev of insertedEvents) createdEventIds.push(ev.id);
        const [multiCpEvent, excusedOnlyEvent] = insertedEvents;

        const cps = await conn.db
            .insert(attendanceCheckpoints)
            .values([
                {
                    eventId: multiCpEvent.id,
                    label: "AM In",
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: multiCpEvent.id,
                    label: "PM In",
                    audienceScope: "ALL",
                    sortOrder: 2,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
                {
                    eventId: excusedOnlyEvent.id,
                    label: "Session In",
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "CLOSED",
                    createdBy: recorder.id,
                },
            ])
            .returning();
        for (const cp of cps) createdCheckpointIds.push(cp.id);

        await conn.db.insert(attendanceRecords).values([
            {
                checkpointId: cps[0].id,
                userId: member.id,
                status: "PRESENT",
                recordedVia: "QR_SCAN",
                recordedBy: recorder.id,
            },
            {
                checkpointId: cps[1].id,
                userId: member.id,
                status: "LATE",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: recorder.id,
                lastEditedBy: recorder.id,
                lastEditedAt: now,
                editReason: "Late afternoon arrival",
            },
            {
                checkpointId: cps[2].id,
                userId: member.id,
                status: "EXCUSED",
                recordedVia: "MANUAL_EXECUTIVE",
                recordedBy: recorder.id,
                lastEditedBy: recorder.id,
                lastEditedAt: now,
                editReason: "Excused absence",
            },
        ]);

        const home = await loadPortalHomeData(conn.db, member.id, now);
        // 3 checkpoints logged (PRESENT + LATE + EXCUSED), but only 1 distinct attended event (multiCpEvent)
        expect(home.checkpointsLoggedCount).toBe(3);
        expect(home.eventsAttendedCount).toBe(1);
    });

    it("shuts down the database client unconditionally when portal-home fixture cleanup throws without affecting unrelated records (R2-F02)", async () => {
        const tempConn = createDb(directUrl!, { max: 1 });
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(
            normalizeDefaultPassword("Portal", `PHC-${suffix}`),
        );

        let failingUserId: string | undefined;
        let unrelatedUserId: string | undefined;
        let failingEventId: string | undefined;
        let blockingCheckpointId: string | undefined;

        try {
            const [failingUser, unrelatedUser] = await conn.db
                .insert(users)
                .values([
                    {
                        studentIdNumber: `PHC-F-${suffix}`,
                        firstName: "Portal",
                        lastName: `Fail-${suffix}`,
                        fullName: `Portal Cleanup Fail ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "EXECUTIVE",
                        accountStatus: "ACTIVE",
                    },
                    {
                        studentIdNumber: `PHC-U-${suffix}`,
                        firstName: "Portal",
                        lastName: `Unrel-${suffix}`,
                        fullName: `Portal Cleanup Unrelated ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "MEMBER",
                        accountStatus: "ACTIVE",
                    },
                ])
                .returning({ id: users.id });
            failingUserId = failingUser.id;
            unrelatedUserId = unrelatedUser.id;

            const [failingEvent] = await conn.db
                .insert(events)
                .values({
                    academicTermId: activeTermId,
                    title: `Portal Cleanup Event ${suffix}`,
                    slug: `portal-cleanup-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Portal cleanup test</p>",
                    startAt: new Date("2099-07-01T08:00:00Z"),
                    endAt: new Date("2099-07-01T12:00:00Z"),
                    status: "DRAFT",
                    createdBy: failingUser.id,
                })
                .returning({ id: events.id });
            failingEventId = failingEvent.id;

            // Untracked checkpoint blocks deleting failingEvent (ON DELETE RESTRICT)
            const [blockingCheckpoint] = await conn.db
                .insert(attendanceCheckpoints)
                .values({
                    eventId: failingEvent.id,
                    label: `Blocker CP ${suffix}`,
                    audienceScope: "ALL",
                    sortOrder: 1,
                    status: "SCHEDULED",
                    createdBy: unrelatedUser.id,
                })
                .returning({ id: attendanceCheckpoints.id });
            blockingCheckpointId = blockingCheckpoint.id;

            await expect(
                cleanupPortalHomeFixturesAndClose(tempConn, {
                    userIds: [failingUser.id],
                    eventIds: [failingEvent.id],
                    checkpointIds: [],
                }),
            ).rejects.toThrow();

            await expect(tempConn.client`SELECT 1`).rejects.toThrow(/CONNECTION_ENDED/i);

            const [survivingUnrelated] = await conn.db
                .select({ id: users.id })
                .from(users)
                .where(eq(users.id, unrelatedUser.id));
            expect(survivingUnrelated?.id).toBe(unrelatedUser.id);

            await expect(
                conn.db.delete(users).where(eq(users.id, unrelatedUser.id)),
            ).rejects.toThrow();
        } finally {
            if (failingUserId) createdUserIds.push(failingUserId);
            if (unrelatedUserId) createdUserIds.push(unrelatedUserId);
            if (failingEventId) createdEventIds.push(failingEventId);
            if (blockingCheckpointId) createdCheckpointIds.push(blockingCheckpointId);
        }
    });
});
