import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    usePathname: () => "/dashboard",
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
import type { NotificationDto, PushSubscriptionStatusDto } from "@/lib/notifications/types";
import {
    attachNotificationRefreshListeners,
    createNotificationFeedController,
    formatNotificationTimestamp,
    formatUnreadBadge,
    NotificationCenter,
    NotificationPanelView,
} from "./notification-center";
import {
    createNotificationPreferencesController,
    NotificationPreferences,
    NotificationPreferencesView,
    type PushEnvironmentState,
} from "./notification-preferences";
import {
    arrayBufferToBase64Url,
    getCurrentPushSubscriptionWithTimeout,
    isIosNonStandalone,
    sanitizeClientActionUrl,
    sha256Hex,
    urlBase64ToUint8Array,
    waitForServiceWorkerActivation,
} from "./push-client";
import { ShellA } from "./shell-a";
import { ShellB } from "./shell-b";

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

const SAMPLE_NOTIFICATIONS: NotificationDto[] = [
    {
        id: "n-1",
        academicTermId: "t-1",
        category: "ANNOUNCEMENT_PUBLISHED",
        visibility: "ALL_MEMBERS",
        title: "General Assembly",
        body: "Attendance opens at 08:00 PHT.",
        actionUrl: "/portal/announcements",
        entityType: "announcement",
        entityId: "a-1",
        actorId: "u-1",
        readAt: null,
        createdAt: "2026-12-31T00:15:00.000Z",
    },
    {
        id: "n-2",
        academicTermId: "t-1",
        category: "TASK_ASSIGNED",
        visibility: "OFFICERS_ONLY",
        title: "Prepare slide deck",
        body: "Due before Friday review.",
        actionUrl: "/tasks",
        entityType: "task",
        entityId: "task-1",
        actorId: "u-1",
        readAt: "2026-12-31T00:30:00.000Z",
        createdAt: "2026-12-31T00:10:00.000Z",
    },
];

