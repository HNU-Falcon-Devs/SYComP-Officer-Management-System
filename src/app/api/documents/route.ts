import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { events } from "@/db/schema";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import { apiErrorResponse, apiJson, getServerSession } from "@/lib/auth/server";
import { loadDocumentMetadataOptions, queryDocumentsList } from "@/lib/drive/queries";
import { documentsListQuerySchema, parseDocumentsSearchParams } from "@/lib/drive/validation";

export async function GET(request: Request) {
    try {
        const db = getDb();
        const session = await getServerSession(db);
        const deps = createDrizzleAuthorizeDeps(db);
        const { actor } = await authorize(
            { actor: session?.user ?? null },
            "document:view",
            {},
            deps,
        );

        const url = new URL(request.url);
        const query = documentsListQuerySchema.parse(parseDocumentsSearchParams(url.searchParams));

        if (query.eventId) {
            const [parent] = await db
                .select({
                    id: events.id,
                    status: events.status,
                    createdBy: events.createdBy,
                    academicTermId: events.academicTermId,
                })
                .from(events)
                .where(eq(events.id, query.eventId))
                .limit(1);

            if (parent?.status === "DRAFT") {
                await authorize(
                    { actor: session?.user ?? null },
                    "event:draft:view",
                    {
                        ownerUserId: parent.createdBy,
                        eventId: parent.id,
                        academicTermId: parent.academicTermId,
                    },
                    deps,
                );
            }
        }

        const { items, total } = await queryDocumentsList(db, query, actor);

        if (query.includeMeta === "true") {
            const env = getEnv();
            const meta = await loadDocumentMetadataOptions(db, {
                actor,
                eventId: query.eventId,
            });
            return apiJson(
                {
                    items,
                    pagination: {
                        page: query.page,
                        limit: query.limit,
                        total,
                    },
                    meta: {
                        ...meta,
                        driveShareMode: env.DRIVE_SHARE_MODE,
                        maxUploadSizeBytes: env.MAX_UPLOAD_SIZE_BYTES,
                    },
                },
                200,
                { "Cache-Control": "no-store" },
            );
        }

        return apiJson(
            {
                items,
                pagination: {
                    page: query.page,
                    limit: query.limit,
                    total,
                },
            },
            200,
            { "Cache-Control": "no-store" },
        );
    } catch (error) {
        return apiErrorResponse(error);
    }
}
