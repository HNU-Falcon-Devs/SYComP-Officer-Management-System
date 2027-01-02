import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeetingDetailDto } from "@/app/api/meetings/_lib/validation";
import { MeetingFormDialog, shouldCloseMeetingFormOnEscape } from "./meeting-form-dialog";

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

describe("MeetingFormDialog rich-text editor integration", () => {
    it("renders the shared RichTextEditor with accessible label binding, disabled SSR toolbar, and zero emojis", () => {
        const html = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                initialMeeting={makeMeeting(
                    "2026-10-18T01:00:00.000Z",
                    "2026-10-18T03:00:00.000Z",
                )}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(html).toContain('for="meeting-agenda-editor"');
        expect(html).toContain('id="meeting-agenda-editor"');
        expect(html).toContain('aria-labelledby="meeting-agenda-editor-label"');
        expect(html).toContain('role="toolbar"');
        expect(html).toContain('aria-label="Meeting Agenda (Optional) formatting"');
        expect(html).toContain(
            "Rich-text content is sanitized server-side against the SYComP allowlist before storage.",
        );
        expect(html).not.toContain("<textarea");
        expect(html).not.toContain(">Write</span>");
        expect(html).not.toContain(">Preview</span>");
        expect(html).not.toMatch(/\p{Extended_Pictographic}/u);

        for (const label of ["Underline text", "Undo edit", "Redo edit"]) {
            const match = html.match(new RegExp(`<button\\b[^>]*aria-label="${label}"[^>]*>`));
            expect(match?.[0]).toBeDefined();
            expect(match?.[0]).toMatch(/\sdisabled(?:=|[\s>])/);
        }
    });

    it("uses a plain-text placeholder when empty and omits it when agendaHtml is populated", () => {
        const emptyHtml = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                initialMeeting={makeMeeting(
                    "2026-10-18T01:00:00.000Z",
                    "2026-10-18T03:00:00.000Z",
                )}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(emptyHtml).toMatch(
            /<div\b[^>]*id="meeting-agenda-editor"[^>]*>Outline meeting agenda items and discussion topics\.\.\.<\/div>/,
        );
        expect(emptyHtml).not.toContain("&lt;p&gt;");

        const populatedHtml = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                initialMeeting={{
                    ...makeMeeting("2026-10-18T01:00:00.000Z", "2026-10-18T03:00:00.000Z"),
                    agendaHtml: "<p>1. Call to Order</p>",
                }}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(populatedHtml).not.toContain("Outline meeting agenda items and discussion topics...");
    });

    it("returns empty markup when closed and uses BreakGlassModal flow for SUPER_ADMIN", () => {
        const closedHtml = renderToStaticMarkup(
            <MeetingFormDialog
                open={false}
                userRole="EXECUTIVE"
                termWindow={TERM_WINDOW}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );
        expect(closedHtml).toBe("");

        const editHtml = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="SUPER_ADMIN"
                termWindow={TERM_WINDOW}
                initialMeeting={makeMeeting(
                    "2026-10-18T01:00:00.000Z",
                    "2026-10-18T03:00:00.000Z",
                )}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );
        expect(editHtml).not.toContain('id="meeting-bg-reason"');
        const saveTag = editHtml.match(
            /<button\b[^>]*type="submit"[^>]*>Save Changes<\/button>/,
        )?.[0];
        expect(saveTag).toBeDefined();
        expect(saveTag).not.toMatch(/\sdisabled(?:=|[\s>])/);
        expect(editHtml).not.toMatch(/\p{Extended_Pictographic}/u);

        const emptyCreateHtml = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="SUPER_ADMIN"
                termWindow={TERM_WINDOW}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );
        const scheduleTag = emptyCreateHtml.match(
            /<button\b[^>]*type="submit"[^>]*>Schedule Meeting<\/button>/,
        )?.[0];
        expect(scheduleTag).toBeDefined();
        expect(scheduleTag).toMatch(/\sdisabled(?:=|[\s>])/);
    });

    it("guards Escape closing against defaultPrevented, BreakGlassModal, and saving states", () => {
        expect(
            shouldCloseMeetingFormOnEscape({
                key: "Escape",
                defaultPrevented: true,
                saving: false,
                hasPendingBreakGlass: false,
            }),
        ).toBe(false);
        expect(
            shouldCloseMeetingFormOnEscape({
                key: "Escape",
                defaultPrevented: false,
                saving: false,
                hasPendingBreakGlass: true,
            }),
        ).toBe(false);
        expect(
            shouldCloseMeetingFormOnEscape({
                key: "Escape",
                defaultPrevented: false,
                saving: true,
                hasPendingBreakGlass: false,
            }),
        ).toBe(false);
        expect(
            shouldCloseMeetingFormOnEscape({
                key: "Enter",
                defaultPrevented: false,
                saving: false,
                hasPendingBreakGlass: false,
            }),
        ).toBe(false);
        expect(
            shouldCloseMeetingFormOnEscape({
                key: "Escape",
                defaultPrevented: false,
                saving: false,
                hasPendingBreakGlass: false,
            }),
        ).toBe(true);
    });
});
