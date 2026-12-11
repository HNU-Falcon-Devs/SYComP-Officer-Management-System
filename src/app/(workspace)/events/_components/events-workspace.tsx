"use client";

import { useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
    AlertCircle,
    Calendar,
    ChevronLeft,
    ChevronRight,
    List,
    Loader2,
    MapPin,
    Plus,
    Radio,
    Search,
    Users,
} from "lucide-react";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import {
    EVENT_STATUSES,
    EVENTS_DEFAULT_LIMIT,
    EVENTS_MAX_LIMIT,
    type EventListItemDto,
    type EventStatus,
} from "@/app/api/events/_lib/validation";
import { EventStatusBadge } from "@/components/event-hub/event-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface TermOption {
    id: string;
    code: string;
    name: string;
    status: "DRAFT" | "ACTIVE" | "CLOSED";
}

interface EventsWorkspaceProps {
    initialItems: EventListItemDto[];
    initialTotal: number;
    terms: TermOption[];
    activeTerm: TermOption | null;
}

export type EventsFilterView = "all" | "proposals" | "active" | "archived";

export interface EventsFilterState {
    view: EventsFilterView;
    termId: string;
    status: EventStatus | "";
    q: string;
}

export interface EventsListFetchCallbacks {
    setLoading: (loading: boolean) => void;
    setErrorMsg: (msg: string | null) => void;
    setItems: (items: EventListItemDto[]) => void;
    setTotal: (total: number) => void;
    setPage: (page: number) => void;
    onCommitted?: () => void;
}

export interface EventsCalendarFetchCallbacks {
    setLoading: (loading: boolean) => void;
    setErrorMsg: (msg: string | null) => void;
    setItems: (items: EventListItemDto[]) => void;
    setTotal: (total: number) => void;
    onCommitted?: () => void;
}

const DEFAULT_MAX_CALENDAR_PAGES = 50;

export function getManilaYearMonth(date: Date): { year: number; month: number } {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Manila",
        year: "numeric",
        month: "2-digit",
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return { year: Number(map.year), month: Number(map.month) - 1 };
}

export function getManilaDayKey(iso: string): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Manila",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(new Date(iso));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day}`;
}

export function getManilaMonthDateBounds(
    year: number,
    monthIndex: number,
): { from: string; to: string; daysInMonth: number } {
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const mm = String(monthIndex + 1).padStart(2, "0");
    const dd = String(daysInMonth).padStart(2, "0");
    return {
        from: `${year}-${mm}-01`,
        to: `${year}-${mm}-${dd}`,
        daysInMonth,
    };
}

function buildEventsFilterKey(filters: EventsFilterState): string {
    return `${filters.view}|${filters.termId}|${filters.status}|${filters.q.trim()}`;
}

function appendEventsFilterParams(params: URLSearchParams, filters: EventsFilterState): void {
    if (filters.view !== "all") params.set("view", filters.view);
    if (filters.termId) params.set("termId", filters.termId);
    if (filters.status) params.set("status", filters.status);
    if (filters.q.trim()) params.set("q", filters.q.trim());
}

export async function executeSequencedEventsListFetch(params: {
    seqRef: { current: number };
    fetchImpl?: typeof fetch;
    urlParams: URLSearchParams;
    callbacks: EventsListFetchCallbacks;
}): Promise<void> {
    const { seqRef, fetchImpl = fetch, urlParams, callbacks } = params;
    const seq = ++seqRef.current;
    callbacks.setLoading(true);
    callbacks.setErrorMsg(null);
    try {
        const res = await fetchImpl(`${ROUTES.api.events}?${urlParams.toString()}`);
        const payload = (await res.json()) as {
            data?: {
                items: EventListItemDto[];
                pagination: { page: number; total: number };
            };
            error?: { message?: string };
        };
        if (seq !== seqRef.current) return;
        if (!res.ok || !payload.data) {
            callbacks.setErrorMsg(payload.error?.message ?? "Failed to load events.");
            return;
        }
        callbacks.setItems(payload.data.items);
        callbacks.setTotal(payload.data.pagination.total);
        callbacks.setPage(payload.data.pagination.page);
        callbacks.onCommitted?.();
    } catch {
        if (seq === seqRef.current) {
            callbacks.setErrorMsg("Network error while loading events.");
        }
    } finally {
        if (seq === seqRef.current) {
            callbacks.setLoading(false);
        }
    }
}

