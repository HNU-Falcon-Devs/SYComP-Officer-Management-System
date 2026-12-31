import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getVapidConfig, type VapidConfig } from "@/config/env";
import type { DbExecutor } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import type {
    DeletePushSubscriptionSelector,
    PushSubscriptionDeviceDto,
    PushSubscriptionStatusDto,
    RegisterPushSubscriptionInput,
} from "./types";

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;

export function hashSubscriptionEndpoint(endpoint: string): string {
    return createHash("sha256").update(endpoint).digest("hex");
}

function detectBrowser(ua: string): string | null {
    if (/Edg\//i.test(ua)) return "Edge";
    if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return "Opera";
    if (/SamsungBrowser\//i.test(ua)) return "Samsung Internet";
    if (/CriOS\//i.test(ua) || /Chrome\//i.test(ua)) return "Chrome";
    if (/FxiOS\//i.test(ua) || /Firefox\//i.test(ua)) return "Firefox";
    if (/Safari\//i.test(ua)) return "Safari";
    return null;
}

function detectOs(ua: string): string | null {
    if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
    if (/Android/i.test(ua)) return "Android";
    if (/Windows/i.test(ua)) return "Windows";
    if (/Macintosh|Mac OS X/i.test(ua)) return "macOS";
    if (/CrOS/i.test(ua)) return "ChromeOS";
    if (/Linux/i.test(ua)) return "Linux";
    return null;
}

export function deriveDeviceLabel(
    userAgent: string | null | undefined,
    explicitLabel?: string | null,
): string {
    const cleanedExplicit = explicitLabel
        ?.replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (cleanedExplicit) {
        return cleanedExplicit.slice(0, 80);
    }

    const ua = userAgent?.trim() ?? "";
    if (!ua) {
        return "Browser";
    }

    const browser = detectBrowser(ua);
    const os = detectOs(ua);
    if (browser && os) {
        return `${browser} on ${os}`.slice(0, 80);
    }
    return (browser ?? os ?? "Browser").slice(0, 80);
}

function toDeviceDto(row: {
    id: string;
    deviceLabel: string | null;
    endpoint: string;
    createdAt: Date;
    lastSuccessAt: Date | null;
}): PushSubscriptionDeviceDto {
    return {
        id: row.id,
        deviceLabel: row.deviceLabel,
        endpointHash: hashSubscriptionEndpoint(row.endpoint),
        createdAt: row.createdAt.toISOString(),
        lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
    };
}

export async function upsertPushSubscription(
    db: DbExecutor,
    actorId: string,
    input: RegisterPushSubscriptionInput,
    userAgent: string | null,
): Promise<{ subscription: PushSubscriptionDeviceDto; activeDeviceCount: number }> {
    const now = new Date();
    const safeUserAgent = userAgent?.trim().slice(0, 255) || null;
    const deviceLabel = deriveDeviceLabel(safeUserAgent, input.deviceLabel);

    return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('push_sub:' || ${actorId}))`);
        const [upserted] = await tx
            .insert(pushSubscriptions)
            .values({
                userId: actorId,
                endpoint: input.endpoint,
                p256dhKey: input.keys.p256dh,
                authSecret: input.keys.auth,
                userAgent: safeUserAgent,
                deviceLabel,
                failureCount: 0,
                lastSuccessAt: null,
                lastFailureAt: null,
                createdAt: now,
                updatedAt: now,
            })
            .onConflictDoUpdate({
                target: pushSubscriptions.endpoint,
                set: {
                    userId: actorId,
                    p256dhKey: input.keys.p256dh,
                    authSecret: input.keys.auth,
                    userAgent: safeUserAgent,
                    deviceLabel,
                    failureCount: 0,
                    lastFailureAt: null,
                    // Reset previous owner's opt-in and delivery timestamps when a shared device re-binds.
                    createdAt: sql`CASE WHEN ${pushSubscriptions.userId} = ${actorId} THEN ${pushSubscriptions.createdAt} ELSE ${now.toISOString()}::timestamptz END`,
                    lastSuccessAt: sql`CASE WHEN ${pushSubscriptions.userId} = ${actorId} THEN ${pushSubscriptions.lastSuccessAt} ELSE NULL END`,
                    updatedAt: now,
                },
            })
            .returning({
                id: pushSubscriptions.id,
                deviceLabel: pushSubscriptions.deviceLabel,
                endpoint: pushSubscriptions.endpoint,
                createdAt: pushSubscriptions.createdAt,
                lastSuccessAt: pushSubscriptions.lastSuccessAt,
            });

        const otherRows = await tx
            .select({ id: pushSubscriptions.id })
            .from(pushSubscriptions)
            .where(
                and(eq(pushSubscriptions.userId, actorId), ne(pushSubscriptions.id, upserted.id)),
            )
            .orderBy(
                desc(pushSubscriptions.updatedAt),
                desc(pushSubscriptions.createdAt),
                desc(pushSubscriptions.id),
            );

        const overflowIds = otherRows
            .slice(MAX_PUSH_SUBSCRIPTIONS_PER_USER - 1)
            .map((row) => row.id);
        if (overflowIds.length > 0) {
            await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, overflowIds));
        }

        const activeDeviceCount = Math.min(1 + otherRows.length, MAX_PUSH_SUBSCRIPTIONS_PER_USER);

        return {
            subscription: toDeviceDto(upserted),
            activeDeviceCount,
        };
    });
}

export async function listUserPushSubscriptionStatus(
    db: DbExecutor,
    actorId: string,
    vapidConfig?: VapidConfig | null,
): Promise<PushSubscriptionStatusDto> {
    const resolvedVapid = vapidConfig !== undefined ? vapidConfig : getVapidConfig();

    const rows = await db
        .select({
            id: pushSubscriptions.id,
            deviceLabel: pushSubscriptions.deviceLabel,
            endpoint: pushSubscriptions.endpoint,
            createdAt: pushSubscriptions.createdAt,
            lastSuccessAt: pushSubscriptions.lastSuccessAt,
        })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, actorId))
        .orderBy(desc(pushSubscriptions.updatedAt), desc(pushSubscriptions.createdAt));

    const devices = rows.map(toDeviceDto);

    return {
        pushEnabled: Boolean(resolvedVapid),
        vapidPublicKey: resolvedVapid?.publicKey ?? null,
        activeDeviceCount: devices.length,
        devices,
    };
}

export async function deleteUserPushSubscription(
    db: DbExecutor,
    actorId: string,
    selector: DeletePushSubscriptionSelector,
): Promise<{ deletedCount: number }> {
    const predicate =
        "allDevices" in selector
            ? eq(pushSubscriptions.userId, actorId)
            : "subscriptionId" in selector
              ? and(
                    eq(pushSubscriptions.userId, actorId),
                    eq(pushSubscriptions.id, selector.subscriptionId),
                )
              : and(
                    eq(pushSubscriptions.userId, actorId),
                    eq(pushSubscriptions.endpoint, selector.endpoint),
                );

    const deleted = await db
        .delete(pushSubscriptions)
        .where(predicate)
        .returning({ id: pushSubscriptions.id });

    return { deletedCount: deleted.length };
}

export async function deleteAllUserPushSubscriptions(
    tx: DbExecutor,
    userId: string,
): Promise<number> {
    const deleted = await tx
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .returning({ id: pushSubscriptions.id });

    return deleted.length;
}
