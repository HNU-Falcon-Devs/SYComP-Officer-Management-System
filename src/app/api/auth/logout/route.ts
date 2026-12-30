import { and, eq, gt, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { userSessions } from "@/db/schema";
import { apiErrorResponse, apiJson, assertSameOrigin } from "@/lib/auth/server";
import { hashSessionToken, revokeSessionByToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { deleteUserPushSubscription } from "@/lib/notifications/subscriptions";
import { isAllowedPushEndpoint } from "@/lib/notifications/validation";

export async function POST(request: Request) {
    try {
        assertSameOrigin(request);

        const body: unknown = await request.json().catch(() => null);
        const rawPushEndpoint =
            body && typeof body === "object" && !Array.isArray(body) && "pushEndpoint" in body
                ? (body as { pushEndpoint: unknown }).pushEndpoint
                : undefined;
        const trimmedPushEndpoint =
            typeof rawPushEndpoint === "string" ? rawPushEndpoint.trim() : "";
        const validPushEndpoint =
            trimmedPushEndpoint && isAllowedPushEndpoint(trimmedPushEndpoint)
                ? trimmedPushEndpoint
                : null;

        const cookieStore = await cookies();
        const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
        if (rawToken) {
            const db = getDb();
            const now = new Date();
            const tokenHash = hashSessionToken(rawToken);
            await db.transaction(async (tx) => {
                // Skip idle-timeout check so shared-PC sign-out still removes this device's push endpoint.
                const [sessionRow] = await tx
                    .select({ userId: userSessions.userId })
                    .from(userSessions)
                    .where(
                        and(
                            eq(userSessions.tokenHash, tokenHash),
                            isNull(userSessions.revokedAt),
                            gt(userSessions.expiresAt, now),
                        ),
                    )
                    .for("update")
                    .limit(1);

                await revokeSessionByToken(tx, rawToken, now);

                if (sessionRow && validPushEndpoint) {
                    await deleteUserPushSubscription(tx, sessionRow.userId, {
                        endpoint: validPushEndpoint,
                    });
                }
            });
        }

        const response = apiJson({ loggedOut: true });
        response.cookies.set(SESSION_COOKIE_NAME, "", {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: "/",
            expires: new Date(0),
        });

        return response;
    } catch (error) {
        return apiErrorResponse(error);
    }
}
