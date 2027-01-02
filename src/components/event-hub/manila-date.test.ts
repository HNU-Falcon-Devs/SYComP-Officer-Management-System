import { describe, expect, it } from "vitest";
import {
    buildManilaMonthGrid,
    evaluateEventTermWindow,
    formatCalendarMonthLabel,
    getManilaDayKey,
    getManilaMonthDateBounds,
    getManilaYearMonth,
    toManilaDateTimeLocal,
} from "./manila-date";

describe("Manila date and calendar helpers", () => {
    it("resolves Asia/Manila year and 0-indexed month across UTC month and year boundaries", () => {
        expect(getManilaYearMonth(new Date("2026-08-31T15:59:59.000Z"))).toEqual({
            year: 2026,
            month: 7,
        });
        expect(getManilaYearMonth(new Date("2026-08-31T16:00:00.000Z"))).toEqual({
            year: 2026,
            month: 8,
        });
        expect(getManilaYearMonth(new Date("2026-12-31T16:00:00.000Z"))).toEqual({
            year: 2027,
            month: 0,
        });
    });

    it("derives Asia/Manila YYYY-MM-DD day keys across UTC midnight", () => {
        expect(getManilaDayKey("2026-09-01T15:59:59.000Z")).toBe("2026-09-01");
        expect(getManilaDayKey("2026-09-01T16:00:00.000Z")).toBe("2026-09-02");
    });

    it("computes inclusive Manila month date bounds including leap years", () => {
        expect(getManilaMonthDateBounds(2026, 1)).toEqual({
            from: "2026-02-01",
            to: "2026-02-28",
            daysInMonth: 28,
        });
        expect(getManilaMonthDateBounds(2028, 1)).toEqual({
            from: "2028-02-01",
            to: "2028-02-29",
            daysInMonth: 29,
        });
        expect(getManilaMonthDateBounds(2026, 11)).toEqual({
            from: "2026-12-01",
            to: "2026-12-31",
            daysInMonth: 31,
        });
    });

    it("builds a Sunday-aligned Manila month grid and groups items by Manila day", () => {
        // September 1, 2026 is a Tuesday (UTC day 2 -> 2 leading empty cells)
        const events = [
            { id: "e1", startAt: "2026-09-01T15:30:00.000Z" }, // 2026-09-01 23:30 PHT
            { id: "e2", startAt: "2026-09-01T16:30:00.000Z" }, // 2026-09-02 00:30 PHT
            { id: "e3", startAt: "2026-10-01T01:00:00.000Z" }, // outside September
        ];

        const grid = buildManilaMonthGrid(2026, 8, events);
        expect(grid).toHaveLength(32); // 2 empty + 30 days
        expect(grid[0]).toEqual({ day: null, key: "empty-0", items: [] });
        expect(grid[1]).toEqual({ day: null, key: "empty-1", items: [] });
        expect(grid[2]).toEqual({ day: 1, key: "2026-09-01", items: [events[0]] });
        expect(grid[3]).toEqual({ day: 2, key: "2026-09-02", items: [events[1]] });
        expect(grid.flatMap((cell) => cell.items).map((e) => e.id)).toEqual(["e1", "e2"]);
    });

    it("formats calendar month labels deterministically in UTC", () => {
        expect(formatCalendarMonthLabel(2026, 8)).toBe("September 2026");
        expect(formatCalendarMonthLabel(2027, 0)).toBe("January 2027");
    });

    it("converts ISO timestamps to Manila datetime-local strings and normalizes midnight", () => {
        expect(toManilaDateTimeLocal("2026-09-01T16:00:00.000Z")).toBe("2026-09-02T00:00");
        expect(toManilaDateTimeLocal("2026-09-01T16:30:00.000Z")).toBe("2026-09-02T00:30");
        expect(toManilaDateTimeLocal("2026-09-01T01:05:00.000Z")).toBe("2026-09-01T09:05");
        expect(toManilaDateTimeLocal(null)).toBe("");
        expect(toManilaDateTimeLocal(undefined)).toBe("");
        expect(toManilaDateTimeLocal("")).toBe("");
        expect(toManilaDateTimeLocal("not-a-date")).toBe("");
    });

    it("evaluates proposed event dates against inclusive active term windows", () => {
        const window = {
            code: "AY2026-2027-S1",
            startDate: "2026-08-01",
            endDate: "2026-12-31",
        };

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-08-01T00:00",
                endAt: "2026-12-31T23:59",
            }),
        ).toEqual({ outside: false, startOutside: false, endOutside: false });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-07-31T23:59",
                endAt: "2026-08-02T17:00",
            }),
        ).toEqual({ outside: true, startOutside: true, endOutside: false });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-12-31T08:00",
                endAt: "2027-01-01T12:00",
            }),
        ).toEqual({ outside: true, startOutside: false, endOutside: true });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2027-01-10T08:00",
                endAt: "2027-01-10T17:00",
            }),
        ).toEqual({ outside: true, startOutside: true, endOutside: true });

        expect(evaluateEventTermWindow(window, { startAt: "2026-10-15T08:00", endAt: "" })).toEqual(
            { outside: false, startOutside: false, endOutside: false },
        );
        expect(
            evaluateEventTermWindow(window, { startAt: "2026-02-31T08:00", endAt: "invalid" }),
        ).toEqual({ outside: false, startOutside: false, endOutside: false });
        expect(
            evaluateEventTermWindow(null, {
                startAt: "2027-01-10T08:00",
                endAt: "2027-01-10T17:00",
            }),
        ).toEqual({ outside: false, startOutside: false, endOutside: false });
    });

    it("resolves UTC and offset ISO timestamps in Asia/Manila for term window checks", () => {
        const window = {
            code: "AY2026-2027-S1",
            startDate: "2026-08-01",
            endDate: "2026-12-31",
        };

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-07-31T16:00:00.000Z", // 2026-08-01 00:00 PHT
                endAt: "2026-12-31T15:59:59.999Z", // 2026-12-31 23:59:59.999 PHT
            }),
        ).toEqual({ outside: false, startOutside: false, endOutside: false });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-07-31T15:59:59.999Z", // 2026-07-31 23:59:59.999 PHT
                endAt: "2026-12-31T16:00:00.000Z", // 2027-01-01 00:00 PHT
            }),
        ).toEqual({ outside: true, startOutside: true, endOutside: true });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-08-01T00:00:00+09:00", // 2026-07-31 23:00 PHT
                endAt: "2026-08-01T00:00:00+08:00", // 2026-08-01 00:00 PHT
            }),
        ).toEqual({ outside: true, startOutside: true, endOutside: false });

        expect(
            evaluateEventTermWindow(window, {
                startAt: "2026-02-31T16:00:00.000Z",
                endAt: "2026-08-01T99:99:99Z",
            }),
        ).toEqual({ outside: false, startOutside: false, endOutside: false });
    });
});
