import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbConnection } from "@/db";
import {
    academicTerms,
    auditLogs,
    documents,
    documentTypes,
    driveFolderCache,
    events,
    meetings,
    officerAppointments,
    rateLimitBuckets,
    userSessions,
    users,
} from "@/db/schema";
import { seedDatabase } from "@/db/seed";
import { hashPassword, normalizeDefaultPassword } from "@/lib/auth/password";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import {
    DriveServiceError,
    getMockDriveProvider,
    setDriveProviderOverrideForTest,
    type DriveProvider,
} from "@/lib/drive/adapter";
import { cleanupOrphanedDriveFile, ensureDriveFolderHierarchy } from "@/lib/drive/client";
import { resolveDriveFolderPath } from "@/lib/drive/classifier";

const cookieJar = vi.hoisted(() => ({
    value: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({
        get: (name: string) =>
            name === SESSION_COOKIE_NAME && cookieJar.value
                ? { name, value: cookieJar.value }
                : undefined,
    }),
}));

import { GET as documentByIdGet, PATCH as documentByIdPatch } from "./[id]/route";
import { POST as externalPost } from "./external/route";
import { PUT as mockUploadPut } from "./mock-upload/route";
import { GET as documentsGet } from "./route";
import { POST as uploadFinalizePost } from "./upload-finalize/route";
import { POST as uploadInitPost } from "./upload-init/route";

const directUrl = process.env.DIRECT_DATABASE_URL;

