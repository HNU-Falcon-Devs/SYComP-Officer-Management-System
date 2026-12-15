import { describe, expect, it } from "vitest";
import { parseEventsPageFilters } from "./search-params";

describe("parseEventsPageFilters", () => {
    const termA = "11111111-1111-4111-8111-111111111111";
    const terms = [{ id: termA }];

    it("preserves valid scalar filters and trims search query", () => {
        expect(
            parseEventsPageFilters(
                {
                    view: "proposals",
                    status: "PENDING_REVIEW",
                    termId: termA,
                    q: "  Summit  ",
                },
                terms,
            ),
        ).toEqual({
            view: "proposals",
            status: "PENDING_REVIEW",
            termId: termA,
            q: "Summit",
        });
    });

    it("returns clean defaults when searchParams are empty or undefined", () => {
        expect(parseEventsPageFilters(undefined, terms)).toEqual({
            view: "all",
            status: undefined,
            termId: undefined,
            q: undefined,
        });
        expect(parseEventsPageFilters({}, terms)).toEqual({
            view: "all",
            status: undefined,
            termId: undefined,
            q: undefined,
        });
    });

    it("defensively normalizes repeated array params and invalid values without throwing", () => {
        expect(
            parseEventsPageFilters(
                {
                    view: ["proposals", "active"],
                    status: ["PENDING_REVIEW", "APPROVED"],
                    termId: [termA, termA],
                    q: ["first", "second"],
                },
                terms,
            ),
        ).toEqual({
            view: "all",
            status: undefined,
            termId: undefined,
            q: undefined,
        });

        expect(
            parseEventsPageFilters(
                {
                    view: "unknown",
                    status: "NOT_A_STATUS",
                    termId: "not-a-uuid",
                    q: "   ",
                },
                terms,
            ),
        ).toEqual({
            view: "all",
            status: undefined,
            termId: undefined,
            q: undefined,
        });
    });
});
