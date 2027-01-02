import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MeetingDetailDto, MeetingTermOption } from "@/app/api/meetings/_lib/validation";
import type { DocumentDto } from "@/lib/drive/validation";
import { DocumentDetailDrawer } from "@/app/(workspace)/documents/_components/document-detail-drawer";
import { MeetingDetailWorkspace } from "./meeting-detail-workspace";
import { MeetingFormDialog } from "./meeting-form-dialog";
import { MeetingsWorkspace } from "./meetings-workspace";

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

const ACTIVE_TERM: MeetingTermOption = {
    id: "term-1",
    code: "AY2026-2027-S1",
    name: "AY 2026-2027 - 1st Sem",
    startDate: "2026-08-01",
    endDate: "2026-12-31",
    status: "ACTIVE",
};

const MEETING: MeetingDetailDto = {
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
    hasMinutes: false,
    agendaHtml: null,
    minutesHtml: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
};

const DOCUMENT: DocumentDto = {
    id: "doc-1",
    title: "Assembly Minutes Draft",
    status: "SUBMITTED",
    storageMode: "DRIVE_UPLOAD",
    isProposalAttachment: false,
    academicTerm: ACTIVE_TERM,
    documentType: {
        id: "dt-1",
        name: "Minutes",
        slug: "minutes",
        driveFolderSegment: "Minutes",
    },
    event: null,
    meeting: {
        id: MEETING.id,
        title: MEETING.title,
        status: MEETING.status,
    },
    driveFileId: "drive-file-1",
    drivePathDisplay: "AY 2026-2027 - 1st Sem / Minutes / General",
    webViewLink: "https://drive.google.com/file/d/drive-file-1/view",
    previewEmbedUrl: null,
    originalFilename: "minutes.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 12345,
    uploadedBy: null,
    approvedBy: null,
    approvedAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
};

describe("Track A unified Break-Glass UX", () => {
    it("labels Schedule Meeting triggers as Break-Glass for SUPER_ADMIN only", () => {
        const superAdminHtml = renderToStaticMarkup(
            <MeetingsWorkspace
                userRole="SUPER_ADMIN"
                initialItems={[]}
                initialTotal={0}
                terms={[ACTIVE_TERM]}
                activeTerm={ACTIVE_TERM}
            />,
        );
        expect(superAdminHtml.match(/Schedule Meeting \(Break-Glass\)/g)?.length).toBe(2);

        const executiveHtml = renderToStaticMarkup(
            <MeetingsWorkspace
                userRole="EXECUTIVE"
                initialItems={[]}
                initialTotal={0}
                terms={[ACTIVE_TERM]}
                activeTerm={ACTIVE_TERM}
            />,
        );
        expect(executiveHtml).toContain("Schedule Meeting");
        expect(executiveHtml).not.toContain("(Break-Glass)");
    });

    it("omits inline Break-Glass reason input in MeetingFormDialog and keeps valid submit enabled", () => {
        const html = renderToStaticMarkup(
            <MeetingFormDialog
                open={true}
                userRole="SUPER_ADMIN"
                initialMeeting={MEETING}
                onClose={() => undefined}
                onSuccess={() => undefined}
            />,
        );

        expect(html).not.toContain('id="meeting-bg-reason"');
        const submitTag = html.match(/<button\b[^>]*type="submit"[^>]*>Save Changes<\/button>/)?.[0];
        expect(submitTag).toBeDefined();
        expect(submitTag).not.toMatch(/\sdisabled(?:=|[\s>])/);
    });

    it("omits inline Minutes and Checkpoint Break-Glass inputs in MeetingDetailWorkspace", () => {
        const html = renderToStaticMarkup(
            <MeetingDetailWorkspace
                userRole="SUPER_ADMIN"
                hasActiveAppointment={false}
                initialMeeting={MEETING}
                initialCheckpoints={[]}
                initialAttendance={[]}
                initialDocuments={[]}
                documentTypes={[]}
                activeTerm={ACTIVE_TERM}
                driveShareMode="domain"
                maxUploadSizeBytes={15_728_640}
            />,
        );

        expect(html).not.toContain('id="minutes-bg-reason"');
        expect(html).not.toContain('id="mtg-cp-bg-reason"');
    });

    it("renders DocumentDetailDrawer cleanly for SUPER_ADMIN using the shared modal", () => {
        const html = renderToStaticMarkup(
            <DocumentDetailDrawer
                document={DOCUMENT}
                userRole="SUPER_ADMIN"
                driveShareMode="domain"
                onClose={() => undefined}
                onUpdated={() => undefined}
            />,
        );

        expect(html).toContain("Assembly Minutes Draft");
        expect(html).toContain("Approve Document");
        expect(html).not.toContain("Break-Glass Administrative Override");
    });
});
