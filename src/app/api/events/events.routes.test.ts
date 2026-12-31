import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection, type DbTransaction } from "@/db";
import { seedDatabase } from "@/db/seed";
import {
    academicTerms,
    announcements,
    attendanceCheckpoints,
    attendanceRecords,
    auditLogs,
    documents,
    eventCommitteeMembers,
    eventCommittees,
    eventProposalReviews,
    events,
    notifications,
    officerAppointments,
    pushSubscriptions,
    taskAssignees,
    tasks,
    userSessions,
    users,
    verificationTokens,
} from "@/db/schema";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";

const cookieJar = vi.hoisted(() => ({
    value: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({
        get: (name: string) =>
            name === SESSION_COOKIE_NAME && cookieJar.value
                ? { name, value: cookieJar.value }
                : undefined,
    }),
}));

import { GET as portalCalendarGet } from "../portal/calendar/route";
import { DELETE as committeeMemberDelete, POST as committeeMemberPost } from "./[id]/committees/[committeeId]/members/route";
import { PATCH as committeePatch } from "./[id]/committees/[committeeId]/route";
import { GET as committeesGet, POST as committeesPost } from "./[id]/committees/route";
import { GET as reviewsGet, POST as reviewsPost } from "./[id]/reviews/route";
import { GET as eventByIdGet, PATCH as eventByIdPatch } from "./[id]/route";
import { POST as eventTransitionPost } from "./[id]/transition/route";
import { GET as eventsGet, POST as eventsPost } from "./route";

const directUrl = process.env.DIRECT_DATABASE_URL;

function makeJsonRequest(
    path: string,
    method: string,
    body?: unknown,
    options?: { origin?: string | null },
) {
    const headers: Record<string, string> = {};
    if (options?.origin !== null) {
        headers.origin = options?.origin ?? "http://localhost:3000";
    }
    if (body !== undefined) {
        headers["content-type"] = "application/json";
    }
    return new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
}

