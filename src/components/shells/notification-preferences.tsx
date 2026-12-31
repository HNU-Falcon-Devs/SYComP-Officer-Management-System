"use client";

import { useCallback, useEffect, useState } from "react";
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
    } else if (status?.pushEnabled && isEnabledHere) {
        statusBadge = (
            <Badge variant="success">
                <BellRing className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                Enabled on this device
            </Badge>
        );
    } else if (status?.pushEnabled && envState === "denied") {
        statusBadge = (
            <Badge variant="warning">
                <BellOff className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                Blocked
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
                                className="flex items-start gap-2.5 rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground"
                            >
                                <Info
                                    className="mt-0.5 size-4 shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <p>
                                    No active Service Worker is registered for this session (for
                                    example, in local development or restricted browsing modes).
                                    Your in-app notification feed remains active.
                                </p>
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

    const loadState = useCallback(async (showSpinner = false) => {
        if (showSpinner) {
            setLoading(true);
            setError(null);
        }
        try {
            const response = await fetch(ROUTES.api.notifications.subscriptions, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
            });
            if (!response.ok) {
                throw new Error("Could not load notification settings.");
            }
            const payload = (await response.json()) as { data?: PushSubscriptionStatusDto };
            if (!payload.data) {
                throw new Error("Invalid notification settings response.");
            }
            setStatus(payload.data);
            setError(null);

            if (isIosNonStandalone()) {
                setPermission("unsupported");
                setEnvState("ios_non_standalone");
                setLocalEndpointHash(null);
                return;
            }

            if (!isPushSupportedInBrowser()) {
                setPermission("unsupported");
                setEnvState("unsupported");
                setLocalEndpointHash(null);
                return;
            }

            const currentPermission = Notification.permission;
            setPermission(currentPermission);

            const registration = await navigator.serviceWorker
                .getRegistration("/")
                .catch(() => undefined);

            if (!registration || !registration.pushManager) {
                setEnvState("no_sw");
                setLocalEndpointHash(null);
                return;
            }

            const localSub = await registration.pushManager.getSubscription().catch(() => null);
            const hash = localSub?.endpoint ? await sha256Hex(localSub.endpoint) : null;
            setLocalEndpointHash(hash);

            setEnvState(currentPermission === "denied" ? "denied" : "ready");
        } catch {
            setError("Could not load push notification settings. Check your connection and retry.");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void loadState(false);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [loadState]);

    async function handleEnable() {
        if (!status?.pushEnabled || !status.vapidPublicKey) {
            return;
        }
        setSubmittingAction("enable");
        try {
            const registration = await navigator.serviceWorker.getRegistration("/");
            if (!registration || !registration.pushManager) {
                setEnvState("no_sw");
                toast.error("No active Service Worker is available for push alerts.");
                return;
            }

            let nextPermission = Notification.permission;
            if (nextPermission === "default") {
                nextPermission = await Notification.requestPermission();
            }
            setPermission(nextPermission);
            if (nextPermission === "denied") {
                setEnvState("denied");
                toast.error("Notification permission was blocked in browser settings.");
                return;
            }
            if (nextPermission !== "granted") {
                return;
            }

            const subscribeOptions: PushSubscriptionOptionsInit = {
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(status.vapidPublicKey),
            };

            let subscription: PushSubscription;
            try {
                subscription = await registration.pushManager.subscribe(subscribeOptions);
            } catch (subscribeError) {
                // Retry once after clearing an existing subscription tied to a rotated VAPID key.
                if (!isInvalidStateError(subscribeError)) {
                    throw subscribeError;
                }
                const existing = await registration.pushManager.getSubscription();
                await existing?.unsubscribe().catch(() => {});
                subscription = await registration.pushManager.subscribe(subscribeOptions);
            }

            const keys = extractPushSubscriptionKeys(subscription);
            if (!keys) {
                await subscription.unsubscribe().catch(() => {});
                toast.error("Could not read browser push encryption keys.");
                return;
            }

            const response = await fetch(ROUTES.api.notifications.subscriptions, {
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
                toast.error("Web Push is not configured on this server.");
                await loadState();
                return;
            }
            if (!response.ok) {
                const body = (await response.json().catch(() => null)) as {
                    error?: { message?: string };
                } | null;
                toast.error(body?.error?.message ?? "Could not enable push notifications.");
                return;
            }

            toast.success("Push notifications enabled on this device.");
            await loadState();
        } catch {
            toast.error("Could not enable push notifications on this device.");
        } finally {
            setSubmittingAction(null);
        }
    }

    async function handleDisableThisDevice() {
        setSubmittingAction("disable_this");
        try {
            const localSub = await getCurrentPushSubscriptionWithTimeout(500);
            const matchedDevice = localEndpointHash
                ? status?.devices.find((device) => device.endpointHash === localEndpointHash)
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

            const response = await fetch(ROUTES.api.notifications.subscriptions, {
                method: "DELETE",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(selector),
            });
            if (!response.ok) {
                toast.error("Could not disable push notifications on this device.");
                return;
            }

            await localSub?.unsubscribe().catch(() => {});
            toast.success("Future push dispatches stopped for this device.");
            await loadState();
        } catch {
            toast.error("Could not disable push notifications on this device.");
        } finally {
            setSubmittingAction(null);
        }
    }

    async function handleRemoveDevice(subscriptionId: string, isCurrentDevice: boolean) {
        setSubmittingAction(subscriptionId);
        try {
            const response = await fetch(ROUTES.api.notifications.subscriptions, {
                method: "DELETE",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ subscriptionId }),
            });
            if (!response.ok) {
                toast.error("Could not remove device.");
                return;
            }
            if (isCurrentDevice) {
                const localSub = await getCurrentPushSubscriptionWithTimeout(500);
                await localSub?.unsubscribe().catch(() => {});
            }
            toast.success("Device removed from future push dispatches.");
            await loadState();
        } catch {
            toast.error("Could not remove device.");
        } finally {
            setSubmittingAction(null);
        }
    }

    async function handleDisableAllDevices() {
        setSubmittingAction("disable_all");
        try {
            const response = await fetch(ROUTES.api.notifications.subscriptions, {
                method: "DELETE",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ allDevices: true }),
            });
            if (!response.ok) {
                toast.error("Could not disable push notifications on all devices.");
                return;
            }
            const localSub = await getCurrentPushSubscriptionWithTimeout(500);
            await localSub?.unsubscribe().catch(() => {});
            toast.success("Future push dispatches stopped for all devices.");
            await loadState();
        } catch {
            toast.error("Could not disable push notifications on all devices.");
        } finally {
            setSubmittingAction(null);
        }
    }

    return (
        <NotificationPreferencesView
            loading={loading}
            error={error}
            status={status}
            envState={envState}
            permission={permission}
            localEndpointHash={localEndpointHash}
            submittingAction={submittingAction}
            onRetry={() => void loadState(true)}
            onEnable={() => void handleEnable()}
            onDisableThisDevice={() => void handleDisableThisDevice()}
            onRemoveDevice={(id, isCurrent) => void handleRemoveDevice(id, isCurrent)}
            onDisableAllDevices={() => void handleDisableAllDevices()}
        />
    );
}