export async function executeSequencedEventsCalendarFetch(params: {
    seqRef: { current: number };
    fetchImpl?: typeof fetch;
    year: number;
    month: number;
    filters: EventsFilterState;
    pageLimit?: number;
    maxPages?: number;
    callbacks: EventsCalendarFetchCallbacks;
}): Promise<void> {
    const {
        seqRef,
        fetchImpl = fetch,
        year,
        month,
        filters,
        pageLimit = EVENTS_MAX_LIMIT,
        maxPages = DEFAULT_MAX_CALENDAR_PAGES,
        callbacks,
    } = params;

    const seq = ++seqRef.current;
    callbacks.setLoading(true);
    callbacks.setErrorMsg(null);
    callbacks.setItems([]);
    callbacks.setTotal(0);

    try {
        const { from, to } = getManilaMonthDateBounds(year, month);
        const collected: EventListItemDto[] = [];
        const seenIds = new Set<string>();
        let currentPage = 1;
        let totalPages = 1;
        let reportedTotal = 0;

        while (currentPage <= totalPages) {
            if (currentPage > maxPages) {
                if (seq === seqRef.current) {
                    callbacks.setErrorMsg(
                        `Calendar month contains ${reportedTotal} matching events and exceeds single-month display capacity. Refine your filters to view all matching events.`,
                    );
                }
                return;
            }

            const pageParams = new URLSearchParams({
                page: String(currentPage),
                limit: String(pageLimit),
                from,
                to,
            });
            appendEventsFilterParams(pageParams, filters);

            const res = await fetchImpl(`${ROUTES.api.events}?${pageParams.toString()}`);
            const payload = (await res.json()) as {
                data?: {
                    items: EventListItemDto[];
                    pagination: { page: number; limit?: number; total: number };
                };
                error?: { message?: string };
            };
            if (seq !== seqRef.current) return;
            if (!res.ok || !payload.data) {
                callbacks.setErrorMsg(
                    payload.error?.message ?? "Failed to load calendar events.",
                );
                return;
            }

            const pageItems = payload.data.items;
            reportedTotal = payload.data.pagination.total;
            const effectiveLimit =
                payload.data.pagination.limit && payload.data.pagination.limit > 0
                    ? payload.data.pagination.limit
                    : pageLimit;
            totalPages = Math.max(1, Math.ceil(reportedTotal / effectiveLimit));

            let addedOnPage = 0;
            for (const item of pageItems) {
                if (!seenIds.has(item.id)) {
                    seenIds.add(item.id);
                    collected.push(item);
                    addedOnPage += 1;
                }
            }

            if (
                (pageItems.length === 0 && currentPage < totalPages) ||
                (currentPage > 1 && addedOnPage === 0 && collected.length < reportedTotal)
            ) {
                callbacks.setErrorMsg(
                    "Calendar results changed while loading this month. Please retry.",
                );
                return;
            }

            currentPage += 1;
        }

        if (collected.length !== reportedTotal) {
            callbacks.setErrorMsg(
                "Calendar results changed while loading this month. Please retry.",
            );
            return;
        }

        collected.sort(
            (a, b) =>
                Date.parse(a.startAt) - Date.parse(b.startAt) ||
                a.title.localeCompare(b.title) ||
                a.id.localeCompare(b.id),
        );

        callbacks.setItems(collected);
        callbacks.setTotal(collected.length);
        callbacks.onCommitted?.();
    } catch {
        if (seq === seqRef.current) {
            callbacks.setErrorMsg("Network error while loading calendar events.");
        }
    } finally {
        if (seq === seqRef.current) {
            callbacks.setLoading(false);
        }
    }
}

