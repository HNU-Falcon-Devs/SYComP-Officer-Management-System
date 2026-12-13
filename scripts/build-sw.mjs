import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {(id: string) => string} [resolveFn]
 * @returns {string}
 */
export function resolveSerwistCliBin(resolveFn = createRequire(import.meta.url).resolve) {
    const pkgJsonPath = resolveFn("@serwist/cli/package.json");
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    const binRelative = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.serwist;

    if (typeof binRelative !== "string" || binRelative.trim().length === 0) {
        throw new Error("Could not resolve @serwist/cli binary entry from package.json.");
    }

    return path.resolve(path.dirname(pkgJsonPath), binRelative);
}

/**
 * @param {{
 *   cwd?: string;
 *   swSrc?: string;
 *   swDest?: string;
 *   configFile?: string;
 *   resolveCliBin?: () => string;
 *   spawn?: (
 *     command: string,
 *     args: readonly string[],
 *     options: import("node:child_process").SpawnSyncOptions,
 *   ) => { status: number | null; error?: Error };
 *   log?: (...args: unknown[]) => void;
 *   errorLog?: (...args: unknown[]) => void;
 * }} [options]
 * @returns {{ ok: boolean; skipped: boolean; exitCode: number }}
 */
export function buildServiceWorker(options = {}) {
    const {
        cwd = process.cwd(),
        swSrc = "src/app/sw.ts",
        swDest = "public/sw.js",
        configFile = "serwist.config.mjs",
        resolveCliBin = resolveSerwistCliBin,
        spawn = spawnSync,
        log = console.log,
        errorLog = console.error,
    } = options;

    for (const relativeArtifact of [swDest, `${swDest}.map`]) {
        try {
            unlinkSync(path.resolve(cwd, relativeArtifact));
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                continue;
            }
            const message = error instanceof Error ? error.message : String(error);
            errorLog(
                `[build-sw] Failed to clear generated artifact ${relativeArtifact}: ${message}`,
            );
            return { ok: false, skipped: false, exitCode: 1 };
        }
    }

    const swSrcPath = path.resolve(cwd, swSrc);
    if (!existsSync(swSrcPath)) {
        log(`[build-sw] ${swSrc} not found; skipping service worker build.`);
        return { ok: true, skipped: true, exitCode: 0 };
    }

    let cliBinPath;
    try {
        cliBinPath = resolveCliBin();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errorLog(`[build-sw] Failed to resolve @serwist/cli binary: ${message}`);
        return { ok: false, skipped: false, exitCode: 1 };
    }

    const result = spawn(process.execPath, [cliBinPath, "build", configFile], {
        cwd,
        stdio: "inherit",
        env: { ...process.env, NODE_ENV: "production" },
    });

    if (result.error) {
        errorLog(`[build-sw] Failed to execute service worker build: ${result.error.message}`);
        return { ok: false, skipped: false, exitCode: 1 };
    }

    if (result.status !== 0) {
        const exitCode = typeof result.status === "number" && result.status > 0 ? result.status : 1;
        errorLog(
            `[build-sw] Service worker build exited with status ${result.status ?? "unknown"}.`,
        );
        return { ok: false, skipped: false, exitCode };
    }

    const swDestPath = path.resolve(cwd, swDest);
    const swStats = existsSync(swDestPath) ? statSync(swDestPath) : null;
    if (!swStats || !swStats.isFile() || swStats.size === 0) {
        errorLog(`[build-sw] Expected non-empty service worker bundle at ${swDest}.`);
        return { ok: false, skipped: false, exitCode: 1 };
    }

    return { ok: true, skipped: false, exitCode: 0 };
}

function isMainModule() {
    if (!process.argv[1]) {
        return false;
    }
    const entryPath = path.resolve(process.argv[1]);
    const currentPath = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === "win32"
        ? entryPath.toLowerCase() === currentPath.toLowerCase()
        : entryPath === currentPath;
}

if (isMainModule()) {
    const { ok, exitCode } = buildServiceWorker();
    if (!ok) {
        process.exit(exitCode);
    }
}
