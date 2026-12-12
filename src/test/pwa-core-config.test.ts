import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { buildServiceWorker } from "../../scripts/build-sw.mjs";

const tempDirs: string[] = [];

function createTempDir() {
    const dir = mkdtempSync(path.join(tmpdir(), "sycomp-pwa-test-"));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe("PWA core configuration", () => {
    it("configures strict /sw.js headers in next.config.ts", async () => {
        expect(nextConfig.headers).toBeTypeOf("function");

        const headerRules = (await nextConfig.headers?.()) ?? [];
        const swRule = headerRules.find((rule) => rule.source === "/sw.js");

        expect(swRule).toBeDefined();
        expect(swRule?.headers).toEqual(
            expect.arrayContaining([
                { key: "Content-Type", value: "application/javascript; charset=utf-8" },
                { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
                { key: "X-Content-Type-Options", value: "nosniff" },
            ]),
        );
    });

    it("resolves serwist.config.mjs with static-only globs, iife bundle format, and /offline.html transform", async () => {
        const { default: serwistConfig } = await import("../../serwist.config.mjs");

        expect(serwistConfig.swSrc).toBe("src/app/sw.ts");
        expect(serwistConfig.swDest).toBe("public/sw.js");
        expect(serwistConfig.esbuildOptions?.format).toBe("iife");

        const globs = serwistConfig.globPatterns ?? [];
        expect(globs).not.toContain("public/**/*");
        expect(
            globs.some((pattern) => pattern.endsWith(".html") && pattern !== "public/offline.html"),
        ).toBe(false);
        expect(
            globs.some((pattern) => pattern.includes("static/**/*") && pattern.includes("woff2")),
        ).toBe(true);
        expect(globs).toEqual(
            expect.arrayContaining([
                "public/offline.html",
                "public/icons/**/*.{png,svg,ico,webp}",
                "public/brand/**/*.{png,svg,webp}",
            ]),
        );

        let entries: Array<{
            url: string;
            size: number;
            integrity?: string;
            revision?: string | null;
        }> = [
            { url: ".next/static/chunks/a.js", revision: null, size: 100 },
            { url: ".next/static/media/inter.woff2", revision: null, size: 200 },
            { url: "public/icons/icon-192.png", revision: "abc123", size: 300 },
            { url: "public/offline.html", revision: "def456", size: 400 },
        ];

        for (const transform of serwistConfig.manifestTransforms ?? []) {
            const transformed = await transform(entries);
            entries = transformed.manifest;
        }

        expect(entries.map((entry) => ({ url: entry.url, revision: entry.revision }))).toEqual([
            { url: "/_next/static/chunks/a.js", revision: null },
            { url: "/_next/static/media/inter.woff2", revision: null },
            { url: "/icons/icon-192.png", revision: "abc123" },
            { url: "/offline.html", revision: "def456" },
        ]);
    });

    it("skips building cleanly when src/app/sw.ts is absent", () => {
        const cwd = createTempDir();
        const spawn = vi.fn(() => ({ status: 0 }));
        const log = vi.fn();

        const result = buildServiceWorker({ cwd, spawn, log });

        expect(result).toEqual({ ok: true, skipped: true, exitCode: 0 });
        expect(spawn).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledTimes(1);
    });

    it("fails closed when the service worker build fails, errors, or produces no bundle", () => {
        const cwd = createTempDir();
        mkdirSync(path.join(cwd, "src/app"), { recursive: true });
        writeFileSync(path.join(cwd, "src/app/sw.ts"), "// stub sw\n", "utf8");

        const errorLog = vi.fn();
        const nonZeroSpawn = vi.fn(() => ({ status: 2 }));
        const nonZeroResult = buildServiceWorker({
            cwd,
            resolveCliBin: () => "/mock/serwist/cli.js",
            spawn: nonZeroSpawn,
            errorLog,
        });

        expect(nonZeroResult).toEqual({ ok: false, skipped: false, exitCode: 2 });
        expect(nonZeroSpawn).toHaveBeenCalledWith(
            process.execPath,
            ["/mock/serwist/cli.js", "build", "serwist.config.mjs"],
            expect.objectContaining({
                cwd,
                stdio: "inherit",
                env: expect.objectContaining({ NODE_ENV: "production" }),
            }),
        );

        const spawnErrorResult = buildServiceWorker({
            cwd,
            resolveCliBin: () => "/mock/serwist/cli.js",
            spawn: () => ({ status: null, error: new Error("spawn failed") }),
            errorLog,
        });
        expect(spawnErrorResult).toEqual({ ok: false, skipped: false, exitCode: 1 });

        const missingOutputResult = buildServiceWorker({
            cwd,
            resolveCliBin: () => "/mock/serwist/cli.js",
            spawn: () => ({ status: 0 }),
            errorLog,
        });
        expect(missingOutputResult).toEqual({ ok: false, skipped: false, exitCode: 1 });

        mkdirSync(path.join(cwd, "public"), { recursive: true });
        writeFileSync(path.join(cwd, "public/sw.js"), "", "utf8");
        const emptyOutputResult = buildServiceWorker({
            cwd,
            resolveCliBin: () => "/mock/serwist/cli.js",
            spawn: () => ({ status: 0 }),
            errorLog,
        });
        expect(emptyOutputResult).toEqual({ ok: false, skipped: false, exitCode: 1 });
    });

    it("succeeds when the service worker build writes a non-empty bundle", () => {
        const cwd = createTempDir();
        mkdirSync(path.join(cwd, "src/app"), { recursive: true });
        writeFileSync(path.join(cwd, "src/app/sw.ts"), "// stub sw\n", "utf8");

        const result = buildServiceWorker({
            cwd,
            resolveCliBin: () => "/mock/serwist/cli.js",
            spawn: () => {
                mkdirSync(path.join(cwd, "public"), { recursive: true });
                writeFileSync(path.join(cwd, "public/sw.js"), "self.__SW_MANIFEST=[];", "utf8");
                return { status: 0 };
            },
        });

        expect(result).toEqual({ ok: true, skipped: false, exitCode: 0 });
    });
});
