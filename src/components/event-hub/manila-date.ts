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
