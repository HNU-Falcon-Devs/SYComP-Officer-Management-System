const dateFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
});

export function formatAnnouncementDate(value: string, includeTime = false) {
    const date = new Date(value);
    const day = dateFormat.format(date);
    return includeTime ? `${day} ${timeFormat.format(date)} PHT` : day;
}
