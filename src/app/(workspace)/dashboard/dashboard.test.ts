import { describe, expect, it } from "vitest";
import {
    formatCommitteeCompletion,
    groupOfficerTasks,
    isDashboardTaskOverdue,
    type OfficerTaskLike,
} from "./_lib/helpers";

describe("dashboard helpers", () => {
    const now = new Date("2026-10-15T04:00:00.000Z"); // 2026-10-15 12:00:00 PHT

    it("never marks null deadlines as overdue and respects exact cutoff", () => {
        expect(isDashboardTaskOverdue({ status: "TO_DO", dueAt: null }, now.getTime())).toBe(false);
        expect(
            isDashboardTaskOverdue(
                { status: "TO_DO", dueAt: "2026-10-15T03:59:59.000Z" },
                now.getTime(),
            ),
        ).toBe(true);
        expect(
            isDashboardTaskOverdue(
                { status: "IN_PROGRESS", dueAt: "2026-10-15T04:00:00.000Z" },
                now.getTime(),
            ),
        ).toBe(false);
    });

    it("groups officer tasks accurately by status and 7-day due-soon window without duplication", () => {
        const items: OfficerTaskLike[] = [
            { id: "overdue-todo", status: "TO_DO", dueAt: "2026-10-14T00:00:00.000Z" },
            { id: "due-in-6d-inprog", status: "IN_PROGRESS", dueAt: "2026-10-21T04:00:00.000Z" },
            { id: "due-in-7d-exact", status: "TO_DO", dueAt: "2026-10-22T04:00:00.000Z" },
            { id: "due-in-8d-inprog", status: "IN_PROGRESS", dueAt: "2026-10-23T04:00:00.000Z" },
            { id: "null-deadline-inprog", status: "IN_PROGRESS", dueAt: null },
            { id: "null-deadline-todo", status: "TO_DO", dueAt: null },
            { id: "for-review-overdue", status: "FOR_REVIEW", dueAt: "2026-10-10T00:00:00.000Z" },
        ];

        const grouped = groupOfficerTasks(items, now);

        expect(grouped.dueSoonOrOverdue.map((t) => t.id)).toEqual([
            "overdue-todo",
            "due-in-6d-inprog",
            "due-in-7d-exact",
        ]);
        expect(grouped.inProgress.map((t) => t.id)).toEqual([
            "due-in-8d-inprog",
            "null-deadline-inprog",
        ]);
        expect(grouped.forReview.map((t) => t.id)).toEqual(["for-review-overdue"]);
        expect(grouped.upcomingToDo.map((t) => t.id)).toEqual(["null-deadline-todo"]);

        const totalGrouped =
            grouped.dueSoonOrOverdue.length +
            grouped.inProgress.length +
            grouped.forReview.length +
            grouped.upcomingToDo.length;
        expect(totalGrouped).toBe(items.length);
    });

    it("represents zero committee tasks explicitly and computes exact ratios otherwise", () => {
        expect(formatCommitteeCompletion(0, 0)).toEqual({
            percent: null,
            label: "No tasks yet (0/0)",
        });
        expect(formatCommitteeCompletion(1, 3)).toEqual({
            percent: 33,
            label: "1/3 done (33%)",
        });
        expect(formatCommitteeCompletion(4, 4)).toEqual({
            percent: 100,
            label: "4/4 done (100%)",
        });
    });
});