const SAMPLE_STATUS: PushSubscriptionStatusDto = {
    pushEnabled: true,
    vapidPublicKey: Buffer.alloc(65, 4).toString("base64url"),
    activeDeviceCount: 2,
    devices: [
        {
            id: "sub-1",
            deviceLabel: "Chrome on Linux",
            endpointHash: "abc123",
            createdAt: "2026-12-30T08:00:00.000Z",
            lastSuccessAt: "2026-12-31T00:05:00.000Z",
        },
        {
            id: "sub-2",
            deviceLabel: "Safari on iOS",
            endpointHash: "def456",
            createdAt: "2026-12-29T08:00:00.000Z",
            lastSuccessAt: null,
        },
    ],
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("push-client helpers", () => {
    it("round-trips base64url VAPID/encryption keys and computes SHA-256 hex", async () => {
        const source = Buffer.alloc(65, 7).toString("base64url");
        const bytes = urlBase64ToUint8Array(source);
        expect(bytes).toBeInstanceOf(Uint8Array);
        expect(bytes.byteLength).toBe(65);
        expect(arrayBufferToBase64Url(bytes.buffer)).toBe(source);
        expect(arrayBufferToBase64Url(null)).toBeNull();
        expect(arrayBufferToBase64Url(new ArrayBuffer(0))).toBeNull();

        const digest = await sha256Hex("https://fcm.googleapis.com/fcm/send/test");
        expect(digest).toMatch(/^[0-9a-f]{64}$/);
    });

    it("sanitizes relative actionUrls strictly", () => {
        expect(sanitizeClientActionUrl("/events/tech?tab=tasks")).toBe("/events/tech?tab=tasks");
        expect(sanitizeClientActionUrl("https://evil.test/x")).toBe("/");
        expect(sanitizeClientActionUrl("//evil.test/x")).toBe("/");
        expect(sanitizeClientActionUrl("/\\evil")).toBe("/");
        expect(sanitizeClientActionUrl("/bad\npath")).toBe("/");
    });

    it("detects iOS and iPadOS desktop UA non-standalone mode accurately", () => {
        const notStandalone = { matchMedia: () => ({ matches: false }) };
        const standalone = { matchMedia: () => ({ matches: true }) };

        expect(
            isIosNonStandalone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" }, notStandalone),
        ).toBe(true);
        expect(
            isIosNonStandalone(
                { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 },
                notStandalone,
            ),
        ).toBe(true);
        expect(
            isIosNonStandalone(
                { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)", standalone: true },
                notStandalone,
            ),
        ).toBe(false);
        expect(
            isIosNonStandalone({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0)" }, standalone),
        ).toBe(false);
        expect(
            isIosNonStandalone(
                { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 },
                notStandalone,
            ),
        ).toBe(false);
    });

    it("uses getRegistration('/') with a timeout and never hangs on missing SW", async () => {
        const fakeSub = { endpoint: "https://fcm.googleapis.com/fcm/send/a" } as PushSubscription;
        const getRegistration = vi.fn().mockResolvedValueOnce({
            pushManager: { getSubscription: vi.fn().mockResolvedValueOnce(fakeSub) },
        });
        vi.stubGlobal("navigator", { serviceWorker: { getRegistration } });

        expect(await getCurrentPushSubscriptionWithTimeout(100)).toBe(fakeSub);
        expect(getRegistration).toHaveBeenCalledWith("/");

        vi.useFakeTimers();
        const neverResolves = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal("navigator", { serviceWorker: { getRegistration: neverResolves } });
        const pending = getCurrentPushSubscriptionWithTimeout(50);
        await vi.advanceTimersByTimeAsync(60);
        expect(await pending).toBeNull();
    });

    it("waits for service worker activation with bounded timeout and redundancy handling", async () => {
        // Immediately resolves true when active worker is already activated.
        expect(
            await waitForServiceWorkerActivation({
                active: { state: "activated" },
            } as unknown as ServiceWorkerRegistration),
        ).toBe(true);

        // Resolves true when installing worker transitions to activated.
        const listeners = new Map<string, Set<() => void>>();
        const installingWorker = {
            state: "installing" as ServiceWorkerState,
            addEventListener: (event: string, fn: () => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                listeners.get(event)?.delete(fn);
            },
        };
        const activatingPromise = waitForServiceWorkerActivation(
            { active: null, installing: installingWorker } as unknown as ServiceWorkerRegistration,
            1_000,
        );
        installingWorker.state = "activated";
        for (const fn of listeners.get("statechange") ?? []) fn();
        expect(await activatingPromise).toBe(true);

        // Resolves false when installing worker becomes redundant without an active worker.
        const redundantListeners = new Set<() => void>();
        const redundantWorker = {
            state: "installing" as ServiceWorkerState,
            addEventListener: (_event: string, fn: () => void) => redundantListeners.add(fn),
            removeEventListener: (_event: string, fn: () => void) => redundantListeners.delete(fn),
        };
        const redundantPromise = waitForServiceWorkerActivation(
            { active: null, installing: redundantWorker } as unknown as ServiceWorkerRegistration,
            1_000,
        );
        redundantWorker.state = "redundant";
        for (const fn of redundantListeners) fn();
        expect(await redundantPromise).toBe(false);

        // Resolves false on timeout without hanging.
        vi.useFakeTimers();
        const stalledWorker = {
            state: "installing" as ServiceWorkerState,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const stalledPromise = waitForServiceWorkerActivation(
            { active: null, installing: stalledWorker } as unknown as ServiceWorkerRegistration,
            100,
        );
        await vi.advanceTimersByTimeAsync(110);
        expect(await stalledPromise).toBe(false);
        expect(stalledWorker.removeEventListener).toHaveBeenCalledTimes(1);
    });
});

describe("notifications UI SSR safety and states", () => {
    it("renders NotificationCenter, NotificationPreferences, ShellA, and ShellB safely on SSR", () => {
        expect(renderToStaticMarkup(<NotificationCenter settingsHref="/portal/account" />)).toContain(
            'aria-label="Notifications"',
        );
        expect(renderToStaticMarkup(<NotificationPreferences />)).toContain("Push Notifications");
        const shellAHtml = renderToStaticMarkup(
            <ShellA actor={SAMPLE_MEMBER}>
                <p>Portal</p>
            </ShellA>,
        );
        expect(shellAHtml).toContain('aria-label="Notifications"');
        expect(shellAHtml).toContain('aria-label="Mobile portal tabs"');
        expect(shellAHtml).toMatch(/aria-label="Mobile portal tabs"[^>]*\bz-20\b/);
        expect(shellAHtml).not.toMatch(/aria-label="Mobile portal tabs"[^>]*\bz-40\b/);
        expect(
            renderToStaticMarkup(
                <ShellB actor={SAMPLE_OFFICER} activeTerm={{ code: "AY26-1", name: "1st Sem" }}>
                    <p>Workspace</p>
                </ShellB>,
            ),
        ).toContain('aria-label="Notifications"');
    });

    it("formats unread badge counts and Asia/Manila timestamps", () => {
        expect(formatUnreadBadge(0)).toBeNull();
        expect(formatUnreadBadge(-3)).toBeNull();
        expect(formatUnreadBadge(7)).toBe("7");
        expect(formatUnreadBadge(99)).toBe("99");
        expect(formatUnreadBadge(120)).toBe("99+");
        expect(formatNotificationTimestamp("2026-12-31T00:15:00.000Z")).toBe(
            "2026-12-31 08:15 PHT",
        );
    });

    it("renders NotificationPanelView loading, error, empty, and populated states", () => {
        const baseProps = {
            settingsHref: "/portal/account",
            filter: "all" as const,
            items: [],
            unreadCount: 0,
            loading: false,
            loadingMore: false,
            markingAll: false,
            error: null,
            hasMore: false,
            onClose: vi.fn(),
            onFilterChange: vi.fn(),
            onMarkAllRead: vi.fn(),
            onRetry: vi.fn(),
            onLoadMore: vi.fn(),
            onItemClick: vi.fn(),
        };

        expect(renderToStaticMarkup(<NotificationPanelView {...baseProps} loading />)).toContain(
            'aria-label="Loading notifications"',
        );
        expect(
            renderToStaticMarkup(<NotificationPanelView {...baseProps} error="Network down" />),
        ).toContain("Retry");
        expect(renderToStaticMarkup(<NotificationPanelView {...baseProps} />)).toContain(
            "No notifications yet",
        );
        expect(
            renderToStaticMarkup(<NotificationPanelView {...baseProps} filter="unread" />),
        ).toContain("You are all caught up");

        const populated = renderToStaticMarkup(
            <NotificationPanelView
                {...baseProps}
                items={SAMPLE_NOTIFICATIONS}
                unreadCount={1}
                hasMore
            />,
        );
        expect(populated).toContain("General Assembly");
        expect(populated).toContain("Prepare slide deck");
        expect(populated).toContain(">Unread<");
        expect(populated).toContain("Mark all read");
        expect(populated).toContain("Load more");
        expect(populated).toContain('href="/portal/account"');
        expect(populated).toContain("font-mono");
    });

    it("renders NotificationPreferencesView across unconfigured, iOS, unsupported, no-SW, denied, and enabled states", () => {
        const base = {
            loading: false,
            error: null,
            status: SAMPLE_STATUS,
            envState: "ready" as const,
            permission: "default" as NotificationPermission,
            localEndpointHash: null,
            submittingAction: null,
            onRetry: vi.fn(),
            onEnable: vi.fn(),
            onDisableThisDevice: vi.fn(),
            onRemoveDevice: vi.fn(),
            onDisableAllDevices: vi.fn(),
        };

        expect(renderToStaticMarkup(<NotificationPreferencesView {...base} loading />)).toContain(
            'aria-label="Loading notification preferences"',
        );
        expect(
            renderToStaticMarkup(
                <NotificationPreferencesView
                    {...base}
                    status={{ ...SAMPLE_STATUS, pushEnabled: false, vapidPublicKey: null }}
                />,
            ),
        ).toContain("Web Push is not yet enabled on this environment");
        expect(
            renderToStaticMarkup(
                <NotificationPreferencesView {...base} envState="ios_non_standalone" />,
            ),
        ).toContain("Add to Home Screen");
        expect(
            renderToStaticMarkup(<NotificationPreferencesView {...base} envState="unsupported" />),
        ).toContain("does not support Web Push");
        const noSwHtml = renderToStaticMarkup(
            <NotificationPreferencesView {...base} envState="no_sw" />,
        );
        expect(noSwHtml).toContain("No active Service Worker");
        expect(noSwHtml).toContain("Retry");
        expect(
            renderToStaticMarkup(
                <NotificationPreferencesView {...base} envState="denied" permission="denied" />,
            ),
        ).toContain("Notifications are blocked for this site");

        // Blocked permission takes precedence over a stale matching local subscription hash.
        const blockedWithSubHtml = renderToStaticMarkup(
            <NotificationPreferencesView
                {...base}
                envState="ready"
                permission="denied"
                localEndpointHash="abc123"
            />,
        );
        expect(blockedWithSubHtml).toContain("Blocked");
        expect(blockedWithSubHtml).not.toContain("Enabled on this device");

        const blockedEnvWithSubHtml = renderToStaticMarkup(
            <NotificationPreferencesView
                {...base}
                envState="denied"
                permission="granted"
                localEndpointHash="abc123"
            />,
        );
        expect(blockedEnvWithSubHtml).toContain("Blocked");
        expect(blockedEnvWithSubHtml).not.toContain("Enabled on this device");

        const readyHtml = renderToStaticMarkup(<NotificationPreferencesView {...base} />);
        expect(readyHtml).toContain("Enable Push Notifications");
        expect(readyHtml).toContain("Registered Devices (2)");
        expect(readyHtml).toContain("Disable on All Devices");

        const enabledHtml = renderToStaticMarkup(
            <NotificationPreferencesView
                {...base}
                permission="granted"
                localEndpointHash="abc123"
            />,
        );
        expect(enabledHtml).toContain("Enabled on this device");
        expect(enabledHtml).toContain("Disable on This Device");
        expect(enabledHtml).toContain("This device");
        expect(enabledHtml).toContain("stops future push dispatches to this device");
    });

    it("contains zero emojis across notification SW and UI source files", () => {
        const emojiRe = /\p{Extended_Pictographic}/u;
        const files = [
            "src/app/sw.ts",
            "src/components/shells/push-client.ts",
            "src/components/shells/notification-center.tsx",
            "src/components/shells/notification-preferences.tsx",
        ];
        for (const file of files) {
            const content = readFileSync(path.resolve(process.cwd(), file), "utf8");
            expect(emojiRe.test(content), `Found emoji in ${file}`).toBe(false);
        }
    });
});

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeFeedResponse(
    items: NotificationDto[],
    unreadCount: number,
    nextCursor: string | null,
): Response {
    return new Response(
        JSON.stringify({
            data: { items, unreadCount, nextCursor },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
    );
}

function createFeedHarness(fetchImpl: typeof fetch) {
    const state = {
        items: [SAMPLE_NOTIFICATIONS[0]],
        nextCursor: "cursor-1" as string | null,
        unreadCount: 1,
        loading: false,
        loadingMore: false,
        markingAll: false,
        error: null as string | null,
    };

    const controller = createNotificationFeedController(
        {
            setItems: (updater) => {
                state.items = updater(state.items);
            },
            setNextCursor: (next) => {
                state.nextCursor = next;
            },
            setUnreadCount: (next) => {
                state.unreadCount = typeof next === "function" ? next(state.unreadCount) : next;
            },
            setLoading: (loading) => {
                state.loading = loading;
            },
            setLoadingMore: (loadingMore) => {
                state.loadingMore = loadingMore;
            },
            setMarkingAll: (markingAll) => {
                state.markingAll = markingAll;
            },
            setError: (error) => {
                state.error = error;
            },
        },
        { fetchImpl, notifyError: vi.fn() },
    );

    return { state, controller };
}

function makeMarkReadResponse(unreadCount: number): Response {
    return new Response(JSON.stringify({ data: { unreadCount } }), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
}

describe("notification feed controller concurrency, background refresh, and mark-all-read", () => {
    it("clears loadingMore and ignores stale append when superseded by a visible refresh", async () => {
        const appendDeferred = createDeferred<Response>();
        const refreshDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(appendDeferred.promise)
            .mockReturnValueOnce(refreshDeferred.promise);
        const { state, controller } = createFeedHarness(fetchMock);

        const appendPromise = controller.fetchFeed({
            targetFilter: "all",
            cursor: "cursor-1",
            mode: "append",
        });
        expect(state.loadingMore).toBe(true);
        expect(state.loading).toBe(false);

        const refreshPromise = controller.fetchFeed({ targetFilter: "all", mode: "replace" });
        expect(state.loadingMore).toBe(false);
        expect(state.loading).toBe(true);

        const freshItem: NotificationDto = {
            ...SAMPLE_NOTIFICATIONS[1],
            id: "n-fresh",
            title: "Fresh update",
        };
        refreshDeferred.resolve(makeFeedResponse([freshItem], 3, "cursor-fresh"));
        await refreshPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(3);
        expect(state.nextCursor).toBe("cursor-fresh");
        expect(state.items.map((item) => item.id)).toEqual(["n-fresh"]);

        appendDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[1]], 1, "cursor-stale"));
        await appendPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(3);
        expect(state.nextCursor).toBe("cursor-fresh");
        expect(state.items.map((item) => item.id)).toEqual(["n-fresh"]);
    });

    it("lets badge refresh update unreadCount without cancelling an in-flight append", async () => {
        const appendDeferred = createDeferred<Response>();
        const badgeDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(appendDeferred.promise)
            .mockReturnValueOnce(badgeDeferred.promise);
        const { state, controller } = createFeedHarness(fetchMock);
        controller.setOpenState(true);

        const appendPromise = controller.fetchFeed({
            targetFilter: "all",
            cursor: "cursor-1",
            mode: "append",
        });
        expect(state.loadingMore).toBe(true);

        const badgePromise = controller.refreshBackground();
        expect(String(fetchMock.mock.calls[1]?.[0])).toContain("limit=1");
        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(true);

        badgeDeferred.resolve(makeFeedResponse([], 5, null));
        await badgePromise;

        expect(state.unreadCount).toBe(5);
        expect(state.loadingMore).toBe(true);

        appendDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[1]], 2, "cursor-2"));
        await appendPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(5);
        expect(state.nextCursor).toBe("cursor-2");
        expect(state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
    });

    it("refreshes open page 1 in place without flashing loading or overwriting on error", async () => {
        const refreshDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(refreshDeferred.promise)
            .mockRejectedValueOnce(new Error("offline"));
        const { state, controller } = createFeedHarness(fetchMock);
        controller.setOpenState(true);

        const refreshPromise = controller.refreshBackground();
        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.items.map((item) => item.id)).toEqual(["n-1"]);

        refreshDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[1]], 4, "cursor-bg"));
        await refreshPromise;

        expect(state.loading).toBe(false);
        expect(state.error).toBeNull();
        expect(state.unreadCount).toBe(4);
        expect(state.nextCursor).toBe("cursor-bg");
        expect(state.items.map((item) => item.id)).toEqual(["n-2"]);

        await controller.refreshBackground();
        expect(state.error).toBeNull();
        expect(state.items.map((item) => item.id)).toEqual(["n-2"]);
        expect(state.nextCursor).toBe("cursor-bg");
    });

    it("preserves paginated items and nextCursor on background refresh after Load more", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(makeFeedResponse([SAMPLE_NOTIFICATIONS[1]], 2, "cursor-2"))
            .mockResolvedValueOnce(makeFeedResponse([], 7, null));
        const { state, controller } = createFeedHarness(fetchMock);
        controller.setOpenState(true);

        await controller.fetchFeed({ targetFilter: "all", cursor: "cursor-1", mode: "append" });
        expect(state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
        expect(state.nextCursor).toBe("cursor-2");

        await controller.refreshBackground();
        expect(String(fetchMock.mock.calls[1]?.[0])).toContain("limit=1");
        expect(state.unreadCount).toBe(7);
        expect(state.nextCursor).toBe("cursor-2");
        expect(state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
    });

    it("appends deduplicated items and clears loadingMore on normal pagination", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                makeFeedResponse([SAMPLE_NOTIFICATIONS[0], SAMPLE_NOTIFICATIONS[1]], 2, "cursor-2"),
            );
        const { state, controller } = createFeedHarness(fetchMock);

        await controller.fetchFeed({ targetFilter: "all", cursor: "cursor-1", mode: "append" });

        expect(state.loadingMore).toBe(false);
        expect(state.loading).toBe(false);
        expect(state.error).toBeNull();
        expect(state.unreadCount).toBe(2);
        expect(state.nextCursor).toBe("cursor-2");
        expect(state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
    });

    it("ignores rejection from a superseded request without corrupting active state", async () => {
        const staleDeferred = createDeferred<Response>();
        const activeDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(staleDeferred.promise)
            .mockReturnValueOnce(activeDeferred.promise);
        const { state, controller } = createFeedHarness(fetchMock);

        const stalePromise = controller.fetchFeed({
            targetFilter: "all",
            cursor: "cursor-1",
            mode: "append",
        });
        const activePromise = controller.fetchFeed({ targetFilter: "unread", mode: "replace" });

        staleDeferred.reject(new Error("Network reset"));
        await stalePromise;

        expect(state.error).toBeNull();
        expect(state.loading).toBe(true);
        expect(state.loadingMore).toBe(false);

        activeDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[0]], 1, null));
        await activePromise;

        expect(state.error).toBeNull();
        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.nextCursor).toBeNull();
        expect(state.items.map((item) => item.id)).toEqual(["n-1"]);
    });

    it("preserves All items and nextCursor when switching Unread -> All during markAllRead", async () => {
        // Case 1: GET ?filter=all resolves before PATCH completes.
        const patchDeferred1 = createDeferred<Response>();
        const getDeferred1 = createDeferred<Response>();
        const fetchMock1 = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(patchDeferred1.promise)
            .mockReturnValueOnce(getDeferred1.promise);
        const harness1 = createFeedHarness(fetchMock1);
        harness1.controller.setFilterState("unread");

        const markPromise1 = harness1.controller.markAllRead(1);
        harness1.controller.setFilterState("all");
        const getPromise1 = harness1.controller.fetchFeed({ targetFilter: "all", mode: "replace" });

        getDeferred1.resolve(makeFeedResponse(SAMPLE_NOTIFICATIONS, 1, "cursor-all"));
        await getPromise1;
        patchDeferred1.resolve(makeMarkReadResponse(0));
        await markPromise1;

        expect(harness1.state.unreadCount).toBe(0);
        expect(harness1.state.nextCursor).toBe("cursor-all");
        expect(harness1.state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
        expect(harness1.state.items.every((item) => item.readAt !== null)).toBe(true);

        // Case 2: PATCH completes before GET ?filter=all resolves.
        const patchDeferred2 = createDeferred<Response>();
        const getDeferred2 = createDeferred<Response>();
        const fetchMock2 = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(patchDeferred2.promise)
            .mockReturnValueOnce(getDeferred2.promise);
        const harness2 = createFeedHarness(fetchMock2);
        harness2.controller.setFilterState("unread");

        const markPromise2 = harness2.controller.markAllRead(1);
        harness2.controller.setFilterState("all");
        const getPromise2 = harness2.controller.fetchFeed({ targetFilter: "all", mode: "replace" });

        patchDeferred2.resolve(makeMarkReadResponse(0));
        await markPromise2;
        getDeferred2.resolve(makeFeedResponse(SAMPLE_NOTIFICATIONS, 1, "cursor-all-2"));
        await getPromise2;

        expect(harness2.state.unreadCount).toBe(0);
        expect(harness2.state.nextCursor).toBe("cursor-all-2");
        expect(harness2.state.items.map((item) => item.id)).toEqual(["n-1", "n-2"]);
        expect(harness2.state.items.every((item) => item.readAt !== null)).toBe(true);
    });

    it("clears Unread list and drops stale GET ?filter=unread when switching All -> Unread during markAllRead", async () => {
        const patchDeferred = createDeferred<Response>();
        const staleGetDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(patchDeferred.promise)
            .mockReturnValueOnce(staleGetDeferred.promise);
        const { state, controller } = createFeedHarness(fetchMock);
        controller.setFilterState("all");

        const markPromise = controller.markAllRead(2);
        controller.setFilterState("unread");
        const staleGetPromise = controller.fetchFeed({ targetFilter: "unread", mode: "replace" });
        expect(state.loading).toBe(true);

        patchDeferred.resolve(makeMarkReadResponse(0));
        await markPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(0);
        expect(state.items).toEqual([]);
        expect(state.nextCursor).toBeNull();

        staleGetDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[0]], 1, "cursor-stale"));
        await staleGetPromise;

        expect(state.unreadCount).toBe(0);
        expect(state.items).toEqual([]);
        expect(state.nextCursor).toBeNull();
    });

    it("settles loading and loadingMore when markAllRead returns nonzero unread during in-flight replace or append", async () => {
        // Case 1: foreground replace (All -> Unread) in flight when PATCH returns unreadCount > 0.
        const patchDeferred1 = createDeferred<Response>();
        const staleGetDeferred1 = createDeferred<Response>();
        const refreshDeferred1 = createDeferred<Response>();
        const fetchMock1 = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(patchDeferred1.promise)
            .mockReturnValueOnce(staleGetDeferred1.promise)
            .mockReturnValueOnce(refreshDeferred1.promise);
        const harness1 = createFeedHarness(fetchMock1);
        harness1.controller.setFilterState("all");

        const markPromise1 = harness1.controller.markAllRead(2);
        harness1.controller.setFilterState("unread");
        const staleGetPromise1 = harness1.controller.fetchFeed({
            targetFilter: "unread",
            mode: "replace",
        });
        expect(harness1.state.loading).toBe(true);

        patchDeferred1.resolve(makeMarkReadResponse(1));
        await markPromise1;

        const arrivedItem: NotificationDto = {
            ...SAMPLE_NOTIFICATIONS[1],
            id: "n-arrived",
            title: "Just arrived",
            readAt: null,
        };
        refreshDeferred1.resolve(makeFeedResponse([arrivedItem], 1, null));
        staleGetDeferred1.resolve(makeFeedResponse([], 0, null));
        await Promise.all([staleGetPromise1, Promise.resolve()]);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(harness1.state.loading).toBe(false);
        expect(harness1.state.loadingMore).toBe(false);
        expect(harness1.state.unreadCount).toBe(1);
        expect(harness1.state.items.map((item) => item.id)).toEqual(["n-arrived"]);
        expect(harness1.state.nextCursor).toBeNull();

        // Case 2: foreground append (Load more) in flight on Unread when PATCH returns unreadCount > 0.
        const patchDeferred2 = createDeferred<Response>();
        const staleAppendDeferred2 = createDeferred<Response>();
        const refreshDeferred2 = createDeferred<Response>();
        const fetchMock2 = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(patchDeferred2.promise)
            .mockReturnValueOnce(staleAppendDeferred2.promise)
            .mockReturnValueOnce(refreshDeferred2.promise);
        const harness2 = createFeedHarness(fetchMock2);
        harness2.controller.setFilterState("unread");

        const markPromise2 = harness2.controller.markAllRead(2);
        const staleAppendPromise2 = harness2.controller.fetchFeed({
            targetFilter: "unread",
            cursor: "cursor-1",
            mode: "append",
        });
        expect(harness2.state.loadingMore).toBe(true);

        patchDeferred2.resolve(makeMarkReadResponse(1));
        await markPromise2;
        expect(harness2.state.loadingMore).toBe(false);
        expect(harness2.state.loading).toBe(true);

        refreshDeferred2.resolve(makeFeedResponse([arrivedItem], 1, "cursor-new"));
        staleAppendDeferred2.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[0]], 2, "cursor-old"));
        await Promise.all([staleAppendPromise2, Promise.resolve()]);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(harness2.state.loading).toBe(false);
        expect(harness2.state.loadingMore).toBe(false);
        expect(harness2.state.unreadCount).toBe(1);
        expect(harness2.state.items.map((item) => item.id)).toEqual(["n-arrived"]);
        expect(harness2.state.nextCursor).toBe("cursor-new");
    });

    it("does not poll on a background interval in notification-center.tsx", () => {
        const source = readFileSync(
            path.resolve(process.cwd(), "src/components/shells/notification-center.tsx"),
            "utf8",
        );
        expect(source).not.toContain("POLL_INTERVAL_MS");
        expect(source).not.toContain("setInterval");
    });

    it("refreshes on visibility, online, and SW push events only when the tab is visible", () => {
        const docTarget = new EventTarget();
        const winTarget = new EventTarget();
        const swTarget = new EventTarget();
        let visibilityState: DocumentVisibilityState = "hidden";
        const doc = {
            get visibilityState() {
                return visibilityState;
            },
            addEventListener: docTarget.addEventListener.bind(docTarget),
            removeEventListener: docTarget.removeEventListener.bind(docTarget),
        };
        const refresh = vi.fn();

        const detach = attachNotificationRefreshListeners(refresh, {
            doc,
            win: winTarget,
            sw: swTarget,
        });

        const swPush = () =>
            new MessageEvent("message", { data: { type: "SYCOMP_NOTIFICATION_RECEIVED" } });

        // Hidden tabs skip all automatic refresh triggers.
        docTarget.dispatchEvent(new Event("visibilitychange"));
        winTarget.dispatchEvent(new Event("online"));
        swTarget.dispatchEvent(swPush());
        expect(refresh).not.toHaveBeenCalled();

        // Visible tabs refresh on all three triggers, ignoring unrelated SW messages.
        visibilityState = "visible";
        docTarget.dispatchEvent(new Event("visibilitychange"));
        winTarget.dispatchEvent(new Event("online"));
        swTarget.dispatchEvent(new MessageEvent("message", { data: { type: "OTHER" } }));
        swTarget.dispatchEvent(swPush());
        expect(refresh).toHaveBeenCalledTimes(3);

        detach();
        docTarget.dispatchEvent(new Event("visibilitychange"));
        winTarget.dispatchEvent(new Event("online"));
        swTarget.dispatchEvent(swPush());
        expect(refresh).toHaveBeenCalledTimes(3);
    });
});

