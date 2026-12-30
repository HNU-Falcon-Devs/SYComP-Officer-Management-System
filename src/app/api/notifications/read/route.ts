import { getDb } from "@/db";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import { apiError, apiJson, assertSameOrigin, getServerSession } from "@/lib/auth/server";
import { markNotificationsRead, NotificationNotFoundError } from "@/lib/notifications/service";
import { markNotificationsReadSchema } from "@/lib/notifications/validation";
import {
    enforceNotificationRateLimit,
    NO_STORE_HEADERS,
    notificationErrorResponse,
} from "../_lib/http";

export async function PATCH(request: Request) {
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
            key: `notifications:read:user:${actor.id}`,
            limit: 60,
            windowMs: 60_000,
            message: "Too many notification updates. Please try again shortly.",
        });
        if (limited) {
            return limited;
        }

        const input = markNotificationsReadSchema.parse(await request.json().catch(() => null));
        const result = await markNotificationsRead(db, actor, input);
        return apiJson(result, 200, NO_STORE_HEADERS);
    } catch (error) {
        if (error instanceof NotificationNotFoundError) {
            return apiError(404, "NOTIFICATION_NOT_FOUND", error.message, undefined, NO_STORE_HEADERS);
        }
        return notificationErrorResponse(error);
    }
}
