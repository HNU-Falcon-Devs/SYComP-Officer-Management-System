import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnvFiles } from "./load-env";

describe("tooling environment loading", () => {
    let directory: string;

    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), "sycomp-env-"));
    });

    afterEach(() => {
        rmSync(directory, { recursive: true, force: true });
    });

    function file(name: string, content: string) {
        writeFileSync(join(directory, name), content);
    }

    it("preserves explicit variables, then prefers development local over base", () => {
        file(".env.local", "DIRECT_DATABASE_URL=local\nDATABASE_URL=local\nLOCAL_ONLY=yes\nEMPTY=filled\n");
        file(".env", "DIRECT_DATABASE_URL=base\nBASE_ONLY=yes\n");
        file(".env.test", "TEST_ONLY=yes\n");
        const env = { DATABASE_URL: "explicit", EMPTY: "" };
        loadEnvFiles("development", directory, env);
        expect(env).toEqual({
            DATABASE_URL: "explicit",
            EMPTY: "",
            DIRECT_DATABASE_URL: "local",
            LOCAL_ONLY: "yes",
            BASE_ONLY: "yes",
        });
    });

    it("loads dedicated test files only and preserves explicit test variables", () => {
        file(".env.local", "DATABASE_URL=dev\nDEVELOPMENT_ONLY=yes\n");
        file(".env", "DIRECT_DATABASE_URL=dev\n");
        file(".env.test.local", "DIRECT_DATABASE_URL=test-local\n");
        file(".env.test", "DIRECT_DATABASE_URL=test-base\nDATABASE_URL=test-base\n");
        const env = { DATABASE_URL: "explicit-test" };
        loadEnvFiles("test", directory, env);
        expect(env).toEqual({ DATABASE_URL: "explicit-test", DIRECT_DATABASE_URL: "test-local" });
    });

    it("does not fall back from missing test files to development configuration", () => {
        file(".env.local", "DIRECT_DATABASE_URL=dev\n");
        file(".env", "DATABASE_URL=dev\n");
        const env = {};
        loadEnvFiles("test", directory, env);
        expect(env).toEqual({});
    });

    it.each([{ CI: "true" }, { CI: "1" }, { SKIP_DOTENV: "1" }])(
        "uses explicit configuration only when file loading is disabled",
        (flags) => {
            file(".env.local", "LOCAL_ONLY=yes\n");
            file(".env.test.local", "TEST_ONLY=yes\n");
            const env = { ...flags, DATABASE_URL: "explicit" };
            const expected = { ...env };
            loadEnvFiles("development", directory, env);
            loadEnvFiles("test", directory, env);
            expect(env).toEqual(expected);
        },
    );

    it("allows absent files but surfaces unexpected read errors", () => {
        const env = {};
        loadEnvFiles("development", directory, env);
        expect(env).toEqual({});
        mkdirSync(join(directory, ".env.local"));
        expect(() => loadEnvFiles("development", directory, env)).toThrow();
    });
});
