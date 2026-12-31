"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import { getCurrentPushSubscriptionWithTimeout } from "./push-client";

export type SignOutResult =
    | { ok: true }
    | { ok: false; uncertain: boolean; message: string };

export type SignOutPushSubscription = Pick<PushSubscription, "endpoint" | "unsubscribe">;

const UNCERTAIN_SIGN_OUT_MESSAGE =
    "Could not confirm sign-out. Your session may still be active — refresh or try again.";
const REJECTED_SIGN_OUT_MESSAGE = "Sign-out failed. Your session may still be active.";

function extractErrorMessage(body: unknown): string | null {
    if (!body || typeof body !== "object") return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== "object") return null;
    const message = (error as { message?: unknown }).message;
    return typeof message === "string" && message.trim().length > 0 ? message.trim() : null;
}

function isConfirmedLogoutPayload(body: unknown): boolean {
    if (!body || typeof body !== "object") return false;
    const data = (body as { data?: unknown }).data;
    if (!data || typeof data !== "object") return false;
    return (data as { loggedOut?: unknown }).loggedOut === true;
}

export async function requestLogout(
    fetchImpl: typeof fetch = fetch,
    pushEndpoint?: string | null,
): Promise<SignOutResult> {
    const trimmedEndpoint = pushEndpoint?.trim() || "";
    const init: RequestInit = trimmedEndpoint
        ? {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ pushEndpoint: trimmedEndpoint }),
          }
        : {
              method: "POST",
              credentials: "same-origin",
          };

    let response: Response;
    try {
        response = await fetchImpl(ROUTES.api.auth.logout, init);
    } catch {
        return {
            ok: false,
            uncertain: true,
            message: UNCERTAIN_SIGN_OUT_MESSAGE,
        };
    }

    const body: unknown = await response.json().catch(() => null);

    if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
            return {
                ok: false,
                uncertain: false,
                message: extractErrorMessage(body) ?? REJECTED_SIGN_OUT_MESSAGE,
            };
        }
        return {
            ok: false,
            uncertain: true,
            message: UNCERTAIN_SIGN_OUT_MESSAGE,
        };
    }

    if (!isConfirmedLogoutPayload(body)) {
        return {
            ok: false,
            uncertain: true,
            message: UNCERTAIN_SIGN_OUT_MESSAGE,
        };
    }

    return { ok: true };
}

export async function executeSignOut(options: {
    inFlightRef: { current: boolean };
    fetchImpl?: typeof fetch;
    getPushSubscription?: () => Promise<SignOutPushSubscription | null>;
    onPendingChange: (pending: boolean) => void;
    onSuccess: () => void;
    onError: (result: Extract<SignOutResult, { ok: false }>) => void;
}): Promise<SignOutResult | null> {
    if (options.inFlightRef.current) {
        return null;
    }

    options.inFlightRef.current = true;
    options.onPendingChange(true);

    // Avoid introducing an extra microtask when no service worker exists (keeps synchronous lock tests crisp).
    let subscription: SignOutPushSubscription | null = null;
    const shouldResolvePush =
        options.getPushSubscription !== undefined ||
        (typeof navigator !== "undefined" && "serviceWorker" in navigator);
    if (shouldResolvePush) {
        const resolver = options.getPushSubscription ?? getCurrentPushSubscriptionWithTimeout;
        try {
            subscription = await resolver();
        } catch {
            subscription = null;
        }
    }

    const result = await requestLogout(options.fetchImpl, subscription?.endpoint);

    if (result.ok) {
        if (subscription) {
            await Promise.resolve(subscription.unsubscribe()).catch(() => {});
        }
        options.onSuccess();
        return result;
    }

    options.inFlightRef.current = false;
    options.onPendingChange(false);
    options.onError(result);
    return result;
}

export function useSignOut() {
    const router = useRouter();
    const inFlightRef = useRef(false);
    const [signingOut, setSigningOut] = useState(false);

    async function handleSignOut() {
        await executeSignOut({
            inFlightRef,
            onPendingChange: setSigningOut,
            onSuccess: () => {
                toast.success("Signed out.");
                router.push(ROUTES.auth.login);
                router.refresh();
            },
            onError: (result) => {
                toast.error(result.message);
            },
        });
    }

    return { signingOut, handleSignOut };
}
