import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getVapidConfig, parseEnv } from "./env";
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

describe("VAPID environment validation", () => {
    const baseEnv = {
        DATABASE_URL: "postgresql://postgres:secret@pooler.supabase.com:6543/postgres",
        DIRECT_DATABASE_URL: "postgresql://postgres:secret@db.supabase.co:5432/postgres",
        UNIVERSITY_EMAIL_DOMAIN: "hnu.edu.ph",
        OTP_HMAC_SECRET: "a".repeat(32),
        UPLOAD_INTENT_SECRET: "b".repeat(32),
        GOOGLE_DRIVE_CLIENT_ID: "client-id.apps.googleusercontent.com",
        GOOGLE_DRIVE_CLIENT_SECRET: "client-secret",
        GOOGLE_DRIVE_REFRESH_TOKEN: "refresh-token",
        GOOGLE_DRIVE_ROOT_FOLDER_ID: "root-folder-id",
    };

    const validPublicKey = Buffer.alloc(65, 4).toString("base64url");
    const validPrivateKey = Buffer.alloc(32, 7).toString("base64url");

    it("allows all three VAPID variables to be omitted or blank (no-op push mode)", () => {
        const omitted = parseEnv(baseEnv);
        expect(omitted.VAPID_PUBLIC_KEY).toBeUndefined();
        expect(omitted.VAPID_PRIVATE_KEY).toBeUndefined();
        expect(omitted.VAPID_SUBJECT).toBeUndefined();
        expect(getVapidConfig({})).toBeNull();

        const blank = parseEnv({
            ...baseEnv,
            VAPID_PUBLIC_KEY: "",
            VAPID_PRIVATE_KEY: "   ",
            VAPID_SUBJECT: "",
        });
        expect(blank.VAPID_PUBLIC_KEY).toBeUndefined();
        expect(getVapidConfig({ VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "" })).toBeNull();
    });

    it("rejects partial VAPID configurations and names the missing keys", () => {
        expect(() => parseEnv({ ...baseEnv, VAPID_PUBLIC_KEY: validPublicKey })).toThrowError(
            /VAPID_PRIVATE_KEY[\s\S]*VAPID_SUBJECT/,
        );
        expect(() =>
            parseEnv({
                ...baseEnv,
                VAPID_PUBLIC_KEY: validPublicKey,
                VAPID_SUBJECT: "mailto:admin@hnu.edu.ph",
            }),
        ).toThrowError(/VAPID_PRIVATE_KEY/);
        expect(() => getVapidConfig({ VAPID_SUBJECT: "https://sycomp.example.edu" })).toThrowError(
            /VAPID_PUBLIC_KEY[\s\S]*VAPID_PRIVATE_KEY/,
        );
    });

    it("rejects malformed keys and subjects without leaking the private key", () => {
        const badPrivate = "invalid-private-key-secret-value";
        expect(() =>
            parseEnv({
                ...baseEnv,
                VAPID_PUBLIC_KEY: Buffer.alloc(64, 1).toString("base64url"),
                VAPID_PRIVATE_KEY: badPrivate,
                VAPID_SUBJECT: "http://insecure.example.edu",
            }),
        ).toThrowError(/VAPID_PUBLIC_KEY[\s\S]*VAPID_PRIVATE_KEY[\s\S]*VAPID_SUBJECT/);

        try {
            parseEnv({
                ...baseEnv,
                VAPID_PUBLIC_KEY: validPublicKey,
                VAPID_PRIVATE_KEY: badPrivate,
                VAPID_SUBJECT: "mailto:not-an-email",
            });
        } catch (error) {
            expect((error as Error).message).not.toContain(badPrivate);
        }
    });

    it("accepts complete valid VAPID configurations with mailto: or https:// subjects", () => {
        const mailtoEnv = parseEnv({
            ...baseEnv,
            VAPID_PUBLIC_KEY: validPublicKey,
            VAPID_PRIVATE_KEY: validPrivateKey,
            VAPID_SUBJECT: "mailto:tech@hnu.edu.ph",
        });
        expect(mailtoEnv.VAPID_SUBJECT).toBe("mailto:tech@hnu.edu.ph");

        expect(
            getVapidConfig({
                VAPID_PUBLIC_KEY: validPublicKey,
                VAPID_PRIVATE_KEY: validPrivateKey,
                VAPID_SUBJECT: "https://sycomp.hnu.edu.ph",
            }),
        ).toEqual({
            publicKey: validPublicKey,
            privateKey: validPrivateKey,
            subject: "https://sycomp.hnu.edu.ph",
        });
    });
});
