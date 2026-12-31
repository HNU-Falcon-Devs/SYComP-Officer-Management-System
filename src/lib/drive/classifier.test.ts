import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
    DRIVE_ACTOR_ID_PROP,
    DRIVE_UPLOAD_NONCE_PROP,
    DriveServiceError,
} from "./adapter";
import {
    buildSafeDrivePreviewUrl,
    resolveDriveFolderPath,
    sanitizeDriveSegment,
    sanitizeUploadFilename,
    validateExternalDriveUrl,
    validateUploadFileDescriptor,
    verifyFileMagicBytes,
} from "./classifier";
import { signUploadIntentToken, verifyUploadIntentToken } from "./client";
import { GoogleDriveProvider } from "./google.provider";
import { buildDrivePermissionPayload } from "./permissions";

describe("Google Drive classifier, validation, intent tokens, and provider", () => {
    it("routes proposal attachments, event-linked docs, and unlinked general docs (BR-DOC-02)", () => {
        const proposalPath = resolveDriveFolderPath({
            academicTermName: "AY 2026-2027 - 1st Sem",
            academicTermCode: "AY2026-2027-S1",
            documentTypeSegment: "Communication Letters",
            documentTypeSlug: "communication-letters",
            eventTitle: "Tech Innovation Summit 2026",
            eventSlug: "tech-innovation-summit-2026",
            isProposal: true,
        });
        expect(proposalPath.segments).toEqual([
            "AY 2026-2027 - 1st Sem",
            "Proposals",
            "Tech Innovation Summit 2026",
        ]);
        expect(proposalPath.pathKey).toBe("ay2026-2027-s1/proposals/tech-innovation-summit-2026");

        const eventPath = resolveDriveFolderPath({
            academicTermName: "AY 2026-2027 - 1st Sem",
            academicTermCode: "AY2026-2027-S1",
            documentTypeSegment: "Communication Letters",
            documentTypeSlug: "communication-letters",
            eventTitle: "Tech Innovation Summit 2026",
            eventSlug: "tech-innovation-summit-2026",
            isProposal: false,
        });
        expect(eventPath.segments).toEqual([
            "AY 2026-2027 - 1st Sem",
            "Communication Letters",
            "Tech Innovation Summit 2026",
        ]);
        expect(eventPath.pathKey).toBe(
            "ay2026-2027-s1/communication-letters/tech-innovation-summit-2026",
        );

        const generalPath = resolveDriveFolderPath({
            academicTermName: "AY 2026-2027 - 1st Sem",
            academicTermCode: "AY2026-2027-S1",
            documentTypeSegment: "Minutes",
            documentTypeSlug: "minutes",
        });
        expect(generalPath.segments).toEqual(["AY 2026-2027 - 1st Sem", "Minutes", "General"]);
        expect(generalPath.pathKey).toBe("ay2026-2027-s1/minutes/general");
    });

    it("strips path traversal, separators, and control characters from segments and filenames", () => {
        expect(sanitizeDriveSegment("../../etc/passwd\x00")).not.toContain("..");
        expect(sanitizeDriveSegment("../../etc/passwd\x00")).not.toContain("/");
        expect(sanitizeDriveSegment("...   ")).toBe("Untitled");
        expect(sanitizeUploadFilename("C:\\fakepath\\../../letter..pdf\n")).toBe("letter.pdf");
    });

    it("enforces file extension, MIME allowlist, size limits, and double-extension attacks", () => {
        expect(
            validateUploadFileDescriptor({
                filename: "letter.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 1024,
                maxUploadSizeBytes: 15_728_640,
            }),
        ).toEqual({
            ok: true,
            sanitizedFilename: "letter.pdf",
            extension: ".pdf",
            canonicalMimeType: "application/pdf",
        });

        const oversize = validateUploadFileDescriptor({
            filename: "large.pdf",
            mimeType: "application/pdf",
            fileSizeBytes: 15_728_641,
            maxUploadSizeBytes: 15_728_640,
        });
        expect(oversize.ok).toBe(false);
        if (!oversize.ok) {
            expect(oversize.status).toBe(413);
            expect(oversize.code).toBe("FILE_TOO_LARGE");
        }

        for (const bad of [
            { filename: "payload.exe", mimeType: "application/x-msdownload" },
            { filename: "report.pdf.exe", mimeType: "application/pdf" },
            { filename: "xss.html", mimeType: "text/html" },
            { filename: "vector.svg", mimeType: "image/svg+xml" },
            { filename: "script.js", mimeType: "application/javascript" },
            { filename: "spoof.pdf", mimeType: "image/png" },
        ]) {
            const res = validateUploadFileDescriptor({
                ...bad,
                fileSizeBytes: 500,
                maxUploadSizeBytes: 15_728_640,
            });
            expect(res.ok).toBe(false);
        }
    });

    it("verifies file magic bytes and rejects spoofed headers", () => {
        expect(verifyFileMagicBytes(".pdf", Buffer.from("%PDF-1.7\n..."))).toBe(true);
        expect(verifyFileMagicBytes(".pdf", Buffer.from("MZ\x90\x00exe"))).toBe(false);

        expect(
            verifyFileMagicBytes(
                ".png",
                new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
            ),
        ).toBe(true);
        expect(verifyFileMagicBytes(".jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
        expect(verifyFileMagicBytes(".docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toBe(
            true,
        );
        expect(verifyFileMagicBytes(".xlsx", Buffer.from("not-a-zip"))).toBe(false);

        expect(verifyFileMagicBytes(".csv", Buffer.from("id,name\n2024-001,Ana"))).toBe(true);
        expect(verifyFileMagicBytes(".txt", Buffer.from("<script>alert(1)</script>"))).toBe(false);
        expect(verifyFileMagicBytes(".txt", Buffer.from("MZ\x90\x00"))).toBe(false);
        expect(verifyFileMagicBytes(".txt", new Uint8Array([0x41, 0x00, 0x42]))).toBe(false);
    });

    it("validates external Google Drive URLs strictly and builds safe preview URLs", () => {
        expect(
            validateExternalDriveUrl("https://docs.google.com/document/d/1234567890/edit").ok,
        ).toBe(true);
        expect(validateExternalDriveUrl("https://drive.google.com/file/d/abcDEF12345/view").ok).toBe(
            true,
        );
        expect(validateExternalDriveUrl("http://drive.google.com/file/d/abc/view").ok).toBe(false);
        expect(validateExternalDriveUrl("https://drive.google.com.evil.com/file/d/abc").ok).toBe(
            false,
        );
        expect(validateExternalDriveUrl("https://user:pass@drive.google.com/file/d/abc").ok).toBe(
            false,
        );
        expect(validateExternalDriveUrl("javascript:alert(1)").ok).toBe(false);

        expect(
            buildSafeDrivePreviewUrl({
                driveFileId: "1AbCdEfGhIjKlMnOpQr",
                webViewLink: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view",
                storageMode: "DRIVE_UPLOAD",
            }),
        ).toBe("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/preview");

        expect(
            buildSafeDrivePreviewUrl({
                driveFileId: "mock-file-12345678",
                webViewLink: "https://drive.google.com/file/d/mock-file-12345678/view",
                storageMode: "DRIVE_UPLOAD",
            }),
        ).toBeNull();
    });

    it("signs and verifies HMAC upload intent tokens and detects tampering/expiry", () => {
        const secret = "test-upload-intent-secret-at-least-32-chars";
        const now = 1_700_000_000_000;
        const token = signUploadIntentToken(
            {
                actorId: "actor-1",
                uploadNonce: "11111111-1111-4111-8111-111111111111",
                academicTermId: "term-1",
                documentTypeId: "type-1",
                eventId: null,
                meetingId: null,
                isProposalAttachment: false,
                title: "Test Document",
                initialStatus: "DRAFT",
                driveFolderCacheId: "cache-1",
                parentDriveFolderId: "folder-1",
                expectedFilename: "doc.pdf",
                expectedExtension: ".pdf",
                expectedMimeType: "application/pdf",
            },
            secret,
            now,
        );

        const valid = verifyUploadIntentToken(token, secret, now + 60_000);
        expect(valid.ok).toBe(true);
        if (valid.ok) {
            expect(valid.payload.actorId).toBe("actor-1");
            expect(valid.payload.uploadNonce).toBe("11111111-1111-4111-8111-111111111111");
            expect(valid.payload.parentDriveFolderId).toBe("folder-1");
        }

        // Tokens missing uploadNonce must be rejected even with a valid signature
        const legacyPayload = Buffer.from(
            JSON.stringify({
                actorId: "actor-1",
                academicTermId: "term-1",
                documentTypeId: "type-1",
                eventId: null,
                meetingId: null,
                isProposalAttachment: false,
                title: "Legacy Document",
                initialStatus: "DRAFT",
                driveFolderCacheId: "cache-1",
                parentDriveFolderId: "folder-1",
                expectedFilename: "doc.pdf",
                expectedExtension: ".pdf",
                expectedMimeType: "application/pdf",
                exp: now + 60_000,
            }),
            "utf8",
        ).toString("base64url");
        const legacySig = createHmac("sha256", secret).update(legacyPayload).digest("base64url");
        expect(verifyUploadIntentToken(`${legacyPayload}.${legacySig}`, secret, now + 1000).ok).toBe(
            false,
        );

        expect(verifyUploadIntentToken(`${token}x`, secret, now + 1000).ok).toBe(false);
        expect(verifyUploadIntentToken(token, "wrong-secret-0000000000000000000000", now).ok).toBe(
            false,
        );
        expect(verifyUploadIntentToken(token, secret, now + 16 * 60 * 1000).ok).toBe(false);
    });

    it("builds domain and unlisted permission payloads", () => {
        expect(
            buildDrivePermissionPayload({
                shareMode: "domain",
                universityEmailDomain: "HNU.EDU.PH",
            }),
        ).toEqual({
            type: "domain",
            domain: "hnu.edu.ph",
            role: "reader",
            allowFileDiscovery: false,
        });

        expect(
            buildDrivePermissionPayload({
                shareMode: "unlisted",
                universityEmailDomain: "hnu.edu.ph",
            }),
        ).toEqual({
            type: "anyone",
            role: "reader",
            allowFileDiscovery: false,
        });
    });

    it("executes GoogleDriveProvider OAuth2 refresh, resumable init, range check, and permissions via fetch", async () => {
        const calls: Array<{
            url: string;
            method: string;
            headers?: Record<string, string>;
            body?: string;
        }> = [];
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const parsed = new URL(url);
            const method = init?.method ?? "GET";
            const headersObj = Object.fromEntries(new Headers(init?.headers).entries());
            const body = typeof init?.body === "string" ? init.body : undefined;
            calls.push({ url, method, headers: headersObj, body });

            if (parsed.origin === "https://oauth2.googleapis.com" && parsed.pathname === "/token") {
                return new Response(
                    JSON.stringify({ access_token: "ya29.test-token", expires_in: 3600 }),
                    { status: 200 },
                );
            }
            if (
                parsed.origin === "https://www.googleapis.com" &&
                parsed.pathname === "/upload/drive/v3/files" &&
                parsed.searchParams.get("uploadType") === "resumable"
            ) {
                return new Response(null, {
                    status: 200,
                    headers: { Location: "https://www.googleapis.com/upload/session-xyz" },
                });
            }
            if (
                parsed.origin === "https://www.googleapis.com" &&
                parsed.pathname === "/drive/v3/files/file-abc" &&
                parsed.searchParams.get("alt") === "media"
            ) {
                return new Response(Buffer.from("%PDF-1.7"), { status: 206 });
            }
            if (
                parsed.origin === "https://www.googleapis.com" &&
                parsed.pathname === "/drive/v3/files/file-abc" &&
                parsed.searchParams.get("fields")?.includes("appProperties")
            ) {
                return new Response(
                    JSON.stringify({
                        id: "file-abc",
                        name: "letter.pdf",
                        mimeType: "application/pdf",
                        size: "2048",
                        parents: ["folder-123"],
                        webViewLink: "https://drive.google.com/file/d/file-abc/view",
                        trashed: false,
                        appProperties: {
                            [DRIVE_UPLOAD_NONCE_PROP]: "nonce-123",
                            [DRIVE_ACTOR_ID_PROP]: "u1",
                        },
                    }),
                    { status: 200 },
                );
            }
            if (
                parsed.origin === "https://www.googleapis.com" &&
                parsed.pathname === "/drive/v3/files/file-abc/permissions"
            ) {
                return new Response(JSON.stringify({ id: "perm-1" }), { status: 200 });
            }
            return new Response(JSON.stringify({ files: [{ id: "folder-123" }] }), { status: 200 });
        }) as unknown as typeof fetch;

        const provider = new GoogleDriveProvider({
            clientId: "cid",
            clientSecret: "csec",
            refreshToken: "rtok",
            rootFolderId: "root-1",
            fetchFn: fetchMock,
        });

        const folder = await provider.findOrCreateFolder("O'Brien Docs", "root-1");
        expect(folder).toEqual({ folderId: "folder-123", created: false });

        const resumable = await provider.createResumableUploadSession({
            actorId: "u1",
            uploadNonce: "nonce-123",
            parentFolderId: "folder-123",
            filename: "letter.pdf",
            mimeType: "application/pdf",
            fileSizeBytes: 2048,
            maxUploadSizeBytes: 15_728_640,
            origin: "https://oms.sycomp.org",
        });
        expect(resumable.uploadUrl).toBe("https://www.googleapis.com/upload/session-xyz");

        const meta = await provider.getFileMetadata("file-abc");
        expect(meta?.appProperties).toEqual({
            [DRIVE_UPLOAD_NONCE_PROP]: "nonce-123",
            [DRIVE_ACTOR_ID_PROP]: "u1",
        });

        const headerBytes = await provider.readFileHeaderBytes("file-abc", 8);
        expect(Buffer.from(headerBytes!).toString("utf8")).toBe("%PDF-1.7");

        await provider.setFilePermission("file-abc", {
            type: "domain",
            domain: "hnu.edu.ph",
            role: "reader",
            allowFileDiscovery: false,
        });

        // OAuth token endpoint should only have been called once due to in-memory token cache
        const oauthCalls = calls.filter((c) => {
            const parsed = new URL(c.url);
            return parsed.origin === "https://oauth2.googleapis.com" && parsed.pathname === "/token";
        });
        expect(oauthCalls).toHaveLength(1);
        const initCall = calls.find((c) => {
            const parsed = new URL(c.url);
            return (
                parsed.origin === "https://www.googleapis.com" &&
                parsed.pathname === "/upload/drive/v3/files" &&
                parsed.searchParams.get("uploadType") === "resumable"
            );
        });
        expect(initCall?.headers?.origin).toBe("https://oms.sycomp.org");
        expect(JSON.parse(initCall?.body ?? "{}")).toMatchObject({
            appProperties: {
                [DRIVE_UPLOAD_NONCE_PROP]: "nonce-123",
                [DRIVE_ACTOR_ID_PROP]: "u1",
            },
        });
    });

    it("logs sanitized upstream Google Drive API and OAuth errors without exposing secrets", async () => {
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const secretClient = "super-secret-client-value";
        const secretRefresh = "super-secret-refresh-token";
        const secretAccess = "ya29.secret-access-token";
        const longRawMessage = `Rate limit exceeded:\n   ${"x".repeat(220)} TAIL_SHOULD_TRUNCATE`;
        const expectedTruncated = longRawMessage.replace(/\s+/g, " ").trim().slice(0, 200);
        expect(expectedTruncated).toHaveLength(200);
        expect(expectedTruncated).not.toContain("TAIL_SHOULD_TRUNCATE");

        try {
            let driveAttempt = 0;
            const driveFailFetch = vi.fn(async (input: RequestInfo | URL) => {
                const parsed = new URL(String(input));
                if (parsed.origin === "https://oauth2.googleapis.com") {
                    return new Response(
                        JSON.stringify({ access_token: secretAccess, expires_in: 3600 }),
                        { status: 200 },
                    );
                }
                driveAttempt += 1;
                if (driveAttempt === 1) {
                    return new Response(
                        JSON.stringify({
                            error: {
                                code: 403,
                                status: "PERMISSION_DENIED",
                                message: "Google Drive API has not been used\nEnable it first.",
                                errors: [
                                    {
                                        reason: "accessNotConfigured",
                                        message: "Google Drive API has not been used\nEnable it first.",
                                    },
                                ],
                            },
                        }),
                        { status: 403 },
                    );
                }
                if (driveAttempt === 2) {
                    return new Response(
                        "<html><body>502 Bad Gateway raw-upstream-html</body></html>",
                        { status: 502, headers: { "Content-Type": "text/html" } },
                    );
                }
                return new Response(
                    JSON.stringify({
                        error: {
                            code: 429,
                            status: "RESOURCE_EXHAUSTED",
                            message: longRawMessage,
                            errors: [
                                {
                                    reason: "rateLimitExceeded",
                                    message: longRawMessage,
                                },
                            ],
                        },
                    }),
                    { status: 429 },
                );
            }) as unknown as typeof fetch;

            const driveProvider = new GoogleDriveProvider({
                clientId: "cid",
                clientSecret: secretClient,
                refreshToken: secretRefresh,
                rootFolderId: "root-12345678",
                fetchFn: driveFailFetch,
            });

            await expect(
                driveProvider.findOrCreateFolder("Proposals", "root-12345678"),
            ).rejects.toMatchObject({
                status: 502,
                code: "DRIVE_API_ERROR",
                message: "Failed to query Google Drive folders.",
            });

            await expect(
                driveProvider.findOrCreateFolder("Proposals", "root-12345678"),
            ).rejects.toMatchObject({
                status: 502,
                code: "DRIVE_API_ERROR",
                message: "Failed to query Google Drive folders.",
            });

            await expect(
                driveProvider.findOrCreateFolder("Proposals", "root-12345678"),
            ).rejects.toMatchObject({
                status: 502,
                code: "DRIVE_API_ERROR",
                message: "Failed to query Google Drive folders.",
            });

            const oauthFailFetch = vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({
                            error: "invalid_grant",
                            error_description: "Token has been expired or revoked.",
                        }),
                        { status: 400 },
                    ),
            ) as unknown as typeof fetch;

            const oauthProvider = new GoogleDriveProvider({
                clientId: "cid",
                clientSecret: secretClient,
                refreshToken: secretRefresh,
                rootFolderId: "root-12345678",
                fetchFn: oauthFailFetch,
            });

            await expect(
                oauthProvider.findOrCreateFolder("Proposals", "root-12345678"),
            ).rejects.toMatchObject({
                status: 502,
                code: "DRIVE_AUTH_FAILED",
                message: "Failed to refresh Google Drive access token.",
            });

            expect(errorSpy).toHaveBeenCalledTimes(4);
            expect(errorSpy).toHaveBeenNthCalledWith(1, "[google-drive] Upstream API error", {
                operation: "search_folder",
                status: 403,
                reason: "accessNotConfigured",
                message: "Google Drive API has not been used Enable it first.",
            });
            expect(errorSpy).toHaveBeenNthCalledWith(2, "[google-drive] Upstream API error", {
                operation: "search_folder",
                status: 502,
            });
            expect(errorSpy).toHaveBeenNthCalledWith(3, "[google-drive] Upstream API error", {
                operation: "search_folder",
                status: 429,
                reason: "rateLimitExceeded",
                message: expectedTruncated,
            });
            expect(errorSpy).toHaveBeenNthCalledWith(4, "[google-drive] Upstream API error", {
                operation: "oauth_token_refresh",
                status: 400,
                reason: "invalid_grant",
                message: "Token has been expired or revoked.",
            });

            const serialized = JSON.stringify(errorSpy.mock.calls);
            expect(serialized).not.toContain(secretClient);
            expect(serialized).not.toContain(secretRefresh);
            expect(serialized).not.toContain(secretAccess);
            expect(serialized).not.toContain("raw-upstream-html");
            expect(serialized).not.toContain("TAIL_SHOULD_TRUNCATE");
        } finally {
            errorSpy.mockRestore();
        }
    });

    it("preserves HTTP 409 conflict status on DriveServiceError without unsafe casts", () => {
        const err = new DriveServiceError(409, "DUPLICATE_DRIVE_FILE", "Already finalized.");
        expect(err.status).toBe(409);
        expect(err.code).toBe("DUPLICATE_DRIVE_FILE");
    });
});
