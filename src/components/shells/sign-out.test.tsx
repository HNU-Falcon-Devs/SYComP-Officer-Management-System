import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    usePathname: () => "/portal",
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

import type { SessionActorDto } from "@/lib/auth/dto";
import { ShellA } from "./shell-a";
import { ShellB } from "./shell-b";
import { executeSignOut, requestLogout, type SignOutResult } from "./sign-out";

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

describe("sign-out integrity", () => {
    it("confirms logout only on 200 with { data: { loggedOut: true } }", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify({ data: { loggedOut: true } }), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        ) as unknown as typeof fetch;

        const result = await requestLogout(fetchMock);
        expect(result).toEqual({ ok: true });
        expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", {
            method: "POST",
            credentials: "same-origin",
        });
    });

    it("treats explicit 4xx rejection as failure and surfaces server error message", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    error: {
                        code: "CSRF_FORBIDDEN",
                        message: "Cross-origin request rejected.",
                    },
                }),
                { status: 403, headers: { "content-type": "application/json" } },
            ),
        ) as unknown as typeof fetch;

        const result = await requestLogout(fetchMock);
        expect(result).toEqual({
            ok: false,
            uncertain: false,
            message: "Cross-origin request rejected.",
        });
    });

    it("treats 5xx, 408, non-JSON 200, and unconfirmed 200 payloads as uncertain failures", async () => {
        const cases = [
            new Response(JSON.stringify({ error: { message: "Server error" } }), {
                status: 500,
                headers: { "content-type": "application/json" },
            }),
            new Response("<html>Bad Gateway</html>", {
                status: 502,
                headers: { "content-type": "text/html" },
            }),
            new Response("<html>Request Timeout</html>", {
                status: 408,
                headers: { "content-type": "text/html" },
            }),
            new Response("<html>Login proxy</html>", {
                status: 200,
                headers: { "content-type": "text/html" },
            }),
            new Response(JSON.stringify({ data: { loggedOut: false } }), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
            new Response(JSON.stringify({}), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        ];

        for (const response of cases) {
            const fetchMock = vi.fn(async () => response) as unknown as typeof fetch;
            const result = await requestLogout(fetchMock);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.uncertain).toBe(true);
                expect(result.message).toMatch(/could not confirm sign-out/i);
            }
        }
    });

    it("treats network failures as uncertain and never calls onSuccess", async () => {
        const fetchMock = vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }) as unknown as typeof fetch;

        const inFlightRef = { current: false };
        const pendingStates: boolean[] = [];
        const onSuccess = vi.fn();
        const errors: Extract<SignOutResult, { ok: false }>[] = [];

        const result = await executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            onPendingChange: (pending) => pendingStates.push(pending),
            onSuccess,
            onError: (err) => errors.push(err),
        });

        expect(result?.ok).toBe(false);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(errors).toHaveLength(1);
        expect(errors[0].uncertain).toBe(true);
        expect(inFlightRef.current).toBe(false);
        expect(pendingStates).toEqual([true, false]);
    });

    it("blocks concurrent sign-out submissions and permits retry after a failed attempt", async () => {
        let resolveFirst!: (res: Response) => void;
        const firstPromise = new Promise<Response>((resolve) => {
            resolveFirst = resolve;
        });

        const fetchMock = vi
            .fn()
            .mockReturnValueOnce(firstPromise)
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: { loggedOut: true } }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
            ) as unknown as typeof fetch;

        const inFlightRef = { current: false };
        const onSuccess = vi.fn();
        const onError = vi.fn();
        const pendingStates: boolean[] = [];

        const run1 = executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            onPendingChange: (p) => pendingStates.push(p),
            onSuccess,
            onError,
        });
        const run2 = executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            onPendingChange: (p) => pendingStates.push(p),
            onSuccess,
            onError,
        });

        expect(await run2).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        resolveFirst(
            new Response(JSON.stringify({ error: { message: "Forbidden" } }), {
                status: 403,
                headers: { "content-type": "application/json" },
            }),
        );
        const firstResult = await run1;
        expect(firstResult).toEqual({ ok: false, uncertain: false, message: "Forbidden" });
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(inFlightRef.current).toBe(false);

        const retry = await executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            onPendingChange: (p) => pendingStates.push(p),
            onSuccess,
            onError,
        });
        expect(retry).toEqual({ ok: true });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(onSuccess).toHaveBeenCalledTimes(1);
        // Remains locked after confirmed logout while navigation completes.
        expect(inFlightRef.current).toBe(true);

        const afterSuccess = await executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            onPendingChange: (p) => pendingStates.push(p),
            onSuccess,
            onError,
        });
        expect(afterSuccess).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("renders sign-out controls in both ShellA and ShellB", () => {
        const shellAHtml = renderToStaticMarkup(
            <ShellA actor={SAMPLE_MEMBER}>
                <p>Portal body</p>
            </ShellA>,
        );
        expect(shellAHtml).toContain('aria-label="Sign out"');

        const shellBHtml = renderToStaticMarkup(
            <ShellB actor={SAMPLE_OFFICER} activeTerm={{ code: "AY26-1", name: "1st Sem" }}>
                <p>Workspace body</p>
            </ShellB>,
        );
        expect(shellBHtml).toContain('aria-label="Sign out"');
    });

    it("sends pushEndpoint and unsubscribes locally only after confirmed 200 logout", async () => {
        const unsubscribe = vi.fn().mockResolvedValue(true);
        const endpoint = "https://fcm.googleapis.com/fcm/send/device-123";
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify({ data: { loggedOut: true } }), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        ) as unknown as typeof fetch;

        const inFlightRef = { current: false };
        const onSuccess = vi.fn();
        const onError = vi.fn();

        const result = await executeSignOut({
            inFlightRef,
            fetchImpl: fetchMock,
            getPushSubscription: async () => ({ endpoint, unsubscribe }),
            onPendingChange: vi.fn(),
            onSuccess,
            onError,
        });

        expect(result).toEqual({ ok: true });
        expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pushEndpoint: endpoint }),
        });
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(onSuccess).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
    });

    it("does not unsubscribe local push subscription when logout fails", async () => {
        const endpoint = "https://fcm.googleapis.com/fcm/send/device-123";
        const failureCases: Array<() => Promise<Response>> = [
            async () =>
                new Response(JSON.stringify({ error: { message: "Forbidden" } }), {
                    status: 403,
                    headers: { "content-type": "application/json" },
                }),
            async () =>
                new Response(JSON.stringify({ error: { message: "Server error" } }), {
                    status: 500,
                    headers: { "content-type": "application/json" },
                }),
            async () => {
                throw new TypeError("offline");
            },
        ];

        for (const handler of failureCases) {
            const unsubscribe = vi.fn().mockResolvedValue(true);
            const fetchMock = vi.fn(handler) as unknown as typeof fetch;
            const onSuccess = vi.fn();
            const result = await executeSignOut({
                inFlightRef: { current: false },
                fetchImpl: fetchMock,
                getPushSubscription: async () => ({ endpoint, unsubscribe }),
                onPendingChange: vi.fn(),
                onSuccess,
                onError: vi.fn(),
            });
            expect(result?.ok).toBe(false);
            expect(unsubscribe).not.toHaveBeenCalled();
            expect(onSuccess).not.toHaveBeenCalled();
        }
    });

    it("falls back gracefully when push subscription lookup returns null or rejects", async () => {
        for (const getPushSubscription of [
            async () => null,
            async () => {
                throw new Error("SW unavailable");
            },
        ]) {
            const fetchMock = vi.fn(async () =>
                new Response(JSON.stringify({ data: { loggedOut: true } }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
            ) as unknown as typeof fetch;
            const onSuccess = vi.fn();
            const result = await executeSignOut({
                inFlightRef: { current: false },
                fetchImpl: fetchMock,
                getPushSubscription,
                onPendingChange: vi.fn(),
                onSuccess,
                onError: vi.fn(),
            });
            expect(result).toEqual({ ok: true });
            expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", {
                method: "POST",
                credentials: "same-origin",
            });
            expect(onSuccess).toHaveBeenCalledTimes(1);
        }
    });
});
