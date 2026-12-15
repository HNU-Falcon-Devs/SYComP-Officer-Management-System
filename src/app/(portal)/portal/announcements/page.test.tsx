import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireServerAuthMock, orderByMock, whereMock, fromMock, selectMock } = vi.hoisted(() => {
    const orderBy = vi.fn();
    const where = vi.fn(() => ({ orderBy }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    return {
        requireServerAuthMock: vi.fn(),
        orderByMock: orderBy,
        whereMock: where,
        fromMock: from,
        selectMock: select,
    };
});

vi.mock("@/lib/auth/server", () => ({
    requireServerAuth: requireServerAuthMock,
}));

vi.mock("@/db", () => ({
    getDb: () => ({ select: selectMock }),
}));

import PortalAnnouncementsPage from "./page";

describe("PortalAnnouncementsPage safe rendering and audience guard", () => {
    beforeEach(() => {
        requireServerAuthMock.mockReset();
        orderByMock.mockReset();
        whereMock.mockClear();
        fromMock.mockClear();
        selectMock.mockClear();
        requireServerAuthMock.mockResolvedValue({ user: { id: "u1", systemRole: "MEMBER" } });
    });

    it("renders member announcements through SafeHtmlDisplay with server-side sanitization preserved", async () => {
        orderByMock.mockResolvedValue([
            {
                id: "11111111-1111-4111-8111-111111111111",
                title: "General Assembly",
                bodyHtml:
                    '<p>Welcome!</p><script>alert("xss")</script>' +
                    '<img src="x" onerror="alert(1)" />' +
                    '<a data-href="https://evil.example">Spoof</a> ' +
                    '<a href="https://hnu.edu.ph/assembly?ref=1&amp;ok=2">Register</a> ' +
                    '<a href="mailto:sycomp@hnu.edu.ph">Contact</a> ' +
                    '<a href="javascript:alert(1)">BadLink</a>',
                isPinned: true,
                publishedAt: new Date("2026-10-01T00:00:00.000Z"),
            },
        ]);

        const element = await PortalAnnouncementsPage();
        const html = renderToStaticMarkup(element);

        expect(requireServerAuthMock).toHaveBeenCalledWith("announcement:public:view");
        expect(whereMock).toHaveBeenCalledTimes(1);
        expect(html).toContain("General Assembly");
        expect(html).toContain("Pinned");
        expect(html).toContain("Welcome!");
        expect(html).toContain(
            '<a href="https://hnu.edu.ph/assembly?ref=1&amp;ok=2" target="_blank" rel="noopener noreferrer"',
        );
        expect(html).toContain(
            '<a href="mailto:sycomp@hnu.edu.ph" target="_blank" rel="noopener noreferrer"',
        );
        expect(html).not.toContain("<script");
        expect(html).not.toContain("onerror");
        expect(html).not.toContain("javascript:");
        expect(html).not.toContain("evil.example");
    });

    it("renders the empty state when no ALL_MEMBERS published announcements exist", async () => {
        orderByMock.mockResolvedValue([]);

        const element = await PortalAnnouncementsPage();
        const html = renderToStaticMarkup(element);

        expect(html).toContain("No published announcements at this time.");
    });
});
