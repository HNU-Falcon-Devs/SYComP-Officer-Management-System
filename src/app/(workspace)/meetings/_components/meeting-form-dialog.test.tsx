import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeetingDetailDto } from "@/app/api/meetings/_lib/validation";
import { MeetingFormDialog } from "./meeting-form-dialog";

const TERM_WINDOW = {
    code: "AY2026-2027-S1",
    startDate: "2026-08-01",
    endDate: "2026-12-31",
};

function makeMeeting(startIso: string, endIso: string): MeetingDetailDto {
    return {
        id: "meeting-1",
        title: "Rollover Planning Assembly",
        status: "SCHEDULED",
        scheduledStartAt: startIso,
        scheduledEndAt: endIso,
        locationOrLink: "CCS Conference Room",
        completedAt: null,
        academicTerm: {
            id: "term-1",
            code: TERM_WINDOW.code,
            name: "AY 2026-2027 - 1st Sem",
            startDate: TERM_WINDOW.startDate,
            endDate: TERM_WINDOW.endDate,
            status: "ACTIVE",
        },
        createdBy: null,
        checkpointCount: 0,
        openCheckpointCount: 0,
        documentCount: 0,
        hasMinutes: false,
        agendaHtml: null,
        minutesHtml: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
    };
}

describe("MeetingFormDialog term-window warning", () => {
    it("renders a non-blocking amber warning when scheduled dates fall outside the active term window", () => {
        const html = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                initialMeeting={makeMeeting(
                    "2027-01-05T01:00:00.000Z", // 2027-01-05 09:00 PHT
                    "2027-01-05T03:00:00.000Z", // 2027-01-05 11:00 PHT
                )}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(html).toContain('role="status"');
        expect(html).toContain("Outside active term window:");
        expect(html).toContain("Scheduled start and end dates fall outside");
        expect(html).toContain("You can still save this meeting during rollover grace periods.");
        const submitTag = html.match(/<button\b[^>]*type="submit"[^>]*>Save Changes<\/button>/)?.[0];
        expect(submitTag).toBeDefined();
        expect(submitTag).not.toMatch(/\sdisabled(?:=|[\s>])/);
    });

    it("omits the warning banner when scheduled dates stay inside the term window", () => {
        const html = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                initialMeeting={makeMeeting(
                    "2026-10-18T01:00:00.000Z", // 2026-10-18 09:00 PHT
                    "2026-10-18T03:00:00.000Z", // 2026-10-18 11:00 PHT
                )}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(html).toContain("2026-08-01");
        expect(html).toContain("2026-12-31");
        expect(html).not.toContain("Outside active term window:");
    });
});
