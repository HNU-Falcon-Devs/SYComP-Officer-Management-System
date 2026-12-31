import { isIP } from "node:net";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";

export const ACTION_URL_REGEX = /^\/([^/\\]|$)/;
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;
export const NOTIFICATION_FEED_DEFAULT_LIMIT = 20;
export const NOTIFICATION_FEED_MAX_LIMIT = 50;

const EXACT_PUSH_HOSTS = new Set([
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
]);

const WILDCARD_PUSH_SUFFIXES = [
    "push.apple.com",
    "notify.windows.com",
    "push.samsungosp.com",
] as const;

const DNS_PREFIX_RE =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const BASE64URL_WITH_OPTIONAL_PADDING_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HTML_ENTITIES: Record<string, string> = {
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    "#39": "'",
    "#x27": "'",
};

export function isAllowedPushEndpoint(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > PUSH_ENDPOINT_MAX_LENGTH || CONTROL_CHARS_RE.test(trimmed)) {
        return false;
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }

    if (parsed.protocol !== "https:") {
        return false;
    }
    if (parsed.username !== "" || parsed.password !== "") {
        return false;
    }
    if (parsed.port !== "" && parsed.port !== "443") {
        return false;
    }
    if (parsed.pathname.length <= 1) {
        return false;
    }

    const host = parsed.hostname.toLowerCase();
    if (!host || host.endsWith(".") || host.startsWith("[") || isIP(host) !== 0) {
        return false;
    }

    if (EXACT_PUSH_HOSTS.has(host)) {
        return true;
    }

    for (const suffix of WILDCARD_PUSH_SUFFIXES) {
        const dotSuffix = `.${suffix}`;
        if (host.endsWith(dotSuffix)) {
            const prefix = host.slice(0, -dotSuffix.length);
            return DNS_PREFIX_RE.test(prefix);
        }
    }

    return false;
}

export function decodeBase64UrlStrict(value: string): Buffer | null {
    if (!BASE64URL_WITH_OPTIONAL_PADDING_RE.test(value)) {
        return null;
    }
    if (value.includes("=") && value.length % 4 !== 0) {
        return null;
    }
    const unpadded = value.replace(/=+$/, "");
    if (!unpadded || unpadded.length % 4 === 1) {
        return null;
    }
    const decoded = Buffer.from(unpadded, "base64url");
    if (decoded.toString("base64url") !== unpadded) {
        return null;
    }
    return decoded;
}

export function isSafeRelativeActionUrl(url: string): boolean {
    const trimmed = url.trim();
    return (
        trimmed.length >= 1 &&
        trimmed.length <= 255 &&
        !CONTROL_CHARS_RE.test(trimmed) &&
        ACTION_URL_REGEX.test(trimmed)
    );
}

export function sanitizeActionUrl(url: string | null | undefined, fallback = "/"): string {
    const safeFallback = isSafeRelativeActionUrl(fallback) ? fallback.trim() : "/";
    if (typeof url !== "string") {
        return safeFallback;
    }
    const trimmed = url.trim();
    return isSafeRelativeActionUrl(trimmed) ? trimmed : safeFallback;
}

export function normalizePlainTextSummary(input: string, maxLength = 160): string {
    const collapsed = input.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

    if (collapsed.length <= maxLength) {
        return collapsed;
    }
    return maxLength >= 4
        ? `${collapsed.slice(0, maxLength - 3).trimEnd()}...`
        : collapsed.slice(0, maxLength);
}

