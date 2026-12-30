import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { after } from "next/server";
import { sendNotification as sendWebPushNotification } from "web-push";
import { getVapidConfig, type VapidConfig } from "@/config/env";
import type { DbExecutor } from "@/db";
import { pushSubscriptions, users } from "@/db/schema";
import { canRoleReadVisibility } from "./recipients";
import type { NotificationCategory, PendingPushBatch, PushClientPayload } from "./types";
import { isAllowedPushEndpoint } from "./validation";

export const PUSH_TTL_BROADCAST_SECONDS = 604_800; // 7 days
export const PUSH_TTL_WORKFLOW_SECONDS = 259_200; // 3 days
export const PUSH_DISPATCH_CONCURRENCY = 15;
export const PUSH_REQUEST_TIMEOUT_MS = 5_000;
export const MAX_PUSH_FAILURE_COUNT = 5;

export interface PushTransportSubscription {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
}

export interface PushSendOptions {
    ttlSeconds: number;
    timeoutMs: number;
    vapid: VapidConfig;
}

export type PushSender = (
    subscription: PushTransportSubscription,
    payloadJson: string,
    options: PushSendOptions,
) => Promise<unknown>;

export interface PushDispatchSummary {
    skippedDisabled: boolean;
    attempted: number;
    succeeded: number;
    prunedGone: number;
    failedTransient: number;
    prunedMaxFailures: number;
}

const defaultPushSender: PushSender = async (subscription, payloadJson, options) => {
    await sendWebPushNotification(subscription, payloadJson, {
        TTL: options.ttlSeconds,
        timeout: options.timeoutMs,
        vapidDetails: {
            subject: options.vapid.subject,
            publicKey: options.vapid.publicKey,
            privateKey: options.vapid.privateKey,
        },
    });
};

let pushSenderOverride: PushSender | null = null;

export function setPushSenderOverrideForTest(sender: PushSender | null): void {
    pushSenderOverride = sender;
}

export function getPushTtlSeconds(category: NotificationCategory): number {
    if (category === "ANNOUNCEMENT_PUBLISHED" || category === "EVENT_PUBLISHED") {
        return PUSH_TTL_BROADCAST_SECONDS;
    }
    return PUSH_TTL_WORKFLOW_SECONDS;
}

function getHttpStatusCode(error: unknown): number | null {
    if (typeof error === "object" && error !== null && "statusCode" in error) {
        const code = (error as { statusCode?: unknown }).statusCode;
        return typeof code === "number" ? code : null;
    }
    return null;
}

async function sendWithTimeout(
    sender: PushSender,
    subscription: PushTransportSubscription,
    payloadJson: string,
    options: PushSendOptions,
): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            sender(subscription, payloadJson, options),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error("PUSH_TIMEOUT"));
                }, options.timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

function defaultLogger(message: string, summary: PushDispatchSummary): void {
    console.warn(message, {
        attempted: summary.attempted,
        succeeded: summary.succeeded,
        prunedGone: summary.prunedGone,
        failedTransient: summary.failedTransient,
        prunedMaxFailures: summary.prunedMaxFailures,
    });
}

export interface DispatchPushBatchOptions {
    vapidConfig?: VapidConfig | null;
    sender?: PushSender;
    logger?: (message: string, summary: PushDispatchSummary) => void;
    now?: Date;
}

/**
 * Sends Web Push notifications strictly post-commit (never inside a DB transaction).
 * Logs aggregate counts only — never endpoints, subscription keys, or VAPID secrets.
 */
