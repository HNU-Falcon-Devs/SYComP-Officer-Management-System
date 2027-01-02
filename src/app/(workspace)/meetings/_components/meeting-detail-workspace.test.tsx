import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeetingDetailDto } from "@/app/api/meetings/_lib/validation";
import type { SystemRole } from "@/config/permissions";
import { MeetingDetailWorkspace } from "./meeting-detail-workspace";

const ACTIVE_TERM = {
    id: "term-1",
    code: "AY2026-2027-S1",
    name: "AY 2026-2027 - 1st Sem",
    startDate: "2026-08-01",
    endDate: "2026-12-31",
    status: "ACTIVE" as const,
};

function makeMeeting(overrides: Partial<MeetingDetailDto> = {}): MeetingDetailDto {
    const minutesHtml = overrides.minutesHtml ?? null;
    return {
        id: "meeting-1",
        title: "General Officers Assembly",
        status: "SCHEDULED",
        scheduledStartAt: "2026-10-18T01:00:00.000Z",
        scheduledEndAt: "2026-10-18T03:00:00.000Z",
        locationOrLink: "CCS Conference Room",
        completedAt: null,
        academicTerm: ACTIVE_TERM,
        createdBy: null,
        checkpointCount: 0,
        openCheckpointCount: 0,
        documentCount: 0,
        hasMinutes: Boolean(minutesHtml && minutesHtml.trim()),
        agendaHtml: null,
        minutesHtml,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
        ...overrides,
    };
}

function renderWorkspace({
    userRole = "EXECUTIVE",
    hasActiveAppointment = true,
    meeting = makeMeeting(),
    initialEditingMinutes = false,
}: {
    userRole?: SystemRole;
    hasActiveAppointment?: boolean;
    meeting?: MeetingDetailDto;
    initialEditingMinutes?: boolean;
} = {}) {
    return renderToStaticMarkup(
        <MeetingDetailWorkspace
            userRole={userRole}
            hasActiveAppointment={hasActiveAppointment}
            initialMeeting={meeting}
            initialCheckpoints={[]}
            initialAttendance={[]}
            initialDocuments={[]}
            documentTypes={[]}
            activeTerm={ACTIVE_TERM}
            driveShareMode="domain"
            maxUploadSizeBytes={15_728_640}
            initialEditingMinutes={initialEditingMinutes}
        />,
    );
}

