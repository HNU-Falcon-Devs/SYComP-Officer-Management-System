import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
    useSearchParams: () => new URLSearchParams(),
}));

import { PortalCalendarView } from "@/app/(portal)/portal/calendar/_components/portal-calendar-view";
import {
    executeSequencedEventsCalendarFetch,
    executeSequencedEventsListFetch,
    EventsWorkspace,
    getManilaMonthDateBounds,
} from "@/app/(workspace)/events/_components/events-workspace";
import { NewProposalForm } from "@/app/(workspace)/events/_components/new-proposal-form";
import {
    executeSequencedTasksFetch,
    reconcileTaskTermFilters,
    TasksWorkspace,
} from "@/app/(workspace)/tasks/_components/tasks-workspace";
import type { EventListItemDto, PublicPortalEventDto } from "@/app/api/events/_lib/validation";
import type {
    TaskDto,
    TasksListSummary,
    TaskWorkspaceCommitteeOption,
    TaskWorkspaceEventOption,
} from "@/app/api/tasks/_lib/validation";
import { CommitteesTab } from "@/components/event-hub/committees-tab";
import { EventHubWorkspace } from "@/components/event-hub/event-hub-workspace";
import { resolveTaskCommitteeId, TaskFormModal } from "@/components/event-hub/task-form-modal";
import {
    getTaskWorkflowPermissions,
    isTaskWorkflowLocked,
    TASK_STATUS_LABELS,
    TaskWorkflowControls,
} from "@/components/event-hub/task-workflow-controls";
import { EventTasksTab } from "@/components/event-hub/tasks-tab";
import { BreakGlassModal } from "@/components/ui/break-glass-modal";

