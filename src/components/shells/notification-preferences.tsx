"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, BellRing, Info, Loader2, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import type { PushSubscriptionStatusDto } from "@/lib/notifications/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatNotificationTimestamp } from "./notification-center";
import {
    extractPushSubscriptionKeys,
    getCurrentPushSubscriptionWithTimeout,
    isIosNonStandalone,
    isPushSupportedInBrowser,
    sha256Hex,
    urlBase64ToUint8Array,
    waitForServiceWorkerActivation,
} from "./push-client";

export type PushEnvironmentState =
    | "checking"
    | "ready"
    | "ios_non_standalone"
    | "unsupported"
    | "no_sw"
    | "denied";

export interface NotificationPreferencesViewProps {
    loading: boolean;
    error: string | null;
    status: PushSubscriptionStatusDto | null;
    envState: PushEnvironmentState;
    permission: NotificationPermission | "unsupported";
    localEndpointHash: string | null;
    submittingAction: "enable" | "disable_this" | "disable_all" | string | null;
    onRetry: () => void;
    onEnable: () => void;
    onDisableThisDevice: () => void;
    onRemoveDevice: (subscriptionId: string, isCurrentDevice: boolean) => void;
    onDisableAllDevices: () => void;
}

export function NotificationPreferencesView({
    loading,
    error,
    status,
    envState,
    permission,
    localEndpointHash,
    submittingAction,
    onRetry,
    onEnable,
    onDisableThisDevice,
    onRemoveDevice,
    onDisableAllDevices,
}: NotificationPreferencesViewProps) {
    const busy = submittingAction !== null;
    const devices = status?.devices ?? [];
    const currentDevice = localEndpointHash
        ? (devices.find((device) => device.endpointHash === localEndpointHash) ?? null)
        : null;
    const isEnabledHere = Boolean(currentDevice);

    let statusBadge = <Badge variant="neutral">In-app only</Badge>;
    if (loading) {
        statusBadge = <Skeleton className="h-6 w-24 rounded-full" />;
    } else if (status?.pushEnabled && (envState === "denied" || permission === "denied")) {
        statusBadge = (
            <Badge variant="warning">
                <BellOff className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                Blocked
            </Badge>
        );
    } else if (status?.pushEnabled && envState === "ready" && isEnabledHere) {
        statusBadge = (
            <Badge variant="success">
                <BellRing className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                Enabled on this device
            </Badge>
        );
    }

    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                        <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                            <Bell className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        <div>
                            <CardTitle>Push Notifications</CardTitle>
                            <CardDescription className="mt-1">
                                Receive optional browser alerts on this device alongside your in-app
                                notification inbox.
                            </CardDescription>
                        </div>
                    </div>
                    {statusBadge}
                </div>
            </CardHeader>

            <CardContent className="flex flex-col gap-4">
                {loading ? (
                    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading notification preferences">
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-10 w-48" />
                    </div>
                ) : error ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                        <span>{error}</span>
                        <Button variant="secondary" size="sm" onClick={onRetry}>
                            Retry
                        </Button>
                    </div>
                ) : (
                    <>
                        {!status?.pushEnabled ? (
                            <div
                                role="status"
                                className="flex items-start gap-2.5 rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground"
                            >
                                <Info
                                    className="mt-0.5 size-4 shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <p>
                                    Web Push is not yet enabled on this environment. In-App
                                    Notifications in the header bell remain active.
                                </p>
                            </div>
                        ) : envState === "ios_non_standalone" ? (
                            <div
                                role="status"
                                className="flex items-start gap-2.5 rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground"
                            >
                                <Smartphone
                                    className="mt-0.5 size-4 shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <div className="flex flex-col gap-1">
                                    <p className="font-medium text-foreground">
                                        Install to your Home Screen for iPhone and iPad push alerts
                                    </p>
                                    <p>
                                        On iOS and iPadOS 16.4+, open this page in Safari, tap{" "}
                                        <span className="font-medium text-foreground">Share</span>,
                                        then choose{" "}
                                        <span className="font-medium text-foreground">
                                            Add to Home Screen
                                        </span>
                                        . Open the installed app to enable Web Push. Your in-app
                                        notification feed remains active in Safari.
                                    </p>
                                </div>
                            </div>
                        ) : envState === "unsupported" ? (
                            <div
                                role="status"
                                className="flex items-start gap-2.5 rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground"
                            >
                                <Info
                                    className="mt-0.5 size-4 shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <p>
                                    This browser does not support Web Push notifications. Your
                                    in-app notification feed remains active.
                                </p>
                            </div>
                        ) : envState === "no_sw" ? (
                            <div
                                role="status"
                                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground"
                            >
                                <div className="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
                                    <Info
                                        className="mt-0.5 size-4 shrink-0"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                    <p>
                                        No active Service Worker is registered for this session yet.
                                        First-time setup may still be finishing (or unavailable in
                                        local development or restricted browsing modes). Your in-app
                                        notification feed remains active.
                                    </p>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={busy}
                                    onClick={onRetry}
                                >
                                    Retry
                                </Button>
                            </div>
                        ) : envState === "denied" || permission === "denied" ? (
                            <div
                                role="status"
                                className="flex items-start gap-2.5 rounded-md border border-warning/25 bg-warning/10 px-4 py-3 text-sm text-warning"
                            >
                                <BellOff
                                    className="mt-0.5 size-4 shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <p>
                                    Notifications are blocked for this site. To receive push alerts
                                    on this device, allow Notifications in your browser site
                                    settings and reload the page.
                                </p>
                            </div>
                        ) : envState === "ready" ? (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/60 px-4 py-3">
                                <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
                                    {isEnabledHere
                                        ? "Push alerts are active on this device. Disabling stops future push dispatches to this device; your in-app inbox stays active."
                                        : "Enable push notifications to receive alerts about published notices, events, and assigned tasks even when this tab is closed."}
                                </p>
                                {isEnabledHere ? (
                                    <Button
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={onDisableThisDevice}
                                    >
                                        {submittingAction === "disable_this" ? (
                                            <Loader2
                                                className="size-4 animate-spin"
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <BellOff
                                                className="size-4"
                                                strokeWidth={1.75}
                                                aria-hidden="true"
                                            />
                                        )}
                                        Disable on This Device
                                    </Button>
                                ) : (
                                    <Button
                                        variant="primary"
                                        disabled={busy || !status.vapidPublicKey}
                                        onClick={onEnable}
                                    >
                                        {submittingAction === "enable" ? (
                                            <Loader2
                                                className="size-4 animate-spin"
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <BellRing
                                                className="size-4"
                                                strokeWidth={1.75}
                                                aria-hidden="true"
                                            />
                                        )}
                                        Enable Push Notifications
                                    </Button>
                                )}
                            </div>
                        ) : null}

                        {devices.length > 0 ? (
                            <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h3 className="text-sm font-medium text-foreground">
                                        Registered Devices ({devices.length})
                                    </h3>
                                    {devices.length > 1 ? (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={busy}
                                            onClick={onDisableAllDevices}
                                        >
                                            {submittingAction === "disable_all" ? (
                                                <Loader2
                                                    className="size-4 animate-spin"
                                                    aria-hidden="true"
                                                />
                                            ) : (
                                                <BellOff
                                                    className="size-4"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                            )}
                                            Disable on All Devices
                                        </Button>
                                    ) : null}
                                </div>

                                <ul className="divide-y divide-border rounded-md border border-border">
                                    {devices.map((device) => {
                                        const isCurrent =
                                            Boolean(localEndpointHash) &&
                                            device.endpointHash === localEndpointHash;
                                        const isRemoving = submittingAction === device.id;

                                        return (
                                            <li
                                                key={device.id}
                                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                                            >
                                                <div className="flex min-w-0 flex-1 items-start gap-3">
                                                    <Smartphone
                                                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                                        strokeWidth={1.75}
                                                        aria-hidden="true"
                                                    />
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="truncate text-sm font-medium">
                                                                {device.deviceLabel || "Browser"}
                                                            </span>
                                                            {isCurrent ? (
                                                                <Badge variant="brand">
                                                                    This device
                                                                </Badge>
                                                            ) : null}
                                                        </div>
                                                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                                                            <span>
                                                                Added{" "}
                                                                <time
                                                                    dateTime={device.createdAt}
                                                                    className="font-mono"
                                                                >
                                                                    {formatNotificationTimestamp(
                                                                        device.createdAt,
                                                                    )}
                                                                </time>
                                                            </span>
                                                            {device.lastSuccessAt ? (
                                                                <span>
                                                                    Last push{" "}
                                                                    <time
                                                                        dateTime={
                                                                            device.lastSuccessAt
                                                                        }
                                                                        className="font-mono"
                                                                    >
                                                                        {formatNotificationTimestamp(
                                                                            device.lastSuccessAt,
                                                                        )}
                                                                    </time>
                                                                </span>
                                                            ) : null}
                                                        </div>
                                                    </div>
                                                </div>

                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    disabled={busy}
                                                    aria-label={`Remove ${device.deviceLabel || "Browser"}`}
                                                    title={`Remove ${device.deviceLabel || "Browser"}`}
                                                    onClick={() =>
                                                        onRemoveDevice(device.id, isCurrent)
                                                    }
                                                >
                                                    {isRemoving ? (
                                                        <Loader2
                                                            className="size-4 animate-spin"
                                                            aria-hidden="true"
                                                        />
                                                    ) : (
                                                        <Trash2
                                                            className="size-4 text-muted-foreground"
                                                            strokeWidth={1.75}
                                                            aria-hidden="true"
                                                        />
                                                    )}
                                                </Button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ) : null}
                    </>
                )}
            </CardContent>
        </Card>
    );
}

function isInvalidStateError(error: unknown): boolean {
    if (error instanceof DOMException && error.name === "InvalidStateError") {
        return true;
    }
    if (typeof error === "object" && error !== null && "name" in error) {
        return (error as { name?: unknown }).name === "InvalidStateError";
    }
    return false;
}

export interface NotificationPreferencesCallbacks {
    setLoading: (loading: boolean) => void;
    setError: (error: string | null) => void;
    setStatus: (status: PushSubscriptionStatusDto | null) => void;
    setEnvState: (envState: PushEnvironmentState) => void;
    setPermission: (permission: NotificationPermission | "unsupported") => void;
    setLocalEndpointHash: (hash: string | null) => void;
    setSubmittingAction: (action: string | null) => void;
}

export interface NotificationPreferencesDeps {
    fetchImpl?: typeof fetch;
    notify?: {
        success: (message: string) => void;
        error: (message: string) => void;
    };
    isIosNonStandalone?: () => boolean;
    isPushSupportedInBrowser?: () => boolean;
    getNotificationPermission?: () => NotificationPermission;
    requestNotificationPermission?: () => Promise<NotificationPermission>;
    getServiceWorkerRegistration?: () => Promise<ServiceWorkerRegistration | undefined>;
    waitForActivation?: (
        registration: ServiceWorkerRegistration,
        timeoutMs?: number,
    ) => Promise<boolean>;
    getCurrentSubscription?: (timeoutMs?: number) => Promise<PushSubscription | null>;
    hashEndpoint?: (value: string) => Promise<string | null>;
    sleep?: (ms: number) => Promise<void>;
    swRetryDelayMs?: number;
    activationTimeoutMs?: number;
}

export function createNotificationPreferencesController(
    callbacks: NotificationPreferencesCallbacks,
    deps: NotificationPreferencesDeps = {},
) {
    const fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    const notify = deps.notify ?? { success: toast.success, error: toast.error };
    const checkIosNonStandalone = deps.isIosNonStandalone ?? isIosNonStandalone;
    const checkPushSupported = deps.isPushSupportedInBrowser ?? isPushSupportedInBrowser;
    const getNotificationPermission =
        deps.getNotificationPermission ?? (() => Notification.permission);
    const requestNotificationPermission =
        deps.requestNotificationPermission ?? (() => Notification.requestPermission());
    const getServiceWorkerRegistration =
        deps.getServiceWorkerRegistration ?? (() => navigator.serviceWorker.getRegistration("/"));
    const waitForActivation = deps.waitForActivation ?? waitForServiceWorkerActivation;
    const getCurrentSubscription =
        deps.getCurrentSubscription ?? getCurrentPushSubscriptionWithTimeout;
    const hashEndpoint = deps.hashEndpoint ?? sha256Hex;
    const sleep =
        deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const swRetryDelayMs = deps.swRetryDelayMs ?? 350;
    const activationTimeoutMs = deps.activationTimeoutMs ?? 4_000;

    let currentStatus: PushSubscriptionStatusDto | null = null;
    let currentLocalEndpointHash: string | null = null;
    let loadSeq = 0;

    function applyStatus(next: PushSubscriptionStatusDto | null) {
        currentStatus = next;
        callbacks.setStatus(next);
    }

    function applyLocalEndpointHash(next: string | null) {
        currentLocalEndpointHash = next;
        callbacks.setLocalEndpointHash(next);
    }

    async function loadState(showSpinner = false): Promise<void> {
        const seq = ++loadSeq;
        if (showSpinner) {
            callbacks.setLoading(true);
            callbacks.setError(null);
        }
        try {
            const response = await fetchImpl(ROUTES.api.notifications.subscriptions, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
            });
            if (!response.ok) {
                throw new Error("Could not load notification settings.");
            }
            const payload = (await response.json()) as { data?: PushSubscriptionStatusDto };
            if (seq !== loadSeq) {
                return;
            }
            if (!payload.data) {
                throw new Error("Invalid notification settings response.");
            }
            applyStatus(payload.data);
            callbacks.setError(null);

            if (checkIosNonStandalone()) {
                callbacks.setPermission("unsupported");
                callbacks.setEnvState("ios_non_standalone");
                applyLocalEndpointHash(null);
                return;
            }

            if (!checkPushSupported()) {
                callbacks.setPermission("unsupported");
                callbacks.setEnvState("unsupported");
                applyLocalEndpointHash(null);
                return;
            }

            const currentPermission = getNotificationPermission();
            callbacks.setPermission(currentPermission);

            let registration = await getServiceWorkerRegistration().catch(() => undefined);
            if (seq !== loadSeq) {
                return;
            }
            if (!registration && swRetryDelayMs > 0) {
                await sleep(swRetryDelayMs);
                if (seq !== loadSeq) {
                    return;
                }
                registration = await getServiceWorkerRegistration().catch(() => undefined);
                if (seq !== loadSeq) {
                    return;
                }
            }

            if (!registration || !registration.pushManager) {
                callbacks.setEnvState("no_sw");
                applyLocalEndpointHash(null);
                return;
            }

            const localSub = await registration.pushManager.getSubscription().catch(() => null);
            if (seq !== loadSeq) {
                return;
            }
            const hash = localSub?.endpoint ? await hashEndpoint(localSub.endpoint) : null;
            if (seq !== loadSeq) {
                return;
            }
            applyLocalEndpointHash(hash);

            callbacks.setEnvState(currentPermission === "denied" ? "denied" : "ready");
        } catch {
            if (seq !== loadSeq) {
                return;
            }
            callbacks.setError(
                "Could not load push notification settings. Check your connection and retry.",
            );
        } finally {
            if (seq === loadSeq) {
                callbacks.setLoading(false);
            }
        }
    }

    async function enable(): Promise<void> {
        if (!currentStatus?.pushEnabled || !currentStatus.vapidPublicKey) {
            return;
        }
        callbacks.setSubmittingAction("enable");
        try {
            // Request permission before awaiting SW activation to preserve browser user-gesture activation.
            let nextPermission = getNotificationPermission();
            if (nextPermission === "default") {
                nextPermission = await requestNotificationPermission();
            }
            callbacks.setPermission(nextPermission);
            if (nextPermission === "denied") {
                callbacks.setEnvState("denied");
                notify.error("Notification permission was blocked in browser settings.");
                return;
            }
            if (nextPermission !== "granted") {
                return;
            }

            const registration = await getServiceWorkerRegistration();
            if (!registration || !registration.pushManager) {
                callbacks.setEnvState("no_sw");
                notify.error("No active Service Worker is available for push alerts.");
                return;
            }

            const activated = await waitForActivation(registration, activationTimeoutMs);
            if (!activated) {
                notify.error(
                    "Background setup is still finishing. Please wait a moment and try again.",
                );
                return;
            }

            const subscribeOptions: PushSubscriptionOptionsInit = {
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(currentStatus.vapidPublicKey),
            };

            let subscription: PushSubscription;
            try {
                subscription = await registration.pushManager.subscribe(subscribeOptions);
            } catch (subscribeError) {
                // Retry once only when an existing subscription conflicts with a rotated VAPID key.
                if (!isInvalidStateError(subscribeError)) {
                    throw subscribeError;
                }
                const existing = await registration.pushManager.getSubscription();
                if (!existing) {
                    throw subscribeError;
                }
                await existing.unsubscribe().catch(() => {});
                subscription = await registration.pushManager.subscribe(subscribeOptions);
            }

            const keys = extractPushSubscriptionKeys(subscription);
            if (!keys) {
                await subscription.unsubscribe().catch(() => {});
                notify.error("Could not read browser push encryption keys.");
                return;
            }

            const response = await fetchImpl(ROUTES.api.notifications.subscriptions, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    endpoint: subscription.endpoint,
                    keys,
                }),
            });

            if (response.status === 503) {
                await subscription.unsubscribe().catch(() => {});
                notify.error("Web Push is not configured on this server.");
                await loadState();
                return;
            }
            if (!response.ok) {
                const body = (await response.json().catch(() => null)) as {
                    error?: { message?: string };
                } | null;
                notify.error(body?.error?.message ?? "Could not enable push notifications.");
                return;
            }

            notify.success("Push notifications enabled on this device.");
            await loadState();
        } catch {
            notify.error("Could not enable push notifications on this device.");
        } finally {
            callbacks.setSubmittingAction(null);
        }
    }

    async function deletePushSubscription(
        actionKey: string,
        selector: { endpoint: string } | { subscriptionId: string } | { allDevices: true },
        options: {
            unsubscribeLocal: boolean;
            localSubscription?: PushSubscription | null;
            successMessage: string;
            errorMessage: string;
        },
    ): Promise<void> {
        callbacks.setSubmittingAction(actionKey);
        try {
            const response = await fetchImpl(ROUTES.api.notifications.subscriptions, {
                method: "DELETE",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(selector),
            });
            if (!response.ok) {
                notify.error(options.errorMessage);
                return;
            }
            if (options.unsubscribeLocal) {
                const localSub =
                    options.localSubscription !== undefined
                        ? options.localSubscription
                        : await getCurrentSubscription(500);
                await localSub?.unsubscribe().catch(() => {});
            }
            notify.success(options.successMessage);
            await loadState();
        } catch {
            notify.error(options.errorMessage);
        } finally {
            callbacks.setSubmittingAction(null);
        }
    }

    async function disableThisDevice(): Promise<void> {
        callbacks.setSubmittingAction("disable_this");
        let delegated = false;
        try {
            const localSub = await getCurrentSubscription(500).catch(() => null);
            const matchedDevice = currentLocalEndpointHash
                ? currentStatus?.devices.find(
                      (device) => device.endpointHash === currentLocalEndpointHash,
                  )
                : undefined;

            const selector = localSub?.endpoint
                ? { endpoint: localSub.endpoint }
                : matchedDevice
                  ? { subscriptionId: matchedDevice.id }
                  : null;

            if (!selector) {
                await loadState();
                return;
            }

            delegated = true;
            await deletePushSubscription("disable_this", selector, {
                unsubscribeLocal: true,
                localSubscription: localSub,
                successMessage: "Future push dispatches stopped for this device.",
                errorMessage: "Could not disable push notifications on this device.",
            });
        } catch {
            notify.error("Could not disable push notifications on this device.");
        } finally {
            if (!delegated) {
                callbacks.setSubmittingAction(null);
            }
        }
    }

    async function removeDevice(subscriptionId: string, isCurrentDevice: boolean): Promise<void> {
        await deletePushSubscription(
            subscriptionId,
            { subscriptionId },
            {
                unsubscribeLocal: isCurrentDevice,
                successMessage: "Device removed from future push dispatches.",
                errorMessage: "Could not remove device.",
            },
        );
    }

    async function disableAllDevices(): Promise<void> {
        await deletePushSubscription(
            "disable_all",
            { allDevices: true },
            {
                unsubscribeLocal: true,
                successMessage: "Future push dispatches stopped for all devices.",
                errorMessage: "Could not disable push notifications on all devices.",
            },
        );
    }

    return {
        loadState,
        enable,
        disableThisDevice,
        removeDevice,
        disableAllDevices,
    };
}