export function EventsWorkspace({
    initialItems,
    initialTotal,
    terms,
    activeTerm,
}: EventsWorkspaceProps) {
    // Independent list view state
    const [listItems, setListItems] = useState<EventListItemDto[]>(initialItems);
    const [listTotal, setListTotal] = useState(initialTotal);
    const [listPage, setListPage] = useState(1);
    const [listLoading, setListLoading] = useState(false);
    const [listErrorMsg, setListErrorMsg] = useState<string | null>(null);
    const [listLoadedFiltersKey, setListLoadedFiltersKey] = useState<string | null>(() =>
        buildEventsFilterKey({ view: "all", termId: "", status: "", q: "" }),
    );
    const listSeqRef = useRef(0);

    // Independent calendar view state
    const initialYm = getManilaYearMonth(new Date());
    const [calYear, setCalYear] = useState(initialYm.year);
    const [calMonth, setCalMonth] = useState(initialYm.month);
    const [calendarItems, setCalendarItems] = useState<EventListItemDto[]>([]);
    const [calendarTotal, setCalendarTotal] = useState(0);
    const [calendarLoading, setCalendarLoading] = useState(false);
    const [calendarErrorMsg, setCalendarErrorMsg] = useState<string | null>(null);
    const [calendarLoadedKey, setCalendarLoadedKey] = useState<string | null>(null);
    const calendarSeqRef = useRef(0);

    // Shared filter & mode state
    const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
    const [filterView, setFilterView] = useState<EventsFilterView>("all");
    const [termFilter, setTermFilter] = useState("");
    const [statusFilter, setStatusFilter] = useState<EventStatus | "">("");
    const [q, setQ] = useState("");
    const [appliedQ, setAppliedQ] = useState("");

    const fetchListEvents = useCallback(
        async (opts?: {
            targetPage?: number;
            nextView?: EventsFilterView;
            nextTerm?: string;
            nextStatus?: EventStatus | "";
            nextQ?: string;
        }) => {
            const targetPage = opts?.targetPage ?? 1;
            const filters: EventsFilterState = {
                view: opts?.nextView ?? filterView,
                termId: opts?.nextTerm ?? termFilter,
                status: opts?.nextStatus ?? statusFilter,
                q: opts?.nextQ ?? appliedQ,
            };
            const filtersKey = buildEventsFilterKey(filters);
            const params = new URLSearchParams({
                page: String(targetPage),
                limit: String(EVENTS_DEFAULT_LIMIT),
            });
            appendEventsFilterParams(params, filters);

            await executeSequencedEventsListFetch({
                seqRef: listSeqRef,
                urlParams: params,
                callbacks: {
                    setLoading: setListLoading,
                    setErrorMsg: setListErrorMsg,
                    setItems: setListItems,
                    setTotal: setListTotal,
                    setPage: setListPage,
                    onCommitted: () => setListLoadedFiltersKey(filtersKey),
                },
            });
        },
        [appliedQ, filterView, statusFilter, termFilter],
    );

    const fetchCalendarEvents = useCallback(
        async (opts?: {
            year?: number;
            month?: number;
            nextView?: EventsFilterView;
            nextTerm?: string;
            nextStatus?: EventStatus | "";
            nextQ?: string;
        }) => {
            const targetYear = opts?.year ?? calYear;
            const targetMonth = opts?.month ?? calMonth;
            const filters: EventsFilterState = {
                view: opts?.nextView ?? filterView,
                termId: opts?.nextTerm ?? termFilter,
                status: opts?.nextStatus ?? statusFilter,
                q: opts?.nextQ ?? appliedQ,
            };
            const targetCalKey = `${targetYear}-${targetMonth}|${buildEventsFilterKey(filters)}`;

            await executeSequencedEventsCalendarFetch({
                seqRef: calendarSeqRef,
                year: targetYear,
                month: targetMonth,
                filters,
                callbacks: {
                    setLoading: setCalendarLoading,
                    setErrorMsg: setCalendarErrorMsg,
                    setItems: setCalendarItems,
                    setTotal: setCalendarTotal,
                    onCommitted: () => setCalendarLoadedKey(targetCalKey),
                },
            });
        },
        [appliedQ, calMonth, calYear, filterView, statusFilter, termFilter],
    );

    function applyFilterChange(opts: {
        nextView?: EventsFilterView;
        nextTerm?: string;
        nextStatus?: EventStatus | "";
        nextQ?: string;
    }) {
        const effView = opts.nextView ?? filterView;
        const effTerm = opts.nextTerm ?? termFilter;
        const effStatus = opts.nextStatus ?? statusFilter;
        const effQ = (opts.nextQ ?? q).trim();
        setAppliedQ(effQ);

        if (viewMode === "list") {
            calendarSeqRef.current += 1;
            setCalendarLoading(false);
            setCalendarErrorMsg(null);
            setCalendarLoadedKey(null);
            void fetchListEvents({
                targetPage: 1,
                nextView: effView,
                nextTerm: effTerm,
                nextStatus: effStatus,
                nextQ: effQ,
            });
        } else {
            listSeqRef.current += 1;
            setListLoading(false);
            setListErrorMsg(null);
            setListLoadedFiltersKey(null);
            setListPage(1);
            void fetchCalendarEvents({
                year: calYear,
                month: calMonth,
                nextView: effView,
                nextTerm: effTerm,
                nextStatus: effStatus,
                nextQ: effQ,
            });
        }
    }

    function handleSelectViewMode(nextMode: "list" | "calendar") {
        if (nextMode === viewMode) return;
        setViewMode(nextMode);
        const activeFiltersKey = buildEventsFilterKey({
            view: filterView,
            termId: termFilter,
            status: statusFilter,
            q: appliedQ,
        });
        if (nextMode === "calendar") {
            const expectedCalKey = `${calYear}-${calMonth}|${activeFiltersKey}`;
            if (calendarLoadedKey !== expectedCalKey || calendarErrorMsg !== null) {
                void fetchCalendarEvents({ year: calYear, month: calMonth });
            }
        } else if (listLoadedFiltersKey !== activeFiltersKey || listErrorMsg !== null) {
            void fetchListEvents({ targetPage: listPage });
        }
    }

    function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        applyFilterChange({ nextQ: q });
    }

    const totalPages = Math.max(1, Math.ceil(listTotal / EVENTS_DEFAULT_LIMIT));
    const loading = viewMode === "list" ? listLoading : calendarLoading;
    const errorMsg = viewMode === "list" ? listErrorMsg : calendarErrorMsg;

    const calendarCells = useMemo(() => {
        const firstDay = new Date(Date.UTC(calYear, calMonth, 1));
        const startWeekday = firstDay.getUTCDay();
        const daysInMonth = new Date(Date.UTC(calYear, calMonth + 1, 0)).getUTCDate();
        const byDay = new Map<string, EventListItemDto[]>();
        for (const item of calendarItems) {
            const key = getManilaDayKey(item.startAt);
            const list = byDay.get(key) ?? [];
            list.push(item);
            byDay.set(key, list);
        }

        const cells: Array<{ day: number | null; key: string; events: EventListItemDto[] }> = [];
        for (let i = 0; i < startWeekday; i += 1) {
            cells.push({ day: null, key: `empty-${i}`, events: [] });
        }
        for (let day = 1; day <= daysInMonth; day += 1) {
            const key = `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
            cells.push({ day, key, events: byDay.get(key) ?? [] });
        }
        return cells;
    }, [calMonth, calYear, calendarItems]);

    const monthLabel = new Intl.DateTimeFormat("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
    }).format(new Date(Date.UTC(calYear, calMonth, 1)));

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                    {(
                        [
                            { id: "all", label: "All Events" },
                            { id: "proposals", label: "Proposal Workspace" },
                            { id: "active", label: "Approved & Published" },
                            { id: "archived", label: "Completed & Rejected" },
                        ] as const
                    ).map((seg) => (
                        <button
                            key={seg.id}
                            type="button"
                            onClick={() => {
                                setFilterView(seg.id);
                                setStatusFilter("");
                                applyFilterChange({
                                    nextView: seg.id,
                                    nextStatus: "",
                                });
                            }}
                            className={`min-h-11 rounded-full border px-3.5 text-xs font-medium transition-colors sm:min-h-9 ${
                                filterView === seg.id
                                    ? "border-primary bg-brand-soft text-primary dark:text-brand-accent"
                                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                            }`}
                        >
                            {seg.label}
                        </button>
                    ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-md border border-border bg-muted p-0.5 text-xs">
                        <button
                            type="button"
                            onClick={() => handleSelectViewMode("list")}
                            className={`inline-flex min-h-11 items-center gap-1.5 rounded px-3 font-medium sm:min-h-8 ${
                                viewMode === "list"
                                    ? "bg-card text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                            }`}
                        >
                            <List className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                            <span>List</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => handleSelectViewMode("calendar")}
                            className={`inline-flex min-h-11 items-center gap-1.5 rounded px-3 font-medium sm:min-h-8 ${
                                viewMode === "calendar"
                                    ? "bg-card text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                            }`}
                        >
                            <Calendar className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                            <span>Calendar</span>
                        </button>
                    </div>

                    {activeTerm ? (
                        <Link
                            href={ROUTES.workspace.eventNew}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-primary bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 sm:min-h-9"
                        >
                            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                            <span>New Proposal</span>
                        </Link>
                    ) : null}
                </div>
            </div>

            {errorMsg ? (
                <div
                    role="alert"
                    aria-live="polite"
                    className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3.5 text-sm font-medium text-destructive"
                >
                    <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span>{errorMsg}</span>
                </div>
            ) : null}

            <div className="overflow-hidden rounded-lg border border-border bg-card">
                <form
                    onSubmit={handleSearchSubmit}
                    className="grid gap-3 border-b border-border bg-muted/40 p-4 md:grid-cols-5"
                >
                    <div className="relative md:col-span-2">
                        <Search
                            className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <Input
                            aria-label="Search events by title, venue, or audience"
                            placeholder="Search title, venue, or audience..."
                            className="pl-9"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                        />
                    </div>
                    <select
                        aria-label="Filter by academic term"
                        value={termFilter}
                        onChange={(e) => {
                            const nextTerm = e.target.value;
                            setTermFilter(nextTerm);
                            applyFilterChange({ nextTerm });
                        }}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Academic Terms</option>
                        {terms.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.code} ({t.status})
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by event status"
                        value={statusFilter}
                        onChange={(e) => {
                            const val = e.target.value as EventStatus | "";
                            setStatusFilter(val);
                            applyFilterChange({ nextStatus: val });
                        }}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Statuses</option>
                        {EVENT_STATUSES.map((st) => (
                            <option key={st} value={st}>
                                {st.replace("_", " ")}
                            </option>
                        ))}
                    </select>
                    <Button type="submit" disabled={loading}>
                        {loading ? (
                            <Loader2
                                className="size-4 animate-spin"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                        ) : (
                            "Filter"
                        )}
                    </Button>
                </form>

                {viewMode === "list" ? (
                    listItems.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                            <Calendar
                                className="size-10 text-muted-foreground"
                                strokeWidth={1.5}
                                aria-hidden="true"
                            />
                            <p className="text-sm text-muted-foreground">
                                No events or proposals match the active filters.
                            </p>
                            {activeTerm ? (
                                <Link
                                    href={ROUTES.workspace.eventNew}
                                    className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-md border border-primary bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 sm:min-h-9"
                                >
                                    <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                    <span>Draft First Proposal</span>
                                </Link>
                            ) : null}
                        </div>
                    ) : (
                        <>
                            <ul className="divide-y divide-border">
                                {listItems.map((item) => (
                                    <li key={item.id} className="p-4 transition-colors hover:bg-muted/30">
                                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <Link
                                                        href={ROUTES.workspace.eventDetail(item.slug)}
                                                        className="text-base font-semibold text-foreground hover:text-primary hover:underline dark:hover:text-brand-accent"
                                                    >
                                                        {item.title}
                                                    </Link>
                                                    <EventStatusBadge status={item.status} />
                                                    <Badge variant="neutral" className="font-mono">
                                                        {item.academicTerm.code}
                                                    </Badge>
                                                    {item.openCheckpointCount > 0 ? (
                                                        <Badge variant="success">
                                                            <Radio
                                                                className="size-3"
                                                                strokeWidth={1.75}
                                                                aria-hidden="true"
                                                            />
                                                            {item.openCheckpointCount} Live Scan
                                                        </Badge>
                                                    ) : null}
                                                </div>
                                                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                                    <span className="font-mono">
                                                        {formatManilaTimestamp(item.startAt)}
                                                    </span>
                                                    {item.venue ? (
                                                        <span className="inline-flex items-center gap-1 text-foreground">
                                                            <MapPin
                                                                className="size-3.5"
                                                                strokeWidth={1.75}
                                                                aria-hidden="true"
                                                            />
                                                            {item.venue}
                                                        </span>
                                                    ) : null}
                                                    <span className="inline-flex items-center gap-1">
                                                        <Users
                                                            className="size-3.5"
                                                            strokeWidth={1.75}
                                                            aria-hidden="true"
                                                        />
                                                        {item.committeeCount} committees
                                                    </span>
                                                    {item.createdBy ? (
                                                        <span>Author: {item.createdBy.fullName}</span>
                                                    ) : null}
                                                </div>
                                            </div>
                                            <Link
                                                href={ROUTES.workspace.eventDetail(item.slug)}
                                                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md border border-border bg-secondary px-3 text-xs font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-9"
                                            >
                                                Open Hub
                                            </Link>
                                        </div>
                                    </li>
                                ))}
                            </ul>

                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-4 py-2.5 text-xs">
                                <span className="font-mono text-muted-foreground">
                                    Showing {listItems.length} of {listTotal} &bull; Page{" "}
                                    {listPage} of {totalPages}
                                </span>
                                <div className="flex items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        disabled={listPage <= 1 || listLoading}
                                        onClick={() =>
                                            void fetchListEvents({ targetPage: listPage - 1 })
                                        }
                                    >
                                        <ChevronLeft
                                            className="size-3.5"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                        <span>Previous</span>
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        disabled={listPage >= totalPages || listLoading}
                                        onClick={() =>
                                            void fetchListEvents({ targetPage: listPage + 1 })
                                        }
                                    >
                                        <span>Next</span>
                                        <ChevronRight
                                            className="size-3.5"
                                            strokeWidth={1.75}
                                            aria-hidden="true"
                                        />
                                    </Button>
                                </div>
                            </div>
                        </>
                    )
                ) : (
                    <Card className="rounded-none border-0">
                        <CardContent className="p-4">
                            <div className="mb-4 flex items-center justify-between gap-2">
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        const nextYear = calMonth === 0 ? calYear - 1 : calYear;
                                        const nextMonth = calMonth === 0 ? 11 : calMonth - 1;
                                        setCalYear(nextYear);
                                        setCalMonth(nextMonth);
                                        void fetchCalendarEvents({
                                            year: nextYear,
                                            month: nextMonth,
                                        });
                                    }}
                                >
                                    <ChevronLeft
                                        className="size-4"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                    <span>Prev</span>
                                </Button>
                                <div className="flex flex-col items-center gap-0.5 text-center">
                                    <h2 className="text-sm font-semibold">{monthLabel}</h2>
                                    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                                        {calendarLoading ? (
                                            <>
                                                <Loader2
                                                    className="size-3 animate-spin"
                                                    strokeWidth={1.75}
                                                    aria-hidden="true"
                                                />
                                                <span>Loading month...</span>
                                            </>
                                        ) : (
                                            <span>
                                                {calendarTotal}{" "}
                                                {calendarTotal === 1 ? "event" : "events"} (PHT)
                                            </span>
                                        )}
                                    </span>
                                </div>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        const nextYear = calMonth === 11 ? calYear + 1 : calYear;
                                        const nextMonth = calMonth === 11 ? 0 : calMonth + 1;
                                        setCalYear(nextYear);
                                        setCalMonth(nextMonth);
                                        void fetchCalendarEvents({
                                            year: nextYear,
                                            month: nextMonth,
                                        });
                                    }}
                                >
                                    <span>Next</span>
                                    <ChevronRight
                                        className="size-4"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                </Button>
                            </div>

                            <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-border bg-border text-xs">
                                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                                    <div
                                        key={d}
                                        className="bg-muted px-2 py-2 text-center font-medium text-muted-foreground"
                                    >
                                        {d}
                                    </div>
                                ))}
                                {calendarCells.map((cell) => (
                                    <div
                                        key={cell.key}
                                        className="min-h-24 bg-card p-1.5 align-top"
                                    >
                                        {cell.day !== null ? (
                                            <>
                                                <div className="font-mono text-xs text-muted-foreground">
                                                    {cell.day}
                                                </div>
                                                <div className="mt-1 flex flex-col gap-1">
                                                    {cell.events.map((ev) => (
                                                        <Link
                                                            key={ev.id}
                                                            href={ROUTES.workspace.eventDetail(
                                                                ev.slug,
                                                            )}
                                                            className="block truncate rounded bg-brand-soft px-1.5 py-0.5 text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                                                            title={`${ev.title} (${ev.status})`}
                                                        >
                                                            {ev.title}
                                                        </Link>
                                                    ))}
                                                </div>
                                            </>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                        </CardContent>
                    </Card>
                )}
            </div>
        </div>
    );
}
