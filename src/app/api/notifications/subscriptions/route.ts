import { getVapidConfig } from "@/config/env";
import { getDb } from "@/db";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import { apiError, apiJson, assertSameOrigin, getServerSession } from "@/lib/auth/server";
import {
    deleteUserPushSubscription,
    listUserPushSubscriptionStatus,
    upsertPushSubscription,
} from "@/lib/notifications/subscriptions";
import {
    deletePushSubscriptionSchema,
    registerPushSubscriptionSchema,
} from "@/lib/notifications/validation";
import {
    enforceNotificationRateLimit,
    NO_STORE_HEADERS,
    notificationErrorResponse,
} from "../_lib/http";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const requestedUserId = new URL(request.url).searchParams.get("userId")?.trim() || undefined;

        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "notification:self:view",
            { targetUserId: requestedUserId ?? session?.user.id },
            createDrizzleAuthorizeDeps(db),
        );

        const status = await listUserPushSubscriptionStatus(db, actor.id);
        return apiJson(status, 200, NO_STORE_HEADERS);
    } catch (error) {
        return notificationErrorResponse(error);
    }
}

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "notification:self:manage",
            { targetUserId: session?.user.id },
            createDrizzleAuthorizeDeps(db),
        );

        const limited = await enforceNotificationRateLimit(db, {
            key: `notifications:sub-write:user:${actor.id}`,
            limit: 20,
            windowMs: 15 * 60_000,
            message: "Too many push subscription updates. Please try again later.",
        });
        if (limited) {
            return limited;
        }

        const input = registerPushSubscriptionSchema.parse(await request.json().catch(() => null));

        if (!getVapidConfig()) {
            return apiError(
                503,
                "PUSH_NOT_CONFIGURED",
                "Web Push notifications are not configured.",
                undefined,
                NO_STORE_HEADERS,
            );
        }

        const result = await upsertPushSubscription(
            db,
            actor.id,
            input,
            request.headers.get("user-agent"),
        );
        return apiJson(result, 201, NO_STORE_HEADERS);
    } catch (error) {
        return notificationErrorResponse(error);
    }
}

export async function DELETE(request: Request) {
    try {
        assertSameOrigin(request);

        const db = getDb();
        const session = await getServerSession(db);
        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "notification:self:manage",
            { targetUserId: session?.user.id },
            createDrizzleAuthorizeDeps(db),
        );

        const limited = await enforceNotificationRateLimit(db, {
            key: `notifications:sub-delete:user:${actor.id}`,
            limit: 30,
            windowMs: 15 * 60_000,
            message: "Too many push subscription removal attempts. Please try again later.",
        });
        if (limited) {
            return limited;
        }

        const input = deletePushSubscriptionSchema.parse(await request.json().catch(() => null));
        const result = await deleteUserPushSubscription(db, actor.id, input);

        if ("subscriptionId" in input && result.deletedCount === 0) {
            return apiError(
                404,
                "SUBSCRIPTION_NOT_FOUND",
                "Push subscription not found.",
                undefined,
                NO_STORE_HEADERS,
            );
        }

        return apiJson(result, 200, NO_STORE_HEADERS);
    } catch (error) {
        return notificationErrorResponse(error);
    }
}