export async function dispatchPushBatch(
    db: DbExecutor,
    batch: PendingPushBatch,
    options: DispatchPushBatchOptions = {},
): Promise<PushDispatchSummary> {
    const emptySummary: PushDispatchSummary = {
        skippedDisabled: false,
        attempted: 0,
        succeeded: 0,
        prunedGone: 0,
        failedTransient: 0,
        prunedMaxFailures: 0,
    };

    if (batch.items.length === 0) {
        return emptySummary;
    }

    const vapid = options.vapidConfig !== undefined ? options.vapidConfig : getVapidConfig();
    if (!vapid) {
        return { ...emptySummary, skippedDisabled: true };
    }

    const userIds = Array.from(new Set(batch.items.map((item) => item.userId)));
    const rows = await db
        .select({
            id: pushSubscriptions.id,
            userId: pushSubscriptions.userId,
            endpoint: pushSubscriptions.endpoint,
            p256dhKey: pushSubscriptions.p256dhKey,
            authSecret: pushSubscriptions.authSecret,
            systemRole: users.systemRole,
        })
        .from(pushSubscriptions)
        .innerJoin(users, eq(pushSubscriptions.userId, users.id))
        .where(and(inArray(pushSubscriptions.userId, userIds), eq(users.accountStatus, "ACTIVE")));

    const subsByUserId = new Map<string, typeof rows>();
    for (const row of rows) {
        const list = subsByUserId.get(row.userId);
        if (list) {
            list.push(row);
        } else {
            subsByUserId.set(row.userId, [row]);
        }
    }

    interface PushJob {
        subId: string;
        subscription: PushTransportSubscription;
        payloadJson: string;
        ttlSeconds: number;
    }

    const jobs: PushJob[] = [];
    for (const item of batch.items) {
        const userSubs = subsByUserId.get(item.userId);
        if (!userSubs) {
            continue;
        }
        const payload: PushClientPayload = {
            notificationId: item.notificationId,
            category: item.category,
            title: item.title,
            body: item.body,
            actionUrl: item.actionUrl,
            tag: `${item.category}:${item.entityId}`,
            createdAt: item.createdAt,
        };
        const payloadJson = JSON.stringify(payload);
        const ttlSeconds = getPushTtlSeconds(item.category);

        for (const sub of userSubs) {
            if (!canRoleReadVisibility(sub.systemRole, item.visibility)) {
                continue;
            }
            if (!isAllowedPushEndpoint(sub.endpoint)) {
                continue;
            }
            jobs.push({
                subId: sub.id,
                subscription: {
                    endpoint: sub.endpoint,
                    keys: {
                        p256dh: sub.p256dhKey,
                        auth: sub.authSecret,
                    },
                },
                payloadJson,
                ttlSeconds,
            });
        }
    }

    if (jobs.length === 0) {
        return emptySummary;
    }

    const sender = options.sender ?? pushSenderOverride ?? defaultPushSender;
    const results: PromiseSettledResult<{ subId: string }>[] = new Array(jobs.length);
    let nextIndex = 0;

    const workerCount = Math.min(PUSH_DISPATCH_CONCURRENCY, jobs.length);
    const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < jobs.length) {
            const index = nextIndex++;
            const job = jobs[index];
            const [settled] = await Promise.allSettled([
                sendWithTimeout(sender, job.subscription, job.payloadJson, {
                    ttlSeconds: job.ttlSeconds,
                    timeoutMs: PUSH_REQUEST_TIMEOUT_MS,
                    vapid,
                }).then(() => ({ subId: job.subId })),
            ]);
            results[index] = settled;
        }
    });

    await Promise.all(workers);

    const goneSubIds = new Set<string>();
    const succeededSubIds = new Set<string>();
    const transientFailuresBySubId = new Map<string, number>();

    let succeeded = 0;
    let failedTransient = 0;

    for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        const result = results[i];
        if (result.status === "fulfilled") {
            succeeded += 1;
            succeededSubIds.add(job.subId);
        } else {
            const statusCode = getHttpStatusCode(result.reason);
            if (statusCode === 404 || statusCode === 410) {
                goneSubIds.add(job.subId);
            } else {
                failedTransient += 1;
                transientFailuresBySubId.set(
                    job.subId,
                    (transientFailuresBySubId.get(job.subId) ?? 0) + 1,
                );
            }
        }
    }

    const now = options.now ?? new Date();
    let prunedGone = 0;
    let prunedMaxFailures = 0;

    if (goneSubIds.size > 0) {
        const deletedGone = await db
            .delete(pushSubscriptions)
            .where(inArray(pushSubscriptions.id, Array.from(goneSubIds)))
            .returning({ id: pushSubscriptions.id });
        prunedGone = deletedGone.length;
    }

    const liveSucceededIds = Array.from(succeededSubIds).filter((id) => !goneSubIds.has(id));
    if (liveSucceededIds.length > 0) {
        await db
            .update(pushSubscriptions)
            .set({
                lastSuccessAt: now,
                failureCount: 0,
                lastFailureAt: null,
                updatedAt: now,
            })
            .where(inArray(pushSubscriptions.id, liveSucceededIds));
    }

    const idsByFailureDelta = new Map<number, string[]>();
    for (const [subId, delta] of transientFailuresBySubId) {
        if (goneSubIds.has(subId) || succeededSubIds.has(subId)) {
            continue;
        }
        const bucket = idsByFailureDelta.get(delta);
        if (bucket) {
            bucket.push(subId);
        } else {
            idsByFailureDelta.set(delta, [subId]);
        }
    }

    const pruneFailureIds: string[] = [];
    for (const [delta, ids] of idsByFailureDelta) {
        const updatedRows = await db
            .update(pushSubscriptions)
            .set({
                failureCount: sql`${pushSubscriptions.failureCount} + ${delta}`,
                lastFailureAt: now,
                updatedAt: now,
            })
            .where(inArray(pushSubscriptions.id, ids))
            .returning({
                id: pushSubscriptions.id,
                failureCount: pushSubscriptions.failureCount,
            });
        for (const row of updatedRows) {
            if (row.failureCount >= MAX_PUSH_FAILURE_COUNT) {
                pruneFailureIds.push(row.id);
            }
        }
    }

    if (pruneFailureIds.length > 0) {
        const deletedFailures = await db
            .delete(pushSubscriptions)
            .where(inArray(pushSubscriptions.id, pruneFailureIds))
            .returning({ id: pushSubscriptions.id });
        prunedMaxFailures = deletedFailures.length;
    }

    const summary: PushDispatchSummary = {
        skippedDisabled: false,
        attempted: jobs.length,
        succeeded,
        prunedGone,
        failedTransient,
        prunedMaxFailures,
    };

    if (prunedGone > 0 || failedTransient > 0 || prunedMaxFailures > 0) {
        (options.logger ?? defaultLogger)("[notifications:push] dispatch completed with drops", summary);
    }

    return summary;
}

export interface SchedulePushDispatchOptions {
    afterFn?: (task: () => Promise<void>) => void;
}

/**
 * Schedules post-commit Web Push delivery via Next.js `after()` when inside a
 * request scope, falling back safely to detached execution in scripts/tests.
 */
export function schedulePushDispatch(
    db: DbExecutor,
    batch: PendingPushBatch,
    options: SchedulePushDispatchOptions = {},
): void {
    if (batch.items.length === 0) {
        return;
    }

    const run = async () => {
        try {
            await dispatchPushBatch(db, batch);
        } catch {
            console.error("[notifications:push] unexpected post-commit dispatch failure");
        }
    };

    const scheduleFn = options.afterFn ?? after;
    try {
        scheduleFn(run);
    } catch {
        void run();
    }
}
