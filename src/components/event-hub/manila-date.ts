export interface ManilaMonthGridCell<T> {
    day: number | null;
    key: string;
    items: T[];
}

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

export function buildManilaMonthGrid<T extends { startAt: string }>(
    year: number,
    monthIndex: number,
    items: readonly T[],
): Array<ManilaMonthGridCell<T>> {
    const firstDay = new Date(Date.UTC(year, monthIndex, 1));
    const startWeekday = firstDay.getUTCDay();
    const { daysInMonth } = getManilaMonthDateBounds(year, monthIndex);
    const byDay = new Map<string, T[]>();

    for (const item of items) {
        const key = getManilaDayKey(item.startAt);
        const list = byDay.get(key) ?? [];
        list.push(item);
        byDay.set(key, list);
    }

    const mm = String(monthIndex + 1).padStart(2, "0");
    const grid: Array<ManilaMonthGridCell<T>> = [];
    for (let i = 0; i < startWeekday; i += 1) {
        grid.push({ day: null, key: `empty-${i}`, items: [] });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
        const key = `${year}-${mm}-${String(day).padStart(2, "0")}`;
        grid.push({ day, key, items: byDay.get(key) ?? [] });
    }
    return grid;
}

export function formatCalendarMonthLabel(year: number, monthIndex: number): string {
    return new Intl.DateTimeFormat("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
    }).format(new Date(Date.UTC(year, monthIndex, 1)));
}

export function toManilaDateTimeLocal(iso: string | null | undefined): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Manila",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hour = map.hour === "24" ? "00" : map.hour;
    return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
}

export interface TermDateWindow {
    code: string;
    startDate: string;
    endDate: string;
}

const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIMEZONE_SUFFIX_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function isRealCalendarDate(value: string): boolean {
    if (!CALENDAR_DATE_RE.test(value)) {
        return false;
    }
    const [yearStr, monthStr, dayStr] = value.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    const utc = new Date(Date.UTC(year, month - 1, day));
    return (
        utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
    );
}

export function evaluateEventTermWindow(
    termWindow: TermDateWindow | null | undefined,
    input: { startAt?: string; endAt?: string },
): { outside: boolean; startOutside: boolean; endOutside: boolean } {
    if (
        !termWindow ||
        !isRealCalendarDate(termWindow.startDate) ||
        !isRealCalendarDate(termWindow.endDate)
    ) {
        return { outside: false, startOutside: false, endOutside: false };
    }

    const extractDate = (value: string | undefined): string | null => {
        if (!value) return null;
        const trimmed = value.trim();
        const candidate = trimmed.slice(0, 10);
        if (!isRealCalendarDate(candidate)) {
            return null;
        }
        if (TIMEZONE_SUFFIX_RE.test(trimmed)) {
            return Number.isNaN(Date.parse(trimmed)) ? null : getManilaDayKey(trimmed);
        }
        return candidate;
    };

    const startDate = extractDate(input.startAt);
    const endDate = extractDate(input.endAt);
    const startOutside = Boolean(
        startDate && (startDate < termWindow.startDate || startDate > termWindow.endDate),
    );
    const endOutside = Boolean(
        endDate && (endDate < termWindow.startDate || endDate > termWindow.endDate),
    );

    return {
        outside: startOutside || endOutside,
        startOutside,
        endOutside,
    };
}
