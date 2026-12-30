import { getDb } from "@/db";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import { apiJson, getServerSession } from "@/lib/auth/server";
import { queryUserNotifications } from "@/lib/notifications/service";
import { notificationFeedQuerySchema } from "@/lib/notifications/validation";
import { NO_STORE_HEADERS, notificationErrorResponse } from "./_lib/http";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const url = new URL(request.url);
        const requestedUserId = url.searchParams.get("userId")?.trim() || undefined;

        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "notification:self:view",
            { targetUserId: requestedUserId ?? session?.user.id },
            createDrizzleAuthorizeDeps(db),
        );

        const query = notificationFeedQuerySchema.parse({
            filter: url.searchParams.get("filter") ?? undefined,
            limit: url.searchParams.get("limit") ?? undefined,
            cursor: url.searchParams.get("cursor") ?? undefined,
        });

        const result = await queryUserNotifications(db, actor, query);
        return apiJson(result, 200, NO_STORE_HEADERS);
    } catch (error) {
        return notificationErrorResponse(error);
    }
}
