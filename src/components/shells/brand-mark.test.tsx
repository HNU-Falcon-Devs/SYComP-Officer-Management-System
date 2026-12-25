import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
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

import AuthLayout from "@/app/(auth)/layout";
import { LoginForm } from "@/components/auth/login-form";
import { Sheet } from "@/components/ui/sheet";
import type { SessionActorDto } from "@/lib/auth/dto";
import { BrandMark } from "./brand-mark";
import { ShellA } from "./shell-a";
import { ShellB } from "./shell-b";

const SAMPLE_MEMBER: SessionActorDto = {
    id: "11111111-1111-4111-8111-111111111111",
    studentIdNumber: "2024-0001",
    fullName: "Maria Santos",
    universityEmail: "maria@hnu.edu.ph",
    emailVerified: true,
    mustChangePassword: false,
    systemRole: "MEMBER",
    accountStatus: "ACTIVE",
};

const SAMPLE_OFFICER: SessionActorDto = {
    ...SAMPLE_MEMBER,
    id: "22222222-2222-4222-8222-222222222222",
    studentIdNumber: "2024-0002",
    systemRole: "OFFICER",
};

describe("official brand mark", () => {
    it("renders the official PNG emblem with no inline SVG and supports custom sizes", () => {
        const html = renderToStaticMarkup(<BrandMark className="mb-1 size-12" />);

        expect(html).toContain("<img");
        expect(html).toContain('src="/icons/icon-192.png"');
        expect(html).toContain('alt=""');
        expect(html).toContain('aria-hidden="true"');
        expect(html).toContain("mb-1 size-12");
        expect(html).not.toContain("<svg");
    });

    it("renders the official emblem across ShellA, ShellB, Sheet, AuthLayout, and LoginForm", () => {
        const shellAHtml = renderToStaticMarkup(
            <ShellA actor={SAMPLE_MEMBER}>
                <p>Portal body</p>
            </ShellA>,
        );
        expect(shellAHtml).toContain('src="/icons/icon-192.png"');

        const shellBHtml = renderToStaticMarkup(
            <ShellB actor={SAMPLE_OFFICER} activeTerm={{ code: "AY26-1", name: "1st Sem" }}>
                <p>Workspace body</p>
            </ShellB>,
        );
        expect(shellBHtml).toContain('src="/icons/icon-192.png"');

        const sheetHtml = renderToStaticMarkup(
            <Sheet open onOpenChange={() => {}} title="SYComP OMS" icon={<BrandMark />}>
                <p>Nav items</p>
            </Sheet>,
        );
        expect(sheetHtml).toContain('src="/icons/icon-192.png"');

        const authLayoutHtml = renderToStaticMarkup(
            <AuthLayout>
                <p>Auth body</p>
            </AuthLayout>,
        );
        expect(authLayoutHtml).toContain('src="/icons/icon-192.png"');

        const loginHtml = renderToStaticMarkup(<LoginForm />);
        expect(loginHtml).toContain('src="/icons/icon-192.png"');
        expect(loginHtml).toContain("size-12");
    });

    it("ships a valid multi-size favicon.ico and root metadata icon PNGs on disk", () => {
        const faviconPath = path.resolve(process.cwd(), "src/app/favicon.ico");
        const bytes = readFileSync(faviconPath);

        // ICO header: reserved (0x0000), type (0x0001 = icon), count (3 images)
        expect(bytes.readUInt16LE(0)).toBe(0);
        expect(bytes.readUInt16LE(2)).toBe(1);
        const count = bytes.readUInt16LE(4);
        expect(count).toBe(3);

        const sizes = Array.from({ length: count }, (_, index) => {
            const offset = 6 + index * 16;
            const width = bytes.readUInt8(offset) || 256;
            const height = bytes.readUInt8(offset + 1) || 256;
            return `${width}x${height}`;
        }).sort();
        expect(sizes).toEqual(["16x16", "32x32", "48x48"]);

        const layoutSource = readFileSync(
            path.resolve(process.cwd(), "src/app/layout.tsx"),
            "utf8",
        );
        for (const iconPath of [
            "/icons/icon-192.png",
            "/icons/icon-512.png",
            "/icons/apple-touch-icon.png",
        ]) {
            expect(layoutSource).toContain(iconPath);
            expect(existsSync(path.resolve(process.cwd(), `public${iconPath}`))).toBe(true);
        }
    });
});