describe.skipIf(!directUrl)("M3B Events, Lifecycle, Event Hub & Committees routes (local Supabase)", () => {
    let conn: DbConnection;
    let activeTermId: string;
    const createdUserIds: string[] = [];
    const createdTermIds: string[] = [];
    const createdEventIds: string[] = [];

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [activeTerm] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            throw new Error("Expected a seeded ACTIVE academic term for M3B route tests.");
        }
        activeTermId = activeTerm.id;
    });

    async function cleanupEventsFixturesAndClose(
        targetConn: DbConnection | undefined,
        owned: {
            userIds: string[];
            termIds: string[];
            eventIds: string[];
        },
    ): Promise<void> {
        if (!targetConn) return;
        const errors: unknown[] = [];
        try {
            const ownedUserIds = Array.from(new Set(owned.userIds));
            const ownedTermIds = Array.from(new Set(owned.termIds));

            if (ownedUserIds.length > 0 || ownedTermIds.length > 0 || owned.eventIds.length > 0) {
                await targetConn.db.transaction(async (tx) => {
                const eventPredicates = [
                    ...(owned.eventIds.length > 0 ? [inArray(events.id, owned.eventIds)] : []),
                    ...(ownedUserIds.length > 0 ? [inArray(events.createdBy, ownedUserIds)] : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(events.academicTermId, ownedTermIds)]
                        : []),
                ];
                const ownedEvents =
                    eventPredicates.length > 0
                        ? await tx
                              .select({ id: events.id })
                              .from(events)
                              .where(or(...eventPredicates))
                        : [];
                const ownedEventIds = ownedEvents.map((r) => r.id);

                const committeePredicates = [
                    ...(ownedEventIds.length > 0
                        ? [inArray(eventCommittees.eventId, ownedEventIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(eventCommittees.createdBy, ownedUserIds),
                              inArray(eventCommittees.headUserId, ownedUserIds),
                          ]
                        : []),
                ];
                const ownedCommittees =
                    committeePredicates.length > 0
                        ? await tx
                              .select({ id: eventCommittees.id })
                              .from(eventCommittees)
                              .where(or(...committeePredicates))
                        : [];
                const ownedCommitteeIds = ownedCommittees.map((r) => r.id);

                const taskPredicates = [
                    ...(ownedEventIds.length > 0 ? [inArray(tasks.eventId, ownedEventIds)] : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(tasks.academicTermId, ownedTermIds)]
                        : []),
                    ...(ownedUserIds.length > 0 ? [inArray(tasks.createdBy, ownedUserIds)] : []),
                ];
                const ownedTasks =
                    taskPredicates.length > 0
                        ? await tx
                              .select({ id: tasks.id })
                              .from(tasks)
                              .where(or(...taskPredicates))
                        : [];
                const ownedTaskIds = ownedTasks.map((r) => r.id);

                const checkpointPredicates = [
                    ...(ownedEventIds.length > 0
                        ? [inArray(attendanceCheckpoints.eventId, ownedEventIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [inArray(attendanceCheckpoints.createdBy, ownedUserIds)]
                        : []),
                ];
                const ownedCheckpoints =
                    checkpointPredicates.length > 0
                        ? await tx
                              .select({ id: attendanceCheckpoints.id })
                              .from(attendanceCheckpoints)
                              .where(or(...checkpointPredicates))
                        : [];
                const ownedCheckpointIds = ownedCheckpoints.map((r) => r.id);

                const allOwnedEntityIds = Array.from(
                    new Set([
                        ...ownedUserIds,
                        ...ownedTermIds,
                        ...ownedEventIds,
                        ...ownedCommitteeIds,
                        ...ownedTaskIds,
                        ...ownedCheckpointIds,
                    ]),
                );

                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "audit_logs" DISABLE TRIGGER "audit_logs_immutable_trg";
                        ALTER TABLE "attendance_records" DISABLE TRIGGER "attendance_records_no_hard_delete_trg";
                        ALTER TABLE "events" DISABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "officer_appointments" DISABLE TRIGGER "officer_appointments_no_hard_delete_trg";
                        ALTER TABLE "academic_terms" DISABLE TRIGGER "academic_terms_no_hard_delete_trg";
                        ALTER TABLE "users" DISABLE TRIGGER "users_no_hard_delete_trg";
                    `),
                );

                const auditPredicates = [
                    ...(ownedUserIds.length > 0
                        ? [inArray(auditLogs.actorId, ownedUserIds)]
                        : []),
                    ...(allOwnedEntityIds.length > 0
                        ? [inArray(auditLogs.entityId, allOwnedEntityIds)]
                        : []),
                ];
                if (auditPredicates.length > 0) {
                    await tx.delete(auditLogs).where(or(...auditPredicates));
                }

                const notificationPredicates = [
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(notifications.userId, ownedUserIds),
                              inArray(notifications.actorId, ownedUserIds),
                          ]
                        : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(notifications.academicTermId, ownedTermIds)]
                        : []),
                    ...(allOwnedEntityIds.length > 0
                        ? [inArray(notifications.entityId, allOwnedEntityIds)]
                        : []),
                ];
                if (notificationPredicates.length > 0) {
                    await tx.delete(notifications).where(or(...notificationPredicates));
                }
                if (ownedUserIds.length > 0) {
                    await tx
                        .delete(pushSubscriptions)
                        .where(inArray(pushSubscriptions.userId, ownedUserIds));
                }

                const assigneePredicates = [
                    ...(ownedTaskIds.length > 0
                        ? [inArray(taskAssignees.taskId, ownedTaskIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(taskAssignees.userId, ownedUserIds),
                              inArray(taskAssignees.assignedBy, ownedUserIds),
                          ]
                        : []),
                ];
                if (assigneePredicates.length > 0) {
                    await tx.delete(taskAssignees).where(or(...assigneePredicates));
                }
                if (ownedTaskIds.length > 0) {
                    await tx.delete(tasks).where(inArray(tasks.id, ownedTaskIds));
                }

                const docPredicates = [
                    ...(ownedEventIds.length > 0
                        ? [inArray(documents.eventId, ownedEventIds)]
                        : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(documents.academicTermId, ownedTermIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [inArray(documents.uploadedBy, ownedUserIds)]
                        : []),
                ];
                if (docPredicates.length > 0) {
                    await tx.delete(documents).where(or(...docPredicates));
                }

                const attRecordPredicates = [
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
                if (attRecordPredicates.length > 0) {
                    await tx.delete(attendanceRecords).where(or(...attRecordPredicates));
                }
                if (ownedCheckpointIds.length > 0) {
                    await tx
                        .delete(attendanceCheckpoints)
                        .where(inArray(attendanceCheckpoints.id, ownedCheckpointIds));
                }

                const memberPredicates = [
                    ...(ownedCommitteeIds.length > 0
                        ? [inArray(eventCommitteeMembers.committeeId, ownedCommitteeIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(eventCommitteeMembers.userId, ownedUserIds),
                              inArray(eventCommitteeMembers.addedBy, ownedUserIds),
                          ]
                        : []),
                ];
                if (memberPredicates.length > 0) {
                    await tx.delete(eventCommitteeMembers).where(or(...memberPredicates));
                }
                if (ownedCommitteeIds.length > 0) {
                    await tx
                        .delete(eventCommittees)
                        .where(inArray(eventCommittees.id, ownedCommitteeIds));
                }

                const reviewPredicates = [
                    ...(ownedEventIds.length > 0
                        ? [inArray(eventProposalReviews.eventId, ownedEventIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [inArray(eventProposalReviews.reviewerId, ownedUserIds)]
                        : []),
                ];
                if (reviewPredicates.length > 0) {
                    await tx.delete(eventProposalReviews).where(or(...reviewPredicates));
                }

                const announcementPredicates = [
                    ...(ownedEventIds.length > 0
                        ? [inArray(announcements.eventId, ownedEventIds)]
                        : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(announcements.academicTermId, ownedTermIds)]
                        : []),
                    ...(ownedUserIds.length > 0
                        ? [inArray(announcements.authoredBy, ownedUserIds)]
                        : []),
                ];
                if (announcementPredicates.length > 0) {
                    await tx.delete(announcements).where(or(...announcementPredicates));
                }

                if (ownedEventIds.length > 0) {
                    await tx.delete(events).where(inArray(events.id, ownedEventIds));
                }

                const appointmentPredicates = [
                    ...(ownedUserIds.length > 0
                        ? [
                              inArray(officerAppointments.userId, ownedUserIds),
                              inArray(officerAppointments.appointedBy, ownedUserIds),
                          ]
                        : []),
                    ...(ownedTermIds.length > 0
                        ? [inArray(officerAppointments.academicTermId, ownedTermIds)]
                        : []),
                ];
                if (appointmentPredicates.length > 0) {
                    await tx.delete(officerAppointments).where(or(...appointmentPredicates));
                }

                if (ownedTermIds.length > 0) {
                    await tx
                        .delete(academicTerms)
                        .where(inArray(academicTerms.id, ownedTermIds));
                }

                if (ownedUserIds.length > 0) {
                    await tx
                        .delete(verificationTokens)
                        .where(inArray(verificationTokens.userId, ownedUserIds));
                    await tx
                        .delete(userSessions)
                        .where(inArray(userSessions.userId, ownedUserIds));
                    await tx
                        .update(users)
                        .set({ disabledBy: null })
                        .where(inArray(users.disabledBy, ownedUserIds));
                    await tx.delete(users).where(inArray(users.id, ownedUserIds));
                }

                await tx.execute(
                    sql.raw(`
                        ALTER TABLE "audit_logs" ENABLE TRIGGER "audit_logs_immutable_trg";
                        ALTER TABLE "attendance_records" ENABLE TRIGGER "attendance_records_no_hard_delete_trg";
                        ALTER TABLE "events" ENABLE TRIGGER "events_no_hard_delete_trg";
                        ALTER TABLE "officer_appointments" ENABLE TRIGGER "officer_appointments_no_hard_delete_trg";
                        ALTER TABLE "academic_terms" ENABLE TRIGGER "academic_terms_no_hard_delete_trg";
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
                "Events fixture cleanup and database connection shutdown failed.",
            );
        }
    }

    afterAll(async () => {
        await cleanupEventsFixturesAndClose(conn, {
            userIds: createdUserIds,
            termIds: createdTermIds,
            eventIds: createdEventIds,
        });
    });

    async function createTestUser(
        role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER",
        opts?: { withAppointment?: boolean; positionTitle?: string },
    ) {
        const suffix = randomUUID().slice(0, 8);
        const studentId = `EV-${suffix}`;
        const passwordHash = await hashPassword(normalizeDefaultPassword("Events", studentId));
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "Events",
                lastName: suffix,
                fullName: `Events ${suffix}`,
                passwordHash,
                mustChangePassword: false,
                systemRole: role,
                accountStatus: "ACTIVE",
            })
            .returning();
        createdUserIds.push(user.id);

        if (opts?.withAppointment) {
            await conn.db.insert(officerAppointments).values({
                userId: user.id,
                academicTermId: activeTermId,
                positionTitle: opts.positionTitle ?? (role === "EXECUTIVE" ? "VP Internal" : "Committee Officer"),
                grantedSystemRole: role === "MEMBER" ? "OFFICER" : role,
                isCurrent: true,
                appointedBy: user.id,
            });
        }

        const session = await createSession(conn.db, {
            userId: user.id,
            roleTierSnapshot: role,
        });
        return { user, token: session.token };
    }

    it("enforces SEC-TEST-01 (MEMBER 403), BR-EVT-01 (DRAFT isolation), SEC-TEST-02 (OFFICER escalation), and SEC-TEST-06 (XSS sanitization)", async () => {
        const member = await createTestUser("MEMBER");
        const authorOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const otherOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });

        // Unauthenticated -> 401
        cookieJar.value = undefined;
        expect((await eventsGet(makeJsonRequest("/api/events", "GET"))).status).toBe(401);

        // Author Officer drafts a proposal with XSS payload (SEC-TEST-06)
        cookieJar.value = authorOfficer.token;
        const createRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: `SYComP Summit ${randomUUID().slice(0, 6)}`,
                descriptionHtml:
                    '<p>Agenda</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a>',
                startAt: "2026-11-10T08:00:00+08:00",
                endAt: "2026-11-10T17:00:00+08:00",
                venue: "HNU Barder Hall",
            }),
        );
        expect(createRes.status).toBe(201);
        const created = (
            (await createRes.json()) as {
                data: { event: { id: string; slug: string; status: string; descriptionHtml: string } };
            }
        ).data.event;
        expect(created.status).toBe("DRAFT");
        expect(created.descriptionHtml).toContain("<p>Agenda</p>");
        expect(created.descriptionHtml).not.toContain("<script>");
        expect(created.descriptionHtml).not.toContain("onerror");
        expect(created.descriptionHtml).not.toContain("javascript:");

        // Duplicate explicit slug in active term -> 409 EVENT_SLUG_CONFLICT
        const dupSlugRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: "Duplicate Slug Test",
                slug: created.slug,
                descriptionHtml: "<p>Duplicate slug</p>",
                startAt: "2026-11-11T08:00:00+08:00",
                endAt: "2026-11-11T10:00:00+08:00",
            }),
        );
        expect(dupSlugRes.status).toBe(409);
        expect(await dupSlugRes.json()).toMatchObject({ error: { code: "EVENT_SLUG_CONFLICT" } });

        // SEC-TEST-01 / AC-02: MEMBER gets 403 across all Events & Committees endpoints
        cookieJar.value = member.token;
        expect((await eventsGet(makeJsonRequest("/api/events", "GET"))).status).toBe(403);
        expect(
            (
                await eventByIdGet(makeJsonRequest(`/api/events/${created.slug}`, "GET"), {
                    params: Promise.resolve({ id: created.slug }),
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await eventsPost(
                    makeJsonRequest("/api/events", "POST", {
                        title: "Member Blocked",
                        descriptionHtml: "<p>Nope</p>",
                        startAt: "2026-11-12T08:00:00+08:00",
                        endAt: "2026-11-12T10:00:00+08:00",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await committeesGet(makeJsonRequest(`/api/events/${created.id}/committees`, "GET"), {
                    params: Promise.resolve({ id: created.id }),
                })
            ).status,
        ).toBe(403);

        // BR-EVT-01: Another OFFICER cannot view or edit author's DRAFT proposal (403)
        cookieJar.value = otherOfficer.token;
        const otherListRes = await eventsGet(makeJsonRequest("/api/events", "GET"));
        expect(otherListRes.status).toBe(200);
        const otherList = ((await otherListRes.json()) as { data: { items: Array<{ id: string }> } })
            .data.items;
        expect(otherList.some((e) => e.id === created.id)).toBe(false);

        expect(
            (
                await eventByIdGet(makeJsonRequest(`/api/events/${created.slug}`, "GET"), {
                    params: Promise.resolve({ id: created.slug }),
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${created.id}`, "PATCH", { title: "Hijacked" }),
                    { params: Promise.resolve({ id: created.id }) },
                )
            ).status,
        ).toBe(403);

        // Author submits DRAFT -> PENDING_REVIEW
        cookieJar.value = authorOfficer.token;
        const submitRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${created.id}/transition`, "POST", { action: "SUBMIT" }),
            { params: Promise.resolve({ id: created.id }) },
        );
        expect(submitRes.status).toBe(200);

        // Now otherOfficer CAN see it in open Proposal Workspace and post a review comment
        cookieJar.value = otherOfficer.token;
        expect(
            (
                await eventByIdGet(makeJsonRequest(`/api/events/${created.slug}`, "GET"), {
                    params: Promise.resolve({ id: created.slug }),
                })
            ).status,
        ).toBe(200);
        const commentRes = await reviewsPost(
            makeJsonRequest(`/api/events/${created.id}/reviews`, "POST", {
                feedbackNote: "Suggest adding a dedicated registration table.",
            }),
            { params: Promise.resolve({ id: created.id }) },
        );
        expect(commentRes.status).toBe(201);

        // SEC-TEST-02 / AC-03: OFFICER cannot APPROVE, PUBLISH, or create committees (403)
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${created.id}/transition`, "POST", {
                        action: "APPROVE",
                    }),
                    { params: Promise.resolve({ id: created.id }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await committeesPost(
                    makeJsonRequest(`/api/events/${created.id}/committees`, "POST", {
                        name: "Unauthorized Committee",
                        headUserId: authorOfficer.user.id,
                    }),
                    { params: Promise.resolve({ id: created.id }) },
                )
            ).status,
        ).toBe(403);

        // Executive sees reviews cleanly via GET /reviews
        cookieJar.value = executive.token;
        const reviewsRes = await reviewsGet(
            makeJsonRequest(`/api/events/${created.id}/reviews`, "GET"),
            { params: Promise.resolve({ id: created.id }) },
        );
        expect(reviewsRes.status).toBe(200);
        expect(
            ((await reviewsRes.json()) as { data: { reviews: Array<{ decisionType: string }> } })
                .data.reviews[0]?.decisionType,
        ).toBe("COMMENT");
    });

    it("executes full proposal lifecycle, AC-04 portal publish gate, AC-05 & SEC-TEST-03 committee scoping, open-checkpoint completion block, and closed/completed locks", async () => {
        const member = await createTestUser("MEMBER");
        const author = await createTestUser("OFFICER", { withAppointment: true });
        const headA = await createTestUser("OFFICER", { withAppointment: true });
        const headB = await createTestUser("OFFICER", { withAppointment: true });
        const rosterOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");

        // Author creates and submits immediately -> PENDING_REVIEW
        cookieJar.value = author.token;
        const createRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: `Hackathon ${randomUUID().slice(0, 6)}`,
                descriptionHtml: "<p>Initial proposal details</p>",
                startAt: "2026-12-01T08:00:00+08:00",
                endAt: "2026-12-01T18:00:00+08:00",
                submitImmediately: true,
            }),
        );
        expect(createRes.status).toBe(201);
        const eventDto = ((await createRes.json()) as { data: { event: { id: string; status: string } } })
            .data.event;
        const eventId = eventDto.id;
        expect(eventDto.status).toBe("PENDING_REVIEW");

        // BR-COM-01: Executive cannot create a committee before APPROVED -> 409 EVENT_NOT_APPROVED
        cookieJar.value = executive.token;
        const preApproveComRes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Logistics",
                headUserId: headA.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(preApproveComRes.status).toBe(409);
        expect(await preApproveComRes.json()).toMatchObject({
            error: { code: "EVENT_NOT_APPROVED" },
        });

        // REQUEST_REVISION requires feedbackNote -> 400 without, 200 with
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "REQUEST_REVISION",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(400);

        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "REQUEST_REVISION",
                        feedbackNote: "Please include estimated equipment checklist.",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);

        // Author updates & resubmits -> revisionCount increments to 1
        cookieJar.value = author.token;
        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                        descriptionHtml: "<p>Updated with full equipment checklist.</p>",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);
        const resubmitRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${eventId}/transition`, "POST", { action: "RESUBMIT" }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(resubmitRes.status).toBe(200);
        expect(
            ((await resubmitRes.json()) as { data: { event: { revisionCount: number } } }).data
                .event.revisionCount,
        ).toBe(1);

        // Executive approves -> APPROVED (still hidden from Member Portal calendar — AC-04!)
        cookieJar.value = executive.token;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "APPROVE",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);

        cookieJar.value = member.token;
        const prePublishPortal = await portalCalendarGet();
        expect(prePublishPortal.status).toBe(200);
        const prePublishItems = (
            (await prePublishPortal.json()) as { data: { items: Array<{ id: string }> } }
        ).data.items;
        expect(prePublishItems.some((e) => e.id === eventId)).toBe(false);

        // AC-05: Assigning MEMBER as Committee Head is rejected (400 INVALID_COMMITTEE_HEAD)
        cookieJar.value = executive.token;
        const memberHeadRes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Logistics",
                headUserId: member.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(memberHeadRes.status).toBe(400);
        expect(await memberHeadRes.json()).toMatchObject({
            error: { code: "INVALID_COMMITTEE_HEAD" },
        });

        // Executive creates Committee A (headA) and Committee B (headB); duplicate name -> 409
        const comARes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Logistics",
                headUserId: headA.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(comARes.status).toBe(201);
        const comAId = (
            (await comARes.json()) as { data: { committee: { id: string } } }
        ).data.committee.id;

        const dupComRes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Logistics",
                headUserId: headB.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(dupComRes.status).toBe(409);

        const comBRes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Technical",
                headUserId: headB.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(comBRes.status).toBe(201);
        const comBId = (
            (await comBRes.json()) as { data: { committee: { id: string } } }
        ).data.committee.id;

        // SEC-TEST-03 & AC-05: headA manages Committee A roster, blocked (403) on Committee B
        cookieJar.value = headA.token;
        expect(
            (
                await committeeMemberPost(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "POST", {
                        userId: rosterOfficer.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(201);

        // Cannot add headA as member (400) or MEMBER as member (400) or duplicate (409)
        expect(
            (
                await committeeMemberPost(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "POST", {
                        userId: headA.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(400);
        expect(
            (
                await committeeMemberPost(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "POST", {
                        userId: member.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(400);
        expect(
            (
                await committeeMemberPost(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "POST", {
                        userId: rosterOfficer.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(409);

        // Cross-committee isolation -> 403 COMMITTEE_HEAD_REQUIRED
        const crossComRes = await committeeMemberPost(
            makeJsonRequest(`/api/events/${eventId}/committees/${comBId}/members`, "POST", {
                userId: rosterOfficer.user.id,
            }),
            { params: Promise.resolve({ id: eventId, committeeId: comBId }) },
        );
        expect(crossComRes.status).toBe(403);
        expect(await crossComRes.json()).toMatchObject({
            error: { code: "COMMITTEE_HEAD_REQUIRED" },
        });

        // Executive reassigns Committee A head to rosterOfficer -> removes rosterOfficer from members
        cookieJar.value = executive.token;
        const reassignRes = await committeePatch(
            makeJsonRequest(`/api/events/${eventId}/committees/${comAId}`, "PATCH", {
                headUserId: rosterOfficer.user.id,
            }),
            { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
        );
        expect(reassignRes.status).toBe(200);
        const reassigned = (
            (await reassignRes.json()) as {
                data: { committee: { head: { id: string }; members: Array<{ userId: string }> } };
            }
        ).data.committee;
        expect(reassigned.head.id).toBe(rosterOfficer.user.id);
        expect(reassigned.members.some((m) => m.userId === rosterOfficer.user.id)).toBe(false);

        // New head can add/remove headA on Committee A
        cookieJar.value = rosterOfficer.token;
        expect(
            (
                await committeeMemberPost(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "POST", {
                        userId: headA.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(201);
        expect(
            (
                await committeeMemberDelete(
                    makeJsonRequest(`/api/events/${eventId}/committees/${comAId}/members`, "DELETE", {
                        userId: headA.user.id,
                    }),
                    { params: Promise.resolve({ id: eventId, committeeId: comAId }) },
                )
            ).status,
        ).toBe(200);

        // PUBLISH fails without venue + publicSummary -> 400; succeeds with both -> visible on /api/portal/calendar
        cookieJar.value = executive.token;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "PUBLISH",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(400);

        const pubRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                action: "PUBLISH",
                venue: "HNU Innovation Center",
                publicSummary: "Join SYComP for a full-day student hackathon.",
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(pubRes.status).toBe(200);

        // AC-04: Now visible to MEMBER with public-only fields (no descriptionHtml leaked)
        cookieJar.value = member.token;
        const postPublishPortal = await portalCalendarGet();
        const portalItems = (
            (await postPublishPortal.json()) as {
                data: { items: Array<Record<string, unknown>> };
            }
        ).data.items;
        const publicRow = portalItems.find((e) => e.id === eventId);
        expect(publicRow).toBeDefined();
        expect(publicRow?.descriptionHtml).toBeUndefined();
        expect(publicRow?.publicSummary).toBe("Join SYComP for a full-day student hackathon.");

        // UNPUBLISH requires reason -> 400 without, 200 with -> hidden from portal again
        cookieJar.value = executive.token;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "UNPUBLISH",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(400);
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "UNPUBLISH",
                        feedbackNote: "Rescheduling room reservation with university admin.",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);

        // Re-publish, verify publication metadata invariant & SEC-TEST-08 break-glass on active event
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "PUBLISH",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);

        const clearPublishedVenueRes = await eventByIdPatch(
            makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                venue: null,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(clearPublishedVenueRes.status).toBe(400);
        expect(await clearPublishedVenueRes.json()).toMatchObject({
            error: { code: "PUBLISH_PRECONDITION_FAILED" },
        });

        // SEC-TEST-08: SUPER_ADMIN requires breakGlass + >=10 char reason on active operational event
        cookieJar.value = superAdmin.token;
        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                        venue: "Missing BG",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(400);

        const bgEditRes = await eventByIdPatch(
            makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                venue: "HNU Innovation Center (Verified)",
                breakGlass: true,
                reason: "Updating confirmed venue room assignment before event start.",
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(bgEditRes.status).toBe(200);

        const [bgAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityType, "event"),
                    eq(auditLogs.entityId, eventId),
                    eq(auditLogs.action, "EVENT_UPDATED"),
                ),
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(1);
        expect((bgAudit.afterState as Record<string, unknown> | null)?.break_glass).toBe(true);

        // Insert OPEN checkpoint -> COMPLETE returns 409 OPEN_CHECKPOINTS_EXIST
        cookieJar.value = executive.token;
        const [openCp] = await conn.db
            .insert(attendanceCheckpoints)
            .values({
                eventId,
                label: "AM In",
                audienceScope: "ALL",
                status: "OPEN",
                sortOrder: 1,
                createdBy: executive.user.id,
            })
            .returning();

        const blockedCompleteRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                action: "COMPLETE",
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(blockedCompleteRes.status).toBe(409);
        expect(await blockedCompleteRes.json()).toMatchObject({
            error: { code: "OPEN_CHECKPOINTS_EXIST" },
        });

        // Close checkpoint -> COMPLETE succeeds and permanently locks further mutations (WP03: 409 RESOURCE_LOCKED even with SUPER_ADMIN break-glass)
        await conn.db
            .update(attendanceCheckpoints)
            .set({ status: "CLOSED" })
            .where(eq(attendanceCheckpoints.id, openCp.id));

        const completeRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                action: "COMPLETE",
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(completeRes.status).toBe(200);

        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                        venue: "Post-Complete Mutation",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(409);

        cookieJar.value = superAdmin.token;
        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                        venue: "Missing BG",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(400);

        const bgCompletedEditRes = await eventByIdPatch(
            makeJsonRequest(`/api/events/${eventId}`, "PATCH", {
                venue: "Post-Complete Break-Glass Attempt",
                breakGlass: true,
                reason: "Attempting break-glass edit on permanently locked completed event.",
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(bgCompletedEditRes.status).toBe(409);
        expect(await bgCompletedEditRes.json()).toMatchObject({
            error: { code: "RESOURCE_LOCKED" },
        });
    });

    it("enforces CSRF Origin checks, CLOSED-term immutability, and escaped LIKE search", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");

        cookieJar.value = executive.token;

        // Missing Origin -> 403 CSRF_FORBIDDEN
        const csrfRes = await eventsPost(
            makeJsonRequest(
                "/api/events",
                "POST",
                {
                    title: "CSRF Blocked Event",
                    descriptionHtml: "<p>Body</p>",
                    startAt: "2026-11-15T08:00:00+08:00",
                    endAt: "2026-11-15T12:00:00+08:00",
                },
                { origin: null },
            ),
        );
        expect(csrfRes.status).toBe(403);
        expect(await csrfRes.json()).toMatchObject({ error: { code: "CSRF_FORBIDDEN" } });

        // CLOSED term event returns 409 RESOURCE_LOCKED for EXECUTIVE
        const closedCode = `EV-CLOSED-${randomUUID().slice(0, 6)}`;
        const [closedTerm] = await conn.db
            .insert(academicTerms)
            .values({
                code: closedCode,
                name: `Closed ${closedCode}`,
                startDate: "2025-01-01",
                endDate: "2025-05-01",
                status: "CLOSED",
                closedAt: new Date(),
                createdBy: superAdmin.user.id,
            })
            .returning();
        createdTermIds.push(closedTerm.id);

        const wildcardQuery = `100%_Literal_${randomUUID().slice(0, 6)}`;
        const [closedEvent] = await conn.db
            .insert(events)
            .values({
                academicTermId: closedTerm.id,
                title: `${wildcardQuery}_Test`,
                slug: `wildcard-test-${randomUUID().slice(0, 6)}`,
                descriptionHtml: "<p>Historical</p>",
                startAt: new Date("2025-03-01T08:00:00+08:00"),
                endAt: new Date("2025-03-01T12:00:00+08:00"),
                status: "APPROVED",
                createdBy: executive.user.id,
            })
            .returning();

        expect(
            (
                await eventByIdPatch(
                    makeJsonRequest(`/api/events/${closedEvent.id}`, "PATCH", {
                        venue: "Blocked",
                    }),
                    { params: Promise.resolve({ id: closedEvent.id }) },
                )
            ).status,
        ).toBe(409);

        // Escaped LIKE query matches literal "100%_Literal_..." without matching unrelated rows
        const searchRes = await eventsGet(
            makeJsonRequest(
                `/api/events?q=${encodeURIComponent(wildcardQuery)}`,
                "GET",
            ),
        );
        expect(searchRes.status).toBe(200);
        const searchItems = (
            (await searchRes.json()) as { data: { items: Array<{ id: string }> } }
        ).data.items;
        expect(searchItems.map((e) => e.id)).toEqual([closedEvent.id]);

        // Durable ACCOUNT_HOLD session revocation inside runAuthorizedTransaction
        const heldOfficer = await createTestUser("OFFICER", { withAppointment: true });
        await conn.db
            .update(users)
            .set({ accountStatus: "DISABLED", disabledAt: new Date() })
            .where(eq(users.id, heldOfficer.user.id));

        cookieJar.value = heldOfficer.token;
        const heldRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: "Held Account Proposal",
                descriptionHtml: "<p>Blocked</p>",
                startAt: "2026-11-16T08:00:00+08:00",
                endAt: "2026-11-16T12:00:00+08:00",
            }),
        );
        expect(heldRes.status).toBe(403);
        expect(await heldRes.json()).toMatchObject({ error: { code: "ACCOUNT_HOLD" } });

        const remainingSessions = await conn.db
            .select({ id: userSessions.id })
            .from(userSessions)
            .where(
                and(
                    eq(userSessions.userId, heldOfficer.user.id),
                    isNull(userSessions.revokedAt),
                ),
            );
        expect(remainingSessions).toHaveLength(0);
    });

    it("synchronizes committee membership POST/DELETE authorization behind concurrent committee head updates and enforces break-glass & permanent locks", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const headA = await createTestUser("OFFICER", { withAppointment: true });
        const headB = await createTestUser("OFFICER", { withAppointment: true });
        const memberOne = await createTestUser("OFFICER", { withAppointment: true });
        const memberTwo = await createTestUser("OFFICER", { withAppointment: true });

        cookieJar.value = executive.token;
        const createEvRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: `Committee Sync ${randomUUID().slice(0, 6)}`,
                descriptionHtml: "<p>Sync ordering verification</p>",
                venue: "HNU Hall",
                publicSummary: "Committee synchronization test event.",
                startAt: "2026-12-10T08:00:00+08:00",
                endAt: "2026-12-10T17:00:00+08:00",
                submitImmediately: true,
            }),
        );
        expect(createEvRes.status).toBe(201);
        const eventId = (
            (await createEvRes.json()) as { data: { event: { id: string } } }
        ).data.event.id;

        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                        action: "APPROVE",
                    }),
                    { params: Promise.resolve({ id: eventId }) },
                )
            ).status,
        ).toBe(200);

        const createComRes = await committeesPost(
            makeJsonRequest(`/api/events/${eventId}/committees`, "POST", {
                name: "Sync Committee",
                headUserId: headA.user.id,
            }),
            { params: Promise.resolve({ id: eventId }) },
        );
        expect(createComRes.status).toBe(201);
        const committeeId = (
            (await createComRes.json()) as { data: { committee: { id: string } } }
        ).data.committee.id;

        const locker = createDb(directUrl!, { max: 1 });
        try {
            const [{ pid: lockerPid }] = await locker.client<{ pid: number }[]>`
                SELECT pg_backend_pid() AS pid
            `;

            async function runBehindLockedCommittee<T>(
                mutateLocked: (tx: DbTransaction) => Promise<void>,
                invokeRoute: () => Promise<T>,
            ): Promise<{ blocked: boolean; response: T }> {
                let pending: Promise<T> | undefined;
                let settled = false;
                let observedBlock = false;

                await locker.db.transaction(async (tx) => {
                    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
                    await tx
                        .select({ id: eventCommittees.id })
                        .from(eventCommittees)
                        .where(eq(eventCommittees.id, committeeId))
                        .for("update");
                    await mutateLocked(tx);

                    pending = invokeRoute().finally(() => {
                        settled = true;
                    });

                    const deadline = Date.now() + 5_000;
                    while (Date.now() < deadline && !settled) {
                        const [row] = await conn.client<{ blocked: boolean }[]>`
                            SELECT EXISTS (
                                SELECT 1
                                FROM pg_stat_activity
                                WHERE pid <> ${lockerPid}::int
                                  AND ${lockerPid}::int = ANY(pg_blocking_pids(pid))
                            ) AS blocked
                        `;
                        if (row?.blocked) {
                            observedBlock = true;
                            break;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 10));
                    }
                });

                return { blocked: observedBlock, response: await pending! };
            }

            // 1. Concurrent head promotion (headA -> headB): incoming headB POST /members waits for lock and succeeds (201)
            cookieJar.value = headB.token;
            const postPromoted = await runBehindLockedCommittee(
                async (tx) => {
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headB.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, committeeId));
                },
                () =>
                    committeeMemberPost(
                        makeJsonRequest(
                            `/api/events/${eventId}/committees/${committeeId}/members`,
                            "POST",
                            { userId: memberOne.user.id },
                        ),
                        { params: Promise.resolve({ id: eventId, committeeId }) },
                    ),
            );
            expect(postPromoted.blocked).toBe(true);
            expect(postPromoted.response.status).toBe(201);

            // 2. Concurrent head demotion (headB -> headA): outgoing headB POST /members waits for lock and denies with 403
            cookieJar.value = headB.token;
            const postDemoted = await runBehindLockedCommittee(
                async (tx) => {
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headA.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, committeeId));
                },
                () =>
                    committeeMemberPost(
                        makeJsonRequest(
                            `/api/events/${eventId}/committees/${committeeId}/members`,
                            "POST",
                            { userId: memberTwo.user.id },
                        ),
                        { params: Promise.resolve({ id: eventId, committeeId }) },
                    ),
            );
            expect(postDemoted.blocked).toBe(true);
            expect(postDemoted.response.status).toBe(403);
            expect(await postDemoted.response.json()).toMatchObject({
                error: { code: "COMMITTEE_HEAD_REQUIRED" },
            });

            // 3. Concurrent head promotion (headA -> headB): incoming headB DELETE /members waits for lock and succeeds (200)
            cookieJar.value = headB.token;
            const deletePromoted = await runBehindLockedCommittee(
                async (tx) => {
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headB.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, committeeId));
                },
                () =>
                    committeeMemberDelete(
                        makeJsonRequest(
                            `/api/events/${eventId}/committees/${committeeId}/members`,
                            "DELETE",
                            { userId: memberOne.user.id },
                        ),
                        { params: Promise.resolve({ id: eventId, committeeId }) },
                    ),
            );
            expect(deletePromoted.blocked).toBe(true);
            expect(deletePromoted.response.status).toBe(200);

            // 4. SUPER_ADMIN requires break-glass on /members (coarse view check never substitutes for mutation auth)
            cookieJar.value = superAdmin.token;
            const missingBgPost = await committeeMemberPost(
                makeJsonRequest(
                    `/api/events/${eventId}/committees/${committeeId}/members`,
                    "POST",
                    { userId: memberOne.user.id },
                ),
                { params: Promise.resolve({ id: eventId, committeeId }) },
            );
            expect(missingBgPost.status).toBe(400);
            expect(await missingBgPost.json()).toMatchObject({
                error: { code: "BREAK_GLASS_REASON_REQUIRED" },
            });

            const validBgPost = await committeeMemberPost(
                makeJsonRequest(
                    `/api/events/${eventId}/committees/${committeeId}/members`,
                    "POST",
                    {
                        userId: memberOne.user.id,
                        breakGlass: true,
                        reason: "Restoring verified committee roster assignment via break-glass.",
                    },
                ),
                { params: Promise.resolve({ id: eventId, committeeId }) },
            );
            expect(validBgPost.status).toBe(201);

            const [memberBgAudit] = await conn.db
                .select()
                .from(auditLogs)
                .where(
                    and(
                        eq(auditLogs.entityType, "event_committee"),
                        eq(auditLogs.entityId, committeeId),
                        eq(auditLogs.action, "COMMITTEE_MEMBER_ADDED"),
                    ),
                )
                .orderBy(desc(auditLogs.createdAt))
                .limit(1);
            expect((memberBgAudit.afterState as Record<string, unknown> | null)?.break_glass).toBe(
                true,
            );

            // 5. Permanent historical lock on COMPLETED event blocks /members even with SUPER_ADMIN break-glass
            cookieJar.value = executive.token;
            expect(
                (
                    await eventTransitionPost(
                        makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                            action: "PUBLISH",
                        }),
                        { params: Promise.resolve({ id: eventId }) },
                    )
                ).status,
            ).toBe(200);
            expect(
                (
                    await eventTransitionPost(
                        makeJsonRequest(`/api/events/${eventId}/transition`, "POST", {
                            action: "COMPLETE",
                        }),
                        { params: Promise.resolve({ id: eventId }) },
                    )
                ).status,
            ).toBe(200);

            cookieJar.value = superAdmin.token;
            const lockedDelete = await committeeMemberDelete(
                makeJsonRequest(
                    `/api/events/${eventId}/committees/${committeeId}/members`,
                    "DELETE",
                    {
                        userId: memberOne.user.id,
                        breakGlass: true,
                        reason: "Attempting break-glass roster removal on completed event.",
                    },
                ),
                { params: Promise.resolve({ id: eventId, committeeId }) },
            );
            expect(lockedDelete.status).toBe(409);
            expect(await lockedDelete.json()).toMatchObject({
                error: { code: "RESOURCE_LOCKED" },
            });
        } finally {
            await locker.client.end({ timeout: 5 });
        }
    });

    it("enforces pre-approval committee/roster gates under break-glass and prevents cross-term slug shadowing", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const headOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const rosterOfficer = await createTestUser("OFFICER", { withAppointment: true });

        for (const preApprovalStatus of ["DRAFT", "PENDING_REVIEW", "NEEDS_REVISION"] as const) {
            const [preEvent] = await conn.db
                .insert(events)
                .values({
                    academicTermId: activeTermId,
                    title: `PreApproval ${preApprovalStatus} ${randomUUID().slice(0, 6)}`,
                    slug: `preapproval-${preApprovalStatus.toLowerCase()}-${randomUUID().slice(0, 8)}`,
                    descriptionHtml: "<p>Pre-approval lifecycle check</p>",
                    startAt: new Date("2026-12-15T08:00:00+08:00"),
                    endAt: new Date("2026-12-15T12:00:00+08:00"),
                    status: preApprovalStatus,
                    createdBy: executive.user.id,
                })
                .returning();
            createdEventIds.push(preEvent.id);

            const [seededCommittee] = await conn.db
                .insert(eventCommittees)
                .values({
                    eventId: preEvent.id,
                    name: `Seeded-${randomUUID().slice(0, 6)}`,
                    headUserId: headOfficer.user.id,
                    createdBy: executive.user.id,
                })
                .returning();
            await conn.db.insert(eventCommitteeMembers).values({
                committeeId: seededCommittee.id,
                userId: rosterOfficer.user.id,
                addedBy: executive.user.id,
            });

            cookieJar.value = superAdmin.token;
            const bgCreateCom = await committeesPost(
                makeJsonRequest(`/api/events/${preEvent.id}/committees`, "POST", {
                    name: "Break-Glass Pre-Approval Committee",
                    headUserId: headOfficer.user.id,
                    breakGlass: true,
                    reason: "Checking pre-approval lifecycle gate under break-glass.",
                }),
                { params: Promise.resolve({ id: preEvent.id }) },
            );
            expect(bgCreateCom.status).toBe(409);
            expect(await bgCreateCom.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });

            const bgPatchCom = await committeePatch(
                makeJsonRequest(
                    `/api/events/${preEvent.id}/committees/${seededCommittee.id}`,
                    "PATCH",
                    {
                        name: "Renamed Before Approval",
                        breakGlass: true,
                        reason: "Checking pre-approval committee patch gate under break-glass.",
                    },
                ),
                {
                    params: Promise.resolve({
                        id: preEvent.id,
                        committeeId: seededCommittee.id,
                    }),
                },
            );
            expect(bgPatchCom.status).toBe(409);
            expect(await bgPatchCom.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });

            const bgAddMember = await committeeMemberPost(
                makeJsonRequest(
                    `/api/events/${preEvent.id}/committees/${seededCommittee.id}/members`,
                    "POST",
                    {
                        userId: executive.user.id,
                        breakGlass: true,
                        reason: "Checking pre-approval roster post gate under break-glass.",
                    },
                ),
                {
                    params: Promise.resolve({
                        id: preEvent.id,
                        committeeId: seededCommittee.id,
                    }),
                },
            );
            expect(bgAddMember.status).toBe(409);
            expect(await bgAddMember.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });

            const bgRemoveMember = await committeeMemberDelete(
                makeJsonRequest(
                    `/api/events/${preEvent.id}/committees/${seededCommittee.id}/members`,
                    "DELETE",
                    {
                        userId: rosterOfficer.user.id,
                        breakGlass: true,
                        reason: "Checking pre-approval roster delete gate under break-glass.",
                    },
                ),
                {
                    params: Promise.resolve({
                        id: preEvent.id,
                        committeeId: seededCommittee.id,
                    }),
                },
            );
            expect(bgRemoveMember.status).toBe(409);
            expect(await bgRemoveMember.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });
        }

        // Cross-term explicit slug collision is rejected while auto-generated title slug deduplicates
        const histCode = `EV-HIST-${randomUUID().slice(0, 6)}`;
        const [histTerm] = await conn.db
            .insert(academicTerms)
            .values({
                code: histCode,
                name: `Historical ${histCode}`,
                startDate: "2024-08-01",
                endDate: "2024-12-15",
                status: "CLOSED",
                closedAt: new Date(),
                createdBy: superAdmin.user.id,
            })
            .returning();
        createdTermIds.push(histTerm.id);

        const baseSlug = `general-assembly-${randomUUID().slice(0, 6).toLowerCase()}`;
        const [historicalEvent] = await conn.db
            .insert(events)
            .values({
                academicTermId: histTerm.id,
                title: `General Assembly ${baseSlug.split("-").at(-1)}`,
                slug: baseSlug,
                descriptionHtml: "<p>Historical assembly archive</p>",
                venue: "HNU Gym",
                publicSummary: "Historical general assembly.",
                startAt: new Date("2024-09-10T08:00:00+08:00"),
                endAt: new Date("2024-09-10T12:00:00+08:00"),
                status: "COMPLETED",
                createdBy: executive.user.id,
                approvedBy: executive.user.id,
                approvedAt: new Date("2024-09-01T08:00:00+08:00"),
                publishedBy: executive.user.id,
                publishedAt: new Date("2024-09-02T08:00:00+08:00"),
                completedBy: executive.user.id,
                completedAt: new Date("2024-09-10T13:00:00+08:00"),
            })
            .returning();
        createdEventIds.push(historicalEvent.id);

        cookieJar.value = executive.token;
        const collidingExplicitRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: "Active Term General Assembly",
                slug: baseSlug,
                descriptionHtml: "<p>Attempting to reuse historical slug</p>",
                startAt: "2026-12-18T08:00:00+08:00",
                endAt: "2026-12-18T12:00:00+08:00",
            }),
        );
        expect(collidingExplicitRes.status).toBe(409);
        expect(await collidingExplicitRes.json()).toMatchObject({
            error: { code: "EVENT_SLUG_CONFLICT" },
        });

        const autoDedupRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: baseSlug.replace(/-/g, " "),
                descriptionHtml: "<p>Auto-deduplicated across terms</p>",
                startAt: "2026-12-18T08:00:00+08:00",
                endAt: "2026-12-18T12:00:00+08:00",
            }),
        );
        expect(autoDedupRes.status).toBe(201);
        const autoDedupEvent = (
            (await autoDedupRes.json()) as { data: { event: { id: string; slug: string } } }
        ).data.event;
        createdEventIds.push(autoDedupEvent.id);
        expect(autoDedupEvent.slug).toBe(`${baseSlug}-2`);

        const histLookupRes = await eventByIdGet(
            makeJsonRequest(`/api/events/${baseSlug}`, "GET"),
            { params: Promise.resolve({ id: baseSlug }) },
        );
        expect(histLookupRes.status).toBe(200);
        expect(
            ((await histLookupRes.json()) as { data: { event: { id: string } } }).data.event.id,
        ).toBe(historicalEvent.id);
    });

    it("enforces consistent early authorization across all eight event mutation handlers while preserving account-hold revocation and tx guards (R3-F01)", async () => {
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER", { withAppointment: true });
        const missingEventId = randomUUID();
        const malformedCommitteeId = "not-a-valid-uuid";

        const eightInvalidMutations = () => [
            () => eventsPost(makeJsonRequest("/api/events", "POST", {})),
            () =>
                eventByIdPatch(makeJsonRequest(`/api/events/${missingEventId}`, "PATCH", {}), {
                    params: Promise.resolve({ id: missingEventId }),
                }),
            () =>
                eventTransitionPost(
                    makeJsonRequest(`/api/events/${missingEventId}/transition`, "POST", {}),
                    { params: Promise.resolve({ id: missingEventId }) },
                ),
            () =>
                reviewsPost(makeJsonRequest(`/api/events/${missingEventId}/reviews`, "POST", {}), {
                    params: Promise.resolve({ id: missingEventId }),
                }),
            () =>
                committeesPost(
                    makeJsonRequest(`/api/events/${missingEventId}/committees`, "POST", {}),
                    { params: Promise.resolve({ id: missingEventId }) },
                ),
            () =>
                committeePatch(
                    makeJsonRequest(
                        `/api/events/${missingEventId}/committees/${malformedCommitteeId}`,
                        "PATCH",
                        {},
                    ),
                    {
                        params: Promise.resolve({
                            id: missingEventId,
                            committeeId: malformedCommitteeId,
                        }),
                    },
                ),
            () =>
                committeeMemberPost(
                    makeJsonRequest(
                        `/api/events/${missingEventId}/committees/${malformedCommitteeId}/members`,
                        "POST",
                        {},
                    ),
                    {
                        params: Promise.resolve({
                            id: missingEventId,
                            committeeId: malformedCommitteeId,
                        }),
                    },
                ),
            () =>
                committeeMemberDelete(
                    makeJsonRequest(
                        `/api/events/${missingEventId}/committees/${malformedCommitteeId}/members`,
                        "DELETE",
                        {},
                    ),
                    {
                        params: Promise.resolve({
                            id: missingEventId,
                            committeeId: malformedCommitteeId,
                        }),
                    },
                ),
        ];

        // 1. Unauthenticated callers receive 401 before payload or route-param validation on all 8 handlers
        cookieJar.value = undefined;
        for (const runMutation of eightInvalidMutations()) {
            const res = await runMutation();
            expect(res.status).toBe(401);
            expect(await res.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
        }

        // 2. MEMBER callers receive 403 FORBIDDEN before payload or route-param validation on all 8 handlers
        cookieJar.value = member.token;
        for (const runMutation of eightInvalidMutations()) {
            const res = await runMutation();
            expect(res.status).toBe(403);
            expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
        }

        // 3. Account-hold callers receive 403 ACCOUNT_HOLD and have sessions durably revoked before payload/param parsing on all 8 handlers
        for (const accountStatus of ["DISABLED", "NEEDS_REVIEW"] as const) {
                for (const runMutation of eightInvalidMutations()) {
                    const heldActor = await createTestUser("EXECUTIVE", { withAppointment: true });
                    await conn.db
                        .update(users)
                        .set({
                            accountStatus,
                            disabledAt: accountStatus === "DISABLED" ? new Date() : null,
                        })
                        .where(eq(users.id, heldActor.user.id));

                    cookieJar.value = heldActor.token;
                    const res = await runMutation();
                    expect(res.status).toBe(403);
                    expect(await res.json()).toMatchObject({ error: { code: "ACCOUNT_HOLD" } });

                    const activeSessions = await conn.db
                        .select({ id: userSessions.id })
                        .from(userSessions)
                        .where(
                            and(
                                eq(userSessions.userId, heldActor.user.id),
                                isNull(userSessions.revokedAt),
                            ),
                        );
                    expect(activeSessions).toHaveLength(0);
                }
            }

            // 4. An authenticated OFFICER passes the base gate and reaches route input validation; valid transition actions still enforce their Executive-only permission before event lookup.
        cookieJar.value = officer.token;
        const officerCommitteeCreate = await committeesPost(
            makeJsonRequest(`/api/events/${missingEventId}/committees`, "POST", {}),
            { params: Promise.resolve({ id: missingEventId }) },
        );
        expect(officerCommitteeCreate.status).toBe(400);

        const officerCommitteePatch = await committeePatch(
            makeJsonRequest(
                `/api/events/${missingEventId}/committees/${malformedCommitteeId}`,
                "PATCH",
                {},
            ),
            {
                params: Promise.resolve({
                    id: missingEventId,
                    committeeId: malformedCommitteeId,
                }),
            },
        );
        expect(officerCommitteePatch.status).toBe(400);

        for (const execAction of [
            "APPROVE",
            "REQUEST_REVISION",
            "REJECT",
            "PUBLISH",
            "UNPUBLISH",
            "COMPLETE",
        ] as const) {
            const officerTransition = await eventTransitionPost(
                makeJsonRequest(`/api/events/${missingEventId}/transition`, "POST", {
                    action: execAction,
                }),
                { params: Promise.resolve({ id: missingEventId }) },
            );
            expect(officerTransition.status).toBe(403);
            expect(await officerTransition.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
        }
    });

    it("prevents ambiguous UUID-shaped event slugs while preserving UUID/slug routing and deterministic Manila-month pagination (R3-F04, R3-F07)", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        cookieJar.value = executive.token;

        // Create a real event so we have an actual existing event UUID in PostgreSQL
        const targetRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: `Routing Anchor ${randomUUID().slice(0, 8)}`,
                descriptionHtml: "<p>Anchor event</p>",
                startAt: "2026-12-10T09:00:00+08:00",
                endAt: "2026-12-10T11:00:00+08:00",
            }),
        );
        expect(targetRes.status).toBe(201);
        const anchorEvent = (
            (await targetRes.json()) as { data: { event: { id: string; slug: string } } }
        ).data.event;
        createdEventIds.push(anchorEvent.id);

        // Explicit UUID-shaped slug is rejected with 400 VALIDATION_ERROR
        const explicitUuidSlugRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: "Explicit UUID Slug Proposal",
                slug: anchorEvent.id,
                descriptionHtml: "<p>Blocked explicit UUID slug</p>",
                startAt: "2026-12-11T09:00:00+08:00",
                endAt: "2026-12-11T11:00:00+08:00",
            }),
        );
        expect(explicitUuidSlugRes.status).toBe(400);
        expect(await explicitUuidSlugRes.json()).toMatchObject({
            error: { code: "VALIDATION_ERROR" },
        });

        // UUID-shaped title auto-generates a safe non-UUID slug and deduplicates on collision without shadowing UUID routing
        const uuidTitleRes1 = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: anchorEvent.id,
                descriptionHtml: "<p>Generated from UUID title</p>",
                startAt: "2026-12-11T09:00:00+08:00",
                endAt: "2026-12-11T11:00:00+08:00",
            }),
        );
        expect(uuidTitleRes1.status).toBe(201);
        const uuidTitledEvent1 = (
            (await uuidTitleRes1.json()) as { data: { event: { id: string; slug: string } } }
        ).data.event;
        createdEventIds.push(uuidTitledEvent1.id);
        expect(uuidTitledEvent1.slug).toBe(`event-${anchorEvent.id.toLowerCase()}`);

        const uuidTitleRes2 = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: anchorEvent.id.toUpperCase(),
                descriptionHtml: "<p>Second UUID-titled proposal</p>",
                startAt: "2026-12-11T13:00:00+08:00",
                endAt: "2026-12-11T15:00:00+08:00",
            }),
        );
        expect(uuidTitleRes2.status).toBe(201);
        const uuidTitledEvent2 = (
            (await uuidTitleRes2.json()) as { data: { event: { id: string; slug: string } } }
        ).data.event;
        createdEventIds.push(uuidTitledEvent2.id);
        expect(uuidTitledEvent2.slug).toBe(`event-${anchorEvent.id.toLowerCase()}-2`);

        // Routing by anchorEvent.id still resolves anchorEvent, while routing by generated slug resolves uuidTitledEvent1
        const byAnchorIdRes = await eventByIdGet(
            makeJsonRequest(`/api/events/${anchorEvent.id}`, "GET"),
            { params: Promise.resolve({ id: anchorEvent.id }) },
        );
        expect(byAnchorIdRes.status).toBe(200);
        expect(
            ((await byAnchorIdRes.json()) as { data: { event: { id: string } } }).data.event.id,
        ).toBe(anchorEvent.id);

        const byGeneratedSlugRes = await eventByIdGet(
            makeJsonRequest(`/api/events/${uuidTitledEvent1.slug}`, "GET"),
            { params: Promise.resolve({ id: uuidTitledEvent1.slug }) },
        );
        expect(byGeneratedSlugRes.status).toBe(200);
        expect(
            ((await byGeneratedSlugRes.json()) as { data: { event: { id: string } } }).data.event.id,
        ).toBe(uuidTitledEvent1.id);

        // R3-F07: Deterministic multi-page Manila month retrieval (>100 events sharing identical startAt/createdAt)
        const monthTag = `CALM-${randomUUID().slice(0, 8)}`;
        const fixedStart = new Date("2027-05-15T00:15:00+08:00"); // 2027-05-14T16:15:00Z -> May 2027 in Manila
        const fixedEnd = new Date("2027-05-15T02:00:00+08:00");
        const fixedCreated = new Date("2026-12-01T00:00:00.000Z");

        const bulkInserted = await conn.db
            .insert(events)
            .values(
                Array.from({ length: 105 }, (_, i) => ({
                    academicTermId: activeTermId,
                    title: `${monthTag} Event ${String(i + 1).padStart(3, "0")}`,
                    slug: `${monthTag.toLowerCase()}-ev-${i + 1}`,
                    descriptionHtml: "<p>Calendar completeness check</p>",
                    venue: "HNU Gym",
                    publicSummary: "Summary",
                    startAt: fixedStart,
                    endAt: fixedEnd,
                    status: "PUBLISHED" as const,
                    createdBy: executive.user.id,
                    approvedBy: executive.user.id,
                    approvedAt: fixedCreated,
                    publishedBy: executive.user.id,
                    publishedAt: fixedCreated,
                    createdAt: fixedCreated,
                    updatedAt: fixedCreated,
                })),
            )
            .returning({ id: events.id });
        for (const r of bulkInserted) {
            createdEventIds.push(r.id);
        }

        const page1Res = await eventsGet(
            makeJsonRequest(
                `/api/events?from=2027-05-01&to=2027-05-31&q=${encodeURIComponent(monthTag)}&page=1&limit=100`,
                "GET",
            ),
        );
        const page2Res = await eventsGet(
            makeJsonRequest(
                `/api/events?from=2027-05-01&to=2027-05-31&q=${encodeURIComponent(monthTag)}&page=2&limit=100`,
                "GET",
            ),
        );
        expect(page1Res.status).toBe(200);
        expect(page2Res.status).toBe(200);

        const page1Body = (await page1Res.json()) as {
            data: { items: Array<{ id: string }>; pagination: { total: number } };
        };
        const page2Body = (await page2Res.json()) as {
            data: { items: Array<{ id: string }>; pagination: { total: number } };
        };
        expect(page1Body.data.pagination.total).toBe(105);
        expect(page1Body.data.items).toHaveLength(100);
        expect(page2Body.data.items).toHaveLength(5);

        const combinedIds = new Set([
            ...page1Body.data.items.map((e) => e.id),
            ...page2Body.data.items.map((e) => e.id),
        ]);
        expect(combinedIds.size).toBe(105);
    });

    it("shuts down the database client unconditionally when events fixture cleanup throws without affecting unrelated records (R2-F02)", async () => {
        const tempConn = createDb(directUrl!, { max: 1 });
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(
            normalizeDefaultPassword("Cleanup", `EVC-${suffix}`),
        );

        let failingUserId: string | undefined;
        let unrelatedUserId: string | undefined;
        let blockingEventId: string | undefined;

        try {
            const [failingUser, unrelatedUser] = await conn.db
                .insert(users)
                .values([
                    {
                        studentIdNumber: `EVC-F-${suffix}`,
                        firstName: "Cleanup",
                        lastName: `Fail-${suffix}`,
                        fullName: `Events Cleanup Fail ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "EXECUTIVE",
                        accountStatus: "ACTIVE",
                    },
                    {
                        studentIdNumber: `EVC-U-${suffix}`,
                        firstName: "Cleanup",
                        lastName: `Unrel-${suffix}`,
                        fullName: `Events Cleanup Unrelated ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "OFFICER",
                        accountStatus: "ACTIVE",
                    },
                ])
                .returning({ id: users.id });
            failingUserId = failingUser.id;
            unrelatedUserId = unrelatedUser.id;

            // Unowned event references failingUser via approved_by (ON DELETE RESTRICT)
            const [blockingEvent] = await conn.db
                .insert(events)
                .values({
                    academicTermId: activeTermId,
                    title: `Unowned Blocker Event ${suffix}`,
                    slug: `unowned-blocker-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Blocker</p>",
                    startAt: new Date("2026-12-20T08:00:00+08:00"),
                    endAt: new Date("2026-12-20T12:00:00+08:00"),
                    status: "APPROVED",
                    createdBy: unrelatedUser.id,
                    approvedBy: failingUser.id,
                    approvedAt: new Date(),
                })
                .returning({ id: events.id });
            blockingEventId = blockingEvent.id;

            await expect(
                cleanupEventsFixturesAndClose(tempConn, {
                    userIds: [failingUser.id],
                    termIds: [],
                    eventIds: [],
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
            if (blockingEventId) createdEventIds.push(blockingEventId);
        }
    });

    it("emits privacy-safe notifications across event proposal submit, review, comment, and publish", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("Notify", `EVN-${suffix}`));
        const [officer, executive, member] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: `EVN-O-${suffix}`,
                    firstName: "Notify",
                    lastName: `Officer-${suffix}`,
                    fullName: `Notify Officer ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `EVN-E-${suffix}`,
                    firstName: "Notify",
                    lastName: `Exec-${suffix}`,
                    fullName: `Notify Exec ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `EVN-M-${suffix}`,
                    firstName: "Notify",
                    lastName: `Member-${suffix}`,
                    fullName: `Notify Member ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "MEMBER",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(officer.id, executive.id, member.id);

        await conn.db.insert(officerAppointments).values([
            {
                academicTermId: activeTermId,
                userId: officer.id,
                positionTitle: "Events Officer",
                grantedSystemRole: "OFFICER",
                isCurrent: true,
                appointedBy: executive.id,
            },
            {
                academicTermId: activeTermId,
                userId: executive.id,
                positionTitle: "President",
                grantedSystemRole: "EXECUTIVE",
                isCurrent: true,
                appointedBy: executive.id,
            },
        ]);

        const officerSession = await createSession(conn.db, {
            userId: officer.id,
            roleTierSnapshot: "OFFICER",
        });
        const execSession = await createSession(conn.db, {
            userId: executive.id,
            roleTierSnapshot: "EXECUTIVE",
        });

        cookieJar.value = officerSession.token;
        const createRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: `Notify Summit ${suffix}`,
                descriptionHtml: "<p>Annual student summit proposal.</p>",
                startAt: "2026-12-20T08:00:00+08:00",
                endAt: "2026-12-20T17:00:00+08:00",
            }),
        );
        expect(createRes.status).toBe(201);
        const event = ((await createRes.json()) as { data: { event: { id: string; slug: string } } })
            .data.event;
        createdEventIds.push(event.id);

        // Commenting on DRAFT emits no notification.
        const draftCommentRes = await reviewsPost(
            makeJsonRequest(`/api/events/${event.id}/reviews`, "POST", {
                feedbackNote: "SECRET_DRAFT_COMMENT",
            }),
            { params: Promise.resolve({ id: event.id }) },
        );
        expect(draftCommentRes.status).toBe(201);
        expect(
            await conn.db.select().from(notifications).where(eq(notifications.entityId, event.id)),
        ).toHaveLength(0);

        // SUBMIT notifies EXECUTIVES_ONLY, excluding officer/member/actor.
        const submitRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${event.id}/transition`, "POST", { action: "SUBMIT" }),
            { params: Promise.resolve({ id: event.id }) },
        );
        expect(submitRes.status).toBe(200);
        const afterSubmit = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, event.id));
        const execSubmitNotif = afterSubmit.find((n) => n.userId === executive.id);
        expect(execSubmitNotif).toMatchObject({
            category: "PROPOSAL_SUBMITTED",
            visibility: "OFFICERS_ONLY",
            body: `Notify Summit ${suffix}`,
            actionUrl: `/events/${event.slug}?tab=overview`,
        });
        expect(afterSubmit.some((n) => n.userId === officer.id)).toBe(false);
        expect(afterSubmit.some((n) => n.userId === member.id)).toBe(false);

        // Immediate create-and-submit notifies EXECUTIVES_ONLY identically to SUBMIT.
        const immediateTitle = `Immediate Summit ${suffix}`;
        const immediateCreateRes = await eventsPost(
            makeJsonRequest("/api/events", "POST", {
                title: immediateTitle,
                descriptionHtml: "<p>Immediate submission proposal.</p>",
                startAt: "2026-12-21T08:00:00+08:00",
                endAt: "2026-12-21T17:00:00+08:00",
                submitImmediately: true,
            }),
        );
        expect(immediateCreateRes.status).toBe(201);
        const immediateEvent = (
            (await immediateCreateRes.json()) as {
                data: { event: { id: string; slug: string; status: string } };
            }
        ).data.event;
        expect(immediateEvent.status).toBe("PENDING_REVIEW");
        createdEventIds.push(immediateEvent.id);

        const afterImmediateSubmit = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, immediateEvent.id));
        expect(afterImmediateSubmit.find((n) => n.userId === executive.id)).toMatchObject({
            category: "PROPOSAL_SUBMITTED",
            visibility: "OFFICERS_ONLY",
            title: "Event proposal submitted",
            body: immediateTitle,
            actionUrl: `/events/${immediateEvent.slug}?tab=overview`,
        });
        expect(afterImmediateSubmit.some((n) => n.userId === officer.id)).toBe(false);
        expect(afterImmediateSubmit.some((n) => n.userId === member.id)).toBe(false);

        // Non-DRAFT comment notifies creator without leaking comment text.
        cookieJar.value = execSession.token;
        const secretComment = `PRIVATE_COMMENT_${suffix}`;
        const reviewRes = await reviewsPost(
            makeJsonRequest(`/api/events/${event.id}/reviews`, "POST", {
                feedbackNote: secretComment,
            }),
            { params: Promise.resolve({ id: event.id }) },
        );
        expect(reviewRes.status).toBe(201);
        const afterComment = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, event.id),
                    eq(notifications.userId, officer.id),
                    eq(notifications.category, "PROPOSAL_REVIEWED"),
                ),
            );
        expect(afterComment).toHaveLength(1);
        expect(afterComment[0].body).not.toContain(secretComment);
        expect(afterComment[0].title).not.toContain(secretComment);
        expect(afterComment[0].actionUrl).toBe(`/events/${event.slug}?tab=overview`);

        // REQUEST_REVISION notifies creator with privacy-safe body.
        const secretRevision = `PRIVATE_REVISION_${suffix}`;
        const revRes = await eventTransitionPost(
            makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                action: "REQUEST_REVISION",
                feedbackNote: secretRevision,
            }),
            { params: Promise.resolve({ id: event.id }) },
        );
        expect(revRes.status).toBe(200);
        const afterRev = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, event.id),
                    eq(notifications.userId, officer.id),
                    eq(notifications.category, "PROPOSAL_REVIEWED"),
                ),
            );
        expect(afterRev).toHaveLength(2);
        expect(afterRev.every((n) => !n.body.includes(secretRevision))).toBe(true);

        // RESUBMIT -> APPROVE -> PUBLISH
        cookieJar.value = officerSession.token;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                        action: "RESUBMIT",
                    }),
                    { params: Promise.resolve({ id: event.id }) },
                )
            ).status,
        ).toBe(200);

        cookieJar.value = execSession.token;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                        action: "APPROVE",
                    }),
                    { params: Promise.resolve({ id: event.id }) },
                )
            ).status,
        ).toBe(200);

        const publicSummary = `Open campus summit summary ${suffix}`;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                        action: "PUBLISH",
                        venue: "HNU Gymnasium",
                        publicSummary,
                    }),
                    { params: Promise.resolve({ id: event.id }) },
                )
            ).status,
        ).toBe(200);

        const publishedNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, event.id),
                    eq(notifications.category, "EVENT_PUBLISHED"),
                ),
            );
        expect(publishedNotifs.find((n) => n.userId === member.id)).toMatchObject({
            visibility: "ALL_MEMBERS",
            body: publicSummary,
            actionUrl: "/portal/calendar",
        });
        expect(publishedNotifs.find((n) => n.userId === officer.id)).toMatchObject({
            visibility: "ALL_MEMBERS",
            body: publicSummary,
            actionUrl: `/events/${event.slug}`,
        });
        expect(publishedNotifs.some((n) => n.userId === executive.id)).toBe(false);

        // UNPUBLISH hides prior EVENT_PUBLISHED alerts from members without deleting officer history.
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                        action: "UNPUBLISH",
                        feedbackNote: "Schedule needs adjustment before re-release.",
                    }),
                    { params: Promise.resolve({ id: event.id }) },
                )
            ).status,
        ).toBe(200);

        const afterUnpublishNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, event.id),
                    eq(notifications.category, "EVENT_PUBLISHED"),
                ),
            );
        expect(afterUnpublishNotifs.find((n) => n.userId === member.id)?.visibility).toBe(
            "OFFICERS_ONLY",
        );
        expect(afterUnpublishNotifs.find((n) => n.userId === officer.id)?.visibility).toBe(
            "OFFICERS_ONLY",
        );

        // Re-publishing emits a fresh ALL_MEMBERS EVENT_PUBLISHED alert while keeping withdrawn row hidden.
        const republishedSummary = `Updated campus summit summary ${suffix}`;
        expect(
            (
                await eventTransitionPost(
                    makeJsonRequest(`/api/events/${event.id}/transition`, "POST", {
                        action: "PUBLISH",
                        venue: "HNU Gymnasium",
                        publicSummary: republishedSummary,
                    }),
                    { params: Promise.resolve({ id: event.id }) },
                )
            ).status,
        ).toBe(200);

        const afterRepublishMember = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, event.id),
                    eq(notifications.category, "EVENT_PUBLISHED"),
                    eq(notifications.userId, member.id),
                ),
            );
        expect(afterRepublishMember).toHaveLength(2);
        expect(afterRepublishMember.filter((n) => n.visibility === "OFFICERS_ONLY")).toHaveLength(1);
        expect(afterRepublishMember.filter((n) => n.visibility === "ALL_MEMBERS")).toHaveLength(1);
        expect(afterRepublishMember.find((n) => n.visibility === "ALL_MEMBERS")?.body).toBe(
            republishedSummary,
        );
    });
});
