"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
    Bell,
    CalendarDays,
    CheckCheck,
    CheckSquare,
    ClipboardList,
    FileCheck2,
    FileText,
    Inbox,
    Megaphone,
    Settings,
    X,
    type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import type {
    NotificationCategory,
    NotificationDto,
    NotificationFeedFilter,
    NotificationFeedResponseDto,
} from "@/lib/notifications/types";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { sanitizeClientActionUrl } from "./push-client";

const NOTIFICATION_MESSAGE_TYPE = "SYCOMP_NOTIFICATION_RECEIVED";

const manilaDateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

const manilaTimeFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
});

export const NOTIFICATION_CATEGORY_META: Record<
    NotificationCategory,
    { label: string; icon: LucideIcon }
> = {
    ANNOUNCEMENT_PUBLISHED: { label: "Announcement", icon: Megaphone },
    EVENT_PUBLISHED: { label: "Event", icon: CalendarDays },
    PROPOSAL_SUBMITTED: { label: "Proposal", icon: FileText },
    PROPOSAL_REVIEWED: { label: "Proposal review", icon: FileCheck2 },
    TASK_ASSIGNED: { label: "Task assigned", icon: CheckSquare },
    TASK_UPDATED: { label: "Task update", icon: ClipboardList },
};

export function formatUnreadBadge(count: number): string | null {
    if (!Number.isFinite(count) || count <= 0) {
        return null;
    }
    if (count > 99) {
        return "99+";
    }
    return String(Math.floor(count));
}

export function formatNotificationTimestamp(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return iso;
    }
    return `${manilaDateFormatter.format(date)} ${manilaTimeFormatter.format(date)} PHT`;
}

export interface NotificationPanelViewProps {
    settingsHref: string;
    filter: NotificationFeedFilter;
    items: readonly NotificationDto[];
    unreadCount: number;
    loading: boolean;
    loadingMore: boolean;
    markingAll: boolean;
    error: string | null;
    hasMore: boolean;
    onClose: () => void;
    onFilterChange: (next: NotificationFeedFilter) => void;
    onMarkAllRead: () => void;
    onRetry: () => void;
    onLoadMore: () => void;
    onItemClick: (item: NotificationDto) => void;
}

