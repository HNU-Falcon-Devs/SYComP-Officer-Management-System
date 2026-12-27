import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readBackupConfig, runDriveBackupUpload } from "../../scripts/upload-drive-backup.mjs";

const tempDirs: string[] = [];

const BASE_ENV = {
    GOOGLE_DRIVE_CLIENT_ID: "synthetic-client-id.apps.googleusercontent.com",
    GOOGLE_DRIVE_CLIENT_SECRET: "synthetic-client-secret-never-log",
    GOOGLE_DRIVE_REFRESH_TOKEN: "synthetic-refresh-token-never-log",
    BACKUP_DRIVE_FOLDER_ID: "folder-private-backups-01",
    BACKUP_RETENTION_DAYS: "30",
};

const ACCESS_TOKEN = "synthetic-access-token-never-log";
const UPLOAD_SESSION_URL = "https://www.googleapis.com/upload/drive/v3/files?upload_id=session-123";
const NOW_MS = Date.parse("2026-12-27T03:00:00.000Z");

function createTempBackupFile(filename: string, contents: Buffer | string) {
    const dir = mkdtempSync(path.join(tmpdir(), "sycomp-backup-test-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, filename);
    writeFileSync(filePath, contents);
    return filePath;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe("ops backup uploader and Vercel region config", () => {
    it("refreshes OAuth2, uploads privately via resumable session, prunes expired backups, and logs only metadata", async () => {
        const payload = Buffer.from("encrypted-backup-payload-bytes");
        const filePath = createTempBackupFile(
            "sycomp-oms-backup-20261227T030000Z.dump.enc",
            payload,
        );
        const log = vi.fn();
        const calls: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];

        const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = init?.method ?? "GET";
            const headers = new Headers(init?.headers);
            calls.push({ url, method, headers, body: init?.body });

            if (url === "https://oauth2.googleapis.com/token") {
                return new Response(
                    JSON.stringify({ access_token: ACCESS_TOKEN, expires_in: 3600 }),
                    {
                        status: 200,
                        headers: { "Content-Type": "application/json" },
                    },
                );
            }

            if (url.includes("/upload/drive/v3/files?uploadType=resumable")) {
                return new Response(null, {
                    status: 200,
                    headers: { Location: UPLOAD_SESSION_URL },
                });
            }

            if (url === UPLOAD_SESSION_URL) {
                return new Response(
                    JSON.stringify({
                        id: "new-backup-file-id",
                        name: "sycomp-oms-backup-20261227T030000Z.dump.enc",
                        size: String(payload.byteLength),
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }

            if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
                const parsed = new URL(url);
                if (!parsed.searchParams.get("pageToken")) {
                    return new Response(
                        JSON.stringify({
                            nextPageToken: "page-2",
                            files: [
                                {
                                    id: "expired-backup-id",
                                    name: "old.dump.enc",
                                    createdTime: "2026-11-26T02:59:59.000Z",
                                    appProperties: { sycompBackup: "true" },
                                },
                                {
                                    id: "new-backup-file-id",
                                    name: "sycomp-oms-backup-20261227T030000Z.dump.enc",
                                    createdTime: "2026-10-01T00:00:00.000Z",
                                    appProperties: { sycompBackup: "true" },
                                },
                                {
                                    id: "non-backup-file-id",
                                    name: "manual-notes.txt",
                                    createdTime: "2025-01-01T00:00:00.000Z",
                                    appProperties: {},
                                },
                            ],
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } },
                    );
                }

                return new Response(
                    JSON.stringify({
                        files: [
                            {
                                id: "exact-cutoff-backup-id",
                                name: "cutoff.dump.enc",
                                createdTime: "2026-11-27T03:00:00.000Z",
                                appProperties: { sycompBackup: "true" },
                            },
                            {
                                id: "recent-backup-id",
                                name: "recent.dump.enc",
                                createdTime: "2026-12-20T03:00:00.000Z",
                                appProperties: { sycompBackup: "true" },
                            },
                            {
                                id: "expired-page2-id",
                                name: "old-2.dump.enc",
                                createdTime: "2026-11-01T00:00:00.000Z",
                                appProperties: { sycompBackup: "true" },
                            },
                        ],
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }

            if (method === "DELETE" && url.includes("/drive/v3/files/")) {
                return new Response(null, { status: 204 });
            }

            throw new Error(`Unexpected fetch call: ${method} ${url}`);
        });

        const result = await runDriveBackupUpload({
            filePath,
            env: BASE_ENV,
            fetchFn,
            nowMs: NOW_MS,
            log,
        });

        expect(result).toEqual({
            fileId: "new-backup-file-id",
            filename: "sycomp-oms-backup-20261227T030000Z.dump.enc",
            sizeBytes: payload.byteLength,
            deletedIds: ["expired-backup-id", "expired-page2-id"],
            prunedCount: 2,
        });

        // Zero sharing permission calls anywhere.
        expect(calls.some((call) => call.url.includes("/permissions"))).toBe(false);

        // OAuth2 token refresh request assertions.
        const tokenCall = calls[0];
        expect(tokenCall?.method).toBe("POST");
        expect(tokenCall?.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
        const tokenParams = new URLSearchParams(String(tokenCall?.body));
        expect(tokenParams.get("client_id")).toBe(BASE_ENV.GOOGLE_DRIVE_CLIENT_ID);
        expect(tokenParams.get("client_secret")).toBe(BASE_ENV.GOOGLE_DRIVE_CLIENT_SECRET);
        expect(tokenParams.get("refresh_token")).toBe(BASE_ENV.GOOGLE_DRIVE_REFRESH_TOKEN);
        expect(tokenParams.get("grant_type")).toBe("refresh_token");

        // Resumable initiation request assertions.
        const initCall = calls[1];
        expect(initCall?.method).toBe("POST");
        expect(initCall?.headers.get("authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
        expect(initCall?.headers.get("x-upload-content-length")).toBe(String(payload.byteLength));
        expect(JSON.parse(String(initCall?.body))).toEqual({
            name: "sycomp-oms-backup-20261227T030000Z.dump.enc",
            mimeType: "application/octet-stream",
            parents: [BASE_ENV.BACKUP_DRIVE_FOLDER_ID],
            appProperties: { sycompBackup: "true" },
        });

        // Resumable PUT sends exact bytes.
        const putCall = calls[2];
        expect(putCall?.method).toBe("PUT");
        expect(putCall?.url).toBe(UPLOAD_SESSION_URL);
        expect(Buffer.isBuffer(putCall?.body)).toBe(true);
        expect(putCall?.body).toEqual(payload);

        // Prune listing query scopes to backup folder, non-trashed, and sycompBackup appProperty.
        const listCall = calls[3];
        const listUrl = new URL(listCall!.url);
        expect(listUrl.searchParams.get("q")).toBe(
            `'${BASE_ENV.BACKUP_DRIVE_FOLDER_ID}' in parents and trashed=false and appProperties has { key='sycompBackup' and value='true' }`,
        );

        // Deletes only expired, non-protected sycompBackup files.
        const deleteUrls = calls.filter((call) => call.method === "DELETE").map((call) => call.url);
        expect(deleteUrls).toEqual([
            "https://www.googleapis.com/drive/v3/files/expired-backup-id?supportsAllDrives=true",
            "https://www.googleapis.com/drive/v3/files/expired-page2-id?supportsAllDrives=true",
        ]);

        // Logs contain only non-sensitive metadata.
        expect(log).toHaveBeenCalledTimes(1);
        const logged = String(log.mock.calls[0]?.[0]);
        expect(logged).toContain("sycomp-oms-backup-20261227T030000Z.dump.enc");
        expect(logged).toContain(String(payload.byteLength));
        expect(logged).toContain("new-backup-file-id");
        expect(logged).toContain("pruned=2");
        expect(logged).not.toContain(BASE_ENV.GOOGLE_DRIVE_CLIENT_SECRET);
        expect(logged).not.toContain(BASE_ENV.GOOGLE_DRIVE_REFRESH_TOKEN);
        expect(logged).not.toContain(ACCESS_TOKEN);
    });

    it("validates missing env vars and invalid retention days without leaking secret values", () => {
        expect(() =>
            readBackupConfig({
                GOOGLE_DRIVE_CLIENT_SECRET: "secret-must-not-appear",
            }),
        ).toThrowError(
            "Missing required backup environment variables: GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_REFRESH_TOKEN, BACKUP_DRIVE_FOLDER_ID",
        );

        for (const badRetention of ["0", "-5", "abc", "12.5"]) {
            expect(() =>
                readBackupConfig({
                    ...BASE_ENV,
                    BACKUP_RETENTION_DAYS: badRetention,
                }),
            ).toThrowError("BACKUP_RETENTION_DAYS must be a positive integer.");
        }

        expect(
            readBackupConfig({
                ...BASE_ENV,
                BACKUP_RETENTION_DAYS: undefined,
            }).retentionDays,
        ).toBe(30);
    });

    it("fails before network calls when backup file is missing or empty", async () => {
        const fetchFn = vi.fn();
        await expect(
            runDriveBackupUpload({
                filePath: path.join(tmpdir(), "definitely-missing-sycomp-backup.dump.enc"),
                env: BASE_ENV,
                fetchFn,
            }),
        ).rejects.toThrowError(/does not exist/);

        const emptyFile = createTempBackupFile("empty.dump.enc", "");
        await expect(
            runDriveBackupUpload({
                filePath: emptyFile,
                env: BASE_ENV,
                fetchFn,
            }),
        ).rejects.toThrowError(/non-empty regular file/);

        expect(fetchFn).not.toHaveBeenCalled();
    });

    it("surfaces OAuth2, upload initiation, upload PUT, and prune failures without echoing secrets", async () => {
        const filePath = createTempBackupFile("valid.dump.enc", "ciphertext");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                fetchFn: vi.fn(async () => new Response("secret-error-body", { status: 401 })),
            }),
        ).rejects.toThrowError("Google OAuth2 token refresh failed with status 401.");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                fetchFn: vi.fn(async (input: string | URL | Request) => {
                    const url = String(input);
                    if (url === "https://oauth2.googleapis.com/token") {
                        return new Response(JSON.stringify({}), { status: 200 });
                    }
                    throw new Error("unexpected");
                }),
            }),
        ).rejects.toThrowError("Google OAuth2 token response did not include an access token.");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                fetchFn: vi.fn(async (input: string | URL | Request) => {
                    const url = String(input);
                    if (url === "https://oauth2.googleapis.com/token") {
                        return new Response(JSON.stringify({ access_token: ACCESS_TOKEN }), {
                            status: 200,
                        });
                    }
                    return new Response("boom", { status: 500 });
                }),
            }),
        ).rejects.toThrowError("Google Drive resumable upload initiation failed with status 500.");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                fetchFn: vi.fn(async (input: string | URL | Request) => {
                    const url = String(input);
                    if (url === "https://oauth2.googleapis.com/token") {
                        return new Response(JSON.stringify({ access_token: ACCESS_TOKEN }), {
                            status: 200,
                        });
                    }
                    return new Response(null, { status: 200 });
                }),
            }),
        ).rejects.toThrowError("Google Drive did not return a resumable upload location URI.");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                fetchFn: vi.fn(async (input: string | URL | Request) => {
                    const url = String(input);
                    if (url === "https://oauth2.googleapis.com/token") {
                        return new Response(JSON.stringify({ access_token: ACCESS_TOKEN }), {
                            status: 200,
                        });
                    }
                    if (url.includes("uploadType=resumable")) {
                        return new Response(null, {
                            status: 200,
                            headers: { Location: UPLOAD_SESSION_URL },
                        });
                    }
                    return new Response("upstream down", { status: 503 });
                }),
            }),
        ).rejects.toThrowError("Google Drive backup upload failed with status 503.");

        await expect(
            runDriveBackupUpload({
                filePath,
                env: BASE_ENV,
                nowMs: NOW_MS,
                fetchFn: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
                    const url = String(input);
                    if (url === "https://oauth2.googleapis.com/token") {
                        return new Response(JSON.stringify({ access_token: ACCESS_TOKEN }), {
                            status: 200,
                        });
                    }
                    if (url.includes("uploadType=resumable")) {
                        return new Response(null, {
                            status: 200,
                            headers: { Location: UPLOAD_SESSION_URL },
                        });
                    }
                    if (url === UPLOAD_SESSION_URL) {
                        return new Response(JSON.stringify({ id: "uploaded-1" }), { status: 200 });
                    }
                    if (init?.method === "DELETE") {
                        return new Response("cannot delete", { status: 500 });
                    }
                    return new Response(
                        JSON.stringify({
                            files: [
                                {
                                    id: "stale-1",
                                    createdTime: "2026-01-01T00:00:00.000Z",
                                    appProperties: { sycompBackup: "true" },
                                },
                            ],
                        }),
                        { status: 200 },
                    );
                }),
            }),
        ).rejects.toThrowError("Google Drive backup deletion failed with status 500.");
    });

    it("pins Vercel Serverless Functions to sin1 in vercel.json", () => {
        const vercelConfigPath = path.resolve(process.cwd(), "vercel.json");
        const config = JSON.parse(readFileSync(vercelConfigPath, "utf8")) as {
            $schema?: string;
            regions?: string[];
        };

        expect(config.$schema).toBe("https://openapi.vercel.sh/vercel.json");
        expect(config.regions).toEqual(["sin1"]);
    });
});
