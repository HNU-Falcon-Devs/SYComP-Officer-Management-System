import { and, eq, isNull } from "drizzle-orm";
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
            if (!validPushEndpoint) {
                await revokeSessionByToken(db, rawToken);
            } else {
                const now = new Date();
                const tokenHash = hashSessionToken(rawToken);
                await db.transaction(async (tx) => {
                    // Skip idle-timeout check so shared-PC sign-out still removes this device's push endpoint.
                    const [revoked] = await tx
                        .update(userSessions)
                        .set({ revokedAt: now })
                        .where(
                            and(
                                eq(userSessions.tokenHash, tokenHash),
                                isNull(userSessions.revokedAt),
                            ),
                        )
                        .returning({
                            userId: userSessions.userId,
                            expiresAt: userSessions.expiresAt,
                        });

                    if (revoked && revoked.expiresAt > now) {
                        await deleteUserPushSubscription(tx, revoked.userId, {
                            endpoint: validPushEndpoint,
                        });
                    }
                });
            }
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
