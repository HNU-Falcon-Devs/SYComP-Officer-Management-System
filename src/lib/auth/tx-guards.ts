import { eq, sql } from "drizzle-orm";
import type { Permission } from "@/config/permissions";
import type { Database, DbTransaction } from "@/db";
import { academicTerms, events, meetings, users } from "@/db/schema";
import {
    AuthorizationError,
    authorize,
    createDrizzleAuthorizeDeps,
    type AuthorizeResourceContext,
    type AuthorizeSuccess,
} from "./authorize";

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

function normalizeTargets(targets: readonly LockTarget[] | undefined): { id: string; mode: LockMode }[] {
    if (!targets || targets.length === 0) {
        return [];
    }
    const byId = new Map<string, LockMode>();
    for (const target of targets) {
        const mode = target.mode ?? "share";
        const existing = byId.get(target.id);
        if (!existing || mode === "update") {
            byId.set(target.id, existing === "update" ? "update" : mode);
        }
    }
    return Array.from(byId, ([id, mode]) => ({ id, mode })).sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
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

    const termsById = new Map<string, typeof academicTerms.$inferSelect>();
    for (const target of normalizeTargets(spec.academicTerms)) {
        const [row] = await tx
            .select()
            .from(academicTerms)
            .where(eq(academicTerms.id, target.id))
            .for(target.mode);
        if (row) {
            termsById.set(row.id, row);
        }
    }

    const eventsById = new Map<string, typeof events.$inferSelect>();
    for (const target of normalizeTargets(spec.events)) {
        const [row] = await tx
            .select()
            .from(events)
            .where(eq(events.id, target.id))
            .for(target.mode);
        if (row) {
            eventsById.set(row.id, row);
        }
    }

    const meetingsById = new Map<string, typeof meetings.$inferSelect>();
    for (const target of normalizeTargets(spec.meetings)) {
        const [row] = await tx
            .select()
            .from(meetings)
            .where(eq(meetings.id, target.id))
            .for(target.mode);
        if (row) {
            meetingsById.set(row.id, row);
        }
    }

    const usersById = new Map<string, typeof users.$inferSelect>();
    for (const target of normalizeTargets(spec.users)) {
        const [row] = await tx
            .select()
            .from(users)
            .where(eq(users.id, target.id))
            .for(target.mode);
        if (row) {
            usersById.set(row.id, row);
        }
    }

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

/**
 * Locks governance rows inside `tx`, derives fresh lifecycle context from committed rows,
 * and runs `authorize()` with durable out-of-transaction session revocation on `db`.
 */
// Requires db pool max >= 2 (default 5) so out-of-tx session revocation does not starve while tx holds a connection.
export async function authorizeInTransaction(
    db: Database,
    tx: DbTransaction,
    params: AuthorizeInTransactionParams,
): Promise<AuthorizeInTransactionResult> {
    if (!params.actorUserId) {
        throw new AuthorizationError(401, "UNAUTHENTICATED", "Authentication required.");
    }

    const userTargets: LockTarget[] = [
        { id: params.actorUserId, mode: params.actorLockMode ?? "share" },
        ...(params.targetUserId
            ? [{ id: params.targetUserId, mode: params.targetUserLockMode ?? "share" }]
            : []),
        ...(params.extraLocks?.users ?? []),
    ];

    const scope = await lockGovernanceScope(tx, {
        academicTerms: [
            ...(params.academicTermId
                ? [{ id: params.academicTermId, mode: params.academicTermLockMode ?? "share" }]
                : []),
            ...(params.extraLocks?.academicTerms ?? []),
        ],
        events: [
            ...(params.eventId
                ? [{ id: params.eventId, mode: params.eventLockMode ?? "share" }]
                : []),
            ...(params.extraLocks?.events ?? []),
        ],
        meetings: [
            ...(params.meetingId
                ? [{ id: params.meetingId, mode: params.meetingLockMode ?? "share" }]
                : []),
            ...(params.extraLocks?.meetings ?? []),
        ],
        users: userTargets,
    });

    const actor = scope.usersById.get(params.actorUserId);
    if (!actor) {
        throw new AuthorizationError(401, "UNAUTHENTICATED", "Authentication required.");
    }

    const term = params.academicTermId ? scope.termsById.get(params.academicTermId) : undefined;
    const event = params.eventId ? scope.eventsById.get(params.eventId) : undefined;
    const meeting = params.meetingId ? scope.meetingsById.get(params.meetingId) : undefined;
    const targetUser = params.targetUserId ? scope.usersById.get(params.targetUserId) : undefined;

    if (event && params.academicTermId && event.academicTermId !== params.academicTermId) {
        throw new AuthorizationError(
            403,
            "FORBIDDEN",
            "Event does not belong to the specified academic term.",
        );
    }

    if (meeting && params.academicTermId && meeting.academicTermId !== params.academicTermId) {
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
        academicTermId: params.academicTermId,
        termStatus: params.academicTermId ? term?.status : params.resource?.termStatus,
        eventId: params.eventId,
        eventStatus: params.eventId ? event?.status : params.resource?.eventStatus,
        meetingStatus: params.meetingId ? meeting?.status : params.resource?.meetingStatus,
        targetUserId: params.targetUserId,
        targetSystemRole: targetUser?.systemRole,
        targetAccountStatus: targetUser?.accountStatus,
    };

    const auth = await authorize(
        {
            actor,
            breakGlass: params.breakGlass,
            reason: params.reason,
        },
        params.permission,
        resourceContext,
        createDrizzleAuthorizeDeps(tx, { sessionRevokeExecutor: db }),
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
