import { describe, expect, it } from "vitest";
import { formatAnnouncementDate } from "./presentation";

describe("announcement Manila dates", () => {
    it("uses the Philippine calendar date on both sides of midnight", () => {
        expect(formatAnnouncementDate("2026-12-12T15:59:00.000Z")).toBe("2026-12-12");
        expect(formatAnnouncementDate("2026-12-12T16:30:00.000Z")).toBe("2026-12-13");
        expect(formatAnnouncementDate("2026-12-12T16:30:00.000Z", true)).toBe(
            "2026-12-13 00:30 PHT",
        );
    });
});
