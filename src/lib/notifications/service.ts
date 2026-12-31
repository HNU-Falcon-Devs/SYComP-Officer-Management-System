import { and, count, desc, eq, getTableColumns, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { DbExecutor } from "@/db";
import { notifications } from "@/db/schema";
import type { SessionActorDto } from "@/lib/auth/dto";
import type {
    MarkNotificationsReadInput,
    MarkNotificationsReadResultDto,
    NotificationCategory,
    NotificationDto,
    NotificationFeedQuery,
    NotificationFeedResponseDto,
    NotificationRecipientInput,
    NotificationVisibility,
    PendingPushBatch,
    PendingPushItem,
} from "./types";
import {
    decodeNotificationCursor,
    encodeNotificationCursor,
    htmlToPlainTextSummary,
    normalizePlainTextSummary,
    sanitizeActionUrl,
} from "./validation";

export const NOTIFICATION_INSERT_CHUNK_SIZE = 200;

export class NotificationNotFoundError extends Error {
    constructor(message = "Notification not found.") {
        super(message);
        this.name = "NotificationNotFoundError";
    }
}

export type CreateNotificationsInput = {
    academicTermId?: string | null;
    category: NotificationCategory;
    visibility: NotificationVisibility;
    title: string;
    entityType: string;
    entityId: string;
    actorId?: string | null;
    dedupeKey?: string | null;
    recipients: readonly NotificationRecipientInput[];
} & ({ body: string; bodyHtml?: never } | { bodyHtml: string; body?: never });

function toNotificationDto(row: typeof notifications.$inferSelect): NotificationDto {
    return {
        id: row.id,
        academicTermId: row.academicTermId,
        category: row.category,
        visibility: row.visibility,
        title: row.title,
        body: row.body,
        actionUrl: row.actionUrl,
        entityType: row.entityType,
        entityId: row.entityId,
        actorId: row.actorId,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
    };
}

function visibilityFilterForActor(actor: Pick<SessionActorDto, "id" | "systemRole">): SQL {
    return actor.systemRole === "MEMBER"
        ? and(eq(notifications.userId, actor.id), eq(notifications.visibility, "ALL_MEMBERS"))!
        : eq(notifications.userId, actor.id);
}

export async function createNotificationsInTx(
    tx: DbExecutor,
    input: CreateNotificationsInput,
): Promise<PendingPushBatch> {
    if (input.recipients.length === 0) {
        return { items: [] };
    }

    const title = normalizePlainTextSummary(input.title, 160) || input.category;
    const body =
        "bodyHtml" in input && input.bodyHtml !== undefined
            ? htmlToPlainTextSummary(input.bodyHtml, 320)
            : normalizePlainTextSummary(input.body, 320);
    const entityType = input.entityType.trim().slice(0, 60);
    const dedupeKey = input.dedupeKey?.trim().slice(0, 160) || null;

    const uniqueRecipients = new Map<string, string>();
    for (const recipient of input.recipients) {
        const userId = recipient.userId.trim();
        if (!userId || uniqueRecipients.has(userId)) {
            continue;
        }
        uniqueRecipients.set(userId, sanitizeActionUrl(recipient.actionUrl, "/"));
    }

    if (uniqueRecipients.size === 0) {
        return { items: [] };
    }

    const values = Array.from(uniqueRecipients, ([userId, actionUrl]) => ({
        userId,
        academicTermId: input.academicTermId ?? null,
        category: input.category,
        visibility: input.visibility,
        title,
        body,
        actionUrl,
        entityType,
        entityId: input.entityId,
        actorId: input.actorId ?? null,
        dedupeKey,
    }));

    const items: PendingPushItem[] = [];
    for (let i = 0; i < values.length; i += NOTIFICATION_INSERT_CHUNK_SIZE) {
        const chunk = values.slice(i, i + NOTIFICATION_INSERT_CHUNK_SIZE);
        const inserted = await tx
            .insert(notifications)
            .values(chunk)
            .onConflictDoNothing({
                target: [notifications.userId, notifications.dedupeKey],
                where: sql`${notifications.dedupeKey} IS NOT NULL`,
            })
            .returning({
                id: notifications.id,
                userId: notifications.userId,
                category: notifications.category,
                visibility: notifications.visibility,
                title: notifications.title,
                body: notifications.body,
                actionUrl: notifications.actionUrl,
                entityType: notifications.entityType,
                entityId: notifications.entityId,
                createdAt: notifications.createdAt,
            });

        for (const row of inserted) {
            items.push({
                notificationId: row.id,
                userId: row.userId,
                category: row.category,
                visibility: row.visibility,
                title: row.title,
                body: row.body,
                actionUrl: row.actionUrl,
                entityType: row.entityType,
                entityId: row.entityId,
                createdAt: row.createdAt.toISOString(),
            });
        }
    }

    return { items };
}

export async function queryUserNotifications(
    db: DbExecutor,
    actor: Pick<SessionActorDto, "id" | "systemRole">,
    query: NotificationFeedQuery,
): Promise<NotificationFeedResponseDto> {
    const visibleFilter = visibilityFilterForActor(actor);
    const listConditions: SQL[] = [visibleFilter];

    if (query.filter === "unread") {
        listConditions.push(isNull(notifications.readAt));
    }

    if (query.cursor) {
        const decoded = decodeNotificationCursor(query.cursor);
        if (!decoded) {
            throw new Error("Invalid notification pagination cursor.");
        }
        // Preserve PostgreSQL microsecond precision so rows sharing a tx timestamp paginate cleanly.
        listConditions.push(
            or(
                sql`${notifications.createdAt} < ${decoded.createdAtRaw}::timestamptz`,
                and(
                    sql`${notifications.createdAt} = ${decoded.createdAtRaw}::timestamptz`,
                    lt(notifications.id, decoded.id),
                ),
            )!,
        );
    }

    const [rows, [unreadRow]] = await Promise.all([
        db
            .select({
                ...getTableColumns(notifications),
                cursorCreatedAt: sql<string>`to_char(${notifications.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            })
            .from(notifications)
            .where(and(...listConditions))
            .orderBy(desc(notifications.createdAt), desc(notifications.id))
            .limit(query.limit + 1),
        db
            .select({ total: count() })
            .from(notifications)
            .where(and(visibleFilter, isNull(notifications.readAt))),
    ]);

    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
        items: pageRows.map(toNotificationDto),
        nextCursor:
            hasMore && lastRow
                ? encodeNotificationCursor({ createdAt: lastRow.cursorCreatedAt, id: lastRow.id })
                : null,
        unreadCount: Number(unreadRow?.total ?? 0),
    };
}

export async function markNotificationsRead(
    db: DbExecutor,
    actor: Pick<SessionActorDto, "id" | "systemRole">,
    input: MarkNotificationsReadInput,
): Promise<MarkNotificationsReadResultDto> {
    const visibleFilter = visibilityFilterForActor(actor);
    const now = new Date();
    let updatedCount = 0;

    if (input.mode === "single") {
        const [existing] = await db
            .select({ id: notifications.id, readAt: notifications.readAt })
            .from(notifications)
            .where(and(eq(notifications.id, input.notificationId), visibleFilter))
            .limit(1);

        if (!existing) {
            throw new NotificationNotFoundError();
        }

        if (existing.readAt === null) {
            const updated = await db
                .update(notifications)
                .set({ readAt: now })
                .where(
                    and(
                        eq(notifications.id, input.notificationId),
                        visibleFilter,
                        isNull(notifications.readAt),
                    ),
                )
                .returning({ id: notifications.id });
            updatedCount = updated.length;
        }
    } else {
        const updated = await db
            .update(notifications)
            .set({ readAt: now })
            .where(and(visibleFilter, isNull(notifications.readAt)))
            .returning({ id: notifications.id });
        updatedCount = updated.length;
    }

    const [unreadRow] = await db
        .select({ total: count() })
        .from(notifications)
        .where(and(visibleFilter, isNull(notifications.readAt)));

    return {
        updatedCount,
        unreadCount: Number(unreadRow?.total ?? 0),
    };
}