describe("MeetingDetailWorkspace rich-text integration", () => {
    it("sanitizes agenda and minutes through SafeHtmlDisplay with allowlisted links and formatting", () => {
        const html = renderWorkspace({
            meeting: makeMeeting({
                agendaHtml:
                    '<h2>Roll Call</h2><p>Confirm <strong>quorum</strong>.</p>' +
                    '<script>alert(1)</script>' +
                    '<ul><li><a href="https://hnu.edu.ph/sycomp">Portal</a></li>' +
                    '<li><a href="javascript:alert(1)">Blocked</a></li></ul>',
                minutesHtml:
                    '<p>Send updates to <a href="mailto:sycomp@hnu.edu.ph">SYComP</a>.</p>' +
                    "<script>alert(2)</script>",
            }),
        });

        expect(html).not.toContain("<script");
        expect(html).not.toContain("javascript:");
        expect(html).toContain(">Roll Call</h3>");
        expect(html).toContain(">quorum</strong>");
        expect(html).toContain(
            '<a href="https://hnu.edu.ph/sycomp" target="_blank" rel="noopener noreferrer" class="font-medium text-primary underline underline-offset-2 hover:opacity-80 dark:text-brand-accent">Portal</a>',
        );
        expect(html).toContain(
            '<a href="mailto:sycomp@hnu.edu.ph" target="_blank" rel="noopener noreferrer" class="font-medium text-primary underline underline-offset-2 hover:opacity-80 dark:text-brand-accent">SYComP</a>',
        );
        expect(html).toContain("Blocked");
        expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    });

    it.each([null, "", "<p></p>", "<p>   </p>"])(
        "renders emptyLabel for empty agenda and minutes content (%j)",
        (emptyValue) => {
            const html = renderWorkspace({
                meeting: makeMeeting({
                    agendaHtml: emptyValue,
                    minutesHtml: emptyValue,
                }),
            });

            expect(html).toContain("No agenda has been added to this meeting yet.");
            expect(html).toContain("No Minutes of Meeting have been recorded yet.");
        },
    );

    it.each([
        { userRole: "EXECUTIVE" as const, hasActiveAppointment: true, status: "SCHEDULED" as const },
        { userRole: "OFFICER" as const, hasActiveAppointment: true, status: "ONGOING" as const },
    ])(
        "renders shared RichTextEditor for minutes when unlocked ($userRole / $status)",
        ({ userRole, hasActiveAppointment, status }) => {
            const html = renderWorkspace({
                userRole,
                hasActiveAppointment,
                meeting: makeMeeting({ status }),
                initialEditingMinutes: true,
            });

            expect(html).toContain('for="meeting-minutes-editor"');
            expect(html).toContain('id="meeting-minutes-editor"');
            expect(html).toContain('aria-labelledby="meeting-minutes-editor-label"');
            expect(html).toContain('role="toolbar"');
            expect(html).toContain('aria-label="Minutes Content formatting"');
            expect(html).toMatch(
                /<div\b[^>]*id="meeting-minutes-editor"[^>]*>Summary of decisions and action items\.\.\.<\/div>/,
            );
            expect(html).not.toContain("&lt;p&gt;");
            expect(html).not.toContain("<textarea");
            expect(html).not.toContain(">Write</span>");
            expect(html).not.toContain(">Preview</span>");
            expect(html).not.toMatch(/\p{Extended_Pictographic}/u);

            for (const label of ["Underline text", "Undo edit", "Redo edit"]) {
                const match = html.match(new RegExp(`<button\\b[^>]*aria-label="${label}"[^>]*>`));
                expect(match?.[0]).toBeDefined();
                expect(match?.[0]).toMatch(/\sdisabled(?:=|[\s>])/);
            }
        },
    );

    it.each([
        {
            name: "COMPLETED meeting",
            userRole: "EXECUTIVE" as const,
            hasActiveAppointment: true,
            meeting: makeMeeting({
                status: "COMPLETED",
                minutesHtml: "<p>Approved final minutes.</p>",
            }),
            expectLockedBanner: true,
        },
        {
            name: "CANCELLED meeting",
            userRole: "EXECUTIVE" as const,
            hasActiveAppointment: true,
            meeting: makeMeeting({
                status: "CANCELLED",
                minutesHtml: "<p>Meeting cancelled.</p>",
            }),
            expectLockedBanner: true,
        },
        {
            name: "CLOSED academic term",
            userRole: "EXECUTIVE" as const,
            hasActiveAppointment: true,
            meeting: makeMeeting({
                status: "ONGOING",
                academicTerm: { ...ACTIVE_TERM, status: "CLOSED" },
                minutesHtml: "<p>Archived term minutes.</p>",
            }),
            expectLockedBanner: true,
        },
        {
            name: "OFFICER without active appointment",
            userRole: "OFFICER" as const,
            hasActiveAppointment: false,
            meeting: makeMeeting({
                status: "SCHEDULED",
                minutesHtml: "<p>Draft minutes visible read-only.</p>",
            }),
            expectLockedBanner: false,
        },
    ])(
        "refuses to render the minutes editor for $name even when initialEditingMinutes is true",
        ({ userRole, hasActiveAppointment, meeting, expectLockedBanner }) => {
            const html = renderWorkspace({
                userRole,
                hasActiveAppointment,
                meeting,
                initialEditingMinutes: true,
            });

            expect(html).not.toContain('id="meeting-minutes-editor"');
            expect(html).not.toContain("Write Minutes");
            expect(html).not.toContain("Edit Minutes");
            expect(html).not.toContain("Edit Details");
            expect(html).toContain(meeting.minutesHtml!.replace(/<\/?p>/g, ""));
            if (expectLockedBanner) {
                expect(html).toContain("Read-only record:");
            }
            expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
        },
    );
});
