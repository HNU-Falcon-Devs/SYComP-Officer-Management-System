import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    usePathname: () => "/dashboard",
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

vi.mock("next-themes", () => ({
    useTheme: () => ({
        resolvedTheme: "light",
        setTheme: vi.fn(),
    }),
}));

import type { SessionActorDto } from "@/lib/auth/dto";
import { ShellB } from "./shell-b";

const SAMPLE_OFFICER: SessionActorDto = {
    id: "22222222-2222-4222-8222-222222222222",
    studentIdNumber: "2024-0002",
    fullName: "Maria Santos",
    universityEmail: "maria@hnu.edu.ph",
    emailVerified: true,
    mustChangePassword: false,
    systemRole: "OFFICER",
    accountStatus: "ACTIVE",
};

describe("ShellB sidebar layout", () => {
    it("pins the desktop sidebar to the viewport with an independently scrollable nav region", () => {
        const html = renderToStaticMarkup(
            <ShellB actor={SAMPLE_OFFICER} activeTerm={{ code: "AY26-1", name: "1st Sem" }}>
                <p>Workspace body</p>
            </ShellB>,
        );

        const sidebarMatch = html.match(/<aside aria-label="Workspace sidebar"[\s\S]*?<\/aside>/);
        expect(sidebarMatch).not.toBeNull();
        const sidebarHtml = sidebarMatch![0];

        const asideTagMatch = sidebarHtml.match(/<aside\b[^>]*>/);
        expect(asideTagMatch).not.toBeNull();
        const asideTag = asideTagMatch![0];

        expect(asideTag).toContain("lg:sticky");
        expect(asideTag).toContain("lg:top-0");
        expect(asideTag).toContain("lg:h-dvh");
        expect(asideTag).toContain("lg:self-start");
        expect(sidebarHtml).toContain("min-h-0 flex-1 overflow-y-auto overscroll-contain");
        expect(sidebarHtml).toContain("shrink-0 border-t border-border p-3");
        expect(sidebarHtml).toContain(
            "flex h-14 shrink-0 items-center border-b border-border px-4",
        );
    });
});
