import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireServerAuthMock, queryAnnouncementsMock } = vi.hoisted(() => ({
    requireServerAuthMock: vi.fn(),
    queryAnnouncementsMock: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
    requireServerAuth: requireServerAuthMock,
}));

vi.mock("@/db", () => ({
    getDb: () => ({}),
}));

vi.mock("@/app/api/announcements/_lib/queries", () => ({
    ANNOUNCEMENTS_PAGE_SIZE: 20,
    queryAnnouncements: queryAnnouncementsMock,
}));

import AnnouncementsPage from "./page";

describe("AnnouncementsPage notice count copy", () => {
    beforeEach(() => {
        requireServerAuthMock.mockReset();
        queryAnnouncementsMock.mockReset();
        requireServerAuthMock.mockResolvedValue({
            actor: { id: "u1", systemRole: "EXECUTIVE" },
        });
    });

    it.each([
        [0, "0 notices"],
        [1, "1 notice"],
        [2, "2 notices"],
    ])("renders %d as %s", async (total, expected) => {
        queryAnnouncementsMock.mockResolvedValue({ items: [], total });

        const element = await AnnouncementsPage({ searchParams: Promise.resolve({}) });
        const html = renderToStaticMarkup(element);

        expect(html).toContain(`${expected} · Page 1`);
        if (total === 1) {
            expect(html).not.toContain("1 notices");
        }
    });

    it("labels draft creation triggers as Break-Glass for SUPER_ADMIN only", async () => {
        queryAnnouncementsMock.mockResolvedValue({ items: [], total: 0 });

        requireServerAuthMock.mockResolvedValue({
            actor: { id: "sa-1", systemRole: "SUPER_ADMIN" },
        });
        const saHtml = renderToStaticMarkup(
            await AnnouncementsPage({ searchParams: Promise.resolve({ status: "DRAFT" }) }),
        );
        expect(saHtml).toContain("New draft (Break-Glass)");
        expect(saHtml).toContain("Create your first draft (Break-Glass)");

        requireServerAuthMock.mockResolvedValue({
            actor: { id: "exec-1", systemRole: "EXECUTIVE" },
        });
        const execHtml = renderToStaticMarkup(
            await AnnouncementsPage({ searchParams: Promise.resolve({ status: "DRAFT" }) }),
        );
        expect(execHtml).toContain("New draft");
        expect(execHtml).toContain("Create your first draft");
        expect(execHtml).not.toContain("(Break-Glass)");
    });
});