function makeJsonRequest(
    path: string,
    method: "GET" | "POST" | "PATCH",
    body?: unknown,
    options?: { origin?: string | null },
) {
    const headers = new Headers();
    if (body !== undefined) {
        headers.set("content-type", "application/json");
    }
    if (options?.origin !== null && method !== "GET") {
        headers.set("origin", options?.origin ?? "http://localhost:3000");
    }
    return new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

function makePutBinaryRequest(
    path: string,
    bytes: Uint8Array,
    contentType: string,
    options?: { origin?: string | null },
) {
    const headers = new Headers();
    headers.set("content-type", contentType);
    if (options?.origin !== null) {
        headers.set("origin", options?.origin ?? "http://localhost:3000");
    }
    return new Request(`http://localhost:3000${path}`, {
        method: "PUT",
        headers,
        body: Buffer.from(bytes),
    });
}

describe.skipIf(!directUrl)("M4A Google Drive & Documents routes (local Supabase)", () => {
    let conn: DbConnection;
    const createdUserIds: string[] = [];
    const createdDocumentIds: string[] = [];
    const createdFolderCacheIds: string[] = [];
    const createdRateLimitKeys: string[] = [];

    let activeTermId = "";
    let activeTermCode = "";
    let activeTermName = "";
    let commLetterTypeId = "";

    beforeAll(async () => {
        await seedDatabase(directUrl!);
        conn = createDb(directUrl!, { max: 2 });

        const [activeTerm] = await conn.db
            .select({
                id: academicTerms.id,
                code: academicTerms.code,
                name: academicTerms.name,
            })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1);

        if (!activeTerm) {
            throw new Error("Expected an ACTIVE academic term for M4A Documents integration tests.");
        }
        activeTermId = activeTerm.id;
        activeTermCode = activeTerm.code;
        activeTermName = activeTerm.name;

        const [docType] = await conn.db
            .select({ id: documentTypes.id })
            .from(documentTypes)
            .where(eq(documentTypes.slug, "communication-letters"))
            .limit(1);

        if (!docType) {
            throw new Error("Expected seeded communication-letters document type.");
        }
        commLetterTypeId = docType.id;
    });

    beforeEach(() => {
        cookieJar.value = undefined;
        const mockDrive = getMockDriveProvider();
        mockDrive.reset("mock-root-folder");
        setDriveProviderOverrideForTest(mockDrive);
    });

    afterAll(async () => {
        setDriveProviderOverrideForTest(null);
        if (createdDocumentIds.length > 0) {
            await conn.db.delete(documents).where(inArray(documents.id, createdDocumentIds));
        }
        if (createdFolderCacheIds.length > 0) {
            await conn.db
                .delete(driveFolderCache)
                .where(inArray(driveFolderCache.id, createdFolderCacheIds));
        }
        if (createdRateLimitKeys.length > 0) {
            await conn.db
                .delete(rateLimitBuckets)
                .where(inArray(rateLimitBuckets.key, createdRateLimitKeys));
        }
        if (createdUserIds.length > 0) {
            await conn.db
                .delete(userSessions)
                .where(inArray(userSessions.userId, createdUserIds));
        }
        await conn.client.end();
    });

    async function createTestUser(
        role: "SUPER_ADMIN" | "EXECUTIVE" | "OFFICER" | "MEMBER",
        status: "ACTIVE" | "DISABLED" | "NEEDS_REVIEW" = "ACTIVE",
    ) {
        const studentId = `M4D-${randomUUID().slice(0, 8).toUpperCase()}`;
        const lastName = "Navarro";
        const passwordHash = await hashPassword(normalizeDefaultPassword(lastName, studentId));
        const [user] = await conn.db
            .insert(users)
            .values({
                studentIdNumber: studentId,
                firstName: "DriveTest",
                lastName,
                fullName: `DriveTest ${studentId}`,
                universityEmail: `${studentId.toLowerCase()}@hnu.edu.ph`,
                emailVerifiedAt: new Date(),
                passwordHash,
                mustChangePassword: false,
                systemRole: role,
                accountStatus: status,
                disabledAt: status === "DISABLED" ? new Date() : null,
            })
            .returning();

        createdUserIds.push(user.id);

        if (role === "OFFICER" || role === "EXECUTIVE") {
            await conn.db.insert(officerAppointments).values({
                userId: user.id,
                academicTermId: activeTermId,
                positionTitle: role === "EXECUTIVE" ? "VP Internal" : "Secretary",
                grantedSystemRole: role,
                isCurrent: true,
                appointedBy: user.id,
            });
        }

        const session = await createSession(conn.db, {
            userId: user.id,
            roleTierSnapshot: role,
        });
        return { user, token: session.token };
    }

    async function createTestEvent(
        creatorId: string,
        options?: {
            termId?: string;
            status?: "DRAFT" | "PENDING_REVIEW" | "APPROVED" | "PUBLISHED" | "COMPLETED";
            title?: string;
        },
    ) {
        const slug = `m4d-event-${randomUUID().slice(0, 8)}`;
        const status = options?.status ?? "PUBLISHED";
        const now = new Date();
        const [eventRow] = await conn.db
            .insert(events)
            .values({
                academicTermId: options?.termId ?? activeTermId,
                title: options?.title ?? `M4D Event ${slug}`,
                slug,
                descriptionHtml: "<p>Event description</p>",
                venue:
                    status === "PUBLISHED" || status === "COMPLETED"
                        ? "HNU Main Auditorium"
                        : null,
                publicSummary:
                    status === "PUBLISHED" || status === "COMPLETED"
                        ? "Synthetic test event summary."
                        : null,
                startAt: now,
                endAt: new Date(now.getTime() + 3_600_000),
                status,
                createdBy: creatorId,
                publishedBy: status === "PUBLISHED" || status === "COMPLETED" ? creatorId : null,
                publishedAt: status === "PUBLISHED" || status === "COMPLETED" ? now : null,
                completedBy: status === "COMPLETED" ? creatorId : null,
                completedAt: status === "COMPLETED" ? now : null,
            })
            .returning();
        return eventRow;
    }

    async function runThreePhaseUpload(
        token: string,
        initPayload: Record<string, unknown>,
        fileBytes: Uint8Array,
    ) {
        cookieJar.value = token;
        const initRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", initPayload),
        );
        const initJson = (await initRes.json()) as {
            data?: {
                uploadUrl: string;
                uploadIntentToken: string;
                folderCacheId: string;
                drivePathDisplay: string;
            };
            error?: { code: string; message: string };
        };
        if (!initRes.ok || !initJson.data) {
            return {
                stage: "init" as const,
                status: initRes.status,
                driveFileId: undefined,
                document: undefined,
                error: initJson.error,
            };
        }
        createdFolderCacheIds.push(initJson.data.folderCacheId);

        const putRes = await mockUploadPut(
            makePutBinaryRequest(
                initJson.data.uploadUrl,
                fileBytes,
                String(initPayload.mimeType),
            ),
        );
        const putJson = (await putRes.json()) as {
            data?: { id: string };
            error?: { code: string; message: string };
        };
        if (!putRes.ok || !putJson.data) {
            return {
                stage: "put" as const,
                status: putRes.status,
                driveFileId: undefined,
                document: undefined,
                error: putJson.error,
            };
        }

        const finalizeRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: putJson.data.id,
                uploadIntentToken: initJson.data.uploadIntentToken,
                ...(initPayload.breakGlass ? { breakGlass: initPayload.breakGlass } : {}),
                ...(initPayload.reason ? { reason: initPayload.reason } : {}),
            }),
        );
        const finalizeJson = (await finalizeRes.json()) as {
            data?: { document: { id: string; driveFileId: string; drivePathDisplay: string; status: string } };
            error?: { code: string; message: string };
        };
        if (finalizeRes.ok && finalizeJson.data?.document) {
            createdDocumentIds.push(finalizeJson.data.document.id);
        }
        return {
            stage: "finalize" as const,
            status: finalizeRes.status,
            initData: initJson.data,
            driveFileId: putJson.data.id,
            document: finalizeJson.data?.document,
            error: finalizeJson.error,
        };
    }

    it("AC-09: executes 3-phase upload routing for proposal, event-linked, and general docs + domain permissions", async () => {
        const officer = await createTestUser("OFFICER");
        const eventRow = await createTestEvent(officer.user.id, {
            status: "DRAFT",
            title: "Tech Summit 2026",
        });

        // 1. Proposal attachment -> Term / Proposals / Event
        const proposalRes = await runThreePhaseUpload(
            officer.token,
            {
                title: "Tech Summit Proposal PDF",
                documentTypeId: commLetterTypeId,
                eventId: eventRow.id,
                isProposalAttachment: true,
                initialStatus: "DRAFT",
                filename: "proposal.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 128,
            },
            Buffer.from("%PDF-1.7\nProposal content"),
        );
        expect(proposalRes.status).toBe(201);
        expect(proposalRes.document?.drivePathDisplay).toBe(
            `${activeTermName} / Proposals / Tech Summit 2026`,
        );

        // Verify domain permission applied on Drive
        const mockDrive = getMockDriveProvider();
        const perms = mockDrive.getFilePermissions(proposalRes.driveFileId!);
        expect(perms).toEqual([
            {
                type: "domain",
                domain: process.env.UNIVERSITY_EMAIL_DOMAIN?.toLowerCase() ?? "hnu.edu.ph",
                role: "reader",
                allowFileDiscovery: false,
            },
        ]);

        // 2. Event-linked non-proposal doc -> Term / DocumentType / Event
        const eventDocRes = await runThreePhaseUpload(
            officer.token,
            {
                title: "Venue Request Letter",
                documentTypeId: commLetterTypeId,
                eventId: eventRow.id,
                isProposalAttachment: false,
                initialStatus: "FOR_REVIEW",
                filename: "venue-letter.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 96,
            },
            Buffer.from("%PDF-1.7\nVenue letter"),
        );
        expect(eventDocRes.status).toBe(201);
        expect(eventDocRes.document?.drivePathDisplay).toBe(
            `${activeTermName} / Communication Letters / Tech Summit 2026`,
        );

        // 3. Unlinked general doc -> Term / DocumentType / General
        const generalDocRes = await runThreePhaseUpload(
            officer.token,
            {
                title: "General Partnership Letter",
                documentTypeId: commLetterTypeId,
                isProposalAttachment: false,
                initialStatus: "DRAFT",
                filename: "partner.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 80,
            },
            Buffer.from("%PDF-1.7\nGeneral"),
        );
        expect(generalDocRes.status).toBe(201);
        expect(generalDocRes.document?.drivePathDisplay).toBe(
            `${activeTermName} / Communication Letters / General`,
        );
    });

    it("recovers from trashed cached Drive folders and handles concurrent ensureDriveFolderHierarchy cleanly", async () => {
        const mockDrive = getMockDriveProvider();
        const uniqueSlug = `m4d-race-${randomUUID().slice(0, 8)}`;
        const resolved = resolveDriveFolderPath({
            academicTermName: activeTermName,
            academicTermCode: activeTermCode,
            documentTypeSegment: `Type ${uniqueSlug}`,
            documentTypeSlug: uniqueSlug,
        });

        const [first, second] = await Promise.all([
            ensureDriveFolderHierarchy(conn.db, mockDrive, {
                academicTermId: activeTermId,
                path: resolved,
            }),
            ensureDriveFolderHierarchy(conn.db, mockDrive, {
                academicTermId: activeTermId,
                path: resolved,
            }),
        ]);
        createdFolderCacheIds.push(first.folderCacheId);
        expect(first.driveFolderId).toBe(second.driveFolderId);

        // Trash the cached folder and verify self-healing recreates a fresh Drive folder ID
        mockDrive.trashFolder(first.driveFolderId);
        const healed = await ensureDriveFolderHierarchy(conn.db, mockDrive, {
            academicTermId: activeTermId,
            path: resolved,
        });
        expect(healed.folderCacheId).toBe(first.folderCacheId);
        expect(healed.driveFolderId).not.toBe(first.driveFolderId);
    });

    it("BR-DOC-03: cleans up orphaned Drive files on signature mismatch or DB/permission error and audits cleanup failures", async () => {
        const officer = await createTestUser("OFFICER");
        const mockDrive = getMockDriveProvider();

        // Spoofed MZ executable renamed to .pdf
        const spoofed = await runThreePhaseUpload(
            officer.token,
            {
                title: "Spoofed Executable",
                documentTypeId: commLetterTypeId,
                filename: "malicious.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            },
            Buffer.from("MZ\x90\x00not-a-pdf"),
        );
        expect(spoofed.stage).toBe("finalize");
        expect(spoofed.status).toBe(400);
        expect(spoofed.error?.code).toBe("INVALID_FILE_SIGNATURE");
        expect(mockDrive.hasFile(spoofed.driveFileId!)).toBe(false);

        // Simulate Drive permission failure followed by cleanup failure -> logs DOCUMENT_ORPHAN_CLEANUP_FAILED
        mockDrive.setFailureHooks({ failSetPermissionOnce: true, failDeleteOnce: true });
        const failedCleanup = await runThreePhaseUpload(
            officer.token,
            {
                title: "Cleanup Audit Test",
                documentTypeId: commLetterTypeId,
                filename: "valid.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            },
            Buffer.from("%PDF-1.7\nValid PDF"),
        );
        expect(failedCleanup.status).toBe(502);

        const [cleanupAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.actorId, officer.user.id),
                    eq(auditLogs.action, "DOCUMENT_ORPHAN_CLEANUP_FAILED"),
                ),
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(1);
        expect(cleanupAudit).toBeDefined();
    });

    it("enforces mock-upload session authentication, ownership, and production disablement", async () => {
        const officerA = await createTestUser("OFFICER");
        const officerB = await createTestUser("OFFICER");
        const member = await createTestUser("MEMBER");

        cookieJar.value = officerA.token;
        const initRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Mock Auth Test",
                documentTypeId: commLetterTypeId,
                filename: "doc.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 32,
            }),
        );
        const initJson = (await initRes.json()) as {
            data: { uploadUrl: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initJson.data.folderCacheId);

        // Unauthenticated -> 401
        cookieJar.value = undefined;
        const unauthPut = await mockUploadPut(
            makePutBinaryRequest(initJson.data.uploadUrl, Buffer.from("%PDF-1.7"), "application/pdf"),
        );
        expect(unauthPut.status).toBe(401);

        // Member -> 403
        cookieJar.value = member.token;
        const memberPut = await mockUploadPut(
            makePutBinaryRequest(initJson.data.uploadUrl, Buffer.from("%PDF-1.7"), "application/pdf"),
        );
        expect(memberPut.status).toBe(403);

        // Different officer -> 403
        cookieJar.value = officerB.token;
        const otherPut = await mockUploadPut(
            makePutBinaryRequest(initJson.data.uploadUrl, Buffer.from("%PDF-1.7"), "application/pdf"),
        );
        expect(otherPut.status).toBe(403);

        // Missing Origin -> 403
        cookieJar.value = officerA.token;
        const noOriginPut = await mockUploadPut(
            makePutBinaryRequest(initJson.data.uploadUrl, Buffer.from("%PDF-1.7"), "application/pdf", {
                origin: null,
            }),
        );
        expect(noOriginPut.status).toBe(403);

        // Production env -> 404
        vi.stubEnv("NODE_ENV", "production");
        try {
            const prodPut = await mockUploadPut(
                makePutBinaryRequest(
                    initJson.data.uploadUrl,
                    Buffer.from("%PDF-1.7"),
                    "application/pdf",
                ),
            );
            expect(prodPut.status).toBe(404);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("supports POST /api/documents/external and enforces schema parent/URL constraints", async () => {
        const officer = await createTestUser("OFFICER");
        cookieJar.value = officer.token;

        const validRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Constitution Draft Google Doc",
                documentTypeId: commLetterTypeId,
                initialStatus: "FOR_REVIEW",
                webViewLink: "https://docs.google.com/document/d/1AbCdEfGhIjK/edit",
            }),
        );
        expect(validRes.status).toBe(201);
        const validJson = (await validRes.json()) as {
            data: { document: { id: string; storageMode: string; driveFileId: string | null } };
        };
        createdDocumentIds.push(validJson.data.document.id);
        expect(validJson.data.document.storageMode).toBe("EXTERNAL_LINK");
        expect(validJson.data.document.driveFileId).toBeNull();

        // Non-Google-Drive URL -> 400
        const badUrlRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Evil Link",
                documentTypeId: commLetterTypeId,
                webViewLink: "https://example.com/phishing.pdf",
            }),
        );
        expect(badUrlRes.status).toBe(400);

        // Proposal attachment without eventId -> 400
        const badProposalRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Orphan Proposal",
                documentTypeId: commLetterTypeId,
                isProposalAttachment: true,
                webViewLink: "https://drive.google.com/file/d/1AbCdEfGhIjK/view",
            }),
        );
        expect(badProposalRes.status).toBe(400);

        // Both eventId and meetingId -> 400
        const bothParentsRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Dual Parent",
                documentTypeId: commLetterTypeId,
                eventId: randomUUID(),
                meetingId: randomUUID(),
                webViewLink: "https://drive.google.com/file/d/1AbCdEfGhIjK/view",
            }),
        );
        expect(bothParentsRes.status).toBe(400);
    });

    it("enforces SEC-TEST-01 (MEMBER 403), Officer vs Executive transitions, CLOSED term 409, and SUPER_ADMIN break-glass", async () => {
        const member = await createTestUser("MEMBER");
        const officer = await createTestUser("OFFICER");
        const executive = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");

        // Officer registers an external document
        cookieJar.value = officer.token;
        const createRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Workflow Lifecycle Doc",
                documentTypeId: commLetterTypeId,
                initialStatus: "DRAFT",
                webViewLink: "https://drive.google.com/file/d/1LifecycleDocId/view",
            }),
        );
        expect(createRes.status).toBe(201);
        const docId = ((await createRes.json()) as { data: { document: { id: string } } }).data
            .document.id;
        createdDocumentIds.push(docId);

        // MEMBER blocked across all documents endpoints (403)
        cookieJar.value = member.token;
        expect((await documentsGet(makeJsonRequest("/api/documents", "GET"))).status).toBe(403);
        expect(
            (
                await documentByIdGet(makeJsonRequest(`/api/documents/${docId}`, "GET"), {
                    params: Promise.resolve({ id: docId }),
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await externalPost(
                    makeJsonRequest("/api/documents/external", "POST", {
                        title: "Blocked",
                        documentTypeId: commLetterTypeId,
                        webViewLink: "https://drive.google.com/file/d/1AbCdEfGhIjK/view",
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "FOR_REVIEW" }),
                    { params: Promise.resolve({ id: docId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await uploadFinalizePost(
                    makeJsonRequest("/api/documents/upload-finalize", "POST", {
                        driveFileId: "mock-file-unauth",
                        uploadIntentToken: "bogus.token",
                    }),
                )
            ).status,
        ).toBe(403);

        // Officer moves DRAFT -> FOR_REVIEW -> SUBMITTED, but cannot APPROVE (403)
        cookieJar.value = officer.token;
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "FOR_REVIEW" }),
                    { params: Promise.resolve({ id: docId }) },
                )
            ).status,
        ).toBe(200);
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "SUBMITTED" }),
                    { params: Promise.resolve({ id: docId }) },
                )
            ).status,
        ).toBe(200);
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "APPROVED" }),
                    { params: Promise.resolve({ id: docId }) },
                )
            ).status,
        ).toBe(403);

        // Executive approves -> sets approvedBy/approvedAt + audit log
        cookieJar.value = executive.token;
        const approveRes = await documentByIdPatch(
            makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "APPROVED" }),
            { params: Promise.resolve({ id: docId }) },
        );
        expect(approveRes.status).toBe(200);
        const approvedDto = (
            (await approveRes.json()) as {
                data: {
                    document: {
                        status: string;
                        approvedBy: { id: string } | null;
                        approvedAt: string | null;
                    };
                };
            }
        ).data.document;
        expect(approvedDto.status).toBe("APPROVED");
        expect(approvedDto.approvedBy?.id).toBe(executive.user.id);
        expect(approvedDto.approvedAt).toBeTruthy();

        // Renaming an already-APPROVED document preserves original approvedBy & approvedAt
        cookieJar.value = superAdmin.token;
        const renameApprovedRes = await documentByIdPatch(
            makeJsonRequest(`/api/documents/${docId}`, "PATCH", {
                title: "Workflow Lifecycle Doc (Final Title)",
                breakGlass: true,
                reason: "Standardizing title format after Executive approval.",
            }),
            { params: Promise.resolve({ id: docId }) },
        );
        expect(renameApprovedRes.status).toBe(200);
        const renamedApprovedDto = (
            (await renameApprovedRes.json()) as {
                data: {
                    document: {
                        title: string;
                        approvedBy: { id: string } | null;
                        approvedAt: string | null;
                    };
                };
            }
        ).data.document;
        expect(renamedApprovedDto.title).toBe("Workflow Lifecycle Doc (Final Title)");
        expect(renamedApprovedDto.approvedBy?.id).toBe(executive.user.id);
        expect(renamedApprovedDto.approvedAt).toBe(approvedDto.approvedAt);

        // SUPER_ADMIN archiving requires breakGlass + >= 10 char reason
        cookieJar.value = superAdmin.token;
        const noBgRes = await documentByIdPatch(
            makeJsonRequest(`/api/documents/${docId}`, "PATCH", { status: "ARCHIVED" }),
            { params: Promise.resolve({ id: docId }) },
        );
        expect(noBgRes.status).toBe(400);

        const withBgRes = await documentByIdPatch(
            makeJsonRequest(`/api/documents/${docId}`, "PATCH", {
                status: "ARCHIVED",
                breakGlass: true,
                reason: "Archiving superseded document per President directive.",
            }),
            { params: Promise.resolve({ id: docId }) },
        );
        expect(withBgRes.status).toBe(200);

        // Archived document is terminal -> 409
        const afterArchiveRes = await documentByIdPatch(
            makeJsonRequest(`/api/documents/${docId}`, "PATCH", {
                title: "Mutate Archived",
                breakGlass: true,
                reason: "Testing archived lock immutability.",
            }),
            { params: Promise.resolve({ id: docId }) },
        );
        expect(afterArchiveRes.status).toBe(409);

        // CLOSED academic term permanently returns 409 RESOURCE_LOCKED even for SUPER_ADMIN break-glass
        const closedCode = `M4D-CLOSED-${randomUUID().slice(0, 8)}`;
        const [closedTerm] = await conn.db
            .insert(academicTerms)
            .values({
                code: closedCode,
                name: `Closed Term ${closedCode}`,
                startDate: "2025-08-01",
                endDate: "2025-12-20",
                status: "CLOSED",
                closedAt: new Date(),
                createdBy: superAdmin.user.id,
            })
            .returning();

        const closedEvent = await createTestEvent(executive.user.id, {
            termId: closedTerm.id,
            status: "PUBLISHED",
        });

        cookieJar.value = executive.token;
        const lockedExternalRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Blocked Closed Term Doc",
                documentTypeId: commLetterTypeId,
                eventId: closedEvent.id,
                webViewLink: "https://drive.google.com/file/d/1ClosedTermDoc/view",
            }),
        );
        expect(lockedExternalRes.status).toBe(409);

        cookieJar.value = superAdmin.token;
        const bgClosedRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Historical Addendum",
                documentTypeId: commLetterTypeId,
                eventId: closedEvent.id,
                webViewLink: "https://drive.google.com/file/d/1ClosedTermDoc/view",
                breakGlass: true,
                reason: "Adding late signed archival addendum to closed semester.",
            }),
        );
        expect(bgClosedRes.status).toBe(409);
        expect(await bgClosedRes.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });

        // SUPER_ADMIN break-glass on an UNLOCKED document succeeds and records break_glass: true
        const [bgAudit] = await conn.db
            .select()
            .from(auditLogs)
            .where(
                and(
                    eq(auditLogs.entityType, "document"),
                    eq(auditLogs.entityId, docId),
                    eq(auditLogs.action, "DOCUMENT_ARCHIVED"),
                ),
            )
            .limit(1);
        expect(bgAudit).toBeDefined();
        expect((bgAudit.afterState as Record<string, unknown> | null)?.break_glass).toBe(true);
    });

    it("cleans up uploaded Drive file when meeting transitions to COMPLETED before upload-finalize commit (BR-DOC-03)", async () => {
        const officer = await createTestUser("OFFICER");
        const executive = await createTestUser("EXECUTIVE");

        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Race Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "ONGOING",
                createdBy: executive.user.id,
            })
            .returning();

        cookieJar.value = officer.token;
        const initRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Mid-flight Lock Test PDF",
                documentTypeId: commLetterTypeId,
                meetingId: meeting.id,
                filename: "race.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initRes.status).toBe(200);
        const initJson = (await initRes.json()) as {
            data: { uploadUrl: string; uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initJson.data.folderCacheId);

        const putRes = await mockUploadPut(
            makePutBinaryRequest(
                initJson.data.uploadUrl,
                Buffer.from("%PDF-1.7\nRace"),
                "application/pdf",
            ),
        );
        expect(putRes.status).toBe(200);
        const driveFileId = ((await putRes.json()) as { data: { id: string } }).data.id;
        const mockDrive = getMockDriveProvider();
        expect(mockDrive.hasFile(driveFileId)).toBe(true);

        // Meeting completes before finalize runs
        await conn.db
            .update(meetings)
            .set({ status: "COMPLETED", completedAt: new Date() })
            .where(eq(meetings.id, meeting.id));

        const finRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId,
                uploadIntentToken: initJson.data.uploadIntentToken,
            }),
        );
        expect(finRes.status).toBe(409);
        expect(await finRes.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });
        expect(mockDrive.hasFile(driveFileId)).toBe(false);

        const [orphanDoc] = await conn.db
            .select({ id: documents.id })
            .from(documents)
            .where(eq(documents.driveFileId, driveFileId))
            .limit(1);
        expect(orphanDoc).toBeUndefined();
    });

    it("enforces CSRF Origin check and 429 rate limiting on upload endpoints", async () => {
        const officer = await createTestUser("OFFICER");
        cookieJar.value = officer.token;
        createdRateLimitKeys.push(`doc:external:user:${officer.user.id}`);

        const noOrigin = await externalPost(
            makeJsonRequest(
                "/api/documents/external",
                "POST",
                {
                    title: "CSRF Test",
                    documentTypeId: commLetterTypeId,
                    webViewLink: "https://drive.google.com/file/d/1CsrfTest/view",
                },
                { origin: null },
            ),
        );
        expect(noOrigin.status).toBe(403);

        // Pre-fill rate limit bucket to 30 to verify 429 + Retry-After
        await conn.db.insert(rateLimitBuckets).values({
            key: `doc:external:user:${officer.user.id}`,
            count: 30,
            windowExpiresAt: new Date(Date.now() + 60_000),
            updatedAt: new Date(),
        });

        const limitedRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Rate Limited",
                documentTypeId: commLetterTypeId,
                webViewLink: "https://drive.google.com/file/d/1RateLimit/view",
            }),
        );
        expect(limitedRes.status).toBe(429);
        expect(limitedRes.headers.get("Retry-After")).toBeTruthy();
    });

    it("rejects foreign-parent files and Drive folders with 400 INVALID_DRIVE_PARENT without deleting them, even on a COMPLETED meeting", async () => {
        const officer = await createTestUser("OFFICER");
        const executive = await createTestUser("EXECUTIVE");
        const mockDrive = getMockDriveProvider();

        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Parent Check Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "ONGOING",
                createdBy: executive.user.id,
            })
            .returning();

        cookieJar.value = officer.token;
        const initRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Parent Validation Doc",
                documentTypeId: commLetterTypeId,
                meetingId: meeting.id,
                filename: "parent-check.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initRes.status).toBe(200);
        const initJson = (await initRes.json()) as {
            data: { uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initJson.data.folderCacheId);

        const [folderCacheRow] = await conn.db
            .select({ driveFolderId: driveFolderCache.driveFolderId })
            .from(driveFolderCache)
            .where(eq(driveFolderCache.id, initJson.data.folderCacheId))
            .limit(1);
        expect(folderCacheRow).toBeDefined();

        const foreignParentFileId = mockDrive.seedFileForTest({
            name: "foreign.pdf",
            mimeType: "application/pdf",
            size: 64,
            parents: ["foreign-folder-id"],
            headerBytes: Buffer.from("%PDF-1.7\nForeign"),
        });
        const folderMimeFileId = mockDrive.seedFileForTest({
            name: "Spoofed Folder",
            mimeType: "application/vnd.google-apps.folder",
            size: 64,
            parents: [folderCacheRow.driveFolderId],
            headerBytes: Buffer.from("%PDF-1.7\nFolder"),
        });

        const foreignRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: foreignParentFileId,
                uploadIntentToken: initJson.data.uploadIntentToken,
            }),
        );
        expect(foreignRes.status).toBe(400);
        expect(await foreignRes.json()).toMatchObject({ error: { code: "INVALID_DRIVE_PARENT" } });
        expect(mockDrive.hasFile(foreignParentFileId)).toBe(true);

        const folderRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: folderMimeFileId,
                uploadIntentToken: initJson.data.uploadIntentToken,
            }),
        );
        expect(folderRes.status).toBe(400);
        expect(await folderRes.json()).toMatchObject({ error: { code: "INVALID_DRIVE_PARENT" } });
        expect(mockDrive.hasFile(folderMimeFileId)).toBe(true);

        // Even after the meeting transitions to COMPLETED, parent/folder validation fires before cleanup arming
        await conn.db
            .update(meetings)
            .set({ status: "COMPLETED", completedAt: new Date() })
            .where(eq(meetings.id, meeting.id));

        const lockedForeignRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: foreignParentFileId,
                uploadIntentToken: initJson.data.uploadIntentToken,
            }),
        );
        expect(lockedForeignRes.status).toBe(400);
        expect(await lockedForeignRes.json()).toMatchObject({
            error: { code: "INVALID_DRIVE_PARENT" },
        });
        expect(mockDrive.hasFile(foreignParentFileId)).toBe(true);

        const lockedFolderRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: folderMimeFileId,
                uploadIntentToken: initJson.data.uploadIntentToken,
            }),
        );
        expect(lockedFolderRes.status).toBe(400);
        expect(await lockedFolderRes.json()).toMatchObject({
            error: { code: "INVALID_DRIVE_PARENT" },
        });
        expect(mockDrive.hasFile(folderMimeFileId)).toBe(true);
    });

    it("serializes concurrent upload-finalize retries for the same driveFileId to 201 + 409 DUPLICATE_DRIVE_FILE without deleting the file", async () => {
        const officer = await createTestUser("OFFICER");
        const mockDrive = getMockDriveProvider();

        cookieJar.value = officer.token;
        const initRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Concurrent Finalize Retry PDF",
                documentTypeId: commLetterTypeId,
                filename: "concurrent.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initRes.status).toBe(200);
        const initJson = (await initRes.json()) as {
            data: { uploadUrl: string; uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initJson.data.folderCacheId);

        const putRes = await mockUploadPut(
            makePutBinaryRequest(
                initJson.data.uploadUrl,
                Buffer.from("%PDF-1.7\nConcurrent"),
                "application/pdf",
            ),
        );
        expect(putRes.status).toBe(200);
        const driveFileId = ((await putRes.json()) as { data: { id: string } }).data.id;

        const [resA, resB] = await Promise.all([
            uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId,
                    uploadIntentToken: initJson.data.uploadIntentToken,
                }),
            ),
            uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId,
                    uploadIntentToken: initJson.data.uploadIntentToken,
                }),
            ),
        ]);

        const responses = [
            { status: resA.status, body: (await resA.json()) as Record<string, unknown> },
            { status: resB.status, body: (await resB.json()) as Record<string, unknown> },
        ];
        const sortedStatuses = responses.map((r) => r.status).sort((a, b) => a - b);
        expect(sortedStatuses).toEqual([201, 409]);

        const createdResp = responses.find((r) => r.status === 201);
        const createdDoc = (createdResp?.body.data as { document?: { id: string } } | undefined)
            ?.document;
        expect(createdDoc?.id).toBeTruthy();
        createdDocumentIds.push(createdDoc!.id);

        const dupResp = responses.find((r) => r.status === 409);
        expect(dupResp?.body).toMatchObject({ error: { code: "DUPLICATE_DRIVE_FILE" } });

        const rows = await conn.db
            .select({ id: documents.id })
            .from(documents)
            .where(eq(documents.driveFileId, driveFileId));
        expect(rows).toHaveLength(1);
        expect(mockDrive.hasFile(driveFileId)).toBe(true);
    });

    it("guards Drive orphan cleanup against concurrent finalize failures and in-flight registration", async () => {
        const officer = await createTestUser("OFFICER");
        const executive = await createTestUser("EXECUTIVE");
        const mockDrive = getMockDriveProvider();

        const createDeferred = () => {
            let resolve!: () => void;
            const promise = new Promise<void>((res) => {
                resolve = res;
            });
            return { promise, resolve };
        };

        const wrapDrive = (
            base: DriveProvider,
            overrides: Partial<Pick<DriveProvider, "getFileMetadata" | "setFilePermission" | "deleteFile">>,
        ): DriveProvider => ({
            mode: base.mode,
            rootFolderId: base.rootFolderId,
            verifyFolder: (folderId) => base.verifyFolder(folderId),
            findOrCreateFolder: (name, parentFolderId) =>
                base.findOrCreateFolder(name, parentFolderId),
            createResumableUploadSession: (input) => base.createResumableUploadSession(input),
            getFileMetadata: overrides.getFileMetadata ?? ((id) => base.getFileMetadata(id)),
            readFileHeaderBytes: (id, byteCount) => base.readFileHeaderBytes(id, byteCount),
            setFilePermission:
                overrides.setFilePermission ?? ((id, perm) => base.setFilePermission(id, perm)),
            deleteFile: overrides.deleteFile ?? ((id) => base.deleteFile(id)),
        });

        const initAndUploadPdf = async (title: string, filename: string, meetingId?: string) => {
            cookieJar.value = officer.token;
            const initRes = await uploadInitPost(
                makeJsonRequest("/api/documents/upload-init", "POST", {
                    title,
                    documentTypeId: commLetterTypeId,
                    ...(meetingId ? { meetingId } : {}),
                    filename,
                    mimeType: "application/pdf",
                    fileSizeBytes: 64,
                }),
            );
            expect(initRes.status).toBe(200);
            const initJson = (await initRes.json()) as {
                data: { uploadUrl: string; uploadIntentToken: string; folderCacheId: string };
            };
            createdFolderCacheIds.push(initJson.data.folderCacheId);

            const putRes = await mockUploadPut(
                makePutBinaryRequest(
                    initJson.data.uploadUrl,
                    Buffer.from(`%PDF-1.7\n${filename}`),
                    "application/pdf",
                ),
            );
            expect(putRes.status).toBe(200);
            const driveFileId = ((await putRes.json()) as { data: { id: string } }).data.id;
            return { driveFileId, uploadIntentToken: initJson.data.uploadIntentToken };
        };

        // Case A: duplicate finalize with failing setFilePermission armed while Request A is paused inside setFilePermission
        const caseA = await initAndUploadPdf("Concurrent Perm Fail PDF", "case-a.pdf");
        const reqAEnteredSetPerm = createDeferred();
        const releaseReqASetPerm = createDeferred();
        const reqBPassedGetMeta = createDeferred();
        let metaCallsA = 0;
        let setPermCallsA = 0;
        let deleteCallsA = 0;

        setDriveProviderOverrideForTest(
            wrapDrive(mockDrive, {
                getFileMetadata: async (id) => {
                    metaCallsA += 1;
                    if (metaCallsA === 2) {
                        reqBPassedGetMeta.resolve();
                    }
                    return mockDrive.getFileMetadata(id);
                },
                setFilePermission: async (id, perm) => {
                    setPermCallsA += 1;
                    if (setPermCallsA === 1) {
                        reqAEnteredSetPerm.resolve();
                        await releaseReqASetPerm.promise;
                        return mockDrive.setFilePermission(id, perm);
                    }
                    throw new DriveServiceError(
                        502,
                        "DRIVE_PERMISSION_FAILED",
                        "Simulated concurrent Drive permission failure.",
                    );
                },
                deleteFile: async (id) => {
                    deleteCallsA += 1;
                    return mockDrive.deleteFile(id);
                },
            }),
        );
        try {
            const reqAPromise = uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId: caseA.driveFileId,
                    uploadIntentToken: caseA.uploadIntentToken,
                }),
            );
            await reqAEnteredSetPerm.promise;

            const reqBPromise = uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId: caseA.driveFileId,
                    uploadIntentToken: caseA.uploadIntentToken,
                }),
            );
            await reqBPassedGetMeta.promise;
            releaseReqASetPerm.resolve();

            const [resA, resB] = await Promise.all([reqAPromise, reqBPromise]);
            expect(resA.status).toBe(201);
            const createdA = ((await resA.json()) as { data: { document: { id: string } } }).data
                .document;
            createdDocumentIds.push(createdA.id);
            expect(resB.status).toBe(409);
            expect(await resB.json()).toMatchObject({ error: { code: "DUPLICATE_DRIVE_FILE" } });
            expect(setPermCallsA).toBe(1);
            expect(deleteCallsA).toBe(0);
            expect(
                await conn.db
                    .select({ id: documents.id })
                    .from(documents)
                    .where(eq(documents.driveFileId, caseA.driveFileId)),
            ).toHaveLength(1);
            expect(mockDrive.hasFile(caseA.driveFileId)).toBe(true);
        } finally {
            setDriveProviderOverrideForTest(mockDrive);
        }

        // Case B: Request B passes early duplicate check, Request A commits, meeting locks COMPLETED, Request B fails pre-lock
        const [meeting] = await conn.db
            .insert(meetings)
            .values({
                academicTermId: activeTermId,
                title: `Concurrent Cleanup Meeting ${randomUUID().slice(0, 6)}`,
                scheduledStartAt: new Date(),
                status: "ONGOING",
                createdBy: executive.user.id,
            })
            .returning();
        const caseB = await initAndUploadPdf(
            "Concurrent Pre-Lock Lockout PDF",
            "case-b.pdf",
            meeting.id,
        );
        const reqBEnteredGetMeta = createDeferred();
        const releaseReqBGetMeta = createDeferred();
        let metaCallsB = 0;
        let deleteCallsB = 0;

        setDriveProviderOverrideForTest(
            wrapDrive(mockDrive, {
                getFileMetadata: async (id) => {
                    metaCallsB += 1;
                    if (metaCallsB === 1) {
                        reqBEnteredGetMeta.resolve();
                        await releaseReqBGetMeta.promise;
                    }
                    return mockDrive.getFileMetadata(id);
                },
                deleteFile: async (id) => {
                    deleteCallsB += 1;
                    return mockDrive.deleteFile(id);
                },
            }),
        );
        try {
            const reqBPromise = uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId: caseB.driveFileId,
                    uploadIntentToken: caseB.uploadIntentToken,
                }),
            );
            await reqBEnteredGetMeta.promise;

            const resA = await uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId: caseB.driveFileId,
                    uploadIntentToken: caseB.uploadIntentToken,
                }),
            );
            expect(resA.status).toBe(201);
            const createdB = ((await resA.json()) as { data: { document: { id: string } } }).data
                .document;
            createdDocumentIds.push(createdB.id);

            await conn.db
                .update(meetings)
                .set({ status: "COMPLETED", completedAt: new Date() })
                .where(eq(meetings.id, meeting.id));

            releaseReqBGetMeta.resolve();
            const resB = await reqBPromise;
            expect(resB.status).toBe(409);
            expect(await resB.json()).toMatchObject({ error: { code: "RESOURCE_LOCKED" } });
            expect(deleteCallsB).toBe(0);
            expect(
                await conn.db
                    .select({ id: documents.id })
                    .from(documents)
                    .where(eq(documents.driveFileId, caseB.driveFileId)),
            ).toHaveLength(1);
            expect(mockDrive.hasFile(caseB.driveFileId)).toBe(true);
        } finally {
            setDriveProviderOverrideForTest(mockDrive);
        }

        // Case C: cleanup invoked while registration is still in flight (0 committed rows yet) blocks until commit and skips delete
        const caseC = await initAndUploadPdf("In-Flight Cleanup Guard PDF", "case-c.pdf");
        const reqAEnteredSetPermC = createDeferred();
        const releaseReqAC = createDeferred();
        let deleteCallsC = 0;

        const wrappedProviderC = wrapDrive(mockDrive, {
            setFilePermission: async (id, perm) => {
                reqAEnteredSetPermC.resolve();
                await releaseReqAC.promise;
                return mockDrive.setFilePermission(id, perm);
            },
            deleteFile: async (id) => {
                deleteCallsC += 1;
                return mockDrive.deleteFile(id);
            },
        });
        setDriveProviderOverrideForTest(wrappedProviderC);
        try {
            const reqAPromise = uploadFinalizePost(
                makeJsonRequest("/api/documents/upload-finalize", "POST", {
                    driveFileId: caseC.driveFileId,
                    uploadIntentToken: caseC.uploadIntentToken,
                }),
            );
            await reqAEnteredSetPermC.promise;

            expect(
                await conn.db
                    .select({ id: documents.id })
                    .from(documents)
                    .where(eq(documents.driveFileId, caseC.driveFileId)),
            ).toHaveLength(0);

            const cleanupPromise = cleanupOrphanedDriveFile(conn.db, wrappedProviderC, {
                driveFileId: caseC.driveFileId,
                actorId: officer.user.id,
                ipAddress: null,
                cause: "PRE_LOCK_CONCURRENT_FAILURE",
            });

            const raceResult = await Promise.race([
                cleanupPromise.then(() => "done"),
                new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 50)),
            ]);
            expect(raceResult).toBe("blocked");
            expect(deleteCallsC).toBe(0);

            releaseReqAC.resolve();
            const [resA] = await Promise.all([reqAPromise, cleanupPromise]);
            expect(resA.status).toBe(201);
            const createdC = ((await resA.json()) as { data: { document: { id: string } } }).data
                .document;
            createdDocumentIds.push(createdC.id);
            expect(deleteCallsC).toBe(0);
            expect(
                await conn.db
                    .select({ id: documents.id })
                    .from(documents)
                    .where(eq(documents.driveFileId, caseC.driveFileId)),
            ).toHaveLength(1);
            expect(mockDrive.hasFile(caseC.driveFileId)).toBe(true);
        } finally {
            setDriveProviderOverrideForTest(mockDrive);
        }
    });

    it("enforces session-bound upload verification before arming cleanup or setting permissions", async () => {
        const officerA = await createTestUser("OFFICER");
        const officerB = await createTestUser("OFFICER");
        const mockDrive = getMockDriveProvider();

        // Officer A initializes and uploads a PDF into the shared General folder without finalizing
        cookieJar.value = officerA.token;
        const initARes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Officer A Shared Folder PDF",
                documentTypeId: commLetterTypeId,
                filename: "officer-a.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initARes.status).toBe(200);
        const initAJson = (await initARes.json()) as {
            data: { uploadUrl: string; uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initAJson.data.folderCacheId);

        const putARes = await mockUploadPut(
            makePutBinaryRequest(
                initAJson.data.uploadUrl,
                Buffer.from("%PDF-1.7\nOfficerA"),
                "application/pdf",
            ),
        );
        expect(putARes.status).toBe(200);
        const officerAFileId = ((await putARes.json()) as { data: { id: string } }).data.id;

        // Officer B requests intents in the same folder with mismatched MIME (PNG) and matching MIME (PDF)
        cookieJar.value = officerB.token;
        const initBPngRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Officer B PNG Intent",
                documentTypeId: commLetterTypeId,
                filename: "officer-b.png",
                mimeType: "image/png",
                fileSizeBytes: 64,
            }),
        );
        expect(initBPngRes.status).toBe(200);
        const initBPngJson = (await initBPngRes.json()) as {
            data: { uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initBPngJson.data.folderCacheId);

        const initBPdfRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Officer B PDF Intent",
                documentTypeId: commLetterTypeId,
                filename: "officer-b.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initBPdfRes.status).toBe(200);
        const initBPdfJson = (await initBPdfRes.json()) as {
            data: { uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initBPdfJson.data.folderCacheId);

        const crossMimeRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: officerAFileId,
                uploadIntentToken: initBPngJson.data.uploadIntentToken,
            }),
        );
        expect(crossMimeRes.status).toBe(403);
        expect(await crossMimeRes.json()).toMatchObject({
            error: { code: "UPLOAD_INTENT_MISMATCH" },
        });
        expect(mockDrive.hasFile(officerAFileId)).toBe(true);
        expect(mockDrive.getFilePermissions(officerAFileId)).toEqual([]);

        const crossSameMimeRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: officerAFileId,
                uploadIntentToken: initBPdfJson.data.uploadIntentToken,
            }),
        );
        expect(crossSameMimeRes.status).toBe(403);
        expect(await crossSameMimeRes.json()).toMatchObject({
            error: { code: "UPLOAD_INTENT_MISMATCH" },
        });
        expect(mockDrive.hasFile(officerAFileId)).toBe(true);
        expect(mockDrive.getFilePermissions(officerAFileId)).toEqual([]);

        // Same actor submitting File A with a different upload session token is also rejected
        cookieJar.value = officerA.token;
        const initA2Res = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Officer A Second Session",
                documentTypeId: commLetterTypeId,
                filename: "officer-a-2.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(initA2Res.status).toBe(200);
        const initA2Json = (await initA2Res.json()) as {
            data: { uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(initA2Json.data.folderCacheId);

        const wrongSessionRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: officerAFileId,
                uploadIntentToken: initA2Json.data.uploadIntentToken,
            }),
        );
        expect(wrongSessionRes.status).toBe(403);
        expect(await wrongSessionRes.json()).toMatchObject({
            error: { code: "UPLOAD_INTENT_MISMATCH" },
        });
        expect(mockDrive.hasFile(officerAFileId)).toBe(true);
        expect(mockDrive.getFilePermissions(officerAFileId)).toEqual([]);

        // Unbound file in the same folder without appProperties is rejected without deletion
        const [folderRow] = await conn.db
            .select({ driveFolderId: driveFolderCache.driveFolderId })
            .from(driveFolderCache)
            .where(eq(driveFolderCache.id, initAJson.data.folderCacheId))
            .limit(1);
        expect(folderRow).toBeDefined();

        const unboundFileId = mockDrive.seedFileForTest({
            name: "unbound.pdf",
            mimeType: "application/pdf",
            size: 64,
            parents: [folderRow.driveFolderId],
            headerBytes: Buffer.from("%PDF-1.7\nUnbound"),
        });

        const unboundRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: unboundFileId,
                uploadIntentToken: initAJson.data.uploadIntentToken,
            }),
        );
        expect(unboundRes.status).toBe(403);
        expect(await unboundRes.json()).toMatchObject({
            error: { code: "UPLOAD_INTENT_MISMATCH" },
        });
        expect(mockDrive.hasFile(unboundFileId)).toBe(true);
        expect(mockDrive.getFilePermissions(unboundFileId)).toEqual([]);

        // Officer A finalizing with the matching session token succeeds
        const validFinRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: officerAFileId,
                uploadIntentToken: initAJson.data.uploadIntentToken,
            }),
        );
        expect(validFinRes.status).toBe(201);
        const validFinJson = (await validFinRes.json()) as {
            data: { document: { id: string } };
        };
        createdDocumentIds.push(validFinJson.data.document.id);
    });

    it("enforces BR-EVT-01 draft event isolation across documents endpoints and queries", async () => {
        const officerA = await createTestUser("OFFICER");
        const officerB = await createTestUser("OFFICER");
        const executive = await createTestUser("EXECUTIVE");
        const superAdmin = await createTestUser("SUPER_ADMIN");
        const mockDrive = getMockDriveProvider();

        const draftEvent = await createTestEvent(officerA.user.id, {
            status: "DRAFT",
            title: `Private Draft ${randomUUID().slice(0, 6)}`,
        });
        const publishedEvent = await createTestEvent(officerA.user.id, {
            status: "PUBLISHED",
            title: `Public Event ${randomUUID().slice(0, 6)}`,
        });

        // Officer A attaches a draft-event doc, a published-event doc, and a general doc
        cookieJar.value = officerA.token;
        const draftDocRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Draft Proposal Attachment",
                documentTypeId: commLetterTypeId,
                eventId: draftEvent.id,
                isProposalAttachment: true,
                webViewLink: "https://drive.google.com/file/d/1DraftProposalDoc/view",
            }),
        );
        expect(draftDocRes.status).toBe(201);
        const draftDocId = (
            (await draftDocRes.json()) as { data: { document: { id: string } } }
        ).data.document.id;
        createdDocumentIds.push(draftDocId);

        const publishedDocRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "Published Event Brief",
                documentTypeId: commLetterTypeId,
                eventId: publishedEvent.id,
                webViewLink: "https://drive.google.com/file/d/1PublishedEventDoc/view",
            }),
        );
        expect(publishedDocRes.status).toBe(201);
        const publishedDocId = (
            (await publishedDocRes.json()) as { data: { document: { id: string } } }
        ).data.document.id;
        createdDocumentIds.push(publishedDocId);

        const generalDocRes = await externalPost(
            makeJsonRequest("/api/documents/external", "POST", {
                title: "General Memo Doc",
                documentTypeId: commLetterTypeId,
                webViewLink: "https://drive.google.com/file/d/1GeneralMemoDoc/view",
            }),
        );
        expect(generalDocRes.status).toBe(201);
        const generalDocId = (
            (await generalDocRes.json()) as { data: { document: { id: string } } }
        ).data.document.id;
        createdDocumentIds.push(generalDocId);

        // Non-creator OFFICER (Officer B): list omits draft doc/event while retaining general & published docs
        cookieJar.value = officerB.token;
        const listBRes = await documentsGet(
            makeJsonRequest(`/api/documents?includeMeta=true&limit=100`, "GET"),
        );
        expect(listBRes.status).toBe(200);
        const listBJson = (await listBRes.json()) as {
            data: {
                items: Array<{ id: string }>;
                pagination: { total: number };
                meta: { events: Array<{ id: string }> };
            };
        };
        const idsB = listBJson.data.items.map((d) => d.id);
        expect(idsB).not.toContain(draftDocId);
        expect(idsB).toContain(publishedDocId);
        expect(idsB).toContain(generalDocId);
        expect(listBJson.data.meta.events.map((e) => e.id)).not.toContain(draftEvent.id);
        expect(listBJson.data.meta.events.map((e) => e.id)).toContain(publishedEvent.id);

        // Officer B blocked with 403 on direct draft event/document reads and mutations
        expect(
            (
                await documentsGet(
                    makeJsonRequest(
                        `/api/documents?eventId=${draftEvent.id}&includeMeta=true`,
                        "GET",
                    ),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await documentByIdGet(makeJsonRequest(`/api/documents/${draftDocId}`, "GET"), {
                    params: Promise.resolve({ id: draftDocId }),
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${draftDocId}`, "PATCH", {
                        title: "Unauthorized Rename",
                    }),
                    { params: Promise.resolve({ id: draftDocId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await documentByIdPatch(
                    makeJsonRequest(`/api/documents/${draftDocId}`, "PATCH", {
                        status: "FOR_REVIEW",
                    }),
                    { params: Promise.resolve({ id: draftDocId }) },
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await uploadInitPost(
                    makeJsonRequest("/api/documents/upload-init", "POST", {
                        title: "Blocked Draft Upload",
                        documentTypeId: commLetterTypeId,
                        eventId: draftEvent.id,
                        filename: "blocked.pdf",
                        mimeType: "application/pdf",
                        fileSizeBytes: 64,
                    }),
                )
            ).status,
        ).toBe(403);
        expect(
            (
                await externalPost(
                    makeJsonRequest("/api/documents/external", "POST", {
                        title: "Blocked Draft Link",
                        documentTypeId: commLetterTypeId,
                        eventId: draftEvent.id,
                        webViewLink: "https://drive.google.com/file/d/1BlockedDraftLink/view",
                    }),
                )
            ).status,
        ).toBe(403);

        // If an event transitions to DRAFT between upload-init and upload-finalize, Officer B receives 403 and their file is cleaned up
        const racingEvent = await createTestEvent(officerA.user.id, {
            status: "PENDING_REVIEW",
            title: `Race Draft ${randomUUID().slice(0, 6)}`,
        });
        const raceInitRes = await uploadInitPost(
            makeJsonRequest("/api/documents/upload-init", "POST", {
                title: "Officer B In-Flight Draft Test",
                documentTypeId: commLetterTypeId,
                eventId: racingEvent.id,
                filename: "race-draft.pdf",
                mimeType: "application/pdf",
                fileSizeBytes: 64,
            }),
        );
        expect(raceInitRes.status).toBe(200);
        const raceInitJson = (await raceInitRes.json()) as {
            data: { uploadUrl: string; uploadIntentToken: string; folderCacheId: string };
        };
        createdFolderCacheIds.push(raceInitJson.data.folderCacheId);

        const racePutRes = await mockUploadPut(
            makePutBinaryRequest(
                raceInitJson.data.uploadUrl,
                Buffer.from("%PDF-1.7\nRaceDraft"),
                "application/pdf",
            ),
        );
        expect(racePutRes.status).toBe(200);
        const raceFileId = ((await racePutRes.json()) as { data: { id: string } }).data.id;

        await conn.db
            .update(events)
            .set({ status: "DRAFT" })
            .where(eq(events.id, racingEvent.id));

        const raceFinRes = await uploadFinalizePost(
            makeJsonRequest("/api/documents/upload-finalize", "POST", {
                driveFileId: raceFileId,
                uploadIntentToken: raceInitJson.data.uploadIntentToken,
            }),
        );
        expect(raceFinRes.status).toBe(403);
        expect(mockDrive.hasFile(raceFileId)).toBe(false);

        // Creator (OFFICER), EXECUTIVE, and SUPER_ADMIN retain full access; Officer B total excludes draft doc
        cookieJar.value = officerA.token;
        const listARes = await documentsGet(
            makeJsonRequest(`/api/documents?includeMeta=true&limit=100`, "GET"),
        );
        expect(listARes.status).toBe(200);
        const listAJson = (await listARes.json()) as {
            data: {
                items: Array<{ id: string }>;
                pagination: { total: number };
                meta: { events: Array<{ id: string }> };
            };
        };
        expect(listAJson.data.items.map((d) => d.id)).toContain(draftDocId);
        expect(listAJson.data.meta.events.map((e) => e.id)).toContain(draftEvent.id);
        expect(listAJson.data.pagination.total).toBe(listBJson.data.pagination.total + 1);

        for (const privileged of [
            { label: "creator", token: officerA.token },
            { label: "executive", token: executive.token },
            { label: "super_admin", token: superAdmin.token },
        ]) {
            cookieJar.value = privileged.token;
            const filteredRes = await documentsGet(
                makeJsonRequest(
                    `/api/documents?eventId=${draftEvent.id}&includeMeta=true`,
                    "GET",
                ),
            );
            expect(filteredRes.status).toBe(200);
            const filteredJson = (await filteredRes.json()) as {
                data: {
                    items: Array<{ id: string }>;
                    meta: { eventMeta: { id: string } | null };
                };
            };
            expect(filteredJson.data.items.map((d) => d.id)).toContain(draftDocId);
            expect(filteredJson.data.meta.eventMeta?.id).toBe(draftEvent.id);

            expect(
                (
                    await documentByIdGet(makeJsonRequest(`/api/documents/${draftDocId}`, "GET"), {
                        params: Promise.resolve({ id: draftDocId }),
                    })
                ).status,
            ).toBe(200);

            expect(
                (
                    await documentByIdPatch(
                        makeJsonRequest(`/api/documents/${draftDocId}`, "PATCH", {
                            title: `Draft Title (${privileged.label})`,
                        }),
                        { params: Promise.resolve({ id: draftDocId }) },
                    )
                ).status,
            ).toBe(200);

            const extRes = await externalPost(
                makeJsonRequest("/api/documents/external", "POST", {
                    title: `Draft Ext (${privileged.label})`,
                    documentTypeId: commLetterTypeId,
                    eventId: draftEvent.id,
                    webViewLink: `https://drive.google.com/file/d/1DraftExt_${privileged.label}/view`,
                }),
            );
            expect(extRes.status).toBe(201);
            createdDocumentIds.push(
                ((await extRes.json()) as { data: { document: { id: string } } }).data.document.id,
            );

            const uploadRes = await runThreePhaseUpload(
                privileged.token,
                {
                    title: `Draft Upload (${privileged.label})`,
                    documentTypeId: commLetterTypeId,
                    eventId: draftEvent.id,
                    isProposalAttachment: true,
                    filename: `draft-${privileged.label}.pdf`,
                    mimeType: "application/pdf",
                    fileSizeBytes: 64,
                },
                Buffer.from("%PDF-1.7\nDraftAccess"),
            );
            expect(uploadRes.status).toBe(201);
        }
    });
});
