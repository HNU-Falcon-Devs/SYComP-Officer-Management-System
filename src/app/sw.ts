/// <reference lib="webworker" />
import { Serwist, type PrecacheEntry } from "serwist";

declare const self: ServiceWorkerGlobalScope & {
    __SW_MANIFEST: (PrecacheEntry | string)[];
};

const worker: Serwist = new Serwist({
    precacheEntries: self.__SW_MANIFEST,
    precacheOptions: { cleanURLs: false, directoryIndex: null, ignoreURLParametersMatching: [] },
    runtimeCaching: [
        {
            matcher: ({ request, sameOrigin, url }) =>
                sameOrigin &&
                request.mode === "navigate" &&
                request.destination === "document" &&
                !/^\/api(?:\/|$)/.test(url.pathname) &&
                !request.headers.has("RSC") &&
                !url.searchParams.has("_rsc") &&
                !request.headers.has("Next-Router-Prefetch") &&
                !request.headers.get("Sec-Purpose")?.includes("prefetch"),
            handler: async ({ request }) => {
                try {
                    return await fetch(request);
                } catch {
                    return (await worker.matchPrecache("/offline.html")) ?? Response.error();
                }
            },
        },
    ],
});

worker.addEventListeners();

const ACTION_URL_REGEX = /^\/([^/\\]|$)/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const DEFAULT_PUSH_TITLE = "SYComP OMS";
const DEFAULT_PUSH_BODY = "You have a new notification.";
const DEFAULT_PUSH_ACTION_URL = "/";
const DEFAULT_PUSH_TAG = "sycomp-general";
const NOTIFICATION_ICON = "/icons/icon-192.png";
const NOTIFICATION_MESSAGE_TYPE = "SYCOMP_NOTIFICATION_RECEIVED";

function sanitizeSwActionUrl(raw: unknown): string {
    if (typeof raw !== "string") {
        return DEFAULT_PUSH_ACTION_URL;
    }
    const trimmed = raw.trim();
    if (
        trimmed.length < 1 ||
        trimmed.length > 255 ||
        CONTROL_CHARS_RE.test(trimmed) ||
        !ACTION_URL_REGEX.test(trimmed)
    ) {
        return DEFAULT_PUSH_ACTION_URL;
    }
    return trimmed;
}

function clampString(raw: unknown, fallback: string, maxLength: number): string {
    if (typeof raw !== "string") {
        return fallback;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return fallback;
    }
    return trimmed.slice(0, maxLength);
}

self.addEventListener("push", (event) => {
    event.waitUntil(
        (async () => {
            let parsed: Record<string, unknown> | null = null;
            try {
                const candidate: unknown = event.data?.json();
                if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
                    parsed = candidate as Record<string, unknown>;
                }
            } catch {
                parsed = null;
            }

            const title = clampString(parsed?.title, DEFAULT_PUSH_TITLE, 160);
            const body = clampString(parsed?.body, DEFAULT_PUSH_BODY, 320);
            const actionUrl = sanitizeSwActionUrl(parsed?.actionUrl);
            const tag = clampString(parsed?.tag, DEFAULT_PUSH_TAG, 160);
            const notificationId =
                typeof parsed?.notificationId === "string" && parsed.notificationId.trim()
                    ? parsed.notificationId.trim()
                    : undefined;
            const category =
                typeof parsed?.category === "string" && parsed.category.trim()
                    ? parsed.category.trim()
                    : undefined;

            await self.registration.showNotification(title, {
                body,
                icon: NOTIFICATION_ICON,
                badge: NOTIFICATION_ICON,
                tag,
                data: {
                    actionUrl,
                    notificationId,
                    category,
                },
            });

            const origin = self.location.origin;
            const clients = await self.clients.matchAll({
                type: "window",
                includeUncontrolled: true,
            });
            for (const client of clients) {
                try {
                    if (new URL(client.url).origin === origin) {
                        client.postMessage({
                            type: NOTIFICATION_MESSAGE_TYPE,
                            notificationId,
                        });
                    }
                } catch {
                    // Ignore malformed client URLs.
                }
            }
        })(),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(
        (async () => {
            const origin = self.location.origin;
            const rawData = event.notification.data as { actionUrl?: unknown } | null | undefined;
            const safePath = sanitizeSwActionUrl(rawData?.actionUrl);
            let targetUrl = new URL(DEFAULT_PUSH_ACTION_URL, origin).href;
            try {
                const resolved = new URL(safePath, origin);
                if (resolved.origin === origin) {
                    targetUrl = resolved.href;
                }
            } catch {
                targetUrl = new URL(DEFAULT_PUSH_ACTION_URL, origin).href;
            }

            const clients = await self.clients.matchAll({
                type: "window",
                includeUncontrolled: true,
            });
            const sameOriginClient = clients.find((client) => {
                try {
                    return new URL(client.url).origin === origin;
                } catch {
                    return false;
                }
            });

            if (sameOriginClient) {
                try {
                    await sameOriginClient.focus();
                    if (sameOriginClient.url === targetUrl) {
                        return;
                    }
                    if (typeof sameOriginClient.navigate === "function") {
                        await sameOriginClient.navigate(targetUrl);
                        return;
                    }
                } catch {
                    // Fall through to openWindow when focus or navigate fails.
                }
            }

            await self.clients.openWindow(targetUrl);
        })(),
    );
});