export function NotificationPreferences() {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<PushSubscriptionStatusDto | null>(null);
    const [envState, setEnvState] = useState<PushEnvironmentState>("checking");
    const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
        "unsupported",
    );
    const [localEndpointHash, setLocalEndpointHash] = useState<string | null>(null);
    const [submittingAction, setSubmittingAction] = useState<string | null>(null);

    const [controller] = useState(() =>
        createNotificationPreferencesController({
            setLoading,
            setError,
            setStatus,
            setEnvState,
            setPermission,
            setLocalEndpointHash,
            setSubmittingAction,
        }),
    );

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void controller.loadState(false);
        }, 0);
        const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
        const onControllerChange = () => {
            void controller.loadState(false);
        };
        sw?.addEventListener("controllerchange", onControllerChange);
        return () => {
            window.clearTimeout(timer);
            sw?.removeEventListener("controllerchange", onControllerChange);
        };
    }, [controller]);

    return (
        <NotificationPreferencesView
            loading={loading}
            error={error}
            status={status}
            envState={envState}
            permission={permission}
            localEndpointHash={localEndpointHash}
            submittingAction={submittingAction}
            onRetry={() => void controller.loadState(true)}
            onEnable={() => void controller.enable()}
            onDisableThisDevice={() => void controller.disableThisDevice()}
            onRemoveDevice={(id, isCurrent) => void controller.removeDevice(id, isCurrent)}
            onDisableAllDevices={() => void controller.disableAllDevices()}
        />
    );
}
