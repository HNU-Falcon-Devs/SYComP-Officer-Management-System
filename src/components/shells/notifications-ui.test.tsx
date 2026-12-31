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
    createNotificationFeedFetcher,
    formatNotificationTimestamp,
    formatUnreadBadge,
    NotificationCenter,
    NotificationPanelView,
} from "./notification-center";
import {
    NotificationPreferences,
    NotificationPreferencesView,
} from "./notification-preferences";
import {
    arrayBufferToBase64Url,
    getCurrentPushSubscriptionWithTimeout,
    isIosNonStandalone,
    sanitizeClientActionUrl,
    sha256Hex,
    urlBase64ToUint8Array,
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
});

describe("notifications UI SSR safety and states", () => {
    it("renders NotificationCenter, NotificationPreferences, ShellA, and ShellB safely on SSR", () => {
        expect(renderToStaticMarkup(<NotificationCenter settingsHref="/portal/account" />)).toContain(
            'aria-label="Notifications"',
        );
        expect(renderToStaticMarkup(<NotificationPreferences />)).toContain("Push Notifications");
        expect(
            renderToStaticMarkup(
                <ShellA actor={SAMPLE_MEMBER}>
                    <p>Portal</p>
                </ShellA>,
            ),
        ).toContain('aria-label="Notifications"');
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
        expect(
            renderToStaticMarkup(<NotificationPreferencesView {...base} envState="no_sw" />),
        ).toContain("No active Service Worker");
        expect(
            renderToStaticMarkup(
                <NotificationPreferencesView {...base} envState="denied" permission="denied" />,
            ),
        ).toContain("Notifications are blocked for this site");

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
        error: null as string | null,
    };

    const fetcher = createNotificationFeedFetcher(
        {
            setItems: (updater) => {
                state.items = updater(state.items);
            },
            setNextCursor: (next) => {
                state.nextCursor = next;
            },
            setUnreadCount: (count) => {
                state.unreadCount = count;
            },
            setLoading: (loading) => {
                state.loading = loading;
            },
            setLoadingMore: (loadingMore) => {
                state.loadingMore = loadingMore;
            },
            setError: (error) => {
                state.error = error;
            },
        },
        fetchImpl,
    );

    return { state, fetcher };
}

describe("notification feed fetcher concurrency and pagination", () => {
    it("clears loadingMore and ignores stale append when superseded by a visible refresh", async () => {
        const appendDeferred = createDeferred<Response>();
        const refreshDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(appendDeferred.promise)
            .mockReturnValueOnce(refreshDeferred.promise);
        const { state, fetcher } = createFeedHarness(fetchMock);

        const appendPromise = fetcher({
            targetFilter: "all",
            cursor: "cursor-1",
            append: true,
        });
        expect(state.loadingMore).toBe(true);
        expect(state.loading).toBe(false);

        const refreshPromise = fetcher({ targetFilter: "all" });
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

    it("clears loading and loadingMore when superseded by a silent refresh", async () => {
        const appendDeferred = createDeferred<Response>();
        const silentDeferred = createDeferred<Response>();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(appendDeferred.promise)
            .mockReturnValueOnce(silentDeferred.promise);
        const { state, fetcher } = createFeedHarness(fetchMock);

        const appendPromise = fetcher({
            targetFilter: "all",
            cursor: "cursor-1",
            append: true,
        });
        expect(state.loadingMore).toBe(true);

        const silentPromise = fetcher({ targetFilter: "all", silent: true });
        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);

        silentDeferred.resolve(makeFeedResponse([], 5, null));
        await silentPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(5);
        expect(state.items.map((item) => item.id)).toEqual(["n-1"]);

        appendDeferred.resolve(makeFeedResponse([SAMPLE_NOTIFICATIONS[1]], 1, "cursor-stale"));
        await appendPromise;

        expect(state.loading).toBe(false);
        expect(state.loadingMore).toBe(false);
        expect(state.unreadCount).toBe(5);
        expect(state.nextCursor).toBe("cursor-1");
        expect(state.items.map((item) => item.id)).toEqual(["n-1"]);
    });

    it("appends deduplicated items and clears loadingMore on normal pagination", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                makeFeedResponse([SAMPLE_NOTIFICATIONS[0], SAMPLE_NOTIFICATIONS[1]], 2, "cursor-2"),
            );
        const { state, fetcher } = createFeedHarness(fetchMock);

        await fetcher({ targetFilter: "all", cursor: "cursor-1", append: true });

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
        const { state, fetcher } = createFeedHarness(fetchMock);

        const stalePromise = fetcher({ targetFilter: "all", cursor: "cursor-1", append: true });
        const activePromise = fetcher({ targetFilter: "unread" });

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
});