export function NotificationPanelView({
    settingsHref,
    filter,
    items,
    unreadCount,
    loading,
    loadingMore,
    markingAll,
    error,
    hasMore,
    onClose,
    onFilterChange,
    onMarkAllRead,
    onRetry,
    onLoadMore,
    onItemClick,
}: NotificationPanelViewProps) {
    return (
        <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                    <h2 className="text-sm font-semibold tracking-tight">Notifications</h2>
                    {unreadCount > 0 ? (
                        <span className="inline-flex items-center rounded-full border border-brand-accent/25 bg-brand-soft px-2 py-0.5 font-mono text-xs font-medium text-primary dark:text-brand-accent">
                            {unreadCount > 99 ? "99+" : unreadCount}
                        </span>
                    ) : null}
                </div>
                <div className="flex items-center gap-1">
                    <Link
                        href={settingsHref}
                        onClick={onClose}
                        aria-label="Notification settings"
                        title="Notification settings"
                        className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:size-9"
                    >
                        <Settings className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Link>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-11 md:size-9"
                        aria-label="Close notifications"
                        onClick={onClose}
                    >
                        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
                <div role="tablist" aria-label="Filter notifications" className="flex items-center gap-1">
                    {(["all", "unread"] as const).map((tab) => {
                        const active = filter === tab;
                        return (
                            <button
                                key={tab}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => onFilterChange(tab)}
                                className={cn(
                                    "inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium transition-colors md:min-h-8",
                                    active
                                        ? "border-brand-accent/25 bg-brand-soft text-primary dark:text-brand-accent"
                                        : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                            >
                                {tab === "all" ? "All" : "Unread"}
                            </button>
                        );
                    })}
                </div>

                <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11 md:min-h-8"
                    disabled={unreadCount <= 0 || markingAll}
                    onClick={onMarkAllRead}
                >
                    <CheckCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    <span>{markingAll ? "Updating..." : "Mark all read"}</span>
                </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {loading ? (
                    <div className="flex flex-col divide-y divide-border" aria-busy="true" aria-label="Loading notifications">
                        {[0, 1, 2].map((key) => (
                            <div key={key} className="flex items-start gap-3 px-4 py-3">
                                <Skeleton className="mt-0.5 size-8 shrink-0 rounded-md" />
                                <div className="flex min-w-0 flex-1 flex-col gap-2">
                                    <Skeleton className="h-3.5 w-3/4" />
                                    <Skeleton className="h-3 w-full" />
                                    <Skeleton className="h-3 w-1/3" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : error ? (
                    <div className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center">
                        <p className="text-sm text-destructive">{error}</p>
                        <Button variant="secondary" size="sm" onClick={onRetry}>
                            Retry
                        </Button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                        <Inbox className="size-10 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
                        <p className="text-sm font-medium">
                            {filter === "unread" ? "You are all caught up" : "No notifications yet"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {filter === "unread"
                                ? "Switch to All to review earlier updates."
                                : "Updates about announcements, events, and tasks appear here."}
                        </p>
                    </div>
                ) : (
                    <ul className="divide-y divide-border" aria-label="Notification list">
                        {items.map((item) => {
                            const meta =
                                NOTIFICATION_CATEGORY_META[item.category] ??
                                NOTIFICATION_CATEGORY_META.TASK_UPDATED;
                            const Icon = meta.icon;
                            const isUnread = item.readAt === null;

                            return (
                                <li key={item.id}>
                                    <button
                                        type="button"
                                        onClick={() => onItemClick(item)}
                                        className={cn(
                                            "flex min-h-11 w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-150",
                                            isUnread
                                                ? "bg-brand-soft/40 hover:bg-brand-soft/65"
                                                : "bg-popover hover:bg-muted",
                                        )}
                                    >
                                        <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground">
                                            <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-start justify-between gap-2">
                                                <p className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
                                                    {item.title}
                                                </p>
                                                {isUnread ? (
                                                    <span className="mt-1.5 flex shrink-0 items-center">
                                                        <span
                                                            aria-hidden="true"
                                                            className="size-2 rounded-full bg-primary dark:bg-brand-accent"
                                                        />
                                                        <span className="sr-only">Unread</span>
                                                    </span>
                                                ) : null}
                                            </div>
                                            {item.body ? (
                                                <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                                    {item.body}
                                                </p>
                                            ) : null}
                                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                                <span>{meta.label}</span>
                                                <span aria-hidden="true">·</span>
                                                <time
                                                    dateTime={item.createdAt}
                                                    className="font-mono text-xs"
                                                >
                                                    {formatNotificationTimestamp(item.createdAt)}
                                                </time>
                                            </div>
                                        </div>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}

                {!loading && !error && hasMore ? (
                    <div className="border-t border-border p-3">
                        <Button
                            variant="secondary"
                            size="sm"
                            className="w-full"
                            disabled={loadingMore}
                            onClick={onLoadMore}
                        >
                            {loadingMore ? "Loading..." : "Load more"}
                        </Button>
                    </div>
                ) : null}
            </div>
        </>
    );
}

export type NotificationFeedMode = "replace" | "append" | "background" | "badge";

export interface NotificationFeedStateCallbacks {
    setItems: (updater: (prev: NotificationDto[]) => NotificationDto[]) => void;
    setNextCursor: (next: string | null) => void;
    setUnreadCount: (count: number | ((prev: number) => number)) => void;
    setLoading: (loading: boolean) => void;
    setLoadingMore: (loadingMore: boolean) => void;
    setMarkingAll: (markingAll: boolean) => void;
    setError: (error: string | null) => void;
}

export interface NotificationFeedRequestOptions {
    targetFilter: NotificationFeedFilter;
    mode?: NotificationFeedMode;
    cursor?: string;
}

export interface NotificationFeedControllerDeps {
    fetchImpl?: typeof fetch;
    notifyError?: (message: string) => void;
}

export function createNotificationFeedController(
    callbacks: NotificationFeedStateCallbacks,
    deps: NotificationFeedControllerDeps = {},
) {
    const fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    const notifyError = deps.notifyError ?? toast.error;

    let listSeq = 0;
    let unreadSeq = 0;
    let visibleListInFlight = false;
    let paginated = false;
    let currentFilter: NotificationFeedFilter = "all";
    let panelOpen = false;
    let markingAllInFlight = false;
    let markAllZeroSeq = 0;
    let markAllZeroIso: string | null = null;

    function applyReadStampIfCleared(
        items: NotificationDto[],
        targetFilter: NotificationFeedFilter,
        startedMarkAllSeq: number,
    ): NotificationDto[] {
        if (startedMarkAllSeq !== markAllZeroSeq && markAllZeroIso && targetFilter === "all") {
            return items.map((entry) => (entry.readAt ? entry : { ...entry, readAt: markAllZeroIso }));
        }
        return items;
    }

    async function fetchFeed(options: NotificationFeedRequestOptions): Promise<void> {
        const mode: NotificationFeedMode = options.mode ?? (options.cursor ? "append" : "replace");

        if (mode === "badge") {
            const reqUnreadSeq = ++unreadSeq;
            try {
                const params = new URLSearchParams({
                    filter: options.targetFilter,
                    limit: "1",
                });
                const response = await fetchImpl(
                    `${ROUTES.api.notifications.root}?${params.toString()}`,
                    {
                        method: "GET",
                        credentials: "same-origin",
                        cache: "no-store",
                    },
                );
                if (!response.ok) {
                    return;
                }
                const payload = (await response.json()) as {
                    data?: NotificationFeedResponseDto;
                };
                if (reqUnreadSeq !== unreadSeq || !payload.data) {
                    return;
                }
                callbacks.setUnreadCount(payload.data.unreadCount);
            } catch {
                // Silent badge refresh preserves existing state on transient errors.
            }
            return;
        }

        const reqListSeq = ++listSeq;
        const reqUnreadSeq = ++unreadSeq;
        const startedMarkAllSeq = markAllZeroSeq;

        if (mode === "append") {
            visibleListInFlight = true;
            callbacks.setLoading(false);
            callbacks.setLoadingMore(true);
        } else if (mode === "replace") {
            visibleListInFlight = true;
            paginated = false;
            callbacks.setLoadingMore(false);
            callbacks.setLoading(true);
            callbacks.setError(null);
        }

        try {
            const params = new URLSearchParams({
                filter: options.targetFilter,
                limit: "20",
            });
            if (options.cursor) {
                params.set("cursor", options.cursor);
            }
            const response = await fetchImpl(
                `${ROUTES.api.notifications.root}?${params.toString()}`,
                {
                    method: "GET",
                    credentials: "same-origin",
                    cache: "no-store",
                },
            );
            if (!response.ok) {
                throw new Error("Could not load notifications.");
            }
            const payload = (await response.json()) as {
                data?: NotificationFeedResponseDto;
            };
            const data = payload.data;
            if (!data) {
                throw new Error("Invalid notifications response.");
            }

            if (reqUnreadSeq === unreadSeq) {
                callbacks.setUnreadCount(data.unreadCount);
            }
            if (reqListSeq !== listSeq) {
                return;
            }

            const resolvedItems = applyReadStampIfCleared(
                data.items,
                options.targetFilter,
                startedMarkAllSeq,
            );
            callbacks.setNextCursor(data.nextCursor);
            callbacks.setItems((prev) => {
                if (mode !== "append") {
                    return resolvedItems;
                }
                const seen = new Set(prev.map((entry) => entry.id));
                return [...prev, ...resolvedItems.filter((entry) => !seen.has(entry.id))];
            });
            callbacks.setError(null);
            if (mode === "append") {
                paginated = true;
            } else {
                paginated = false;
            }
        } catch {
            if (reqListSeq !== listSeq || mode === "background") {
                return;
            }
            callbacks.setError("Could not load notifications. Check your connection and try again.");
        } finally {
            if (reqListSeq === listSeq) {
                visibleListInFlight = false;
                callbacks.setLoading(false);
                callbacks.setLoadingMore(false);
            }
        }
    }

    function setOpenState(open: boolean) {
        panelOpen = open;
    }

    function setFilterState(next: NotificationFeedFilter) {
        currentFilter = next;
    }

    function refreshBackground(): Promise<void> {
        if (!panelOpen || paginated || visibleListInFlight) {
            return fetchFeed({ targetFilter: currentFilter, mode: "badge" });
        }
        return fetchFeed({ targetFilter: currentFilter, mode: "background" });
    }

    async function markAllRead(currentUnreadCount: number): Promise<void> {
        if (markingAllInFlight || currentUnreadCount <= 0) {
            return;
        }
        markingAllInFlight = true;
        callbacks.setMarkingAll(true);
        try {
            const response = await fetchImpl(ROUTES.api.notifications.read, {
                method: "PATCH",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ mode: "all" }),
            });
            if (!response.ok) {
                notifyError("Could not mark notifications as read.");
                return;
            }
            const payload = (await response.json()) as {
                data?: { unreadCount?: number };
            };
            const nextUnread = payload.data?.unreadCount ?? 0;
            const nowIso = new Date().toISOString();
            unreadSeq += 1;
            callbacks.setUnreadCount(nextUnread);
            if (nextUnread === 0) {
                markAllZeroSeq += 1;
                markAllZeroIso = nowIso;
            }

            if (currentFilter === "unread") {
                if (nextUnread === 0) {
                    listSeq += 1;
                    visibleListInFlight = false;
                    paginated = false;
                    callbacks.setLoading(false);
                    callbacks.setLoadingMore(false);
                    callbacks.setError(null);
                    callbacks.setItems(() => []);
                    callbacks.setNextCursor(null);
                } else {
                    void fetchFeed({
                        targetFilter: "unread",
                        mode: visibleListInFlight ? "replace" : "background",
                    });
                }
            } else {
                callbacks.setItems((prev) =>
                    prev.map((entry) => (entry.readAt ? entry : { ...entry, readAt: nowIso })),
                );
            }
        } catch {
            notifyError("Could not mark notifications as read.");
        } finally {
            markingAllInFlight = false;
            callbacks.setMarkingAll(false);
        }
    }

    function markSingleRead(item: NotificationDto): void {
        if (item.readAt !== null) {
            return;
        }
        const nowIso = new Date().toISOString();
        const reqUnreadSeq = ++unreadSeq;
        callbacks.setUnreadCount((prev) => Math.max(0, prev - 1));
        callbacks.setItems((prev) =>
            currentFilter === "unread"
                ? prev.filter((entry) => entry.id !== item.id)
                : prev.map((entry) => (entry.id === item.id ? { ...entry, readAt: nowIso } : entry)),
        );

        void fetchImpl(ROUTES.api.notifications.read, {
            method: "PATCH",
            credentials: "same-origin",
            keepalive: true,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: "single", notificationId: item.id }),
        })
            .then(async (res) => {
                if (!res.ok) {
                    return;
                }
                const payload = (await res.json()) as { data?: { unreadCount?: number } };
                if (reqUnreadSeq === unreadSeq && typeof payload.data?.unreadCount === "number") {
                    callbacks.setUnreadCount(payload.data.unreadCount);
                }
            })
            .catch(() => {
                // Navigation continues; next refresh reconciles unread state.
            });
    }

    return {
        fetchFeed,
        setOpenState,
        setFilterState,
        refreshBackground,
        markAllRead,
        markSingleRead,
    };
}

export function attachNotificationRefreshListeners(
    refresh: () => void,
    targets: {
        doc: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
        win: Pick<Window, "addEventListener" | "removeEventListener">;
        sw: Pick<ServiceWorkerContainer, "addEventListener" | "removeEventListener"> | null;
    } = {
        doc: document,
        win: window,
        sw: "serviceWorker" in navigator ? navigator.serviceWorker : null,
    },
): () => void {
    // Only refresh visible tabs so hidden tabs neither burst API traffic nor extend idle timeouts.
    const refreshIfVisible = () => {
        if (targets.doc.visibilityState === "visible") {
            refresh();
        }
    };
    const onSwMessage = (event: Event) => {
        const data = (event as MessageEvent).data as { type?: unknown } | null | undefined;
        if (data?.type === NOTIFICATION_MESSAGE_TYPE) {
            refreshIfVisible();
        }
    };

    targets.doc.addEventListener("visibilitychange", refreshIfVisible);
    targets.win.addEventListener("online", refreshIfVisible);
    targets.sw?.addEventListener("message", onSwMessage);

    return () => {
        targets.doc.removeEventListener("visibilitychange", refreshIfVisible);
        targets.win.removeEventListener("online", refreshIfVisible);
        targets.sw?.removeEventListener("message", onSwMessage);
    };
}

export function NotificationCenter({ settingsHref }: { settingsHref: string }) {
    const router = useRouter();
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const triggerRef = useRef<HTMLButtonElement | null>(null);

    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState<NotificationFeedFilter>("all");
    const [items, setItems] = useState<NotificationDto[]>([]);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [markingAll, setMarkingAll] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [controller] = useState(() =>
        createNotificationFeedController({
            setItems,
            setNextCursor,
            setUnreadCount,
            setLoading,
            setLoadingMore,
            setMarkingAll,
            setError,
        }),
    );

    // Mount badge fetch + event-driven visibility, online, and SW push refreshes (no idle polling).
    useEffect(() => {
        void controller.refreshBackground();
        return attachNotificationRefreshListeners(() => {
            void controller.refreshBackground();
        });
    }, [controller]);

    useEffect(() => {
        if (!open) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                controller.setOpenState(false);
                setOpen(false);
                triggerRef.current?.focus();
            }
        };
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target as Node | null;
            if (wrapperRef.current && target && !wrapperRef.current.contains(target)) {
                controller.setOpenState(false);
                setOpen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        document.addEventListener("pointerdown", onPointerDown);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            document.removeEventListener("pointerdown", onPointerDown);
        };
    }, [open, controller]);

    function handleToggle() {
        const next = !open;
        controller.setOpenState(next);
        setOpen(next);
        if (next) {
            void controller.fetchFeed({ targetFilter: filter, mode: "replace" });
        }
    }

    function handleClose() {
        controller.setOpenState(false);
        setOpen(false);
        triggerRef.current?.focus();
    }

    function handleFilterChange(next: NotificationFeedFilter) {
        if (next === filter) {
            return;
        }
        controller.setFilterState(next);
        setFilter(next);
        void controller.fetchFeed({ targetFilter: next, mode: "replace" });
    }

    function handleItemClick(item: NotificationDto) {
        const target = sanitizeClientActionUrl(item.actionUrl, "/");
        controller.markSingleRead(item);
        controller.setOpenState(false);
        setOpen(false);
        router.push(target);
    }

    const badgeText = formatUnreadBadge(unreadCount);
    const ariaLabel =
        unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications";

    return (
        <div ref={wrapperRef} className="relative">
            <button
                ref={triggerRef}
                type="button"
                className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "relative")}
                aria-label={ariaLabel}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={ariaLabel}
                onClick={handleToggle}
            >
                <Bell className="size-5" strokeWidth={1.75} aria-hidden="true" />
                {badgeText ? (
                    <span
                        aria-hidden="true"
                        className="absolute right-0.5 top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1 font-mono text-xs font-medium leading-[18px] text-primary-foreground"
                    >
                        {badgeText}
                    </span>
                ) : null}
            </button>

            {open ? (
                <>
                    <button
                        type="button"
                        aria-label="Close notifications backdrop"
                        className="fixed inset-0 z-40 bg-foreground/25 md:hidden"
                        onClick={handleClose}
                    />
                    <div
                        role="dialog"
                        aria-label="Notifications"
                        className={cn(
                            "fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-[14px] border-t border-border bg-popover text-popover-foreground pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-overlay-md)]",
                            "md:absolute md:inset-auto md:right-0 md:top-full md:mt-2 md:max-h-[520px] md:w-[380px] md:rounded-[10px] md:border md:border-border md:pb-0 md:shadow-[var(--shadow-overlay-sm)]",
                        )}
                    >
                        <NotificationPanelView
                            settingsHref={settingsHref}
                            filter={filter}
                            items={items}
                            unreadCount={unreadCount}
                            loading={loading}
                            loadingMore={loadingMore}
                            markingAll={markingAll}
                            error={error}
                            hasMore={Boolean(nextCursor)}
                            onClose={handleClose}
                            onFilterChange={handleFilterChange}
                            onMarkAllRead={() => void controller.markAllRead(unreadCount)}
                            onRetry={() => void controller.fetchFeed({ targetFilter: filter, mode: "replace" })}
                            onLoadMore={() => {
                                if (nextCursor && !loadingMore) {
                                    void controller.fetchFeed({
                                        targetFilter: filter,
                                        cursor: nextCursor,
                                        mode: "append",
                                    });
                                }
                            }}
                            onItemClick={handleItemClick}
                        />
                    </div>
                </>
            ) : null}
        </div>
    );
}
