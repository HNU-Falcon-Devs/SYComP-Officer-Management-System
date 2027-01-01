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
});
