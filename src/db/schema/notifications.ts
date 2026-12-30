import { sql } from "drizzle-orm";
import {
    check,
    index,
    pgTable,
    smallint,
    text,
    timestamp,
    uniqueIndex,
    uuid,
    varchar,
} from "drizzle-orm/pg-core";
import { notificationCategoryEnum, notificationVisibilityEnum } from "./enums";
import { academicTerms, users } from "./identity";

export const notifications = pgTable(
    "notifications",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "restrict" }),
        academicTermId: uuid("academic_term_id").references(() => academicTerms.id, {
            onDelete: "restrict",
        }),
        category: notificationCategoryEnum("category").notNull(),
        visibility: notificationVisibilityEnum("visibility").notNull(),
        title: varchar("title", { length: 160 }).notNull(),
        body: varchar("body", { length: 320 }).notNull(),
        actionUrl: varchar("action_url", { length: 255 }).notNull(),
        entityType: varchar("entity_type", { length: 60 }).notNull(),
        entityId: uuid("entity_id").notNull(),
        actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
        dedupeKey: varchar("dedupe_key", { length: 160 }),
        readAt: timestamp("read_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("notifications_action_url_chk", sql`${t.actionUrl} ~ '^/([^/\\\\]|$)'`),
        index("notifications_user_created_idx").on(
            t.userId,
            sql`${t.createdAt} DESC`,
            sql`${t.id} DESC`,
        ),
        index("notifications_user_unread_idx")
            .on(t.userId, sql`${t.createdAt} DESC`)
            .where(sql`${t.readAt} IS NULL`),
        uniqueIndex("notifications_user_dedupe_uq")
            .on(t.userId, t.dedupeKey)
            .where(sql`${t.dedupeKey} IS NOT NULL`),
    ],
);

export const pushSubscriptions = pgTable(
    "push_subscriptions",
    {
        id: uuid("id").defaultRandom().primaryKey(),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "restrict" }),
        endpoint: text("endpoint").notNull().unique(),
        p256dhKey: text("p256dh_key").notNull(),
        authSecret: text("auth_secret").notNull(),
        userAgent: varchar("user_agent", { length: 255 }),
        deviceLabel: varchar("device_label", { length: 80 }),
        failureCount: smallint("failure_count").notNull().default(0),
        lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
        lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("push_subscriptions_user_id_idx").on(t.userId)],
);
