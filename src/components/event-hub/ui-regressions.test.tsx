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

import {
    executeSequencedTasksFetch,
    TasksWorkspace,
} from "@/app/(workspace)/tasks/_components/tasks-workspace";
import type { TaskDto, TasksListSummary } from "@/app/api/tasks/_lib/validation";
import { CommitteesTab } from "@/components/event-hub/committees-tab";
import { EventHubWorkspace } from "@/components/event-hub/event-hub-workspace";
import { TaskFormModal } from "@/components/event-hub/task-form-modal";
import { BreakGlassModal } from "@/components/ui/break-glass-modal";

describe("Stage 2 R2 UI regressions (locks, dialogs, selectors, KPIs)", () => {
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
});
