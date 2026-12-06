import { describe, expect, it, vi } from "vitest";
import { DriveServiceError } from "./adapter";
import { GoogleDriveProvider } from "./google.provider";

function makeProvider(fetchFn: typeof fetch, timeoutMs = 40) {
    return new GoogleDriveProvider({
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        refreshToken: "test-refresh-token",
        rootFolderId: "root-folder-1",
        fetchFn,
        timeoutMs,
    });
}

describe("GoogleDriveProvider", () => {
    it("caches OAuth tokens and verifies folders cleanly", async () => {
        const fetchMock = vi.fn<typeof fetch>(async (url) => {
            if (String(url).includes("oauth2.googleapis.com")) {
                return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3600 }), {
                    status: 200,
                });
            }
            return new Response(
                JSON.stringify({
                    id: "folder-1",
                    mimeType: "application/vnd.google-apps.folder",
                    trashed: false,
                }),
                { status: 200 },
            );
        });

        const provider = makeProvider(fetchMock);
        expect(await provider.verifyFolder("folder-1")).toBe(true);
        expect(await provider.verifyFolder("folder-1")).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("maps hung OAuth token refresh to 504 DRIVE_TIMEOUT", async () => {
        const fetchMock = vi.fn<typeof fetch>((_url, init) => {
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener(
                    "abort",
                    () => reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError")),
                    { once: true },
                );
            });
        });

        const provider = makeProvider(fetchMock, 25);
        await expect(provider.verifyFolder("folder-1")).rejects.toMatchObject({
            name: "DriveServiceError",
            status: 504,
            code: "DRIVE_TIMEOUT",
        } satisfies Partial<DriveServiceError>);
    });

    it("maps hung Drive API request to 504 DRIVE_TIMEOUT", async () => {
        const fetchMock = vi.fn<typeof fetch>((url, init) => {
            if (String(url).includes("oauth2.googleapis.com")) {
                return Promise.resolve(
                    new Response(JSON.stringify({ access_token: "tok-2", expires_in: 3600 }), {
                        status: 200,
                    }),
                );
            }
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener(
                    "abort",
                    () => reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError")),
                    { once: true },
                );
            });
        });

        const provider = makeProvider(fetchMock, 25);
        await expect(provider.getFileMetadata("file-1")).rejects.toMatchObject({
            name: "DriveServiceError",
            status: 504,
            code: "DRIVE_TIMEOUT",
        } satisfies Partial<DriveServiceError>);
    });
});
