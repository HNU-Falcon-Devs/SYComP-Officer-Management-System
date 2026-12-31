import { apiError, apiErrorResponse } from "@/lib/auth/server";
import type { DbExecutor } from "@/db";
import { consumeRateLimit } from "@/lib/security/rate-limit";

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export function withNoStore<T extends Response>(response: T): T {
    response.headers.set("Cache-Control", "no-store");
    return response;
}

export function notificationErrorResponse(error: unknown) {
    return withNoStore(apiErrorResponse(error));
}

export async function enforceNotificationRateLimit(
    db: DbExecutor,
    input: { key: string; limit: number; windowMs: number; message: string },
) {
    const now = new Date();
    const rateLimit = await consumeRateLimit(db, {
        key: input.key,
        limit: input.limit,
        windowMs: input.windowMs,
        now,
    });
    if (rateLimit.allowed) {
        return null;
    }
    const retryAfter = Math.max(1, Math.ceil((rateLimit.resetAt.getTime() - now.getTime()) / 1000));
    return apiError(429, "RATE_LIMITED", input.message, undefined, {
        ...NO_STORE_HEADERS,
        "Retry-After": String(retryAfter),
    });
}
