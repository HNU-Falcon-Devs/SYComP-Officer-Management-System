"use client";

const ACTION_URL_REGEX = /^\/([^/\\]|$)/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

export function sanitizeClientActionUrl(url: string | null | undefined, fallback = "/"): string {
    const safeFallback =
        typeof fallback === "string" &&
        fallback.trim().length >= 1 &&
        fallback.trim().length <= 255 &&
        !CONTROL_CHARS_RE.test(fallback.trim()) &&
        ACTION_URL_REGEX.test(fallback.trim())
            ? fallback.trim()
            : "/";
    if (typeof url !== "string") {
        return safeFallback;
    }
    const trimmed = url.trim();
    if (
        trimmed.length < 1 ||
        trimmed.length > 255 ||
        CONTROL_CHARS_RE.test(trimmed) ||
        !ACTION_URL_REGEX.test(trimmed)
    ) {
        return safeFallback;
    }
    return trimmed;
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
    const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
    const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData =
        typeof atob === "function"
            ? atob(base64)
            : Buffer.from(base64, "base64").toString("binary");
    const buffer = new ArrayBuffer(rawData.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < rawData.length; i += 1) {
        bytes[i] = rawData.charCodeAt(i);
    }
    return bytes;
}

export function arrayBufferToBase64Url(buffer: ArrayBuffer | null | undefined): string | null {
    if (!buffer || buffer.byteLength === 0) {
        return null;
    }
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    const base64 =
        typeof btoa === "function"
            ? btoa(binary)
            : Buffer.from(binary, "binary").toString("base64");
    return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(value: string): Promise<string | null> {
    try {
        if (typeof globalThis.crypto?.subtle?.digest !== "function") {
            return null;
        }
        const encoded = new TextEncoder().encode(value);
        const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
        const bytes = new Uint8Array(digest);
        let hex = "";
        for (let i = 0; i < bytes.byteLength; i += 1) {
            hex += bytes[i].toString(16).padStart(2, "0");
        }
        return hex;
    } catch {
        return null;
    }
}

export function isPushSupportedInBrowser(): boolean {
    if (typeof window === "undefined" || typeof navigator === "undefined") {
        return false;
    }
    return (
        window.isSecureContext !== false &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window
    );
}

interface NavigatorLike {
    userAgent?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
}

interface WindowLike {
    matchMedia?: (query: string) => { matches: boolean };
}

export function isIosNonStandalone(nav?: NavigatorLike, win?: WindowLike): boolean {
    const resolvedNav = nav ?? (typeof navigator !== "undefined" ? (navigator as NavigatorLike) : undefined);
    const resolvedWin = win ?? (typeof window !== "undefined" ? (window as WindowLike) : undefined);
    if (!resolvedNav) {
        return false;
    }

    const ua = resolvedNav.userAgent ?? "";
    const isLegacyIos = /iPhone|iPad|iPod/i.test(ua);
    const isIpadDesktopUa = /Macintosh/i.test(ua) && (resolvedNav.maxTouchPoints ?? 0) > 1;
    if (!isLegacyIos && !isIpadDesktopUa) {
        return false;
    }

    const isStandaloneNav = resolvedNav.standalone === true;
    const isStandaloneMedia = Boolean(
        resolvedWin?.matchMedia?.("(display-mode: standalone)").matches,
    );
    return !isStandaloneNav && !isStandaloneMedia;
}

export async function getCurrentPushSubscriptionWithTimeout(
    timeoutMs = 500,
): Promise<PushSubscription | null> {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
        return null;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        // Never use navigator.serviceWorker.ready — it hangs forever when no SW is registered.
        const lookup = navigator.serviceWorker
            .getRegistration("/")
            .then((registration) => registration?.pushManager?.getSubscription() ?? null)
            .catch(() => null);

        const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), timeoutMs);
        });

        return await Promise.race([lookup, timeout]);
    } catch {
        return null;
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

export async function waitForServiceWorkerActivation(
    registration: ServiceWorkerRegistration,
    timeoutMs = 4_000,
): Promise<boolean> {
    const activeWorker = registration.active;
    if (activeWorker && activeWorker.state !== "redundant") {
        if (!activeWorker.state || activeWorker.state === "activated") {
            return true;
        }
    }

    const pendingWorker =
        (activeWorker && activeWorker.state !== "redundant" ? activeWorker : null) ??
        registration.installing ??
        registration.waiting;
    if (!pendingWorker) {
        return false;
    }
    if (pendingWorker.state === "activated") {
        return true;
    }
    if (pendingWorker.state === "redundant") {
        return false;
    }

    return new Promise<boolean>((resolve) => {
        let settled = false;

        const finish = (result: boolean) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            pendingWorker.removeEventListener("statechange", onStateChange);
            resolve(result);
        };

        const onStateChange = () => {
            if (pendingWorker.state === "activated") {
                finish(true);
            } else if (pendingWorker.state === "redundant") {
                finish(Boolean(registration.active && registration.active.state !== "redundant"));
            }
        };

        const timer = setTimeout(() => finish(false), timeoutMs);
        pendingWorker.addEventListener("statechange", onStateChange);
    });
}

export function extractPushSubscriptionKeys(
    subscription: PushSubscription,
): { p256dh: string; auth: string } | null {
    const p256dh = arrayBufferToBase64Url(subscription.getKey?.("p256dh"));
    const auth = arrayBufferToBase64Url(subscription.getKey?.("auth"));
    if (p256dh && auth) {
        return { p256dh, auth };
    }

    const jsonKeys = subscription.toJSON?.().keys;
    if (jsonKeys?.p256dh && jsonKeys?.auth) {
        return {
            p256dh: jsonKeys.p256dh,
            auth: jsonKeys.auth,
        };
    }

    return null;
}
