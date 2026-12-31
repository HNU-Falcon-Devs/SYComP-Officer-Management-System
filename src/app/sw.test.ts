import { readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import manifest from "./manifest";

let options: {
    precacheEntries: string[];
    runtimeCaching: {
        method?: string;
        matcher: (input: object) => boolean;
        handler: (input: { request: Request }) => Promise<Response>;
    }[];
};
const matchPrecache = vi.fn();
const swListeners = new Map<string, (event: unknown) => void>();
vi.mock("serwist", () => ({
    Serwist: class {
        constructor(config: typeof options) {
            options = config;
        }
        addEventListeners() {}
        matchPrecache = matchPrecache;
    },
}));

beforeAll(async () => {
    vi.stubGlobal("self", {
        __SW_MANIFEST: ["/offline.html"],
        addEventListener: (type: string, listener: (event: unknown) => void) => {
            swListeners.set(type, listener);
        },
    });
    await import("./sw");
});
afterEach(() => vi.unstubAllGlobals());

it("ships standalone metadata and correctly sized PNGs", () => {
    const app = manifest();
    expect(app).toMatchObject({ name: "SYComP OMS", start_url: "/", display: "standalone" });
    expect(app.icons).toHaveLength(3);
    expect(app.icons).toContainEqual(
        expect.objectContaining({ purpose: "maskable", sizes: "512x512" }),
    );
    for (const icon of [...app.icons!, { src: "/icons/apple-touch-icon.png", sizes: "180x180" }]) {
        const bytes = readFileSync("public" + icon.src);
        expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).toBe(icon.sizes);
    }
});

it("limits runtime handling to same-origin document navigations", () => {
    expect(options.precacheEntries).toEqual(["/offline.html"]);
    expect(options.runtimeCaching).toHaveLength(1);
    const [route] = options.runtimeCaching;
    expect(route.method ?? "GET").toBe("GET");
    const matches = (path: string, headers = {}, mode = "navigate", sameOrigin = true) =>
        route.matcher({
            request: { mode, destination: "document", headers: new Headers(headers) },
            url: new URL(path, "https://example.test"),
            sameOrigin,
        });
    expect(matches("/account")).toBe(true);
    expect(matches("/api/auth/session")).toBe(false);
    expect(matches("/account?_rsc=1")).toBe(false);
    expect(matches("/account", { RSC: "1" })).toBe(false);
    expect(matches("/portal", { "Next-Router-Prefetch": "1" })).toBe(false);
    expect(matches("/portal", { "Sec-Purpose": "prefetch" })).toBe(false);
    expect(matches("/portal", {}, "cors")).toBe(false);
    expect(matches("/portal", {}, "navigate", false)).toBe(false);
});

it("preserves HTTP errors and only uses the anonymous document on network failure", async () => {
    const [{ handler }] = options.runtimeCaching;
    const request = new Request("https://example.test/account");
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    for (const status of [200, 400, 403, 409, 500]) {
        const response = new Response(null, { status });
        network.mockResolvedValueOnce(response);
        expect(await handler({ request })).toBe(response);
    }
    expect(matchPrecache).not.toHaveBeenCalled();
    network.mockRejectedValue(new TypeError("offline"));
    const fallback = new Response(readFileSync("public/offline.html", "utf8"));
    matchPrecache.mockResolvedValueOnce(fallback);
    expect(await handler({ request })).toBe(fallback);
    expect(matchPrecache).toHaveBeenCalledWith("/offline.html");
    expect((await handler({ request })).type).toBe("error");
});

function createSwEnv() {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const matchAll = vi.fn().mockResolvedValue([]);
    const openWindow = vi.fn().mockResolvedValue(null);
    vi.stubGlobal("self", {
        location: { origin: "https://example.test" },
        registration: { showNotification },
        clients: { matchAll, openWindow },
    });
    return { showNotification, matchAll, openWindow };
}

async function dispatchSwEvent(type: "push" | "notificationclick", event: Record<string, unknown>) {
    const listener = swListeners.get(type);
    expect(listener).toBeTypeOf("function");
    const pending: Promise<unknown>[] = [];
    listener!({
        ...event,
        waitUntil: (promise: Promise<unknown>) => {
            pending.push(promise);
        },
    });
    await Promise.all(pending);
}

it("handles push payloads, broadcasts only to same-origin windows, and sanitizes actionUrl", async () => {
    const { showNotification, matchAll } = createSwEnv();
    const sameOriginPost = vi.fn();
    const otherOriginPost = vi.fn();
    matchAll.mockResolvedValueOnce([
        { url: "https://example.test/dashboard", postMessage: sameOriginPost },
        { url: "https://attacker.test/dashboard", postMessage: otherOriginPost },
        { url: "not-a-valid-url", postMessage: otherOriginPost },
    ]);

    await dispatchSwEvent("push", {
        data: {
            json: () => ({
                notificationId: "notif-1",
                category: "EVENT_PUBLISHED",
                title: "Tech Summit 2026",
                body: "Registration is open.",
                actionUrl: "/portal/calendar",
                tag: "EVENT_PUBLISHED:evt-1",
            }),
        },
    });

    expect(showNotification).toHaveBeenCalledWith("Tech Summit 2026", {
        body: "Registration is open.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "EVENT_PUBLISHED:evt-1",
        data: {
            actionUrl: "/portal/calendar",
            notificationId: "notif-1",
            category: "EVENT_PUBLISHED",
        },
    });
    expect(matchAll).toHaveBeenCalledWith({ type: "window", includeUncontrolled: true });
    expect(sameOriginPost).toHaveBeenCalledWith({
        type: "SYCOMP_NOTIFICATION_RECEIVED",
        notificationId: "notif-1",
    });
    expect(otherOriginPost).not.toHaveBeenCalled();
});

