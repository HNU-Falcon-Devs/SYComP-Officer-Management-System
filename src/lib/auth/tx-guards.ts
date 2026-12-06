import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Permission } from "@/config/permissions";
import type { Database, DbTransaction } from "@/db";
import { academicTerms, events, meetings, users } from "@/db/schema";
import {
    AuthorizationError,
    authorize,
    createDrizzleAuthorizeDeps,
    type AuthorizeDeps,
    type AuthorizeResourceContext,
    type AuthorizeSuccess,
} from "./authorize";
import { revokeAllUserSessions } from "./session";

export type LockMode = "share" | "update";

export interface LockTarget {
    id: string;
    mode?: LockMode;
}

export interface GovernanceLockSpec {
    academicTerms?: readonly LockTarget[];
    events?: readonly LockTarget[];
    meetings?: readonly LockTarget[];
    users?: readonly LockTarget[];
}

export interface LockedGovernanceScope {
    termsById: ReadonlyMap<string, typeof academicTerms.$inferSelect>;
    eventsById: ReadonlyMap<string, typeof events.$inferSelect>;
    meetingsById: ReadonlyMap<string, typeof meetings.$inferSelect>;
    usersById: ReadonlyMap<string, typeof users.$inferSelect>;
}

function normalizeId(id: string): string {
    return id.trim().toLowerCase();
}

function optionalNormalizedId(id: string | undefined): string | undefined {
    if (!id) {
        return undefined;
    }
    const normalized = normalizeId(id);
    return normalized || undefined;
}

function normalizeTargets(targets: readonly LockTarget[] | undefined): { id: string; mode: LockMode }[] {
    if (!targets || targets.length === 0) {
        return [];
    }
    const byId = new Map<string, LockMode>();
    for (const target of targets) {
        const id = normalizeId(target.id);
        if (!id) {
            continue;
        }
        const mode = target.mode ?? "share";
        const existing = byId.get(id);
        if (!existing || mode === "update") {
            byId.set(id, existing === "update" ? "update" : mode);
        }
    }
    return Array.from(byId, ([id, mode]) => ({ id, mode })).sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
}

async function lockTableRows<T extends { id: string }>(
    targets: readonly LockTarget[] | undefined,
    lockBatch: (ids: string[], mode: LockMode) => Promise<T[]>,
): Promise<Map<string, T>> {
    const byId = new Map<string, T>();
    const normalized = normalizeTargets(targets);
    if (normalized.length === 0) {
        return byId;
    }

    const firstMode = normalized[0].mode;
    const uniformMode = normalized.every((target) => target.mode === firstMode);
    if (uniformMode) {
        const rows = await lockBatch(
            normalized.map((target) => target.id),
            firstMode,
        );
        for (const row of rows) {
            byId.set(row.id, row);
        }
        return byId;
    }

    for (const target of normalized) {
        const rows = await lockBatch([target.id], target.mode);
        for (const row of rows) {
            byId.set(row.id, row);
        }
    }
    return byId;
}

/**
 * Acquires PostgreSQL row locks in a strict global table + UUID order
 * (`academic_terms` -> `events` -> `meetings` -> `users`) to prevent deadlocks
 * and returns fresh rows read after lock acquisition under READ COMMITTED.
 */
export async function lockGovernanceScope(
    tx: DbTransaction,
    spec: GovernanceLockSpec,
): Promise<LockedGovernanceScope> {
    const [isolationRow] = await tx.execute<{ isolation: string }>(
        sql`SELECT current_setting('transaction_isolation') AS isolation`,
    );
    const isolation = isolationRow?.isolation;
    if (isolation !== "read committed" && isolation !== "read uncommitted") {
        throw new Error("Governance row locking requires READ COMMITTED transaction semantics.");
    }

    const termsById = await lockTableRows(spec.academicTerms, (ids, mode) =>
        tx
            .select()
            .from(academicTerms)
            .where(ids.length === 1 ? eq(academicTerms.id, ids[0]) : inArray(academicTerms.id, ids))
            .orderBy(asc(academicTerms.id))
            .for(mode),
    );

    const eventsById = await lockTableRows(spec.events, (ids, mode) =>
        tx
            .select()
            .from(events)
            .where(ids.length === 1 ? eq(events.id, ids[0]) : inArray(events.id, ids))
            .orderBy(asc(events.id))
            .for(mode),
    );

    const meetingsById = await lockTableRows(spec.meetings, (ids, mode) =>
        tx
            .select()
            .from(meetings)
            .where(ids.length === 1 ? eq(meetings.id, ids[0]) : inArray(meetings.id, ids))
            .orderBy(asc(meetings.id))
            .for(mode),
    );

    const usersById = await lockTableRows(spec.users, (ids, mode) =>
        tx
            .select()
            .from(users)
            .where(ids.length === 1 ? eq(users.id, ids[0]) : inArray(users.id, ids))
            .orderBy(asc(users.id))
            .for(mode),
    );

    return {
        termsById,
        eventsById,
        meetingsById,
        usersById,
    };
}

export interface AuthorizeInTransactionParams {
    actorUserId: string | null | undefined;
    permission: Permission;
    breakGlass?: boolean;
    reason?: string | null;
    academicTermId?: string;
    academicTermLockMode?: LockMode;
    eventId?: string;
    eventLockMode?: LockMode;
    meetingId?: string;
    meetingLockMode?: LockMode;
    actorLockMode?: LockMode;
    targetUserId?: string;
    targetUserLockMode?: LockMode;
    extraLocks?: GovernanceLockSpec;
    resource?: Pick<AuthorizeResourceContext, "committeeId" | "taskId" | "ownerUserId"> & {
        termStatus?: null;
        eventStatus?: null;
        meetingStatus?: null;
    };
}

