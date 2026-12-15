import { describe, expect, it } from "vitest";
import { parseTasksPageFilters } from "./search-params";

describe("parseTasksPageFilters", () => {
    const termA = "11111111-1111-4111-8111-111111111111";
    const termB = "22222222-2222-4222-8222-222222222222";
    const eventA = "33333333-3333-4333-8333-333333333333";
    const eventB = "44444444-4444-4444-8444-444444444444";
    const meta = {
        terms: [{ id: termA }, { id: termB }],
        events: [
            { id: eventA, academicTermId: termA },
            { id: eventB, academicTermId: termB },
        ],
    };

    it("preserves valid scalar filters and enforces term-event consistency", () => {
        expect(
            parseTasksPageFilters(
                {
                    scope: "all",
                    termId: termA,
                    status: "IN_PROGRESS",
                    overdueOnly: "true",
                    actionableOnly: "true",
                    eventId: eventA,
                },
                { ...meta, defaultScope: "mine" },
            ),
        ).toEqual({
            scope: "all",
            termId: termA,
            status: "IN_PROGRESS",
            overdueOnly: true,
            actionableOnly: true,
            eventId: eventA,
        });

        // Event from termB is cleared when filtered to termA
        expect(
            parseTasksPageFilters(
                { termId: termA, eventId: eventB, actionableOnly: "false" },
                { ...meta, defaultScope: "all" },
            ),
        ).toEqual({
            scope: "all",
            termId: termA,
            status: undefined,
            overdueOnly: false,
            actionableOnly: false,
            eventId: undefined,
        });
    });

    it("preserves authorized role defaultScope on empty or repeated array params without throwing", () => {
        expect(parseTasksPageFilters(undefined, { ...meta, defaultScope: "mine" })).toEqual({
            scope: "mine",
            termId: undefined,
            status: undefined,
            overdueOnly: false,
            actionableOnly: false,
            eventId: undefined,
        });

        expect(
            parseTasksPageFilters(
                {
                    scope: ["all", "mine"],
                    termId: [termA, termB],
                    status: ["TO_DO", "DONE"],
                    overdueOnly: ["true", "false"],
                    actionableOnly: ["true", "false"],
                    eventId: [eventA, eventB],
                },
                { ...meta, defaultScope: "mine" },
            ),
        ).toEqual({
            scope: "mine",
            termId: undefined,
            status: undefined,
            overdueOnly: false,
            actionableOnly: false,
            eventId: undefined,
        });
    });
});