describe("Stage 2 R2 UI regressions (locks, dialogs, selectors, KPIs)", () => {
    it("preserves a task's current committee when bounded metadata omits it", () => {
        const committeeId = "22222222-2222-4222-8222-222222222222";
        const eventId = "11111111-1111-4111-8111-111111111111";
        const task = {
            id: "33333333-3333-4333-8333-333333333333",
            event: { id: eventId },
            committee: { id: committeeId, name: "Logistics", headUserId: "head-1" },
            title: "Prepare venue",
            description: null,
            priority: "MEDIUM",
            dueAt: null,
            linkedDocument: null,
            assignees: [],
        } as unknown as TaskDto;
        const html = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="EXECUTIVE"
                initialTask={task}
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(html).toContain(`value="${committeeId}" selected=""`);
        expect(html).toContain("Logistics (Current assignment)");
        expect(resolveTaskCommitteeId(committeeId, [], committeeId)).toBe(committeeId);
        expect(resolveTaskCommitteeId("other", [], committeeId)).toBe("");
    });

    it("reconciles committee and event selections independently on term changes", () => {
        const events = [
            { id: "ev-old", academicTermId: "old" },
            { id: "ev-new", academicTermId: "new" },
        ] as TaskWorkspaceEventOption[];
        const committees = [
            { id: "com-old", eventId: "ev-old" },
            { id: "com-new", eventId: "ev-new" },
        ] as TaskWorkspaceCommitteeOption[];
        for (const eventId of ["", "ev-old"]) {
            const next = reconcileTaskTermFilters("new", eventId, "com-old", events, committees);
            expect(next).toEqual({ eventId: "", committeeId: "" });
            const params = new URLSearchParams({ termId: "new" });
            if (next.eventId) params.set("eventId", next.eventId);
            if (next.committeeId) params.set("committeeId", next.committeeId);
            expect(params.toString()).toBe("termId=new");
        }
        expect(reconcileTaskTermFilters("new", "ev-new", "com-new", events, committees)).toEqual({
            eventId: "ev-new",
            committeeId: "com-new",
        });
    });
    it("renders server/validation errors inside BreakGlassModal alert banner (F05)", () => {
        const htmlWithErr = renderToStaticMarkup(
            <BreakGlassModal
                open={true}
                actionLabel="EVENT_APPROVED"
                targetLabel="Hackathon 2026"
                error="Record is permanently locked and cannot be modified."
                onCancel={() => undefined}
                onConfirm={() => undefined}
            />,
        );
        expect(htmlWithErr).toContain('role="dialog"');
        expect(htmlWithErr).toContain('role="alert"');
        expect(htmlWithErr).toContain("Record is permanently locked and cannot be modified.");

        const htmlWithoutErr = renderToStaticMarkup(
            <BreakGlassModal
                open={true}
                actionLabel="EVENT_APPROVED"
                targetLabel="Hackathon 2026"
                onCancel={() => undefined}
                onConfirm={() => undefined}
            />,
        );
        expect(htmlWithoutErr).not.toContain('role="alert"');
    });

    it("filters TaskFormModal events to APPROVED/PUBLISHED non-CLOSED terms for SUPER_ADMIN and scopes documents (F01, F02, F03)", () => {
        const events = [
            {
                id: "11111111-1111-4111-8111-111111111111",
                slug: "approved-ev",
                title: "Approved Summit",
                status: "APPROVED" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
            {
                id: "22222222-2222-4222-8222-222222222222",
                slug: "draft-ev",
                title: "Draft Proposal",
                status: "DRAFT" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
            {
                id: "33333333-3333-4333-8333-333333333333",
                slug: "completed-ev",
                title: "Completed Hackathon",
                status: "COMPLETED" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
            {
                id: "44444444-4444-4444-8444-444444444444",
                slug: "closed-term-ev",
                title: "Closed Term Approved",
                status: "APPROVED" as const,
                academicTermId: "t0",
                academicTermCode: "AY25-2",
                academicTermStatus: "CLOSED" as const,
            },
        ];
        const documents = [
            { id: "d-gen", title: "General Org Policy", eventId: null, eventStatus: null },
            {
                id: "d-app",
                title: "Approved Summit Runbook",
                eventId: events[0].id,
                eventStatus: "APPROVED" as const,
            },
            {
                id: "d-draft",
                title: "Draft Attachment",
                eventId: events[1].id,
                eventStatus: "DRAFT" as const,
            },
        ];

        // General task view (no lockedEventId): excludes pre-approval/completed/closed-term events and excludes DRAFT documents
        const generalModalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="SUPER_ADMIN"
                events={events}
                committees={[]}
                eligibleOfficers={[]}
                documents={documents}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(generalModalHtml).toContain("Approved Summit (AY26-1)");
        expect(generalModalHtml).not.toContain("Draft Proposal");
        expect(generalModalHtml).not.toContain("Completed Hackathon");
        expect(generalModalHtml).not.toContain("Closed Term Approved");
        expect(generalModalHtml).toContain("General Org Policy");
        expect(generalModalHtml).toContain("Approved Summit Runbook");
        expect(generalModalHtml).not.toContain("Draft Attachment");

        // Event-locked task view: includes only documents matching lockedEventId (excludes general unlinked doc)
        const eventModalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="SUPER_ADMIN"
                lockedEventId={events[0].id}
                events={events}
                committees={[]}
                eligibleOfficers={[]}
                documents={documents}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(eventModalHtml).toContain("Approved Summit Runbook");
        expect(eventModalHtml).not.toContain("General Org Policy");
        expect(eventModalHtml).not.toContain("Draft Attachment");
    });

    it("hides SUPER_ADMIN mutation controls on permanently locked Event Hub & Committees and updates lock banner (F03)", () => {
        const lockedEvent = {
            id: "55555555-5555-4555-8555-555555555555",
            slug: "archived-gala",
            title: "Archived Gala",
            descriptionHtml: "<p>Completed program</p>",
            publicSummary: "Summary",
            venue: "HNU Hall",
            targetAudience: null,
            startAt: "2026-10-01T00:00:00.000Z",
            endAt: "2026-10-01T08:00:00.000Z",
            status: "COMPLETED" as const,
            revisionCount: 0,
            academicTerm: {
                id: "t1",
                code: "AY26-1",
                name: "1st Sem",
                status: "ACTIVE" as const,
            },
            createdBy: {
                id: "u1",
                studentIdNumber: "2024-0001",
                fullName: "Author Officer",
                systemRole: "OFFICER" as const,
            },
            approvedBy: null,
            approvedAt: "2026-09-20T00:00:00.000Z",
            publishedBy: null,
            publishedAt: "2026-09-21T00:00:00.000Z",
            completedBy: null,
            completedAt: "2026-10-01T09:00:00.000Z",
            committeeCount: 1,
            taskCount: 0,
            completedTaskCount: 0,
            documentCount: 0,
            checkpointCount: 0,
            openCheckpointCount: 0,
            createdAt: "2026-09-15T00:00:00.000Z",
            updatedAt: "2026-10-01T09:00:00.000Z",
        };

        const hubHtml = renderToStaticMarkup(
            <EventHubWorkspace
                actorId="admin-1"
                userRole="SUPER_ADMIN"
                initialEvent={lockedEvent}
                initialReviews={[]}
                initialCommittees={[]}
                eligibleOfficers={[]}
            />,
        );
        expect(hubHtml).toContain("Operational mutations are permanently locked.");
        expect(hubHtml).not.toContain("except via Super Admin break-glass");
        expect(hubHtml).not.toContain("Edit Details");
        expect(hubHtml).not.toContain("Edit Proposal");
        expect(hubHtml).not.toContain("Add Collaborative Review Note");

        const committeesHtml = renderToStaticMarkup(
            <CommitteesTab
                eventId={lockedEvent.id}
                eventTitle={lockedEvent.title}
                eventStatus="COMPLETED"
                termStatus="ACTIVE"
                actorId="admin-1"
                userRole="SUPER_ADMIN"
                committees={[
                    {
                        id: "c1",
                        eventId: lockedEvent.id,
                        name: "Logistics",
                        description: null,
                        head: {
                            id: "u1",
                            studentIdNumber: "2024-0001",
                            fullName: "Head Officer",
                            systemRole: "OFFICER",
                            accountStatus: "ACTIVE",
                            positionTitle: "Officer",
                            hasActiveAppointment: true,
                        },
                        headNeedsReassignment: false,
                        members: [],
                        taskTotal: 2,
                        taskDone: 2,
                        createdAt: "2026-09-20T00:00:00.000Z",
                        updatedAt: "2026-09-20T00:00:00.000Z",
                    },
                ]}
                eligibleOfficers={[]}
                onCommitteesChange={() => undefined}
            />,
        );
        expect(committeesHtml).toContain("committees and rosters are read-only");
        expect(committeesHtml).not.toContain("Create Committee (Break-Glass)");
        expect(committeesHtml).not.toContain("Edit / Head");
        expect(committeesHtml).not.toContain("Manage Roster");
    });

    it("renders aggregate KPI totals across pages and disables SUPER_ADMIN task creation/mutations on no-active-term or locked tasks (F03, F08)", () => {
        const lockedTask = {
            id: "66666666-6666-4666-8666-666666666666",
            title: "Closed Term Task",
            description: null,
            status: "TO_DO" as const,
            priority: "HIGH" as const,
            dueAt: null,
            isOverdue: false,
            academicTerm: {
                id: "t0",
                code: "AY25-2",
                name: "Closed Term",
                status: "CLOSED" as const,
            },
            event: null,
            committee: null,
            linkedDocument: null,
            assignees: [],
            createdBy: null,
            completedBy: null,
            completedAt: null,
            createdAt: "2025-04-01T00:00:00.000Z",
            updatedAt: "2025-04-01T00:00:00.000Z",
        };

        const html = renderToStaticMarkup(
            <TasksWorkspace
                actorId="admin-1"
                userRole="SUPER_ADMIN"
                defaultScope="all"
                initialItems={[lockedTask]}
                initialTotal={120}
                initialSummary={{
                    openCount: 84,
                    overdueCount: 19,
                    reviewCount: 27,
                    doneCount: 36,
                }}
                terms={[lockedTask.academicTerm]}
                activeTerm={null}
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                documents={[]}
            />,
        );

        expect(html).not.toContain("New Task (Break-Glass)");
        expect(html).not.toContain(`aria-label="Edit ${lockedTask.title}"`);
        expect(html).not.toContain(`aria-label="Delete ${lockedTask.title}"`);
        expect(html).toContain(">84<");
        expect(html).toContain(">19<");
        expect(html).toContain(">27<");
        expect(html).toContain(">36<");
    });

    it("sequences overlapping TasksWorkspace fetches so stale responses/errors never overwrite newer list, pagination, KPIs, loading, or error state (R2-F03)", async () => {
        function makeTask(id: string, title: string): TaskDto {
            return {
                id,
                title,
                description: null,
                status: "TO_DO",
                priority: "MEDIUM",
                dueAt: null,
                isOverdue: false,
                academicTerm: {
                    id: "t1",
                    code: "AY26-1",
                    name: "1st Sem",
                    status: "ACTIVE",
                },
                event: null,
                committee: null,
                linkedDocument: null,
                assignees: [],
                createdBy: null,
                completedBy: null,
                completedAt: null,
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-01T00:00:00.000Z",
            };
        }

        interface DeferredResponse {
            resolve: (res: Response) => void;
            reject: (err: Error) => void;
        }

        const pendingByQuery = new Map<string, DeferredResponse>();
        const fakeFetch = vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            return new Promise<Response>((resolve, reject) => {
                pendingByQuery.set(url, { resolve, reject });
            });
        }) as unknown as typeof fetch;

        const seqRef = { current: 0 };
        const state: {
            loading: boolean;
            errorMsg: string | null;
            items: TaskDto[];
            total: number;
            page: number;
            summary: TasksListSummary;
        } = {
            loading: false,
            errorMsg: null,
            items: [],
            total: 0,
            page: 1,
            summary: { openCount: 0, overdueCount: 0, reviewCount: 0, doneCount: 0 },
        };

        const callbacks = {
            setLoading: (loading: boolean) => {
                state.loading = loading;
            },
            setErrorMsg: (msg: string | null) => {
                state.errorMsg = msg;
            },
            setItems: (items: TaskDto[]) => {
                state.items = items;
            },
            setTotal: (total: number) => {
                state.total = total;
            },
            setSummary: (summary: TasksListSummary) => {
                state.summary = summary;
            },
            setPage: (page: number) => {
                state.page = page;
            },
        };

        // 1. Start Request 1 (stale page=1) and overlapping Request 2 (newer page=2)
        const req1 = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("scope=all&page=1"),
            callbacks,
        });
        const req2 = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("scope=mine&page=2"),
            callbacks,
        });
        expect(state.loading).toBe(true);
        expect(state.errorMsg).toBeNull();

        // Stale Request 1 resolves WHILE Request 2 is still in flight -> must NOT flip loading=false or touch data
        pendingByQuery.get("/api/tasks?scope=all&page=1")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [makeTask("stale-1", "Stale Task")],
                        pagination: { page: 1, total: 99 },
                        summary: { openCount: 90, overdueCount: 15, reviewCount: 10, doneCount: 9 },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await req1;
        expect(state.loading).toBe(true);
        expect(state.items).toEqual([]);
        expect(state.total).toBe(0);
        expect(state.page).toBe(1);
        expect(state.summary.openCount).toBe(0);

        // Newer Request 2 resolves -> updates list, pagination, KPIs, and clears loading
        const freshTask = makeTask("fresh-2", "Fresh Assigned Task");
        const freshSummary: TasksListSummary = {
            openCount: 4,
            overdueCount: 1,
            reviewCount: 2,
            doneCount: 3,
        };
        pendingByQuery.get("/api/tasks?scope=mine&page=2")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [freshTask],
                        pagination: { page: 2, total: 7 },
                        summary: freshSummary,
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await req2;
        expect(state.loading).toBe(false);
        expect(state.errorMsg).toBeNull();
        expect(state.items).toEqual([freshTask]);
        expect(state.total).toBe(7);
        expect(state.page).toBe(2);
        expect(state.summary).toEqual(freshSummary);

        // 2. Overlapping stale HTTP 500 + stale network rejection vs newer 200 response
        const reqErrHttp = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("q=stale-500"),
            callbacks,
        });
        const reqErrNet = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("q=stale-net"),
            callbacks,
        });
        const reqLatestOk = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("q=latest-ok"),
            callbacks,
        });

        // Resolve newest first
        const latestTask = makeTask("latest-3", "Latest Verified Task");
        const latestSummary: TasksListSummary = {
            openCount: 1,
            overdueCount: 0,
            reviewCount: 0,
            doneCount: 5,
        };
        pendingByQuery.get("/api/tasks?q=latest-ok")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [latestTask],
                        pagination: { page: 1, total: 6 },
                        summary: latestSummary,
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await reqLatestOk;
        expect(state.loading).toBe(false);
        expect(state.items).toEqual([latestTask]);

        // Now settle both stale failures AFTER newest settled -> neither may set errorMsg or touch items/KPIs
        pendingByQuery.get("/api/tasks?q=stale-500")!.resolve(
            new Response(JSON.stringify({ error: { message: "Stale 500 failure" } }), {
                status: 500,
                headers: { "content-type": "application/json" },
            }),
        );
        pendingByQuery.get("/api/tasks?q=stale-net")!.reject(new Error("Stale socket reset"));
        await Promise.all([reqErrHttp, reqErrNet]);

        expect(state.loading).toBe(false);
        expect(state.errorMsg).toBeNull();
        expect(state.items).toEqual([latestTask]);
        expect(state.total).toBe(6);
        expect(state.page).toBe(1);
        expect(state.summary).toEqual(latestSummary);

        // 3. Invalid date range triggered while an earlier request is in flight invalidates the in-flight request
        const reqBeforeInvalid = executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("q=before-invalid"),
            callbacks,
        });
        expect(state.loading).toBe(true);

        await executeSequencedTasksFetch({
            seqRef,
            fetchImpl: fakeFetch,
            urlParams: new URLSearchParams("dueFrom=2026-12-10&dueTo=2026-12-01"),
            invalidDateRange: true,
            callbacks,
        });
        expect(state.loading).toBe(false);
        expect(state.errorMsg).toBe("'Due To' date must be on or after 'Due From' date.");

        pendingByQuery.get("/api/tasks?q=before-invalid")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [makeTask("stale-4", "Should Be Ignored")],
                        pagination: { page: 1, total: 1 },
                        summary: { openCount: 1, overdueCount: 0, reviewCount: 0, doneCount: 0 },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await reqBeforeInvalid;
        expect(state.loading).toBe(false);
        expect(state.errorMsg).toBe("'Due To' date must be on or after 'Due From' date.");
        expect(state.items).toEqual([latestTask]);
    });

    it("initializes TaskFormModal with eligible event and committee combinations when historical records precede active ones and fails closed on missing doc context (R3-F03, R3-F05)", () => {
        const events = [
            {
                id: "10101010-1010-4010-8010-101010101010",
                slug: "completed-alpha",
                title: "Alpha Completed Event",
                status: "COMPLETED" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
            {
                id: "20202020-2020-4020-8020-202020202020",
                slug: "closed-term-beta",
                title: "Beta Closed Term Approved",
                status: "APPROVED" as const,
                academicTermId: "t0",
                academicTermCode: "AY25-2",
                academicTermStatus: "CLOSED" as const,
            },
            {
                id: "30303030-3030-4030-8030-303030303030",
                slug: "active-no-head",
                title: "Gamma Active Other Head",
                status: "PUBLISHED" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
            {
                id: "40404040-4040-4040-8040-404040404040",
                slug: "active-eligible-delta",
                title: "Delta Eligible Event",
                status: "APPROVED" as const,
                academicTermId: "t1",
                academicTermCode: "AY26-1",
                academicTermStatus: "ACTIVE" as const,
            },
        ];

        const committees = [
            {
                id: "c-hist-alpha",
                eventId: events[0].id,
                name: "01 Historical Alpha Committee",
                headUserId: "officer-1",
                isActorHead: true,
            },
            {
                id: "c-hist-beta",
                eventId: events[1].id,
                name: "02 Closed Beta Committee",
                headUserId: "officer-1",
                isActorHead: true,
            },
            {
                id: "c-other-gamma",
                eventId: events[2].id,
                name: "03 Gamma Logistics",
                headUserId: "officer-2",
                isActorHead: false,
            },
            {
                id: "c-valid-delta",
                eventId: events[3].id,
                name: "99 Zulu Eligible Committee",
                headUserId: "officer-1",
                isActorHead: true,
            },
        ];

        const documents = [
            {
                id: "doc-valid-delta",
                title: "Delta Runbook",
                eventId: events[3].id,
                eventStatus: "APPROVED" as const,
            },
            {
                id: "doc-missing-parent",
                title: "Orphan Unknown Parent Document",
                eventId: "99999999-9999-4999-8999-999999999999",
            },
        ];

        const officerModalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="OFFICER"
                events={events}
                committees={committees}
                eligibleOfficers={[]}
                documents={documents}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );

        expect(officerModalHtml).toContain("Delta Eligible Event (AY26-1)");
        expect(officerModalHtml).not.toContain("Alpha Completed Event");
        expect(officerModalHtml).not.toContain("Beta Closed Term Approved");
        expect(officerModalHtml).not.toContain("Gamma Active Other Head");
        expect(officerModalHtml).toContain("99 Zulu Eligible Committee");
        expect(officerModalHtml).not.toContain("01 Historical Alpha Committee");
        expect(officerModalHtml).not.toContain("02 Closed Beta Committee");
        expect(officerModalHtml).toContain("Delta Runbook");
        expect(officerModalHtml).not.toContain("Orphan Unknown Parent Document");

        // Executive global view also fails closed on document with unavailable parent event context
        const execModalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="EXECUTIVE"
                events={events}
                committees={committees}
                eligibleOfficers={[]}
                documents={documents}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(execModalHtml).not.toContain("Orphan Unknown Parent Document");
    });

    it("keeps academic-term filters visible and controllable across both 'mine' and 'all' task workspace scopes (R3-F06)", () => {
        const terms = [
            { id: "t1", code: "AY26-1", name: "1st Sem", status: "ACTIVE" as const },
            { id: "t0", code: "AY25-2", name: "2nd Sem", status: "CLOSED" as const },
        ];
        const emptySummary = { openCount: 0, overdueCount: 0, reviewCount: 0, doneCount: 0 };

        const mineHtml = renderToStaticMarkup(
            <TasksWorkspace
                actorId="officer-1"
                userRole="OFFICER"
                defaultScope="mine"
                initialItems={[]}
                initialTotal={0}
                initialSummary={emptySummary}
                terms={terms}
                activeTerm={terms[0]}
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                documents={[]}
            />,
        );
        expect(mineHtml).toContain('aria-label="Filter by academic term"');
        expect(mineHtml).toContain("AY26-1 (ACTIVE)");
        expect(mineHtml).toContain("AY25-2 (CLOSED)");

        const allHtml = renderToStaticMarkup(
            <TasksWorkspace
                actorId="exec-1"
                userRole="EXECUTIVE"
                defaultScope="all"
                initialItems={[]}
                initialTotal={0}
                initialSummary={emptySummary}
                terms={terms}
                activeTerm={terms[0]}
                events={[]}
                committees={[]}
                eligibleOfficers={[
                    {
                        userId: "officer-1",
                        studentIdNumber: "2024-0001",
                        fullName: "Assigned Officer",
                        systemRole: "OFFICER",
                        positionTitle: "Secretary",
                    },
                ]}
                documents={[]}
            />,
        );
        expect(allHtml).toContain('aria-label="Filter by academic term"');
        expect(allHtml).toContain('aria-label="Filter by assignee"');
        expect(allHtml).toContain("AY26-1 (ACTIVE)");
        expect(allHtml).toContain("AY25-2 (CLOSED)");
    });

    it("protects EventsWorkspace list and calendar state against stale responses and drains full Manila months across pages without silent truncation (R3-F07)", async () => {
        expect(getManilaMonthDateBounds(2024, 1)).toEqual({
            from: "2024-02-01",
            to: "2024-02-29",
            daysInMonth: 29,
        });
        expect(getManilaMonthDateBounds(2026, 11)).toEqual({
            from: "2026-12-01",
            to: "2026-12-31",
            daysInMonth: 31,
        });

        function makeEventItem(id: string, title: string, startAt: string): EventListItemDto {
            return {
                id,
                slug: `slug-${id}`,
                title,
                publicSummary: "Summary",
                venue: "HNU Hall",
                targetAudience: null,
                startAt,
                endAt: startAt,
                status: "PUBLISHED",
                revisionCount: 0,
                academicTerm: {
                    id: "t1",
                    code: "AY26-1",
                    name: "1st Sem",
                    status: "ACTIVE",
                },
                createdBy: null,
                committeeCount: 0,
                taskCount: 0,
                openCheckpointCount: 0,
                createdAt: startAt,
                updatedAt: startAt,
            };
        }

        const initialHtml = renderToStaticMarkup(
            <EventsWorkspace
                initialItems={[makeEventItem("ev-1", "Initial Summit", "2026-12-05T01:00:00.000Z")]}
                initialTotal={1}
                terms={[{ id: "t1", code: "AY26-1", name: "1st Sem", status: "ACTIVE" }]}
                activeTerm={{ id: "t1", code: "AY26-1", name: "1st Sem", status: "ACTIVE" }}
            />,
        );
        expect(initialHtml).toContain("Initial Summit");

        // 1. Out-of-order list requests: stale response & stale error never clobber newer list state
        interface Deferred {
            resolve: (res: Response) => void;
            reject: (err: Error) => void;
        }
        const pendingList = new Map<string, Deferred>();
        const fakeListFetch = vi.fn((input: RequestInfo | URL) => {
            return new Promise<Response>((resolve, reject) => {
                pendingList.set(String(input), { resolve, reject });
            });
        }) as unknown as typeof fetch;

        const listSeq = { current: 0 };
        const listState = {
            loading: false,
            errorMsg: null as string | null,
            items: [] as EventListItemDto[],
            total: 0,
            page: 1,
        };
        const listCallbacks = {
            setLoading: (v: boolean) => {
                listState.loading = v;
            },
            setErrorMsg: (v: string | null) => {
                listState.errorMsg = v;
            },
            setItems: (v: EventListItemDto[]) => {
                listState.items = v;
            },
            setTotal: (v: number) => {
                listState.total = v;
            },
            setPage: (v: number) => {
                listState.page = v;
            },
        };

        const staleListReq = executeSequencedEventsListFetch({
            seqRef: listSeq,
            fetchImpl: fakeListFetch,
            urlParams: new URLSearchParams("page=1&limit=25&q=stale"),
            callbacks: listCallbacks,
        });
        const freshListReq = executeSequencedEventsListFetch({
            seqRef: listSeq,
            fetchImpl: fakeListFetch,
            urlParams: new URLSearchParams("page=2&limit=25&q=fresh"),
            callbacks: listCallbacks,
        });

        const freshListEvent = makeEventItem(
            "fresh-ev",
            "Fresh Page 2 Event",
            "2026-12-12T01:00:00.000Z",
        );
        pendingList.get("/api/events?page=2&limit=25&q=fresh")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [freshListEvent],
                        pagination: { page: 2, total: 30 },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await freshListReq;
        expect(listState.page).toBe(2);
        expect(listState.items).toEqual([freshListEvent]);
        expect(listState.loading).toBe(false);

        pendingList.get("/api/events?page=1&limit=25&q=stale")!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [
                            makeEventItem("stale-ev", "Stale Event", "2026-12-01T01:00:00.000Z"),
                        ],
                        pagination: { page: 1, total: 1 },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await staleListReq;
        expect(listState.page).toBe(2);
        expect(listState.items).toEqual([freshListEvent]);

        // 2. Calendar multi-page drainage (> 100 events in December 2026 Manila time) + stale month cancellation
        const decTotal = 135;
        const decAllEvents: EventListItemDto[] = Array.from({ length: decTotal }, (_, idx) => {
            const day = String((idx % 28) + 1).padStart(2, "0");
            return makeEventItem(
                `dec-${idx + 1}`,
                `December Event ${idx + 1}`,
                `2026-12-${day}T09:00:00+08:00`,
            );
        });

        let staleNovPage1Deferred: Deferred | null = null;
        const requestedUrls: string[] = [];
        const fakeCalFetch = vi.fn((input: RequestInfo | URL) => {
            const rawUrl = String(input);
            requestedUrls.push(rawUrl);
            const parsed = new URL(`http://localhost${rawUrl}`);
            const from = parsed.searchParams.get("from");
            const page = Number(parsed.searchParams.get("page") ?? "1");
            const limit = Number(parsed.searchParams.get("limit") ?? "100");

            if (from === "2026-11-01") {
                return new Promise<Response>((resolve, reject) => {
                    staleNovPage1Deferred = { resolve, reject };
                });
            }

            const slice = decAllEvents.slice((page - 1) * limit, page * limit);
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: {
                            items: slice,
                            pagination: { page, limit, total: decTotal },
                        },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                ),
            );
        }) as unknown as typeof fetch;

        const calSeq = { current: 0 };
        const calState = {
            loading: false,
            errorMsg: null as string | null,
            items: [] as EventListItemDto[],
            total: 0,
        };
        const calCallbacks = {
            setLoading: (v: boolean) => {
                calState.loading = v;
            },
            setErrorMsg: (v: string | null) => {
                calState.errorMsg = v;
            },
            setItems: (v: EventListItemDto[]) => {
                calState.items = v;
            },
            setTotal: (v: number) => {
                calState.total = v;
            },
        };

        // Start November 2026 fetch, then immediately navigate to December 2026
        const staleNovPromise = executeSequencedEventsCalendarFetch({
            seqRef: calSeq,
            fetchImpl: fakeCalFetch,
            year: 2026,
            month: 10,
            filters: { view: "active", termId: "t1", status: "", q: "" },
            pageLimit: 50,
            callbacks: calCallbacks,
        });
        const decPromise = executeSequencedEventsCalendarFetch({
            seqRef: calSeq,
            fetchImpl: fakeCalFetch,
            year: 2026,
            month: 11,
            filters: { view: "active", termId: "t1", status: "", q: "" },
            pageLimit: 50,
            callbacks: calCallbacks,
        });

        await decPromise;
        expect(calState.loading).toBe(false);
        expect(calState.errorMsg).toBeNull();
        expect(calState.total).toBe(135);
        expect(calState.items).toHaveLength(135);
        // Preserves list state completely untouched
        expect(listState.page).toBe(2);
        expect(listState.items).toEqual([freshListEvent]);
        // Fetched all 3 pages of 50 for 2026-12-01..2026-12-31
        expect(
            requestedUrls.filter((u) => u.includes("from=2026-12-01&to=2026-12-31")),
        ).toHaveLength(3);

        // Stale November response resolving afterward is ignored and never requests page 2
        staleNovPage1Deferred!.resolve(
            new Response(
                JSON.stringify({
                    data: {
                        items: [makeEventItem("nov-1", "Stale Nov", "2026-11-05T09:00:00+08:00")],
                        pagination: { page: 1, limit: 50, total: 90 },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            ),
        );
        await staleNovPromise;
        expect(calState.total).toBe(135);
        expect(calState.items).toHaveLength(135);
        expect(requestedUrls.filter((u) => u.includes("from=2026-11-01"))).toHaveLength(1);

        // 3. Exceeding maxPages surfaces an explicit error instead of silently truncating
        await executeSequencedEventsCalendarFetch({
            seqRef: calSeq,
            fetchImpl: fakeCalFetch,
            year: 2026,
            month: 11,
            filters: { view: "active", termId: "t1", status: "", q: "" },
            pageLimit: 50,
            maxPages: 2,
            callbacks: calCallbacks,
        });
        expect(calState.loading).toBe(false);
        expect(calState.errorMsg).toContain("exceeds single-month display capacity");

        // Overlapping pages may contain records, but must never commit fewer unique IDs than reported.
        const overlapFetch = vi.fn((input: RequestInfo | URL) => {
            const page = Number(
                new URL(`http://localhost${String(input)}`).searchParams.get("page"),
            );
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        data: {
                            items:
                                page === 1
                                    ? decAllEvents.slice(0, 2)
                                    : [decAllEvents[1], decAllEvents[2]],
                            pagination: { page, limit: 2, total: 4 },
                        },
                    }),
                    { status: 200 },
                ),
            );
        }) as unknown as typeof fetch;
        const incomplete = executeSequencedEventsCalendarFetch({
            seqRef: calSeq,
            fetchImpl: overlapFetch,
            year: 2026,
            month: 11,
            filters: { view: "active", termId: "t1", status: "", q: "" },
            pageLimit: 2,
            callbacks: calCallbacks,
        });
        expect(calState.loading).toBe(true);
        expect(calState.items).toEqual([]);
        expect(calState.total).toBe(0);
        await incomplete;
        expect(calState.errorMsg).toContain("changed while loading");
        expect(calState.items).toEqual([]);
        expect(calState.total).toBe(0);
        expect(overlapFetch).toHaveBeenCalledTimes(2);
    });

    it("enforces role, committee-head, assignee, and historical/pre-approval locks in shared TaskWorkflowControls", () => {
        const makeTask = (overrides: Partial<TaskDto> = {}): TaskDto =>
            ({
                id: "task-1",
                title: "Prepare slide deck",
                description: null,
                status: "TO_DO",
                priority: "MEDIUM",
                dueAt: "2026-09-01T16:30:00.000Z",
                isOverdue: false,
                academicTerm: {
                    id: "term-1",
                    code: "AY2026-S1",
                    name: "1st Sem AY 2026-2027",
                    status: "ACTIVE",
                },
                event: {
                    id: "event-1",
                    slug: "tech-summit",
                    title: "Tech Summit",
                    status: "PUBLISHED",
                },
                committee: {
                    id: "comm-1",
                    name: "Program",
                    headUserId: "head-1",
                },
                linkedDocument: null,
                assignees: [
                    {
                        userId: "officer-1",
                        studentIdNumber: "2026-1001",
                        fullName: "Assigned Officer",
                        systemRole: "OFFICER",
                        assignedAt: "2026-09-01T00:00:00.000Z",
                    },
                ],
                createdBy: null,
                completedBy: null,
                completedAt: null,
                createdAt: "2026-09-01T00:00:00.000Z",
                updatedAt: "2026-09-01T00:00:00.000Z",
                ...overrides,
            }) as TaskDto;

        const noop = () => undefined;

        // 1. Assigned non-manager Officer: can progress TO_DO -> IN_PROGRESS and IN_PROGRESS -> FOR_REVIEW, never manage
        const todoTask = makeTask({ status: "TO_DO" });
        const officerPerms = getTaskWorkflowPermissions({
            task: todoTask,
            actorId: "officer-1",
            userRole: "OFFICER",
            headedCommitteeIds: new Set(),
            isLocked: isTaskWorkflowLocked(todoTask),
        });
        expect(officerPerms).toEqual({ canManage: false, canProgress: true });
        const officerTodoHtml = renderToStaticMarkup(
            <TaskWorkflowControls
                task={todoTask}
                canManage={officerPerms.canManage}
                canProgress={officerPerms.canProgress}
                busy={false}
                onStatusChange={noop}
                onEdit={noop}
                onDelete={noop}
            />,
        );
        expect(officerTodoHtml).toContain("Start");
        expect(officerTodoHtml).not.toContain(">Done<");
        expect(officerTodoHtml).not.toContain('aria-label="Edit Prepare slide deck"');
        expect(officerTodoHtml).not.toContain('aria-label="Delete Prepare slide deck"');

        const reviewTask = makeTask({ status: "FOR_REVIEW" });
        const officerReviewHtml = renderToStaticMarkup(
            <TaskWorkflowControls
                task={reviewTask}
                canManage={false}
                canProgress={true}
                busy={false}
                onStatusChange={noop}
                onEdit={noop}
                onDelete={noop}
            />,
        );
        expect(officerReviewHtml).not.toContain("Mark Done");
        expect(officerReviewHtml).not.toContain("Return");

        // 2. Committee Head for own committee: full management controls across statuses
        const headPerms = getTaskWorkflowPermissions({
            task: reviewTask,
            actorId: "head-1",
            userRole: "OFFICER",
            headedCommitteeIds: new Set(["comm-1"]),
            isLocked: isTaskWorkflowLocked(reviewTask),
        });
        expect(headPerms).toEqual({ canManage: true, canProgress: true });
        const headReviewHtml = renderToStaticMarkup(
            <TaskWorkflowControls
                task={reviewTask}
                canManage={headPerms.canManage}
                canProgress={headPerms.canProgress}
                busy={false}
                onStatusChange={noop}
                onEdit={noop}
                onDelete={noop}
            />,
        );
        expect(headReviewHtml).toContain("Mark Done");
        expect(headReviewHtml).toContain("Return");
        expect(headReviewHtml).toContain('aria-label="Edit Prepare slide deck"');
        expect(headReviewHtml).toContain('aria-label="Delete Prepare slide deck"');

        const doneTask = makeTask({ status: "DONE" });
        const headDoneHtml = renderToStaticMarkup(
            <TaskWorkflowControls
                task={doneTask}
                canManage={true}
                canProgress={true}
                busy={false}
                onStatusChange={noop}
                onEdit={noop}
                onDelete={noop}
            />,
        );
        expect(headDoneHtml).toContain("Reopen");

        // 3. Committee Head of another committee (not assigned): zero actions
        expect(
            getTaskWorkflowPermissions({
                task: todoTask,
                actorId: "other-head",
                userRole: "OFFICER",
                headedCommitteeIds: new Set(["comm-other"]),
                isLocked: isTaskWorkflowLocked(todoTask),
            }),
        ).toEqual({ canManage: false, canProgress: false });

        // 4. Historical and pre-approval locks suppress all actions even for EXECUTIVE and SUPER_ADMIN
        for (const lockedTask of [
            makeTask({
                academicTerm: {
                    id: "term-closed",
                    code: "AY2025-S2",
                    name: "Closed Term",
                    status: "CLOSED",
                },
            }),
            makeTask({
                event: {
                    id: "event-done",
                    slug: "completed-event",
                    title: "Completed Event",
                    status: "COMPLETED",
                },
            }),
            makeTask({
                event: {
                    id: "event-draft",
                    slug: "draft-event",
                    title: "Draft Event",
                    status: "DRAFT",
                },
            }),
        ]) {
            expect(isTaskWorkflowLocked(lockedTask)).toBe(true);
            for (const role of ["EXECUTIVE", "SUPER_ADMIN"] as const) {
                expect(
                    getTaskWorkflowPermissions({
                        task: lockedTask,
                        actorId: "exec-1",
                        userRole: role,
                        headedCommitteeIds: new Set(["comm-1"]),
                        isLocked: isTaskWorkflowLocked(lockedTask),
                    }),
                ).toEqual({ canManage: false, canProgress: false });
            }
        }

        // 5. Both consumers (TasksWorkspace and EventTasksTab) render with shared workflow controls & labels
        expect(TASK_STATUS_LABELS).toEqual({
            TO_DO: "To Do",
            IN_PROGRESS: "In Progress",
            FOR_REVIEW: "For Review",
            DONE: "Done",
        });

        const workspaceHtml = renderToStaticMarkup(
            <TasksWorkspace
                actorId="officer-1"
                userRole="OFFICER"
                defaultScope="mine"
                initialItems={[todoTask]}
                initialTotal={1}
                initialSummary={{ openCount: 1, overdueCount: 0, reviewCount: 0, doneCount: 0 }}
                terms={[
                    {
                        id: "term-1",
                        code: "AY2026-S1",
                        name: "1st Sem AY 2026-2027",
                        status: "ACTIVE",
                    },
                ]}
                activeTerm={{
                    id: "term-1",
                    code: "AY2026-S1",
                    name: "1st Sem AY 2026-2027",
                    status: "ACTIVE",
                }}
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                documents={[]}
            />,
        );
        expect(workspaceHtml).toContain("Prepare slide deck");
        expect(workspaceHtml).toContain("Start");
        expect(workspaceHtml).not.toContain('aria-label="Edit Prepare slide deck"');

        const preApprovalTabHtml = renderToStaticMarkup(
            <EventTasksTab
                eventId="event-1"
                academicTermId="term-1"
                eventStatus="DRAFT"
                termStatus="ACTIVE"
                committees={[]}
                eligibleOfficers={[]}
                actorId="exec-1"
                userRole="EXECUTIVE"
            />,
        );
        expect(preApprovalTabHtml).toContain("Event tasks unlock once this proposal is APPROVED.");
    });

    it("hydrates Manila datetime-local inputs and PortalCalendarView via shared manila-date helpers", () => {
        const modalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="EXECUTIVE"
                initialTask={
                    {
                        id: "task-due-1",
                        title: "Midnight PHT deliverable",
                        description: null,
                        status: "TO_DO",
                        priority: "HIGH",
                        dueAt: "2026-09-01T16:30:00.000Z",
                        isOverdue: false,
                        event: null,
                        committee: null,
                        linkedDocument: null,
                        assignees: [],
                    } as unknown as TaskDto
                }
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(modalHtml).toContain('value="2026-09-02T00:30"');

        const portalEvents: PublicPortalEventDto[] = [
            {
                id: "ev-portal-1",
                slug: "general-assembly",
                title: "SYComP General Assembly",
                publicSummary: "Opening assembly for all BSIT/BSCS members.",
                venue: "HNU Barder Hall",
                targetAudience: "All Computing Students",
                startAt: "2026-09-01T16:30:00.000Z",
                endAt: "2026-09-01T18:30:00.000Z",
                status: "PUBLISHED",
                academicTerm: {
                    code: "AY2026-S1",
                    name: "1st Sem AY 2026-2027",
                },
            },
        ];
        const portalHtml = renderToStaticMarkup(<PortalCalendarView events={portalEvents} />);
        expect(portalHtml).toContain("SYComP General Assembly");
        expect(portalHtml).toContain("Event Calendar");
    });

    it("unifies Break-Glass UX across Events, Event Hub, New Proposal, and Task Form Modal", () => {
        const activeTerm = {
            id: "t-active",
            code: "AY2026-2027-S1",
            name: "1st Sem AY 2026-2027",
            status: "ACTIVE" as const,
        };

        const eventsBgHtml = renderToStaticMarkup(
            <EventsWorkspace
                initialItems={[]}
                initialTotal={0}
                terms={[activeTerm]}
                activeTerm={activeTerm}
                requiresBreakGlass={true}
            />,
        );
        expect(eventsBgHtml).toContain("New Proposal (Break-Glass)");
        expect(eventsBgHtml).toContain("Draft First Proposal (Break-Glass)");

        const eventsNormalHtml = renderToStaticMarkup(
            <EventsWorkspace
                initialItems={[]}
                initialTotal={0}
                terms={[activeTerm]}
                activeTerm={activeTerm}
                requiresBreakGlass={false}
            />,
        );
        expect(eventsNormalHtml).toContain("New Proposal");
        expect(eventsNormalHtml).toContain("Draft First Proposal");
        expect(eventsNormalHtml).not.toContain("(Break-Glass)");

        const proposalHtml = renderToStaticMarkup(
            <NewProposalForm
                activeTerm={activeTerm}
                documentTypes={[]}
                maxUploadSizeBytes={15_728_640}
                requiresBreakGlass={true}
            />,
        );
        expect(proposalHtml).not.toContain('id="proposal-bg-reason"');

        const taskModalHtml = renderToStaticMarkup(
            <TaskFormModal
                open={true}
                userRole="SUPER_ADMIN"
                events={[]}
                committees={[]}
                eligibleOfficers={[]}
                onClose={() => undefined}
                onSaved={() => undefined}
            />,
        );
        expect(taskModalHtml).not.toContain('id="task-modal-bg-reason"');

        const draftEvent = {
            id: "66666666-6666-4666-8666-666666666666",
            slug: "draft-summit",
            title: "Draft Summit",
            descriptionHtml: "<p>Draft description</p>",
            publicSummary: "Summary",
            venue: "HNU Hall",
            targetAudience: null,
            startAt: "2026-10-10T01:00:00.000Z",
            endAt: "2026-10-10T05:00:00.000Z",
            status: "DRAFT" as const,
            revisionCount: 0,
            academicTerm: activeTerm,
            createdBy: {
                id: "u1",
                studentIdNumber: "2024-0001",
                fullName: "Author Officer",
                systemRole: "OFFICER" as const,
            },
            approvedBy: null,
            approvedAt: null,
            publishedBy: null,
            publishedAt: null,
            completedBy: null,
            completedAt: null,
            committeeCount: 0,
            taskCount: 0,
            completedTaskCount: 0,
            documentCount: 0,
            checkpointCount: 0,
            openCheckpointCount: 0,
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
        };
        const hubHtml = renderToStaticMarkup(
            <EventHubWorkspace
                actorId="admin-1"
                userRole="SUPER_ADMIN"
                initialEvent={draftEvent}
                initialReviews={[]}
                initialCommittees={[]}
                eligibleOfficers={[]}
            />,
        );
        expect(hubHtml).not.toContain('id="edit-event-bg"');
        expect(hubHtml).not.toContain('id="transition-bg-reason"');
        expect(hubHtml).not.toContain("Super Admin break-glass audit reason");
    });
});