export function htmlToPlainTextSummary(input: string, maxLength = 320): string {
    const blockSafe = sanitizeHtml(input, {
        allowedTags: [
            "p",
            "br",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "li",
            "div",
            "blockquote",
            "pre",
            "tr",
        ],
        allowedAttributes: {},
        disallowedTagsMode: "discard",
    });
    const spaced = blockSafe.replace(/<\/?(?:p|br|h[1-6]|li|div|blockquote|pre|tr)\s*\/?>/gi, " ");
    const decoded = spaced.replace(
        /&(nbsp|amp|lt|gt|quot|#39|#x27);/gi,
        (_, key: string) => HTML_ENTITIES[key.toLowerCase()] ?? "",
    );
    return normalizePlainTextSummary(decoded, maxLength);
}

const ISO_UTC_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

export function encodeNotificationCursor(item: { createdAt: Date | string; id: string }): string {
    const iso =
        typeof item.createdAt === "string" && ISO_UTC_CURSOR_RE.test(item.createdAt)
            ? item.createdAt
            : item.createdAt instanceof Date
              ? item.createdAt.toISOString()
              : new Date(item.createdAt).toISOString();
    return Buffer.from(JSON.stringify({ t: iso, id: item.id }), "utf8").toString("base64url");
}

export function decodeNotificationCursor(
    cursor: string,
): { createdAt: Date; createdAtRaw: string; id: string } | null {
    const trimmed = cursor.trim();
    if (!trimmed || trimmed.length > 256) {
        return null;
    }
    try {
        const parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8")) as {
            t?: unknown;
            id?: unknown;
        };
        if (typeof parsed.t !== "string" || typeof parsed.id !== "string") {
            return null;
        }
        if (!UUID_RE.test(parsed.id) || !ISO_UTC_CURSOR_RE.test(parsed.t)) {
            return null;
        }
        const timestamp = Date.parse(parsed.t);
        if (Number.isNaN(timestamp) || parsed.t.startsWith("0000-")) {
            return null;
        }
        const createdAt = new Date(timestamp);
        if (createdAt.toISOString().slice(0, 19) !== parsed.t.slice(0, 19)) {
            return null;
        }
        return { createdAt, createdAtRaw: parsed.t, id: parsed.id };
    } catch {
        return null;
    }
}

export const notificationFeedQuerySchema = z.object({
    filter: z.enum(["all", "unread"]).default("all"),
    limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(NOTIFICATION_FEED_MAX_LIMIT)
        .default(NOTIFICATION_FEED_DEFAULT_LIMIT),
    cursor: z
        .string()
        .trim()
        .min(1)
        .refine((value) => decodeNotificationCursor(value) !== null, "Invalid pagination cursor.")
        .optional(),
});

export const markNotificationsReadSchema = z.discriminatedUnion("mode", [
    z.object({
        mode: z.literal("single"),
        notificationId: z.string().uuid("Invalid notification ID."),
    }),
    z.object({
        mode: z.literal("all"),
    }),
]);

function makeBase64UrlKeySchema(expectedBytes: number, label: string) {
    return z
        .string()
        .trim()
        .transform((value, ctx) => {
            const decoded = decodeBase64UrlStrict(value);
            if (!decoded || decoded.length !== expectedBytes) {
                ctx.addIssue({
                    code: "custom",
                    message: `${label} must be a valid ${expectedBytes}-byte base64url value.`,
                });
                return z.NEVER;
            }
            return decoded.toString("base64url");
        });
}

export const registerPushSubscriptionSchema = z.object({
    endpoint: z
        .string()
        .trim()
        .max(PUSH_ENDPOINT_MAX_LENGTH, `Push endpoint must be at most ${PUSH_ENDPOINT_MAX_LENGTH} characters.`)
        .refine(isAllowedPushEndpoint, "Push endpoint is not on the allowed HTTPS push service list."),
    keys: z.object({
        p256dh: makeBase64UrlKeySchema(65, "keys.p256dh"),
        auth: makeBase64UrlKeySchema(16, "keys.auth"),
    }),
    deviceLabel: z
        .string()
        .transform((value) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim())
        .pipe(z.string().min(1).max(80))
        .optional(),
});

export const deletePushSubscriptionSchema = z.union([
    z.object({ allDevices: z.literal(true) }).strict(),
    z.object({ subscriptionId: z.string().uuid("Invalid subscription ID.") }).strict(),
    z
        .object({
            endpoint: z
                .string()
                .trim()
                .min(1, "Endpoint is required.")
                .max(PUSH_ENDPOINT_MAX_LENGTH, `Endpoint must be at most ${PUSH_ENDPOINT_MAX_LENGTH} characters.`),
        })
        .strict(),
]);