export interface AuthorizeInTransactionResult {
    auth: AuthorizeSuccess;
    scope: LockedGovernanceScope;
    actor: typeof users.$inferSelect;
    term: typeof academicTerms.$inferSelect | undefined;
    event: typeof events.$inferSelect | undefined;
    meeting: typeof meetings.$inferSelect | undefined;
    targetUser: typeof users.$inferSelect | undefined;
}

async function authorizeLockedScope(
    tx: DbTransaction,
    params: AuthorizeInTransactionParams,
    onAccountHold: (actorId: string) => void,
): Promise<AuthorizeInTransactionResult> {
    const actorUserId = optionalNormalizedId(params.actorUserId ?? undefined);
    if (!actorUserId) {
        throw new AuthorizationError(401, "UNAUTHENTICATED", "Authentication required.");
    }

    const academicTermId = optionalNormalizedId(params.academicTermId);
    const eventId = optionalNormalizedId(params.eventId);
    const meetingId = optionalNormalizedId(params.meetingId);
    const targetUserId = optionalNormalizedId(params.targetUserId);

    const userTargets: LockTarget[] = [
        { id: actorUserId, mode: params.actorLockMode ?? "share" },
        ...(targetUserId ? [{ id: targetUserId, mode: params.targetUserLockMode ?? "share" }] : []),
        ...(params.extraLocks?.users ?? []),
    ];

    const scope = await lockGovernanceScope(tx, {
        academicTerms: [
            ...(academicTermId
                ? [{ id: academicTermId, mode: params.academicTermLockMode ?? "share" }]
                : []),
            ...(params.extraLocks?.academicTerms ?? []),
        ],
        events: [
            ...(eventId ? [{ id: eventId, mode: params.eventLockMode ?? "share" }] : []),
            ...(params.extraLocks?.events ?? []),
        ],
        meetings: [
            ...(meetingId ? [{ id: meetingId, mode: params.meetingLockMode ?? "share" }] : []),
            ...(params.extraLocks?.meetings ?? []),
        ],
        users: userTargets,
    });

    const actor = scope.usersById.get(actorUserId);
    if (!actor) {
        throw new AuthorizationError(401, "UNAUTHENTICATED", "Authentication required.");
    }

    const term = academicTermId ? scope.termsById.get(academicTermId) : undefined;
    const event = eventId ? scope.eventsById.get(eventId) : undefined;
    const meeting = meetingId ? scope.meetingsById.get(meetingId) : undefined;
    const targetUser = targetUserId ? scope.usersById.get(targetUserId) : undefined;

    if (event && academicTermId && event.academicTermId !== academicTermId) {
        throw new AuthorizationError(
            403,
            "FORBIDDEN",
            "Event does not belong to the specified academic term.",
        );
    }

    if (meeting && academicTermId && meeting.academicTermId !== academicTermId) {
        throw new AuthorizationError(
            403,
            "FORBIDDEN",
            "Meeting does not belong to the specified academic term.",
        );
    }

    const resourceContext: AuthorizeResourceContext = {
        committeeId: params.resource?.committeeId,
        taskId: params.resource?.taskId,
        ownerUserId: params.resource?.ownerUserId,
        academicTermId,
        termStatus: academicTermId ? term?.status : params.resource?.termStatus,
        eventId,
        eventStatus: eventId ? event?.status : params.resource?.eventStatus,
        meetingId,
        meetingStatus: meetingId ? meeting?.status : params.resource?.meetingStatus,
        targetUserId,
        targetSystemRole: targetUser?.systemRole,
        targetAccountStatus: targetUser?.accountStatus,
    };

    const baseDeps = createDrizzleAuthorizeDeps(tx);
    const deps: AuthorizeDeps = {
        ...baseDeps,
        // Defer session revocation until after tx rolls back so a 1-slot pool cannot self-deadlock.
        revokeAllUserSessions: async (userId) => {
            onAccountHold(userId);
        },
        ...(targetUser?.systemRole === "MEMBER"
            ? {
                  isTargetActiveOfficer: async (uid, termId) =>
                      Boolean(termId && (await baseDeps.hasActiveAppointment!(uid, termId))),
              }
            : {}),
    };

    const auth = await authorize(
        {
            actor,
            breakGlass: params.breakGlass,
            reason: params.reason,
        },
        params.permission,
        resourceContext,
        deps,
    );

    return {
        auth,
        scope,
        actor,
        term,
        event,
        meeting,
        targetUser,
    };
}

/**
 * Runs `work` inside a `db.transaction` after locking governance rows and authorizing the actor.
 * If authorization fails with `ACCOUNT_HOLD`, revokes all user sessions on `db` after the
 * transaction rolls back and releases its pool connection.
 */
export async function runAuthorizedTransaction<T>(
    db: Database,
    params: AuthorizeInTransactionParams,
    work: (tx: DbTransaction, ctx: AuthorizeInTransactionResult) => Promise<T>,
): Promise<T> {
    let heldActorId: string | null = null;
    try {
        return await db.transaction(async (tx) => {
            const ctx = await authorizeLockedScope(tx, params, (id) => {
                heldActorId = id;
            });
            return work(tx, ctx);
        });
    } catch (error) {
        if (heldActorId) {
            await revokeAllUserSessions(db, heldActorId);
        }
        throw error;
    }
}
