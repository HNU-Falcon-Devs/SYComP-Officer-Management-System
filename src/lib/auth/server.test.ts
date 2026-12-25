import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus, SystemRole } from "@/config/permissions";

const {
    RedirectError,
    mockCookiesGet,
    mockGetDb,
    mockGetSessionFromToken,
    mockIo,
    mockRevokeAllUserSessions,
    fakeDb,
} = vi.hoisted(() => {
    class RedirectError extends Error {
        readonly location: string;

        constructor(location: string) {
            super(`NEXT_REDIRECT:${location}`);
            this.name = "RedirectError";
            this.location = location;
        }
    }

    return {
        RedirectError,
        mockCookiesGet: vi.fn(),
        mockGetDb: vi.fn(),
        mockGetSessionFromToken: vi.fn(),
        mockIo: vi.fn(async (): Promise<void> => undefined),
        mockRevokeAllUserSessions: vi.fn(),
        fakeDb: { __fakeDb: true },
    };
});

vi.mock("next/cache", () => ({
    io: mockIo,
}));

vi.mock("next/headers", () => ({
    cookies: vi.fn(async () => ({
        get: mockCookiesGet,
    })),
}));

vi.mock("next/navigation", () => ({
    redirect: vi.fn((location: string): never => {
        throw new RedirectError(location);
    }),
}));

vi.mock("@/db", () => ({
    getDb: mockGetDb,
}));

vi.mock("./session", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./session")>();
    return {
        ...actual,
        getSessionFromToken: mockGetSessionFromToken,
        revokeAllUserSessions: mockRevokeAllUserSessions,
    };
});

import { getServerSession, requireServerAuth } from "./server";

function makeUser(overrides?: Partial<{ id: string; systemRole: SystemRole; accountStatus: AccountStatus }>) {
    return {
        id: overrides?.id ?? "00000000-0000-0000-0000-000000000001",
        studentIdNumber: "2024-00001",
        firstName: "Test",
        middleName: null,
        lastName: "User",
        fullName: "Test User",
        universityEmail: "test.user@hnu.edu.ph",
        emailVerifiedAt: new Date("2026-08-01T00:00:00Z"),
        mustChangePassword: false,
        systemRole: overrides?.systemRole ?? "MEMBER",
        accountStatus: overrides?.accountStatus ?? "ACTIVE",
        statusReason: null,
        lastLoginAt: new Date("2026-08-02T00:00:00Z"),
    };
}

describe("getServerSession", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetDb.mockReturnValue(fakeDb);
        mockIo.mockReset();
        mockIo.mockResolvedValue(undefined);
    });

    it("awaits io() before calling getSessionFromToken when a session cookie is present", async () => {
        const user = makeUser({ id: "user-io", systemRole: "EXECUTIVE" });
        mockCookiesGet.mockReturnValue({ value: "valid-session-token" });
        mockGetSessionFromToken.mockResolvedValue({ sessionId: "sess-io", user });

        let resolveIo!: () => void;
        mockIo.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                resolveIo = resolve;
            }),
        );

        const pendingSession = getServerSession();
        await vi.waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1));
        expect(mockGetSessionFromToken).not.toHaveBeenCalled();

        resolveIo();
        await expect(pendingSession).resolves.toEqual({ sessionId: "sess-io", user });
        expect(mockGetSessionFromToken).toHaveBeenCalledTimes(1);
    });

    it("returns null without calling io() or getSessionFromToken when no session cookie is present", async () => {
        mockCookiesGet.mockReturnValue(undefined);

        const session = await getServerSession();

        expect(session).toBeNull();
        expect(mockIo).not.toHaveBeenCalled();
        expect(mockGetSessionFromToken).not.toHaveBeenCalled();
    });
});

describe("requireServerAuth", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetDb.mockReturnValue(fakeDb);
        mockRevokeAllUserSessions.mockResolvedValue(undefined);
        mockCookiesGet.mockReturnValue({ value: "valid-session-token" });
    });

    it("authorizes account:self:update and attendance:self:view when targetUserId is resolved from user", async () => {
        const user = makeUser({ id: "user-123", systemRole: "MEMBER" });
        mockGetSessionFromToken.mockResolvedValue({ sessionId: "sess-1", user });

        const accountAuth = await requireServerAuth("account:self:update", (u) => ({
            targetUserId: u.id,
        }));
        expect(accountAuth.actor.id).toBe("user-123");
        expect(accountAuth.sessionId).toBe("sess-1");
        expect(accountAuth.user).toBe(user);

        const attendanceAuth = await requireServerAuth("attendance:self:view", (u) => ({
            targetUserId: u.id,
        }));
        expect(attendanceAuth.actor.id).toBe("user-123");
        expect(attendanceAuth.sessionId).toBe("sess-1");
    });

    it.each([
        { role: "MEMBER" as const, expectedHome: "/portal" },
        { role: "OFFICER" as const, expectedHome: "/dashboard" },
        { role: "EXECUTIVE" as const, expectedHome: "/dashboard" },
        { role: "SUPER_ADMIN" as const, expectedHome: "/dashboard" },
    ])("redirects $role to $expectedHome when targetUserId is omitted", async ({ role, expectedHome }) => {
        const user = makeUser({ systemRole: role });
        mockGetSessionFromToken.mockResolvedValue({ sessionId: "sess-1", user });

        await expect(requireServerAuth("account:self:update", {})).rejects.toMatchObject({
            name: "RedirectError",
            location: expectedHome,
        });

        await expect(requireServerAuth("attendance:self:view", {})).rejects.toMatchObject({
            name: "RedirectError",
            location: expectedHome,
        });
    });

    it("redirects unauthenticated requests to /login", async () => {
        mockCookiesGet.mockReturnValue(undefined);

        await expect(
            requireServerAuth("account:self:update", (u) => ({ targetUserId: u.id })),
        ).rejects.toMatchObject({
            name: "RedirectError",
            location: "/login",
        });

        mockCookiesGet.mockReturnValue({ value: "expired-token" });
        mockGetSessionFromToken.mockResolvedValue(null);

        await expect(
            requireServerAuth("attendance:self:view", (u) => ({ targetUserId: u.id })),
        ).rejects.toMatchObject({
            name: "RedirectError",
            location: "/login",
        });
    });

    it.each(["DISABLED", "NEEDS_REVIEW"] as const)(
        "revokes sessions and redirects %s accounts to /account-hold",
        async (accountStatus) => {
            const user = makeUser({ id: "held-user-1", systemRole: "OFFICER", accountStatus });
            mockGetSessionFromToken.mockResolvedValue({ sessionId: "sess-held", user });

            await expect(
                requireServerAuth("account:self:update", (u) => ({ targetUserId: u.id })),
            ).rejects.toMatchObject({
                name: "RedirectError",
                location: "/account-hold",
            });

            expect(mockRevokeAllUserSessions).toHaveBeenCalledTimes(1);
            expect(mockRevokeAllUserSessions).toHaveBeenCalledWith(fakeDb, "held-user-1");
        },
    );
});