it("falls back safely on malformed or missing push data and strips unsafe actionUrls", async () => {
    const { showNotification } = createSwEnv();

    await dispatchSwEvent("push", {
        data: {
            json: () => {
                throw new SyntaxError("Unexpected token");
            },
        },
    });
    await dispatchSwEvent("push", { data: null });

    for (const badUrl of [
        "https://evil.test/x",
        "//evil.test",
        "/\\evil",
        "javascript:alert(1)",
        "/a\nb",
        `/${"a".repeat(255)}`,
    ]) {
        await dispatchSwEvent("push", {
            data: {
                json: () => ({
                    title: "Notice",
                    body: "Body",
                    actionUrl: badUrl,
                    tag: "t",
                }),
            },
        });
    }

    expect(showNotification).toHaveBeenNthCalledWith(1, "SYComP OMS", {
        body: "You have a new notification.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "sycomp-general",
        data: {
            actionUrl: "/",
            notificationId: undefined,
            category: undefined,
        },
    });
    expect(showNotification).toHaveBeenNthCalledWith(2, "SYComP OMS", {
        body: "You have a new notification.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "sycomp-general",
        data: {
            actionUrl: "/",
            notificationId: undefined,
            category: undefined,
        },
    });
    for (let call = 3; call <= 8; call += 1) {
        expect(showNotification.mock.calls[call - 1]?.[1]?.data?.actionUrl).toBe("/");
    }
});

it("handles notificationclick by focusing and navigating a same-origin client or opening a window", async () => {
    const { matchAll, openWindow } = createSwEnv();
    const close = vi.fn();
    const focus = vi.fn().mockResolvedValue(undefined);
    const navigate = vi.fn().mockResolvedValue(undefined);
    const crossOriginFocus = vi.fn();

    matchAll.mockResolvedValueOnce([
        { url: "https://other.test/portal", focus: crossOriginFocus, navigate: vi.fn() },
        { url: "https://example.test/dashboard", focus, navigate },
    ]);

    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "/events/tech-summit?tab=overview" } },
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(crossOriginFocus).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("https://example.test/events/tech-summit?tab=overview");
    expect(openWindow).not.toHaveBeenCalled();

    // No same-origin client + unsafe external URL -> opens root on same origin
    matchAll.mockResolvedValueOnce([
        { url: "https://other.test/portal", focus: crossOriginFocus, navigate: vi.fn() },
    ]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "https://evil.test/phish" } },
    });
    expect(openWindow).toHaveBeenCalledWith("https://example.test/");

    // Protocol-relative URL stripped to root
    matchAll.mockResolvedValueOnce([]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "//evil.test/phish" } },
    });
    expect(openWindow).toHaveBeenLastCalledWith("https://example.test/");

    // Falls back to openWindow when client.navigate rejects
    const failingNavigate = vi.fn().mockRejectedValueOnce(new Error("cannot navigate"));
    matchAll.mockResolvedValueOnce([
        { url: "https://example.test/portal", focus, navigate: failingNavigate },
    ]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "/portal/announcements" } },
    });
    expect(openWindow).toHaveBeenLastCalledWith("https://example.test/portal/announcements");

    // Falls back to openWindow when client.focus rejects
    const failingFocus = vi.fn().mockRejectedValueOnce(new Error("cannot focus"));
    const skippedNavigate = vi.fn();
    matchAll.mockResolvedValueOnce([
        { url: "https://example.test/portal", focus: failingFocus, navigate: skippedNavigate },
    ]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "/tasks" } },
    });
    expect(skippedNavigate).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenLastCalledWith("https://example.test/tasks");

    // Falls back to openWindow when client.navigate is absent on a different route
    const focusNoNav = vi.fn().mockResolvedValue(undefined);
    matchAll.mockResolvedValueOnce([{ url: "https://example.test/dashboard", focus: focusNoNav }]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "/portal/calendar" } },
    });
    expect(focusNoNav).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenLastCalledWith("https://example.test/portal/calendar");

    // Stays focused without openWindow when already on targetUrl (even without navigate)
    const openWindowCallsBefore = openWindow.mock.calls.length;
    const focusSameUrl = vi.fn().mockResolvedValue(undefined);
    matchAll.mockResolvedValueOnce([
        { url: "https://example.test/portal/calendar", focus: focusSameUrl },
    ]);
    await dispatchSwEvent("notificationclick", {
        notification: { close, data: { actionUrl: "/portal/calendar" } },
    });
    expect(focusSameUrl).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledTimes(openWindowCallsBefore);
});