function createPreferencesHarness(
    overrides: Partial<Parameters<typeof createNotificationPreferencesController>[1]> = {},
) {
    const state = {
        loading: true,
        error: null as string | null,
        status: null as PushSubscriptionStatusDto | null,
        envState: "checking" as PushEnvironmentState,
        permission: "unsupported" as NotificationPermission | "unsupported",
        localEndpointHash: null as string | null,
        submittingAction: null as string | null,
    };
    const notify = {
        success: vi.fn(),
        error: vi.fn(),
    };
    const defaultFetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ data: SAMPLE_STATUS }), {
            status: 200,
            headers: { "content-type": "application/json" },
        }),
    );

    const controller = createNotificationPreferencesController(
        {
            setLoading: (v) => {
                state.loading = v;
            },
            setError: (v) => {
                state.error = v;
            },
            setStatus: (v) => {
                state.status = v;
            },
            setEnvState: (v) => {
                state.envState = v;
            },
            setPermission: (v) => {
                state.permission = v;
            },
            setLocalEndpointHash: (v) => {
                state.localEndpointHash = v;
            },
            setSubmittingAction: (v) => {
                state.submittingAction = v;
            },
        },
        {
            fetchImpl: defaultFetch,
            notify,
            isIosNonStandalone: () => false,
            isPushSupportedInBrowser: () => true,
            getNotificationPermission: () => "granted",
            requestNotificationPermission: vi.fn().mockResolvedValue("granted"),
            waitForActivation: vi.fn().mockResolvedValue(true),
            hashEndpoint: vi.fn().mockResolvedValue("abc123"),
            sleep: vi.fn().mockResolvedValue(undefined),
            swRetryDelayMs: 10,
            activationTimeoutMs: 50,
            ...overrides,
        },
    );

    return { state, notify, controller, defaultFetch };
}

function makeFakeSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/device-1") {
    return {
        endpoint,
        getKey: (name: "p256dh" | "auth") =>
            name === "p256dh" ? new Uint8Array(65).fill(1).buffer : new Uint8Array(16).fill(2).buffer,
        toJSON: () => ({}),
        unsubscribe: vi.fn().mockResolvedValue(true),
    } as unknown as PushSubscription & { unsubscribe: ReturnType<typeof vi.fn> };
}

describe("notification preferences controller behavior", () => {
    it("retries getRegistration('/') once on first visit and settles on no_sw if still missing", async () => {
        const fakeSub = makeFakeSubscription();
        const reg = {
            active: { state: "activated" },
            pushManager: { getSubscription: vi.fn().mockResolvedValue(fakeSub) },
        } as unknown as ServiceWorkerRegistration;
        const getReg = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(reg);
        const sleep = vi.fn().mockResolvedValue(undefined);

        const recovering = createPreferencesHarness({ getServiceWorkerRegistration: getReg, sleep });
        await recovering.controller.loadState(true);
        expect(getReg).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(recovering.state.envState).toBe("ready");
        expect(recovering.state.localEndpointHash).toBe("abc123");

        const missingReg = vi.fn().mockResolvedValue(undefined);
        const missing = createPreferencesHarness({ getServiceWorkerRegistration: missingReg });
        await missing.controller.loadState(true);
        expect(missingReg).toHaveBeenCalledTimes(2);
        expect(missing.state.envState).toBe("no_sw");
        expect(missing.state.localEndpointHash).toBeNull();
    });

    it("requests permission before waiting for SW activation and handles denied/default cleanly", async () => {
        const order: string[] = [];
        const requestPermission = vi.fn(async () => {
            order.push("permission");
            return "denied" as NotificationPermission;
        });
        const getReg = vi.fn(async () => {
            order.push("getReg");
            return undefined;
        });
        const waitForActivation = vi.fn(async () => {
            order.push("wait");
            return true;
        });

        const denied = createPreferencesHarness({
            getNotificationPermission: () => "default",
            requestNotificationPermission: requestPermission,
            getServiceWorkerRegistration: getReg,
            waitForActivation,
        });
        await denied.controller.loadState(false);
        order.length = 0;
        getReg.mockClear();

        await denied.controller.enable();
        expect(order).toEqual(["permission"]);
        expect(waitForActivation).not.toHaveBeenCalled();
        expect(getReg).not.toHaveBeenCalled();
        expect(denied.state.envState).toBe("denied");
        expect(denied.notify.error).toHaveBeenCalledTimes(1);

        const dismissed = createPreferencesHarness({
            getNotificationPermission: () => "default",
            requestNotificationPermission: vi.fn().mockResolvedValue("default"),
            waitForActivation,
        });
        await dismissed.controller.loadState(false);
        await dismissed.controller.enable();
        expect(dismissed.notify.error).not.toHaveBeenCalled();
        expect(dismissed.state.submittingAction).toBeNull();
    });

    it("aborts enable without calling subscribe when SW activation does not complete", async () => {
        const subscribe = vi.fn();
        const reg = {
            active: null,
            pushManager: { getSubscription: vi.fn().mockResolvedValue(null), subscribe },
        } as unknown as ServiceWorkerRegistration;
        const callOrder: string[] = [];
        const requestPermission = vi.fn(async () => {
            callOrder.push("permission");
            return "granted" as NotificationPermission;
        });
        const waitForActivation = vi.fn(async () => {
            callOrder.push("wait");
            return false;
        });

        const harness = createPreferencesHarness({
            getNotificationPermission: () => "default",
            requestNotificationPermission: requestPermission,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            waitForActivation,
        });
        await harness.controller.loadState(false);
        await harness.controller.enable();

        expect(callOrder).toEqual(["permission", "wait"]);
        expect(subscribe).not.toHaveBeenCalled();
        expect(harness.notify.error).toHaveBeenCalledWith(
            expect.stringContaining("Background setup is still finishing"),
        );
    });

    it("retries InvalidStateError only when an existing subscription is present and handles 503 cleanup", async () => {
        const existingSub = makeFakeSubscription("https://fcm.googleapis.com/fcm/send/old");
        const freshSub = makeFakeSubscription("https://fcm.googleapis.com/fcm/send/new");
        const invalidStateErr = Object.assign(new Error("key mismatch"), {
            name: "InvalidStateError",
        });

        const subscribeWithExisting = vi
            .fn()
            .mockRejectedValueOnce(invalidStateErr)
            .mockResolvedValueOnce(freshSub);
        const regWithExisting = {
            active: { state: "activated" },
            pushManager: {
                getSubscription: vi
                    .fn()
                    .mockResolvedValueOnce(null)
                    .mockResolvedValueOnce(existingSub),
                subscribe: subscribeWithExisting,
            },
        } as unknown as ServiceWorkerRegistration;

        const fetchRetry = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 }),
            )
            .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: "sub-new" } }), { status: 201 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 }),
            );

        const retryHarness = createPreferencesHarness({
            fetchImpl: fetchRetry,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(regWithExisting),
        });
        await retryHarness.controller.loadState(false);
        await retryHarness.controller.enable();

        expect(existingSub.unsubscribe).toHaveBeenCalledTimes(1);
        expect(subscribeWithExisting).toHaveBeenCalledTimes(2);
        expect(retryHarness.notify.success).toHaveBeenCalledTimes(1);

        // No existing subscription -> do not blindly retry subscribe.
        const subscribeWithoutExisting = vi.fn().mockRejectedValueOnce(invalidStateErr);
        const regWithoutExisting = {
            active: { state: "activated" },
            pushManager: {
                getSubscription: vi.fn().mockResolvedValue(null),
                subscribe: subscribeWithoutExisting,
            },
        } as unknown as ServiceWorkerRegistration;
        const noRetryHarness = createPreferencesHarness({
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(regWithoutExisting),
        });
        await noRetryHarness.controller.loadState(false);
        await noRetryHarness.controller.enable();
        expect(subscribeWithoutExisting).toHaveBeenCalledTimes(1);
        expect(noRetryHarness.notify.error).toHaveBeenCalledTimes(1);

        // 503 POST unsubscribes locally and reloads state.
        const sub503 = makeFakeSubscription();
        const reg503 = {
            active: { state: "activated" },
            pushManager: {
                getSubscription: vi.fn().mockResolvedValue(null),
                subscribe: vi.fn().mockResolvedValueOnce(sub503),
            },
        } as unknown as ServiceWorkerRegistration;
        const fetch503 = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 }),
            )
            .mockResolvedValueOnce(new Response(JSON.stringify({ error: {} }), { status: 503 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 }),
            );
        const harness503 = createPreferencesHarness({
            fetchImpl: fetch503,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg503),
        });
        await harness503.controller.loadState(false);
        await harness503.controller.enable();
        expect(sub503.unsubscribe).toHaveBeenCalledTimes(1);
        expect(harness503.notify.error).toHaveBeenCalledWith(
            "Web Push is not configured on this server.",
        );
        expect(fetch503).toHaveBeenCalledTimes(3);
    });

    it("enforces server-first DELETE before local unsubscribe across all removal actions", async () => {
        const localSub = makeFakeSubscription();
        const reg = {
            active: { state: "activated" },
            pushManager: { getSubscription: vi.fn().mockResolvedValue(localSub) },
        } as unknown as ServiceWorkerRegistration;

        // Server DELETE failure preserves local subscription.
        const fetchFail = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 }),
            )
            .mockResolvedValueOnce(new Response(JSON.stringify({ error: {} }), { status: 500 }));
        const failHarness = createPreferencesHarness({
            fetchImpl: fetchFail,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            getCurrentSubscription: vi.fn().mockResolvedValue(localSub),
        });
        await failHarness.controller.loadState(false);
        await failHarness.controller.disableThisDevice();
        expect(localSub.unsubscribe).not.toHaveBeenCalled();
        expect(failHarness.notify.error).toHaveBeenCalledTimes(1);

        // disableThisDevice success unsubscribes locally and reloads.
        const okJson = () => new Response(JSON.stringify({ data: SAMPLE_STATUS }), { status: 200 });
        const fetchThisOk = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(okJson())
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
            .mockResolvedValueOnce(okJson());
        const thisOkHarness = createPreferencesHarness({
            fetchImpl: fetchThisOk,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            getCurrentSubscription: vi.fn().mockResolvedValue(localSub),
        });
        await thisOkHarness.controller.loadState(false);
        await thisOkHarness.controller.disableThisDevice();
        expect(localSub.unsubscribe).toHaveBeenCalledTimes(1);
        expect(fetchThisOk).toHaveBeenCalledTimes(3);

        // removeDevice(id, false) leaves local subscription untouched.
        localSub.unsubscribe.mockClear();
        const fetchOtherOk = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(okJson())
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
            .mockResolvedValueOnce(okJson());
        const otherHarness = createPreferencesHarness({
            fetchImpl: fetchOtherOk,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            getCurrentSubscription: vi.fn().mockResolvedValue(localSub),
        });
        await otherHarness.controller.loadState(false);
        await otherHarness.controller.removeDevice("sub-2", false);
        expect(localSub.unsubscribe).not.toHaveBeenCalled();

        // removeDevice(id, true) unsubscribes locally.
        const fetchCurrentOk = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(okJson())
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
            .mockResolvedValueOnce(okJson());
        const currentHarness = createPreferencesHarness({
            fetchImpl: fetchCurrentOk,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            getCurrentSubscription: vi.fn().mockResolvedValue(localSub),
        });
        await currentHarness.controller.loadState(false);
        await currentHarness.controller.removeDevice("sub-1", true);
        expect(localSub.unsubscribe).toHaveBeenCalledTimes(1);

        // disableAllDevices unsubscribes locally.
        localSub.unsubscribe.mockClear();
        const fetchAllOk = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(okJson())
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
            .mockResolvedValueOnce(okJson());
        const allHarness = createPreferencesHarness({
            fetchImpl: fetchAllOk,
            getServiceWorkerRegistration: vi.fn().mockResolvedValue(reg),
            getCurrentSubscription: vi.fn().mockResolvedValue(localSub),
        });
        await allHarness.controller.loadState(false);
        await allHarness.controller.disableAllDevices();
        expect(localSub.unsubscribe).toHaveBeenCalledTimes(1);
    });
});
