import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection, type DbTransaction } from "@/db";
import { seedDatabase } from "@/db/seed";
import {
    academicTerms,
    auditLogs,
    documents,
    documentTypes,
    eventCommitteeMembers,
    eventCommittees,
    eventProposalReviews,
    events,
    meetings,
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
import {
    loadTasksWorkspaceMeta,
    TASKS_WORKSPACE_META_LIMIT,
    validateTaskLinkedDocument,
} from "./_lib/queries";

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

import { DELETE as taskByIdDelete, GET as taskByIdGet, PATCH as taskByIdPatch } from "./[id]/route";
import { GET as tasksGet, POST as tasksPost } from "./route";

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

describe.skipIf(!directUrl)("M3B Tasks & Deliverables routes (local Supabase)", () => {
    let conn: DbConnection;
    let activeTermId: string;
    let seededDocTypeId: string;
    const createdUserIds: string[] = [];
    const createdTermIds: string[] = [];
    const createdEventIds: string[] = [];
    const createdMeetingIds: string[] = [];
    const createdDocIds: string[] = [];
    const createdTaskIds: string[] = [];

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });
        const [activeTerm] = await conn.db
            .select({ id: academicTerms.id })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            throw new Error("Expected a seeded ACTIVE academic term for M3B Tasks tests.");
        }
        activeTermId = activeTerm.id;

        const [docType] = await conn.db
            .select({ id: documentTypes.id })
            .from(documentTypes)
            .limit(1);
        if (!docType) {
            throw new Error("Expected a seeded document_type for M3B Tasks tests.");
        }
        seededDocTypeId = docType.id;
    });

    async function cleanupTasksFixturesAndClose(
        targetConn: DbConnection | undefined,
        owned: {
            userIds: string[];
            termIds: string[];
            eventIds: string[];
            meetingIds: string[];
            docIds: string[];
            taskIds: string[];
        },
    ): Promise<void> {
        if (!targetConn) return;
        const errors: unknown[] = [];
        try {
            const ownedUserIds = Array.from(new Set(owned.userIds));
            const ownedTermIds = Array.from(new Set(owned.termIds));

            if (
                ownedUserIds.length > 0 ||
                ownedTermIds.length > 0 ||
                owned.eventIds.length > 0 ||
                owned.meetingIds.length > 0 ||
                owned.docIds.length > 0 ||
                owned.taskIds.length > 0
            ) {
                await targetConn.db.transaction(async (tx) => {
                    const eventPredicates = [
                        ...(owned.eventIds.length > 0
                            ? [inArray(events.id, owned.eventIds)]
                            : []),
                        ...(ownedUserIds.length > 0
                            ? [inArray(events.createdBy, ownedUserIds)]
                            : []),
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

                    const meetingPredicates = [
                        ...(owned.meetingIds.length > 0
                            ? [inArray(meetings.id, owned.meetingIds)]
                            : []),
                        ...(ownedUserIds.length > 0
                            ? [inArray(meetings.createdBy, ownedUserIds)]
                            : []),
                        ...(ownedTermIds.length > 0
                            ? [inArray(meetings.academicTermId, ownedTermIds)]
                            : []),
                    ];
                    const ownedMeetings =
                        meetingPredicates.length > 0
                            ? await tx
                                  .select({ id: meetings.id })
                                  .from(meetings)
                                  .where(or(...meetingPredicates))
                            : [];
                    const ownedMeetingIds = ownedMeetings.map((r) => r.id);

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
                        ...(owned.taskIds.length > 0
                            ? [inArray(tasks.id, owned.taskIds)]
                            : []),
                        ...(ownedEventIds.length > 0
                            ? [inArray(tasks.eventId, ownedEventIds)]
                            : []),
                        ...(ownedTermIds.length > 0
                            ? [inArray(tasks.academicTermId, ownedTermIds)]
                            : []),
                        ...(ownedUserIds.length > 0
                            ? [inArray(tasks.createdBy, ownedUserIds)]
                            : []),
                    ];
                    const ownedTasks =
                        taskPredicates.length > 0
                            ? await tx
                                  .select({ id: tasks.id })
                                  .from(tasks)
                                  .where(or(...taskPredicates))
                            : [];
                    const ownedTaskIds = ownedTasks.map((r) => r.id);

                    const docPredicates = [
                        ...(owned.docIds.length > 0
                            ? [inArray(documents.id, owned.docIds)]
                            : []),
                        ...(ownedEventIds.length > 0
                            ? [inArray(documents.eventId, ownedEventIds)]
                            : []),
                        ...(ownedMeetingIds.length > 0
                            ? [inArray(documents.meetingId, ownedMeetingIds)]
                            : []),
                        ...(ownedTermIds.length > 0
                            ? [inArray(documents.academicTermId, ownedTermIds)]
                            : []),
                        ...(ownedUserIds.length > 0
                            ? [inArray(documents.uploadedBy, ownedUserIds)]
                            : []),
                    ];
                    const ownedDocs =
                        docPredicates.length > 0
                            ? await tx
                                  .select({ id: documents.id })
                                  .from(documents)
                                  .where(or(...docPredicates))
                            : [];
                    const ownedDocIds = ownedDocs.map((r) => r.id);

                    const allOwnedEntityIds = Array.from(
                        new Set([
                            ...ownedUserIds,
                            ...ownedTermIds,
                            ...ownedEventIds,
                            ...ownedMeetingIds,
                            ...ownedCommitteeIds,
                            ...ownedTaskIds,
                            ...ownedDocIds,
                        ]),
                    );

                    await tx.execute(
                        sql.raw(`
                            ALTER TABLE "audit_logs" DISABLE TRIGGER "audit_logs_immutable_trg";
                            ALTER TABLE "meetings" DISABLE TRIGGER "meetings_no_hard_delete_trg";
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

                    if (ownedDocIds.length > 0) {
                        await tx.delete(documents).where(inArray(documents.id, ownedDocIds));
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

                    if (ownedMeetingIds.length > 0) {
                        await tx.delete(meetings).where(inArray(meetings.id, ownedMeetingIds));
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
                            ALTER TABLE "meetings" ENABLE TRIGGER "meetings_no_hard_delete_trg";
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
                "Tasks fixture cleanup and database connection shutdown failed.",
            );
        }
    }

    afterAll(async () => {
        await cleanupTasksFixturesAndClose(conn, {
            userIds: createdUserIds,
            termIds: createdTermIds,
            eventIds: createdEventIds,
            meetingIds: createdMeetingIds,
            docIds: createdDocIds,
            taskIds: createdTaskIds,
        });
    });

    async function createTestUser(
        role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER",
        opts?: { withAppointment?: boolean },
    ) {
        const suffix = randomUUID().slice(0, 8);
        const studentId = `TK-${suffix}`;
        const passwordHash = await hashPassword(normalizeDefaultPassword("Tasks", studentId));
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "Tasks",
                lastName: suffix,
                fullName: `Tasks ${suffix}`,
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
                positionTitle: role === "EXECUTIVE" ? "VP Operations" : "Committee Member",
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

    async function seedEvent(
        creatorId: string,
        opts: {
            termId?: string;
            status:
                | "DRAFT"
                | "PENDING_REVIEW"
                | "NEEDS_REVISION"
                | "APPROVED"
                | "PUBLISHED"
                | "COMPLETED";
        },
    ) {
        const suffix = randomUUID().slice(0, 8);
        const now = new Date();
        const isApprovedOrLater =
            opts.status === "APPROVED" ||
            opts.status === "PUBLISHED" ||
            opts.status === "COMPLETED";
        const [ev] = await conn.db
            .insert(events)
            .values({
                academicTermId: opts.termId ?? activeTermId,
                title: `Task Test Event ${suffix}`,
                slug: `task-test-event-${suffix}`,
                descriptionHtml: "<p>Task test event body</p>",
                publicSummary: "Task test event summary",
                venue: "HNU Lab",
                startAt: new Date("2026-11-25T08:00:00+08:00"),
                endAt: new Date("2026-11-25T17:00:00+08:00"),
                status: opts.status,
                createdBy: creatorId,
                approvedBy: isApprovedOrLater ? creatorId : null,
                approvedAt: isApprovedOrLater ? now : null,
                publishedBy:
                    opts.status === "PUBLISHED" || opts.status === "COMPLETED" ? creatorId : null,
                publishedAt:
                    opts.status === "PUBLISHED" || opts.status === "COMPLETED" ? now : null,
                completedBy: opts.status === "COMPLETED" ? creatorId : null,
                completedAt: opts.status === "COMPLETED" ? now : null,
            })
            .returning();
        createdEventIds.push(ev.id);
        return ev;
    }

    it("enforces SEC-TEST-01 (MEMBER 403), BR-TSK-01 (Committee Head vs General scope), SEC-TEST-03 (cross-committee boundary), and BR-TSK-02 (assignee vs reviewer transitions)", async () => {
        const member = await createTestUser("MEMBER");
        const headA = await createTestUser("OFFICER", { withAppointment: true });
        const headB = await createTestUser("OFFICER", { withAppointment: true });
        const assigneeOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const unassignedOfficer = await createTestUser("OFFICER", { withAppointment: true });
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });

        const draftEvent = await seedEvent(executive.user.id, { status: "DRAFT" });
        const activeEvent = await seedEvent(executive.user.id, { status: "PUBLISHED" });

        const [comA] = await conn.db
            .insert(eventCommittees)
            .values({
                eventId: activeEvent.id,
                name: `Logistics-${randomUUID().slice(0, 6)}`,
                headUserId: headA.user.id,
                createdBy: executive.user.id,
            })
            .returning();
        const [comB] = await conn.db
            .insert(eventCommittees)
            .values({
                eventId: activeEvent.id,
                name: `Technical-${randomUUID().slice(0, 6)}`,
                headUserId: headB.user.id,
                createdBy: executive.user.id,
            })
            .returning();

        // Unauthenticated -> 401
        cookieJar.value = undefined;
        expect((await tasksGet(makeJsonRequest("/api/tasks", "GET"))).status).toBe(401);

        // SEC-TEST-01: MEMBER gets 403 before payload validation
        cookieJar.value = member.token;
        expect((await tasksGet(makeJsonRequest("/api/tasks", "GET"))).status).toBe(403);
        expect((await tasksPost(makeJsonRequest("/api/tasks", "POST", {}))).status).toBe(403);

        // Pre-approval DRAFT event rejects task creation with 409 EVENT_NOT_APPROVED
        cookieJar.value = executive.token;
        const draftTaskRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Blocked Draft Event Task",
                eventId: draftEvent.id,
            }),
        );
        expect(draftTaskRes.status).toBe(409);
        expect(await draftTaskRes.json()).toMatchObject({
            error: { code: "EVENT_NOT_APPROVED" },
        });

        // BR-TSK-01: Head A can create a task in Committee A and assign active officer
        cookieJar.value = headA.token;
        const memberAssigneeRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Member Assignee Blocked",
                eventId: activeEvent.id,
                committeeId: comA.id,
                assigneeIds: [member.user.id],
            }),
        );
        expect(memberAssigneeRes.status).toBe(400);
        expect(await memberAssigneeRes.json()).toMatchObject({
            error: { code: "INVALID_TASK_ASSIGNEE" },
        });

        const createComATaskRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Book PA sound system",
                description: "Confirm microphones and mixer.",
                eventId: activeEvent.id,
                committeeId: comA.id,
                priority: "HIGH",
                dueAt: "2026-11-24T17:00:00+08:00",
                assigneeIds: [assigneeOfficer.user.id],
            }),
        );
        expect(createComATaskRes.status).toBe(201);
        const createdComAPayload = (await createComATaskRes.json()) as {
            data: {
                task: { id: string; status: string };
                eventSummary: {
                    taskCount: number;
                    completedTaskCount: number;
                    byCommittee: Record<string, { total: number; done: number }>;
                };
            };
        };
        const taskAId = createdComAPayload.data.task.id;
        createdTaskIds.push(taskAId);
        expect(createdComAPayload.data.eventSummary.taskCount).toBe(1);
        expect(createdComAPayload.data.eventSummary.byCommittee[comA.id]).toEqual({
            total: 1,
            done: 0,
        });

        // SEC-TEST-03: Head A cannot create task in Committee B (403) or Event-Wide/General (403)
        const crossComCreateRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Cross-committee create",
                eventId: activeEvent.id,
                committeeId: comB.id,
            }),
        );
        expect(crossComCreateRes.status).toBe(403);
        expect(await crossComCreateRes.json()).toMatchObject({
            error: { code: "COMMITTEE_HEAD_REQUIRED" },
        });

        expect(
            (
                await tasksPost(
                    makeJsonRequest("/api/tasks", "POST", {
                        title: "Officer General Task Blocked",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await tasksPost(
                    makeJsonRequest("/api/tasks", "POST", {
                        title: "Officer Event-Wide Task Blocked",
                        eventId: activeEvent.id,
                    }),
                )
            ).status,
        ).toBe(403);

        // BR-TSK-02: Unassigned Officer cannot progress taskA (403 NOT_TASK_ASSIGNEE)
        cookieJar.value = unassignedOfficer.token;
        const unassignedRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "IN_PROGRESS" }),
            { params: Promise.resolve({ id: taskAId }) },
        );
        expect(unassignedRes.status).toBe(403);
        expect(await unassignedRes.json()).toMatchObject({
            error: { code: "NOT_TASK_ASSIGNEE" },
        });

        // Assigned Officer sees task under scope=mine and progresses TO_DO -> IN_PROGRESS -> FOR_REVIEW
        cookieJar.value = assigneeOfficer.token;
        const mineRes = await tasksGet(makeJsonRequest("/api/tasks?scope=mine", "GET"));
        expect(mineRes.status).toBe(200);
        const mineItems = ((await mineRes.json()) as { data: { items: Array<{ id: string }> } })
            .data.items;
        expect(mineItems.some((t) => t.id === taskAId)).toBe(true);

        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "IN_PROGRESS" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(200);
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "FOR_REVIEW" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(200);

        // Assigned Officer CANNOT mark DONE, return FOR_REVIEW -> IN_PROGRESS, edit metadata, or delete (403)
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "IN_PROGRESS" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { title: "Tampered Title" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await taskByIdDelete(makeJsonRequest(`/api/tasks/${taskAId}`, "DELETE", {}), {
                    params: Promise.resolve({ id: taskAId }),
                })
            ).status,
        ).toBe(403);

        // Head B cannot mark Head A's task DONE (403 SEC-TEST-03)
        cookieJar.value = headB.token;
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(403);

        // Head A returns FOR_REVIEW -> IN_PROGRESS, marks DONE (completedBy/completedAt set), reopens (cleared), then marks DONE
        cookieJar.value = headA.token;
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "IN_PROGRESS" }),
                    { params: Promise.resolve({ id: taskAId }) },
                )
            ).status,
        ).toBe(200);

        const doneRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "DONE" }),
            { params: Promise.resolve({ id: taskAId }) },
        );
        expect(doneRes.status).toBe(200);
        const donePayload = (await doneRes.json()) as {
            data: {
                task: { status: string; completedBy: { id: string } | null; completedAt: string | null };
                eventSummary: { completedTaskCount: number };
            };
        };
        expect(donePayload.data.task.status).toBe("DONE");
        expect(donePayload.data.task.completedBy?.id).toBe(headA.user.id);
        expect(donePayload.data.task.completedAt).toBeTruthy();
        expect(donePayload.data.eventSummary.completedTaskCount).toBe(1);

        const reopenRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${taskAId}`, "PATCH", { status: "IN_PROGRESS" }),
            { params: Promise.resolve({ id: taskAId }) },
        );
        expect(reopenRes.status).toBe(200);
        const reopenPayload = (await reopenRes.json()) as {
            data: {
                task: { completedBy: unknown; completedAt: string | null };
                eventSummary: { completedTaskCount: number };
            };
        };
        expect(reopenPayload.data.task.completedBy).toBeNull();
        expect(reopenPayload.data.task.completedAt).toBeNull();
        expect(reopenPayload.data.eventSummary.completedTaskCount).toBe(0);

        // Executive creates Event-Wide and General Org tasks
        cookieJar.value = executive.token;
        const generalRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Submit semester org compliance packet",
                priority: "URGENT",
                assigneeIds: [executive.user.id],
            }),
        );
        expect(generalRes.status).toBe(201);
        const generalTaskId = (
            (await generalRes.json()) as { data: { task: { id: string } } }
        ).data.task.id;
        createdTaskIds.push(generalTaskId);

        const detailRes = await taskByIdGet(makeJsonRequest(`/api/tasks/${generalTaskId}`, "GET"), {
            params: Promise.resolve({ id: generalTaskId }),
        });
        expect(detailRes.status).toBe(200);
    });

    it("enforces BR-TSK-03 locked-event & closed-term locks, SEC-TEST-08 break-glass, CSRF, escaped LIKE search, and overdue filters", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");

        cookieJar.value = executive.token;

        // CSRF Origin check -> 403
        const csrfRes = await tasksPost(
            makeJsonRequest(
                "/api/tasks",
                "POST",
                { title: "CSRF Blocked Task" },
                { origin: null },
            ),
        );
        expect(csrfRes.status).toBe(403);
        expect(await csrfRes.json()).toMatchObject({ error: { code: "CSRF_FORBIDDEN" } });

        // Overdue + escaped LIKE search test with unique literal % and _
        const uniqueLiteral = `100%_Deliverable_${randomUUID().slice(0, 6)}`;
        const overdueRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: `${uniqueLiteral}_Check`,
                dueAt: "2025-01-10T10:00:00+08:00",
                priority: "HIGH",
            }),
        );
        expect(overdueRes.status).toBe(201);
        const overdueTaskId = (
            (await overdueRes.json()) as { data: { task: { id: string; isOverdue: boolean } } }
        ).data.task.id;
        createdTaskIds.push(overdueTaskId);

        const searchRes = await tasksGet(
            makeJsonRequest(
                `/api/tasks?overdueOnly=true&q=${encodeURIComponent(uniqueLiteral)}`,
                "GET",
            ),
        );
        expect(searchRes.status).toBe(200);
        const foundItems = (
            (await searchRes.json()) as { data: { items: Array<{ id: string; isOverdue: boolean }> } }
        ).data.items;
        expect(foundItems.map((t) => t.id)).toEqual([overdueTaskId]);
        expect(foundItems[0]?.isOverdue).toBe(true);

        // COMPLETED event locks tasks for EXECUTIVE (409 RESOURCE_LOCKED)
        const completedEvent = await seedEvent(executive.user.id, { status: "COMPLETED" });
        const [frozenTask] = await conn.db
            .insert(tasks)
            .values({
                academicTermId: activeTermId,
                eventId: completedEvent.id,
                title: "Frozen Post-Event Deliverable",
                status: "IN_PROGRESS",
                priority: "MEDIUM",
                createdBy: executive.user.id,
            })
            .returning();
        createdTaskIds.push(frozenTask.id);

        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${frozenTask.id}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: frozenTask.id }) },
                )
            ).status,
        ).toBe(409);

        expect(
            (
                await taskByIdDelete(makeJsonRequest(`/api/tasks/${frozenTask.id}`, "DELETE", {}), {
                    params: Promise.resolve({ id: frozenTask.id }),
                })
            ).status,
        ).toBe(409);

        // CLOSED term task also returns 409 for EXECUTIVE
        const closedCode = `TK-CLOSED-${randomUUID().slice(0, 6)}`;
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
        const [closedTask] = await conn.db
            .insert(tasks)
            .values({
                academicTermId: closedTerm.id,
                title: "Closed Term Task",
                status: "TO_DO",
                priority: "LOW",
                createdBy: executive.user.id,
            })
            .returning();
        createdTaskIds.push(closedTask.id);

        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${closedTask.id}`, "PATCH", {
                        title: "Blocked Closed Term Edit",
                    }),
                    { params: Promise.resolve({ id: closedTask.id }) },
                )
            ).status,
        ).toBe(409);

        // SEC-TEST-08: SUPER_ADMIN requires breakGlass + >=10 char reason on active task; succeeds & audits with break_glass: true
        const [activeBgTask] = await conn.db
            .insert(tasks)
            .values({
                academicTermId: activeTermId,
                title: "Active Break-Glass Deliverable",
                status: "IN_PROGRESS",
                priority: "MEDIUM",
                createdBy: executive.user.id,
            })
            .returning();
        createdTaskIds.push(activeBgTask.id);

        cookieJar.value = superAdmin.token;
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${activeBgTask.id}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: activeBgTask.id }) },
                )
            ).status,
        ).toBe(400);

        const bgCompleteRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${activeBgTask.id}`, "PATCH", {
                status: "DONE",
                breakGlass: true,
                reason: "Closing verified active deliverable via Super Admin break-glass.",
            }),
            { params: Promise.resolve({ id: activeBgTask.id }) },
        );
        expect(bgCompleteRes.status).toBe(200);

        const [bgAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityType, "task"),
                    eq(auditLogs.entityId, activeBgTask.id),
                    eq(auditLogs.action, "TASK_COMPLETED"),
                ),
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(1);
        expect((bgAudit.afterState as Record<string, unknown> | null)?.break_glass).toBe(true);

        // SUPER_ADMIN break-glass delete on active task writes TASK_DELETED audit log
        const bgDeleteRes = await taskByIdDelete(
            makeJsonRequest(`/api/tasks/${activeBgTask.id}`, "DELETE", {
                breakGlass: true,
                reason: "Removing duplicate active task created in error.",
            }),
            { params: Promise.resolve({ id: activeBgTask.id }) },
        );
        expect(bgDeleteRes.status).toBe(200);

        const [delAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityType, "task"),
                    eq(auditLogs.entityId, activeBgTask.id),
                    eq(auditLogs.action, "TASK_DELETED"),
                ),
            )
            .limit(1);
        expect(delAudit).toBeDefined();

        // WP03 permanent locks: COMPLETED event and CLOSED term permanently reject even SUPER_ADMIN break-glass with 409 RESOURCE_LOCKED
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${frozenTask.id}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: frozenTask.id }) },
                )
            ).status,
        ).toBe(400);

        const bgFrozenPatchRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${frozenTask.id}`, "PATCH", {
                status: "DONE",
                breakGlass: true,
                reason: "Attempting break-glass edit on permanently locked completed event task.",
            }),
            { params: Promise.resolve({ id: frozenTask.id }) },
        );
        expect(bgFrozenPatchRes.status).toBe(409);
        expect(await bgFrozenPatchRes.json()).toMatchObject({
            error: { code: "RESOURCE_LOCKED" },
        });

        const bgClosedDeleteRes = await taskByIdDelete(
            makeJsonRequest(`/api/tasks/${closedTask.id}`, "DELETE", {
                breakGlass: true,
                reason: "Attempting break-glass delete on permanently locked closed term task.",
            }),
            { params: Promise.resolve({ id: closedTask.id }) },
        );
        expect(bgClosedDeleteRes.status).toBe(409);
        expect(await bgClosedDeleteRes.json()).toMatchObject({
            error: { code: "RESOURCE_LOCKED" },
        });

        // Durable ACCOUNT_HOLD session revocation on task mutation
        const heldExec = await createTestUser("EXECUTIVE", { withAppointment: true });
        await conn.db
            .update(users)
            .set({ accountStatus: "NEEDS_REVIEW" })
            .where(eq(users.id, heldExec.user.id));

        cookieJar.value = heldExec.token;
        const heldTaskRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: "Held Account Task",
                priority: "LOW",
            }),
        );
        expect(heldTaskRes.status).toBe(403);
        expect(await heldTaskRes.json()).toMatchObject({ error: { code: "ACCOUNT_HOLD" } });

        const heldSessions = await conn.db
            .select({ id: userSessions.id })
            .from(userSessions)
            .where(
                and(
                    eq(userSessions.userId, heldExec.user.id),
                    isNull(userSessions.revokedAt),
                ),
            );
        expect(heldSessions).toHaveLength(0);
    });

    it("synchronizes task POST, PATCH, and DELETE authorization behind concurrent committee/task updates and preserves scope/reviewer/break-glass denials", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const headA = await createTestUser("OFFICER", { withAppointment: true });
        const headB = await createTestUser("OFFICER", { withAppointment: true });
        const lateAssignee = await createTestUser("OFFICER", { withAppointment: true });

        const activeEvent = await seedEvent(executive.user.id, { status: "PUBLISHED" });
        const [comA] = await conn.db
            .insert(eventCommittees)
            .values({
                eventId: activeEvent.id,
                name: `Sync-ComA-${randomUUID().slice(0, 6)}`,
                headUserId: headA.user.id,
                createdBy: executive.user.id,
            })
            .returning();
        const [comB] = await conn.db
            .insert(eventCommittees)
            .values({
                eventId: activeEvent.id,
                name: `Sync-ComB-${randomUUID().slice(0, 6)}`,
                headUserId: headB.user.id,
                createdBy: executive.user.id,
            })
            .returning();

        const locker = createDb(directUrl!, { max: 1 });
        try {
            const [{ pid: lockerPid }] = await locker.client<{ pid: number }[]>`
                SELECT pg_backend_pid() AS pid
            `;

            async function runBehindLock<T>(
                lockAndMutate: (tx: DbTransaction) => Promise<void>,
                invokeRoute: () => Promise<T>,
            ): Promise<{ blocked: boolean; response: T }> {
                let pending: Promise<T> | undefined;
                let settled = false;
                let observedBlock = false;

                await locker.db.transaction(async (tx) => {
                    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
                    await lockAndMutate(tx);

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

            // 1. Task POST: incoming headB waits on committee update lock and succeeds (201)
            cookieJar.value = headB.token;
            const postPromoted = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: eventCommittees.id })
                        .from(eventCommittees)
                        .where(eq(eventCommittees.id, comA.id))
                        .for("update");
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headB.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, comA.id));
                },
                () =>
                    tasksPost(
                        makeJsonRequest("/api/tasks", "POST", {
                            title: "Created After Synchronized Promotion",
                            eventId: activeEvent.id,
                            committeeId: comA.id,
                        }),
                    ),
            );
            expect(postPromoted.blocked).toBe(true);
            expect(postPromoted.response.status).toBe(201);
            const syncedTaskId = (
                (await postPromoted.response.json()) as { data: { task: { id: string } } }
            ).data.task.id;
            createdTaskIds.push(syncedTaskId);

            // Outgoing headB denied on POST when committee head moves back to headA
            const postDemoted = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: eventCommittees.id })
                        .from(eventCommittees)
                        .where(eq(eventCommittees.id, comA.id))
                        .for("update");
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headA.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, comA.id));
                },
                () =>
                    tasksPost(
                        makeJsonRequest("/api/tasks", "POST", {
                            title: "Denied After Synchronized Demotion",
                            eventId: activeEvent.id,
                            committeeId: comA.id,
                        }),
                    ),
            );
            expect(postDemoted.blocked).toBe(true);
            expect(postDemoted.response.status).toBe(403);
            expect(await postDemoted.response.json()).toMatchObject({
                error: { code: "COMMITTEE_HEAD_REQUIRED" },
            });

            // 2. Task PATCH: incoming headB (unassigned) progresses status behind committee promotion lock
            cookieJar.value = headB.token;
            const patchPromotedProgress = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: eventCommittees.id })
                        .from(eventCommittees)
                        .where(eq(eventCommittees.id, comA.id))
                        .for("update");
                    await tx
                        .update(eventCommittees)
                        .set({ headUserId: headB.user.id, updatedAt: new Date() })
                        .where(eq(eventCommittees.id, comA.id));
                },
                () =>
                    taskByIdPatch(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "PATCH", {
                            status: "FOR_REVIEW",
                        }),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(patchPromotedProgress.blocked).toBe(true);
            expect(patchPromotedProgress.response.status).toBe(200);

            // Task PATCH: newly added assignee progresses status after synchronized task status + assignee update
            cookieJar.value = lateAssignee.token;
            const patchLateAssignee = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, syncedTaskId))
                        .for("update");
                    await tx
                        .update(tasks)
                        .set({ status: "TO_DO", updatedAt: new Date() })
                        .where(eq(tasks.id, syncedTaskId));
                    await tx.insert(taskAssignees).values({
                        taskId: syncedTaskId,
                        userId: lateAssignee.user.id,
                        assignedBy: executive.user.id,
                    });
                },
                () =>
                    taskByIdPatch(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "PATCH", {
                            status: "IN_PROGRESS",
                        }),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(patchLateAssignee.blocked).toBe(true);
            expect(patchLateAssignee.response.status).toBe(200);

            // Scope-change restriction preserved: Committee Head cannot re-scope task to Event-Wide or another committee (403)
            cookieJar.value = headB.token;
            const illegalRescopeRes = await taskByIdPatch(
                makeJsonRequest(`/api/tasks/${syncedTaskId}`, "PATCH", {
                    committeeId: comB.id,
                }),
                { params: Promise.resolve({ id: syncedTaskId }) },
            );
            expect(illegalRescopeRes.status).toBe(403);
            expect(await illegalRescopeRes.json()).toMatchObject({
                error: { code: "FORBIDDEN" },
            });

            // Concurrent re-scope to Event-Wide denies Committee Head metadata PATCH (403 FORBIDDEN)
            const patchRescopedOut = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, syncedTaskId))
                        .for("update");
                    await tx
                        .update(tasks)
                        .set({ committeeId: null, updatedAt: new Date() })
                        .where(eq(tasks.id, syncedTaskId));
                },
                () =>
                    taskByIdPatch(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "PATCH", {
                            title: "Blocked After Event-Wide Re-Scope",
                        }),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(patchRescopedOut.blocked).toBe(true);
            expect(patchRescopedOut.response.status).toBe(403);
            expect(await patchRescopedOut.response.json()).toMatchObject({
                error: { code: "FORBIDDEN" },
            });

            // Concurrent re-scope from Event-Wide into comA (restoring headA on comA) lets headA complete review (200)
            await conn.db
                .update(eventCommittees)
                .set({ headUserId: headA.user.id })
                .where(eq(eventCommittees.id, comA.id));
            cookieJar.value = headA.token;
            const patchRescopedIn = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, syncedTaskId))
                        .for("update");
                    await tx
                        .update(tasks)
                        .set({ committeeId: comA.id, updatedAt: new Date() })
                        .where(eq(tasks.id, syncedTaskId));
                },
                () =>
                    taskByIdPatch(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "PATCH", {
                            status: "DONE",
                        }),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(patchRescopedIn.blocked).toBe(true);
            expect(patchRescopedIn.response.status).toBe(200);

            // 3. SUPER_ADMIN without break-glass is rejected on POST and DELETE (400 BREAK_GLASS_REASON_REQUIRED)
            cookieJar.value = superAdmin.token;
            expect(
                (
                    await tasksPost(
                        makeJsonRequest("/api/tasks", "POST", {
                            title: "Missing Break-Glass Post",
                            eventId: activeEvent.id,
                            committeeId: comA.id,
                        }),
                    )
                ).status,
            ).toBe(400);
            expect(
                (
                    await taskByIdDelete(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "DELETE", {}),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    )
                ).status,
            ).toBe(400);

            // 4. Task DELETE: concurrent re-scope away to Event-Wide denies headA (403); concurrent re-scope into comB lets headB delete (200)
            cookieJar.value = headA.token;
            const deleteRescopedOut = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, syncedTaskId))
                        .for("update");
                    await tx
                        .update(tasks)
                        .set({ committeeId: null, updatedAt: new Date() })
                        .where(eq(tasks.id, syncedTaskId));
                },
                () =>
                    taskByIdDelete(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "DELETE", {}),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(deleteRescopedOut.blocked).toBe(true);
            expect(deleteRescopedOut.response.status).toBe(403);
            expect(await deleteRescopedOut.response.json()).toMatchObject({
                error: { code: "FORBIDDEN" },
            });

            cookieJar.value = headB.token;
            const deleteRescopedIn = await runBehindLock(
                async (tx) => {
                    await tx
                        .select({ id: tasks.id })
                        .from(tasks)
                        .where(eq(tasks.id, syncedTaskId))
                        .for("update");
                    await tx
                        .update(tasks)
                        .set({ committeeId: comB.id, updatedAt: new Date() })
                        .where(eq(tasks.id, syncedTaskId));
                },
                () =>
                    taskByIdDelete(
                        makeJsonRequest(`/api/tasks/${syncedTaskId}`, "DELETE", {}),
                        { params: Promise.resolve({ id: syncedTaskId }) },
                    ),
            );
            expect(deleteRescopedIn.blocked).toBe(true);
            expect(deleteRescopedIn.response.status).toBe(200);
        } finally {
            await locker.client.end({ timeout: 5 });
        }
    });

    it("enforces linked-document scope rules, workspace metadata filtering, pre-approval task gates under break-glass, and paginated KPI summaries", async () => {
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const officerReader = await createTestUser("OFFICER", { withAppointment: true });

        const eventA = await seedEvent(executive.user.id, { status: "APPROVED" });
        const eventB = await seedEvent(executive.user.id, { status: "PUBLISHED" });
        const draftEvent = await seedEvent(executive.user.id, { status: "DRAFT" });
        const pendingEvent = await seedEvent(executive.user.id, { status: "PENDING_REVIEW" });
        const revisionEvent = await seedEvent(executive.user.id, { status: "NEEDS_REVISION" });

        const closedCode = `TK-DOC-CL-${randomUUID().slice(0, 6)}`;
        const [closedTerm] = await conn.db
            .insert(academicTerms)
            .values({
                code: closedCode,
                name: `Closed ${closedCode}`,
                startDate: "2024-01-01",
                endDate: "2024-05-01",
                status: "CLOSED",
                closedAt: new Date(),
                createdBy: superAdmin.user.id,
            })
            .returning();
        createdTermIds.push(closedTerm.id);

        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Task Doc Isolation Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date("2026-12-10T09:00:00+08:00"),
                scheduledEndAt: new Date("2026-12-10T10:00:00+08:00"),
                status: "SCHEDULED",
                createdBy: executive.user.id,
            })
            .returning();
        createdMeetingIds.push(meeting.id);

        async function insertDoc(opts: {
            title: string;
            termId?: string;
            eventId?: string | null;
            meetingId?: string | null;
        }) {
            const [doc] = await conn.db
                .insert(documents)
                .values({
                    academicTermId: opts.termId ?? activeTermId,
                    documentTypeId: seededDocTypeId,
                    eventId: opts.eventId ?? null,
                    meetingId: opts.meetingId ?? null,
                    title: opts.title,
                    status: "APPROVED",
                    storageMode: "EXTERNAL_LINK",
                    webViewLink: `https://drive.google.com/file/d/${randomUUID().slice(0, 12)}/view`,
                    uploadedBy: executive.user.id,
                    approvedBy: executive.user.id,
                    approvedAt: new Date(),
                })
                .returning();
            createdDocIds.push(doc.id);
            return doc;
        }

        const docTag = randomUUID().slice(0, 6);
        const closedTermApprovedEvent = await seedEvent(executive.user.id, {
            termId: closedTerm.id,
            status: "APPROVED",
        });
        const eventADoc = await insertDoc({ title: `EventA-Doc-${docTag}`, eventId: eventA.id });
        const eventBDoc = await insertDoc({ title: `EventB-Doc-${docTag}`, eventId: eventB.id });
        const draftDoc = await insertDoc({ title: `Draft-Doc-${docTag}`, eventId: draftEvent.id });
        const generalDoc = await insertDoc({ title: `General-Doc-${docTag}` });
        const meetingDoc = await insertDoc({
            title: `Meeting-Doc-${docTag}`,
            meetingId: meeting.id,
        });
        const closedTermDoc = await insertDoc({
            title: `ClosedTerm-Doc-${docTag}`,
            termId: closedTerm.id,
        });
        const parentTermMismatchDoc = await insertDoc({
            title: `ParentTermMismatch-Doc-${docTag}`,
            termId: activeTermId,
            eventId: closedTermApprovedEvent.id,
        });

        // Workspace metadata excludes meeting, DRAFT-event, other-term, and parent-term-mismatched documents
        const meta = await loadTasksWorkspaceMeta(conn.db, officerReader.user.id);
        const metaDocIds = new Set(meta.documents.map((d) => d.id));
        expect(metaDocIds.has(eventADoc.id)).toBe(true);
        expect(metaDocIds.has(eventBDoc.id)).toBe(true);
        expect(metaDocIds.has(generalDoc.id)).toBe(true);
        expect(metaDocIds.has(draftDoc.id)).toBe(false);
        expect(metaDocIds.has(meetingDoc.id)).toBe(false);
        expect(metaDocIds.has(closedTermDoc.id)).toBe(false);
        expect(metaDocIds.has(parentTermMismatchDoc.id)).toBe(false);

        // Event-scoped task POST/PATCH accepts only matching eventId document in same parent term
        cookieJar.value = executive.token;
        for (const badDocId of [
            eventBDoc.id,
            generalDoc.id,
            draftDoc.id,
            meetingDoc.id,
            closedTermDoc.id,
            parentTermMismatchDoc.id,
        ]) {
            const rejectedRes = await tasksPost(
                makeJsonRequest("/api/tasks", "POST", {
                    title: "Out-of-scope event doc link",
                    eventId: eventA.id,
                    linkedDocumentId: badDocId,
                }),
            );
            expect(rejectedRes.status).toBe(400);
            expect(await rejectedRes.json()).toMatchObject({
                error: { code: "INVALID_LINKED_DOCUMENT" },
            });
        }

        const validEventTaskRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: `Scoped Event Task ${docTag}`,
                eventId: eventA.id,
                linkedDocumentId: eventADoc.id,
                dueAt: "2025-02-01T09:00:00+08:00",
            }),
        );
        expect(validEventTaskRes.status).toBe(201);
        const eventTaskId = (
            (await validEventTaskRes.json()) as { data: { task: { id: string } } }
        ).data.task.id;
        createdTaskIds.push(eventTaskId);

        for (const badDocId of [
            eventBDoc.id,
            generalDoc.id,
            meetingDoc.id,
            closedTermDoc.id,
            parentTermMismatchDoc.id,
        ]) {
            const badPatch = await taskByIdPatch(
                makeJsonRequest(`/api/tasks/${eventTaskId}`, "PATCH", {
                    linkedDocumentId: badDocId,
                }),
                { params: Promise.resolve({ id: eventTaskId }) },
            );
            expect(badPatch.status).toBe(400);
            expect(await badPatch.json()).toMatchObject({
                error: { code: "INVALID_LINKED_DOCUMENT" },
            });
        }

        // General task POST/PATCH accepts unlinked or non-DRAFT same-term event docs; rejects DRAFT, meeting, closed-term, and parent-term-mismatched docs
        for (const badDocId of [
            draftDoc.id,
            meetingDoc.id,
            closedTermDoc.id,
            parentTermMismatchDoc.id,
        ]) {
            const badGeneralPost = await tasksPost(
                makeJsonRequest("/api/tasks", "POST", {
                    title: "Out-of-scope general doc link",
                    linkedDocumentId: badDocId,
                }),
            );
            expect(badGeneralPost.status).toBe(400);
            expect(await badGeneralPost.json()).toMatchObject({
                error: { code: "INVALID_LINKED_DOCUMENT" },
            });
        }

        const validGeneralRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: `Scoped General Task ${docTag}`,
                linkedDocumentId: generalDoc.id,
            }),
        );
        expect(validGeneralRes.status).toBe(201);
        const generalTaskId = (
            (await validGeneralRes.json()) as { data: { task: { id: string } } }
        ).data.task.id;
        createdTaskIds.push(generalTaskId);

        const validNonDraftEventDocPatch = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${generalTaskId}`, "PATCH", {
                linkedDocumentId: eventADoc.id,
            }),
            { params: Promise.resolve({ id: generalTaskId }) },
        );
        expect(validNonDraftEventDocPatch.status).toBe(200);

        const blockedDraftDocPatch = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${generalTaskId}`, "PATCH", {
                linkedDocumentId: draftDoc.id,
            }),
            { params: Promise.resolve({ id: generalTaskId }) },
        );
        expect(blockedDraftDocPatch.status).toBe(400);
        expect(await blockedDraftDocPatch.json()).toMatchObject({
            error: { code: "INVALID_LINKED_DOCUMENT" },
        });

        const blockedParentTermMismatchPatch = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${generalTaskId}`, "PATCH", {
                linkedDocumentId: parentTermMismatchDoc.id,
            }),
            { params: Promise.resolve({ id: generalTaskId }) },
        );
        expect(blockedParentTermMismatchPatch.status).toBe(400);
        expect(await blockedParentTermMismatchPatch.json()).toMatchObject({
            error: { code: "INVALID_LINKED_DOCUMENT" },
        });

        // R2-F01 DTO hydration parity: invalid pre-existing document links (including parent-term mismatch) scrub linkedDocument to null
        const hydrationTag = `HYD-${randomUUID().slice(0, 8)}`;
        const invalidHydrationTasks = await conn.db
            .insert(tasks)
            .values([
                {
                    academicTermId: activeTermId,
                    eventId: null,
                    title: `${hydrationTag} General ParentTerm Mismatch`,
                    status: "TO_DO",
                    priority: "LOW",
                    linkedDocumentId: parentTermMismatchDoc.id,
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: closedTermApprovedEvent.id,
                    title: `${hydrationTag} Event ParentTerm Mismatch`,
                    status: "TO_DO",
                    priority: "LOW",
                    linkedDocumentId: parentTermMismatchDoc.id,
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: null,
                    title: `${hydrationTag} General Draft Doc`,
                    status: "TO_DO",
                    priority: "LOW",
                    linkedDocumentId: draftDoc.id,
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: null,
                    title: `${hydrationTag} General Meeting Doc`,
                    status: "TO_DO",
                    priority: "LOW",
                    linkedDocumentId: meetingDoc.id,
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: eventA.id,
                    title: `${hydrationTag} Cross Event Doc`,
                    status: "TO_DO",
                    priority: "LOW",
                    linkedDocumentId: eventBDoc.id,
                    createdBy: executive.user.id,
                },
            ])
            .returning({ id: tasks.id });
        for (const row of invalidHydrationTasks) {
            createdTaskIds.push(row.id);
        }

        // Cross-term task -> event mismatch rejects PATCH at authorizeLockedScope (403 FORBIDDEN) and fails validateTaskLinkedDocument defense-in-depth
        const crossTermEventPatchRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${invalidHydrationTasks[1].id}`, "PATCH", {
                linkedDocumentId: parentTermMismatchDoc.id,
            }),
            { params: Promise.resolve({ id: invalidHydrationTasks[1].id }) },
        );
        expect(crossTermEventPatchRes.status).toBe(403);
        expect(await crossTermEventPatchRes.json()).toMatchObject({
            error: { code: "FORBIDDEN" },
        });
        const directEventMismatchValidation = await validateTaskLinkedDocument(conn.db, {
            linkedDocumentId: parentTermMismatchDoc.id,
            academicTermId: activeTermId,
            eventId: closedTermApprovedEvent.id,
            lockedEventsById: new Map([[closedTermApprovedEvent.id, closedTermApprovedEvent]]),
        });
        expect(directEventMismatchValidation).toMatchObject({
            ok: false,
            kind: "invalid_document",
        });

        cookieJar.value = officerReader.token;
        const hydrationListRes = await tasksGet(
            makeJsonRequest(`/api/tasks?q=${encodeURIComponent(hydrationTag)}`, "GET"),
        );
        expect(hydrationListRes.status).toBe(200);
        const hydrationListItems = (
            (await hydrationListRes.json()) as {
                data: { items: Array<{ id: string; linkedDocument: unknown }> };
            }
        ).data.items;
        expect(hydrationListItems).toHaveLength(invalidHydrationTasks.length);
        for (const item of hydrationListItems) {
            expect(item.linkedDocument).toBeNull();
            const detailCheck = await taskByIdGet(
                makeJsonRequest(`/api/tasks/${item.id}`, "GET"),
                { params: Promise.resolve({ id: item.id }) },
            );
            expect(detailCheck.status).toBe(200);
            const detailBody = (await detailCheck.json()) as {
                data: { task: { linkedDocument: unknown } };
            };
            expect(detailBody.data.task.linkedDocument).toBeNull();
        }

        // Control: valid linkedDocument remains hydrated on both eventTaskId and generalTaskId
        for (const validId of [eventTaskId, generalTaskId]) {
            const validDetail = await taskByIdGet(
                makeJsonRequest(`/api/tasks/${validId}`, "GET"),
                { params: Promise.resolve({ id: validId }) },
            );
            expect(validDetail.status).toBe(200);
            const validBody = (await validDetail.json()) as {
                data: { task: { linkedDocument: { id: string } | null } };
            };
            expect(validBody.data.task.linkedDocument?.id).toBe(eventADoc.id);
        }

        // Pre-approval events reject task POST/PATCH/DELETE even under SUPER_ADMIN break-glass
        cookieJar.value = superAdmin.token;
        for (const preEvent of [draftEvent, pendingEvent, revisionEvent]) {
            const bgPost = await tasksPost(
                makeJsonRequest("/api/tasks", "POST", {
                    title: "Pre-Approval Break-Glass Task",
                    eventId: preEvent.id,
                    breakGlass: true,
                    reason: "Testing pre-approval lifecycle enforcement on task creation.",
                }),
            );
            expect(bgPost.status).toBe(409);
            expect(await bgPost.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });

            const [seededPreTask] = await conn.db
                .insert(tasks)
                .values({
                    academicTermId: activeTermId,
                    eventId: preEvent.id,
                    title: `Seeded Pre-Approval Task ${docTag}`,
                    status: "TO_DO",
                    priority: "LOW",
                    createdBy: executive.user.id,
                })
                .returning();
            createdTaskIds.push(seededPreTask.id);

            const bgPatch = await taskByIdPatch(
                makeJsonRequest(`/api/tasks/${seededPreTask.id}`, "PATCH", {
                    status: "IN_PROGRESS",
                    breakGlass: true,
                    reason: "Testing pre-approval lifecycle enforcement on task update.",
                }),
                { params: Promise.resolve({ id: seededPreTask.id }) },
            );
            expect(bgPatch.status).toBe(409);
            expect(await bgPatch.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });

            const bgDelete = await taskByIdDelete(
                makeJsonRequest(`/api/tasks/${seededPreTask.id}`, "DELETE", {
                    breakGlass: true,
                    reason: "Testing pre-approval lifecycle enforcement on task delete.",
                }),
                { params: Promise.resolve({ id: seededPreTask.id }) },
            );
            expect(bgDelete.status).toBe(409);
            expect(await bgDelete.json()).toMatchObject({
                error: { code: "EVENT_NOT_APPROVED" },
            });
        }

        // Paginated GET /api/tasks returns consistent authorized aggregate KPI summary across pages
        const kpiTag = `KPI-${randomUUID().slice(0, 8)}`;
        const seededKpiRows = await conn.db
            .insert(tasks)
            .values([
                {
                    academicTermId: activeTermId,
                    eventId: eventA.id,
                    title: `${kpiTag} Overdue Open`,
                    status: "TO_DO",
                    priority: "HIGH",
                    dueAt: new Date("2025-01-15T10:00:00+08:00"),
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: eventA.id,
                    title: `${kpiTag} Review Item`,
                    status: "FOR_REVIEW",
                    priority: "MEDIUM",
                    createdBy: executive.user.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: eventA.id,
                    title: `${kpiTag} Completed Item`,
                    status: "DONE",
                    priority: "LOW",
                    createdBy: executive.user.id,
                    completedBy: executive.user.id,
                    completedAt: new Date(),
                },
                {
                    academicTermId: activeTermId,
                    eventId: draftEvent.id,
                    title: `${kpiTag} Hidden Draft Item`,
                    status: "FOR_REVIEW",
                    priority: "URGENT",
                    dueAt: new Date("2025-01-15T10:00:00+08:00"),
                    createdBy: executive.user.id,
                },
            ])
            .returning({ id: tasks.id });
        for (const r of seededKpiRows) {
            createdTaskIds.push(r.id);
        }

        cookieJar.value = officerReader.token;
        const page1Res = await tasksGet(
            makeJsonRequest(`/api/tasks?q=${encodeURIComponent(kpiTag)}&page=1&limit=2`, "GET"),
        );
        const page2Res = await tasksGet(
            makeJsonRequest(`/api/tasks?q=${encodeURIComponent(kpiTag)}&page=2&limit=2`, "GET"),
        );
        expect(page1Res.status).toBe(200);
        expect(page2Res.status).toBe(200);
        const page1Body = (await page1Res.json()) as {
            data: {
                items: Array<{ id: string }>;
                pagination: { total: number };
                summary: {
                    openCount: number;
                    overdueCount: number;
                    reviewCount: number;
                    doneCount: number;
                };
            };
        };
        const page2Body = (await page2Res.json()) as {
            data: {
                items: Array<{ id: string }>;
                pagination: { total: number };
                summary: {
                    openCount: number;
                    overdueCount: number;
                    reviewCount: number;
                    doneCount: number;
                };
            };
        };
        expect(page1Body.data.pagination.total).toBe(3);
        expect(page1Body.data.items).toHaveLength(2);
        expect(page2Body.data.items).toHaveLength(1);
        expect(page1Body.data.summary).toEqual({
            openCount: 2,
            overdueCount: 1,
            reviewCount: 1,
            doneCount: 1,
        });
        expect(page2Body.data.summary).toEqual(page1Body.data.summary);
    });

    it("restricts committee startup metadata to eligible events with verified current-term appointment eligibility, bounded retrieval, and fail-closed doc validation (R3-F02, R3-F03, R3-F05)", async () => {
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const executive = await createTestUser("EXECUTIVE", { withAppointment: true });
        const appointedHead = await createTestUser("OFFICER", { withAppointment: true });
        const unappointedHead = await createTestUser("OFFICER", { withAppointment: false });
        const endedAppointmentHead = await createTestUser("OFFICER", { withAppointment: false });

        // Ended current-term appointment (is_current = false) must NOT grant Committee Head eligibility
        await conn.db.insert(officerAppointments).values({
            userId: endedAppointmentHead.user.id,
            academicTermId: activeTermId,
            positionTitle: "Stepped-Down Head",
            grantedSystemRole: "OFFICER",
            isCurrent: false,
            endedAt: new Date(),
            appointedBy: superAdmin.user.id,
        });

        const closedCode = `TK-R3-CL-${randomUUID().slice(0, 6)}`;
        const [closedTerm] = await conn.db
            .insert(academicTerms)
            .values({
                code: closedCode,
                name: `Closed ${closedCode}`,
                startDate: "2023-08-01",
                endDate: "2023-12-15",
                status: "CLOSED",
                closedAt: new Date(),
                createdBy: superAdmin.user.id,
            })
            .returning();
        createdTermIds.push(closedTerm.id);

        // Historical appointment only in closedTerm for unappointedHead
        await conn.db.insert(officerAppointments).values({
            userId: unappointedHead.user.id,
            academicTermId: closedTerm.id,
            positionTitle: "Historical Officer",
            grantedSystemRole: "OFFICER",
            isCurrent: false,
            endedAt: new Date(),
            appointedBy: superAdmin.user.id,
        });

        const draftEv = await seedEvent(executive.user.id, { status: "DRAFT" });
        const pendingEv = await seedEvent(executive.user.id, { status: "PENDING_REVIEW" });
        const revisionEv = await seedEvent(executive.user.id, { status: "NEEDS_REVISION" });
        const activeApprovedEv = await seedEvent(executive.user.id, { status: "APPROVED" });
        const activeCompletedEv = await seedEvent(executive.user.id, { status: "COMPLETED" });
        const closedApprovedEv = await seedEvent(executive.user.id, {
            termId: closedTerm.id,
            status: "APPROVED",
        });

        const [rejectedEv] = await conn.db
            .insert(events)
            .values({
                academicTermId: activeTermId,
                title: `Rejected R3 ${randomUUID().slice(0, 6)}`,
                slug: `rejected-r3-${randomUUID().slice(0, 8)}`,
                descriptionHtml: "<p>Rejected</p>",
                startAt: new Date("2026-11-25T08:00:00+08:00"),
                endAt: new Date("2026-11-25T12:00:00+08:00"),
                status: "REJECTED",
                createdBy: executive.user.id,
            })
            .returning();
        createdEventIds.push(rejectedEv.id);

        const tag = randomUUID().slice(0, 6);
        const insertedCommittees = await conn.db
            .insert(eventCommittees)
            .values([
                {
                    eventId: draftEv.id,
                    name: `DraftCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: pendingEv.id,
                    name: `PendingCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: revisionEv.id,
                    name: `RevisionCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: rejectedEv.id,
                    name: `RejectedCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: activeCompletedEv.id,
                    name: `00CompletedCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: closedApprovedEv.id,
                    name: `00ClosedTermCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: activeApprovedEv.id,
                    name: `ZZActiveAppointedCom-${tag}`,
                    headUserId: appointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: activeApprovedEv.id,
                    name: `ZZActiveUnappointedCom-${tag}`,
                    headUserId: unappointedHead.user.id,
                    createdBy: executive.user.id,
                },
                {
                    eventId: activeApprovedEv.id,
                    name: `ZZActiveEndedCom-${tag}`,
                    headUserId: endedAppointmentHead.user.id,
                    createdBy: executive.user.id,
                },
                // Seed > TASKS_WORKSPACE_META_LIMIT historical committees to prove bounded retrieval without crowding out active creatable committees
                ...Array.from({ length: TASKS_WORKSPACE_META_LIMIT + 10 }, (_, idx) => ({
                    eventId: activeCompletedEv.id,
                    name: `00HistBulk-${tag}-${String(idx + 1).padStart(3, "0")}`,
                    headUserId: executive.user.id,
                    createdBy: executive.user.id,
                })),
            ])
            .returning();

        const [
            draftCom,
            pendingCom,
            revisionCom,
            rejectedCom,
            completedCom,
            closedTermCom,
            activeAppointedCom,
            activeUnappointedCom,
            activeEndedCom,
        ] = insertedCommittees;

        // 1. Appointed head: bounded to <= 100, excludes DRAFT/PENDING/REVISION/REJECTED, retains active creatable committee with isActorHead=true, and marks historical/closed committees isActorHead=false
        const appointedMeta = await loadTasksWorkspaceMeta(conn.db, appointedHead.user.id);
        expect(appointedMeta.committees.length).toBeLessThanOrEqual(TASKS_WORKSPACE_META_LIMIT);
        const byIdForAppointed = new Map(appointedMeta.committees.map((c) => [c.id, c]));

        expect(byIdForAppointed.has(draftCom.id)).toBe(false);
        expect(byIdForAppointed.has(pendingCom.id)).toBe(false);
        expect(byIdForAppointed.has(revisionCom.id)).toBe(false);
        expect(byIdForAppointed.has(rejectedCom.id)).toBe(false);

        expect(byIdForAppointed.get(activeAppointedCom.id)?.isActorHead).toBe(true);
        if (byIdForAppointed.has(completedCom.id)) {
            expect(byIdForAppointed.get(completedCom.id)?.isActorHead).toBe(false);
        }
        if (byIdForAppointed.has(closedTermCom.id)) {
            expect(byIdForAppointed.get(closedTermCom.id)?.isActorHead).toBe(false);
        }

        // 2. Unappointed head and ended-appointment head never receive isActorHead=true
        const unappointedMeta = await loadTasksWorkspaceMeta(conn.db, unappointedHead.user.id);
        const unappointedEntry = unappointedMeta.committees.find(
            (c) => c.id === activeUnappointedCom.id,
        );
        expect(unappointedEntry?.isActorHead).toBe(false);

        const endedMeta = await loadTasksWorkspaceMeta(conn.db, endedAppointmentHead.user.id);
        const endedEntry = endedMeta.committees.find((c) => c.id === activeEndedCom.id);
        expect(endedEntry?.isActorHead).toBe(false);

        // 3. R3-F05: validateTaskLinkedDocument fails closed when parent event context is unavailable in lockedEventsById
        const [validEventDoc] = await conn.db
            .insert(documents)
            .values({
                academicTermId: activeTermId,
                documentTypeId: seededDocTypeId,
                eventId: activeApprovedEv.id,
                meetingId: null,
                title: `FailClosed-Doc-${tag}`,
                status: "APPROVED",
                storageMode: "EXTERNAL_LINK",
                webViewLink: `https://drive.google.com/file/d/${randomUUID().slice(0, 12)}/view`,
                uploadedBy: executive.user.id,
                approvedBy: executive.user.id,
                approvedAt: new Date(),
            })
            .returning();
        createdDocIds.push(validEventDoc.id);

        const missingParentCtxResult = await validateTaskLinkedDocument(conn.db, {
            linkedDocumentId: validEventDoc.id,
            academicTermId: activeTermId,
            eventId: activeApprovedEv.id,
            lockedEventsById: new Map(), // Required parent event context unavailable -> must fail closed!
        });
        expect(missingParentCtxResult).toEqual({
            ok: false,
            kind: "invalid_document",
            message: "Linked document parent event context is unavailable.",
        });

        const presentParentCtxResult = await validateTaskLinkedDocument(conn.db, {
            linkedDocumentId: validEventDoc.id,
            academicTermId: activeTermId,
            eventId: activeApprovedEv.id,
            lockedEventsById: new Map([[activeApprovedEv.id, activeApprovedEv]]),
        });
        expect(presentParentCtxResult).toEqual({ ok: true });
    });

    it("shuts down the database client unconditionally when tasks fixture cleanup throws without affecting unrelated records (R2-F02)", async () => {
        const tempConn = createDb(directUrl!, { max: 1 });
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(
            normalizeDefaultPassword("Cleanup", `TKC-${suffix}`),
        );

        let failingUserId: string | undefined;
        let unrelatedUserId: string | undefined;
        let blockingTaskId: string | undefined;

        try {
            const [failingUser, unrelatedUser] = await conn.db
                .insert(users)
                .values([
                    {
                        studentIdNumber: `TKC-F-${suffix}`,
                        firstName: "Cleanup",
                        lastName: `Fail-${suffix}`,
                        fullName: `Cleanup Fail ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "EXECUTIVE",
                        accountStatus: "ACTIVE",
                    },
                    {
                        studentIdNumber: `TKC-U-${suffix}`,
                        firstName: "Cleanup",
                        lastName: `Unrel-${suffix}`,
                        fullName: `Cleanup Unrelated ${suffix}`,
                        passwordHash,
                        mustChangePassword: false,
                        systemRole: "OFFICER",
                        accountStatus: "ACTIVE",
                    },
                ])
                .returning({ id: users.id });
            failingUserId = failingUser.id;
            unrelatedUserId = unrelatedUser.id;

            // Unowned task references failingUser via completed_by (ON DELETE RESTRICT)
            const [blockingTask] = await conn.db
                .insert(tasks)
                .values({
                    academicTermId: activeTermId,
                    title: `Unowned Blocker ${suffix}`,
                    status: "DONE",
                    priority: "LOW",
                    createdBy: unrelatedUser.id,
                    completedBy: failingUser.id,
                    completedAt: new Date(),
                })
                .returning({ id: tasks.id });
            blockingTaskId = blockingTask.id;

            await expect(
                cleanupTasksFixturesAndClose(tempConn, {
                    userIds: [failingUser.id],
                    termIds: [],
                    eventIds: [],
                    meetingIds: [],
                    docIds: [],
                    taskIds: [],
                }),
            ).rejects.toThrow();

            // tempConn.client must already be closed unconditionally
            await expect(tempConn.client`SELECT 1`).rejects.toThrow(/CONNECTION_ENDED/i);

            // Unrelated rows survive untouched and historical delete trigger remains enabled after rollback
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
            if (blockingTaskId) createdTaskIds.push(blockingTaskId);
        }
    });

    it("supports opt-in actionableOnly overdue filtering without exposing historical or unauthorized DRAFT tasks", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("ActOnly", suffix));

        const [exec, officerA, officerB] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: `AOE-${suffix}`,
                    firstName: "ActExec",
                    lastName: suffix,
                    fullName: `Act Exec ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `AOA-${suffix}`,
                    firstName: "ActOffA",
                    lastName: suffix,
                    fullName: `Act Officer A ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `AOB-${suffix}`,
                    firstName: "ActOffB",
                    lastName: suffix,
                    fullName: `Act Officer B ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(exec.id, officerA.id, officerB.id);

        const pastDue = new Date(Date.now() - 3 * 86_400_000);
        const futureStart = new Date(Date.now() + 7 * 86_400_000);

        const [publishedEv, completedEv, officerADraftEv] = await conn.db
            .insert(events)
            .values([
                {
                    academicTermId: activeTermId,
                    title: `AO Published ${suffix}`,
                    slug: `ao-published-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Pub</p>",
                    publicSummary: "Published.",
                    venue: "Hall A",
                    startAt: futureStart,
                    endAt: new Date(futureStart.getTime() + 3_600_000),
                    status: "PUBLISHED",
                    createdBy: exec.id,
                    approvedBy: exec.id,
                    approvedAt: pastDue,
                    publishedBy: exec.id,
                    publishedAt: pastDue,
                },
                {
                    academicTermId: activeTermId,
                    title: `AO Completed ${suffix}`,
                    slug: `ao-completed-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Comp</p>",
                    publicSummary: "Completed.",
                    venue: "Hall B",
                    startAt: pastDue,
                    endAt: new Date(pastDue.getTime() + 3_600_000),
                    status: "COMPLETED",
                    createdBy: exec.id,
                    approvedBy: exec.id,
                    approvedAt: pastDue,
                    publishedBy: exec.id,
                    publishedAt: pastDue,
                    completedBy: exec.id,
                    completedAt: pastDue,
                },
                {
                    academicTermId: activeTermId,
                    title: `AO Draft ${suffix}`,
                    slug: `ao-draft-${suffix.toLowerCase()}`,
                    descriptionHtml: "<p>Draft</p>",
                    publicSummary: "Draft.",
                    venue: "Hall C",
                    startAt: futureStart,
                    endAt: new Date(futureStart.getTime() + 3_600_000),
                    status: "DRAFT",
                    createdBy: officerA.id,
                },
            ])
            .returning();
        createdEventIds.push(publishedEv.id, completedEv.id, officerADraftEv.id);

        const [generalTask, publishedTask, completedTask, draftTask] = await conn.db
            .insert(tasks)
            .values([
                {
                    academicTermId: activeTermId,
                    eventId: null,
                    title: `AO General Overdue ${suffix}`,
                    status: "TO_DO",
                    priority: "MEDIUM",
                    dueAt: pastDue,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: publishedEv.id,
                    title: `AO Published Overdue ${suffix}`,
                    status: "IN_PROGRESS",
                    priority: "HIGH",
                    dueAt: pastDue,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: completedEv.id,
                    title: `AO Completed Overdue ${suffix}`,
                    status: "TO_DO",
                    priority: "HIGH",
                    dueAt: pastDue,
                    createdBy: exec.id,
                },
                {
                    academicTermId: activeTermId,
                    eventId: officerADraftEv.id,
                    title: `AO Draft Overdue ${suffix}`,
                    status: "TO_DO",
                    priority: "LOW",
                    dueAt: pastDue,
                    createdBy: officerA.id,
                },
            ])
            .returning();
        createdTaskIds.push(generalTask.id, publishedTask.id, completedTask.id, draftTask.id);

        const execSession = await createSession(conn.db, {
            userId: exec.id,
            roleTierSnapshot: "EXECUTIVE",
        });
        cookieJar.value = execSession.token;

        const actionableRes = await tasksGet(
            makeJsonRequest(
                `/api/tasks?scope=all&termId=${activeTermId}&overdueOnly=true&actionableOnly=true&limit=100`,
                "GET",
            ),
        );
        expect(actionableRes.status).toBe(200);
        const actionableBody = (await actionableRes.json()) as {
            data: { items: Array<{ id: string }> };
        };
        const actionableIds = actionableBody.data.items.map((item) => item.id);
        expect(actionableIds).toContain(generalTask.id);
        expect(actionableIds).toContain(publishedTask.id);
        expect(actionableIds).not.toContain(completedTask.id);
        expect(actionableIds).not.toContain(draftTask.id);

        const historicalRes = await tasksGet(
            makeJsonRequest(
                `/api/tasks?scope=all&termId=${activeTermId}&overdueOnly=true&limit=100`,
                "GET",
            ),
        );
        expect(historicalRes.status).toBe(200);
        const historicalBody = (await historicalRes.json()) as {
            data: { items: Array<{ id: string }> };
        };
        const historicalIds = historicalBody.data.items.map((item) => item.id);
        expect(historicalIds).toContain(completedTask.id);

        const invalidRes = await tasksGet(
            makeJsonRequest(`/api/tasks?scope=all&actionableOnly=invalid`, "GET"),
        );
        expect(invalidRes.status).toBe(400);

        // Officer B with actionableOnly=true still cannot see Officer A's DRAFT task
        const officerBSession = await createSession(conn.db, {
            userId: officerB.id,
            roleTierSnapshot: "OFFICER",
        });
        cookieJar.value = officerBSession.token;
        const officerRes = await tasksGet(
            makeJsonRequest(
                `/api/tasks?scope=all&termId=${activeTermId}&overdueOnly=true&actionableOnly=true&limit=100`,
                "GET",
            ),
        );
        expect(officerRes.status).toBe(200);
        const officerBody = (await officerRes.json()) as {
            data: { items: Array<{ id: string }> };
        };
        expect(officerBody.data.items.map((item) => item.id)).not.toContain(draftTask.id);
    });

    it("emits task assignment, review, done, and reopen notifications to eligible recipients", async () => {
        const suffix = randomUUID().slice(0, 8);
        const passwordHash = await hashPassword(normalizeDefaultPassword("TaskN", `TSN-${suffix}`));
        const [exec, head, worker1, worker2] = await conn.db
            .insert(users)
            .values([
                {
                    studentIdNumber: `TSN-E-${suffix}`,
                    firstName: "Task",
                    lastName: `Exec-${suffix}`,
                    fullName: `Task Exec ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "EXECUTIVE",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `TSN-H-${suffix}`,
                    firstName: "Task",
                    lastName: `Head-${suffix}`,
                    fullName: `Task Head ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `TSN-W1-${suffix}`,
                    firstName: "Task",
                    lastName: `Worker1-${suffix}`,
                    fullName: `Task Worker1 ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
                {
                    studentIdNumber: `TSN-W2-${suffix}`,
                    firstName: "Task",
                    lastName: `Worker2-${suffix}`,
                    fullName: `Task Worker2 ${suffix}`,
                    passwordHash,
                    mustChangePassword: false,
                    systemRole: "OFFICER",
                    accountStatus: "ACTIVE",
                },
            ])
            .returning();
        createdUserIds.push(exec.id, head.id, worker1.id, worker2.id);

        await conn.db.insert(officerAppointments).values([
            {
                academicTermId: activeTermId,
                userId: exec.id,
                positionTitle: "President",
                grantedSystemRole: "EXECUTIVE",
                isCurrent: true,
                appointedBy: exec.id,
            },
            {
                academicTermId: activeTermId,
                userId: head.id,
                positionTitle: "Officer",
                grantedSystemRole: "OFFICER",
                isCurrent: true,
                appointedBy: exec.id,
            },
            {
                academicTermId: activeTermId,
                userId: worker1.id,
                positionTitle: "Officer",
                grantedSystemRole: "OFFICER",
                isCurrent: true,
                appointedBy: exec.id,
            },
            {
                academicTermId: activeTermId,
                userId: worker2.id,
                positionTitle: "Officer",
                grantedSystemRole: "OFFICER",
                isCurrent: true,
                appointedBy: exec.id,
            },
        ]);

        const [ev] = await conn.db
            .insert(events)
            .values({
                academicTermId: activeTermId,
                title: `Task Notify Event ${suffix}`,
                slug: `task-notify-${suffix.toLowerCase()}`,
                descriptionHtml: "<p>Event for task notifications</p>",
                startAt: new Date("2026-12-22T08:00:00+08:00"),
                endAt: new Date("2026-12-22T12:00:00+08:00"),
                status: "APPROVED",
                createdBy: exec.id,
                approvedBy: exec.id,
                approvedAt: new Date(),
            })
            .returning();
        createdEventIds.push(ev.id);

        const [committee] = await conn.db
            .insert(eventCommittees)
            .values({
                eventId: ev.id,
                name: `Program ${suffix}`,
                headUserId: head.id,
                createdBy: exec.id,
            })
            .returning();
        await conn.db.insert(eventCommitteeMembers).values([
            { committeeId: committee.id, userId: worker1.id, addedBy: exec.id },
            { committeeId: committee.id, userId: worker2.id, addedBy: exec.id },
        ]);

        const execSession = await createSession(conn.db, {
            userId: exec.id,
            roleTierSnapshot: "EXECUTIVE",
        });
        const headSession = await createSession(conn.db, {
            userId: head.id,
            roleTierSnapshot: "OFFICER",
        });
        const worker1Session = await createSession(conn.db, {
            userId: worker1.id,
            roleTierSnapshot: "OFFICER",
        });

        // General task assigned to worker1 + actor exec -> only worker1 notified at /tasks.
        cookieJar.value = execSession.token;
        const generalRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: `General deliverable ${suffix}`,
                priority: "HIGH",
                assigneeIds: [worker1.id, exec.id],
            }),
        );
        expect(generalRes.status).toBe(201);
        const generalTaskId = ((await generalRes.json()) as { data: { task: { id: string } } }).data
            .task.id;
        createdTaskIds.push(generalTaskId);

        const generalNotifs = await conn.db
            .select()
            .from(notifications)
            .where(eq(notifications.entityId, generalTaskId));
        expect(generalNotifs).toHaveLength(1);
        expect(generalNotifs[0]).toMatchObject({
            userId: worker1.id,
            category: "TASK_ASSIGNED",
            visibility: "OFFICERS_ONLY",
            actionUrl: "/tasks",
        });

        // Committee task assigned to worker1 -> /events/${slug}?tab=tasks.
        cookieJar.value = headSession.token;
        const committeeTaskRes = await tasksPost(
            makeJsonRequest("/api/tasks", "POST", {
                title: `Committee slide deck ${suffix}`,
                eventId: ev.id,
                committeeId: committee.id,
                priority: "MEDIUM",
                assigneeIds: [worker1.id],
            }),
        );
        expect(committeeTaskRes.status).toBe(201);
        const committeeTaskId = (
            (await committeeTaskRes.json()) as { data: { task: { id: string } } }
        ).data.task.id;
        createdTaskIds.push(committeeTaskId);

        // PATCH adding worker2 notifies only worker2 (not worker1 again).
        const addAssigneeRes = await taskByIdPatch(
            makeJsonRequest(`/api/tasks/${committeeTaskId}`, "PATCH", {
                assigneeIds: [worker1.id, worker2.id],
            }),
            { params: Promise.resolve({ id: committeeTaskId }) },
        );
        expect(addAssigneeRes.status).toBe(200);
        const assignedRows = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, committeeTaskId),
                    eq(notifications.category, "TASK_ASSIGNED"),
                ),
            );
        expect(assignedRows.filter((n) => n.userId === worker1.id)).toHaveLength(1);
        expect(assignedRows.filter((n) => n.userId === worker2.id)).toHaveLength(1);
        expect(assignedRows.every((n) => n.actionUrl === `/events/${ev.slug}?tab=tasks`)).toBe(
            true,
        );

        // Worker1 moves committee task -> FOR_REVIEW -> notifies committee head only.
        cookieJar.value = worker1Session.token;
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${committeeTaskId}`, "PATCH", {
                        status: "FOR_REVIEW",
                    }),
                    { params: Promise.resolve({ id: committeeTaskId }) },
                )
            ).status,
        ).toBe(200);
        const reviewNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, committeeTaskId),
                    eq(notifications.category, "TASK_UPDATED"),
                ),
            );
        expect(reviewNotifs).toHaveLength(1);
        expect(reviewNotifs[0]).toMatchObject({
            userId: head.id,
            title: "Task ready for review",
            actionUrl: `/events/${ev.slug}?tab=tasks`,
        });

        // General task -> FOR_REVIEW -> notifies EXECUTIVES_ONLY (exec).
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${generalTaskId}`, "PATCH", {
                        status: "FOR_REVIEW",
                    }),
                    { params: Promise.resolve({ id: generalTaskId }) },
                )
            ).status,
        ).toBe(200);
        const genReviewNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, generalTaskId),
                    eq(notifications.category, "TASK_UPDATED"),
                ),
            );
        expect(genReviewNotifs.some((n) => n.userId === exec.id)).toBe(true);
        expect(genReviewNotifs.some((n) => n.userId === worker1.id)).toBe(false);

        // Committee head marks DONE -> notifies assignees (worker1, worker2).
        cookieJar.value = headSession.token;
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${committeeTaskId}`, "PATCH", { status: "DONE" }),
                    { params: Promise.resolve({ id: committeeTaskId }) },
                )
            ).status,
        ).toBe(200);
        const doneNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, committeeTaskId),
                    eq(notifications.title, "Task marked done"),
                ),
            );
        expect(new Set(doneNotifs.map((n) => n.userId))).toEqual(new Set([worker1.id, worker2.id]));

        // Committee head reopens from DONE -> IN_PROGRESS -> notifies assignees.
        expect(
            (
                await taskByIdPatch(
                    makeJsonRequest(`/api/tasks/${committeeTaskId}`, "PATCH", {
                        status: "IN_PROGRESS",
                    }),
                    { params: Promise.resolve({ id: committeeTaskId }) },
                )
            ).status,
        ).toBe(200);
        const reopenedNotifs = await conn.db
            .select()
            .from(notifications)
            .where(
                and(
                    eq(notifications.entityId, committeeTaskId),
                    eq(notifications.title, "Task reopened"),
                ),
            );
        expect(new Set(reopenedNotifs.map((n) => n.userId))).toEqual(
            new Set([worker1.id, worker2.id]),
        );
    });
});
