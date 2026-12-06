import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor, DbTransaction } from "@/db";
import { officerAppointments, users } from "@/db/schema";
import type { LockedGovernanceScope } from "@/lib/auth/tx-guards";

export const MAX_TERM_LOCK_ATTEMPTS = 3;

export class LockScopeStaleError extends Error {
    readonly missingUserIds: string[];

    constructor(missingUserIds: string[]) {
        super("Governance lock scope became stale before mutation.");
        this.name = "LockScopeStaleError";
        this.missingUserIds = missingUserIds;
    }
}

/** Collects current term appointees plus active SUPER_ADMIN users so LAST_SUPER_ADMIN checks run under pre-acquired row locks. */
export async function collectCandidateTermLockUserIds(
    executor: DbExecutor,
    termIds: readonly string[],
    extraUserIds: Iterable<string> = [],
): Promise<string[]> {
    const [appts, activeSuperAdmins] = await Promise.all([
        termIds.length > 0
            ? executor
                  .select({ userId: officerAppointments.userId })
                  .from(officerAppointments)
                  .where(
                      and(
                          inArray(officerAppointments.academicTermId, [...termIds]),
                          eq(officerAppointments.isCurrent, true),
                      ),
                  )
            : Promise.resolve([]),
        executor
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.systemRole, "SUPER_ADMIN"), eq(users.accountStatus, "ACTIVE"))),
    ]);

    return Array.from(
        new Set([
            ...appts.map((a) => a.userId),
            ...activeSuperAdmins.map((u) => u.id),
            ...extraUserIds,
        ]),
    );
}

/** Verifies before any write that every current appointee and active SUPER_ADMIN is already locked in `scope.usersById`. */
export async function assertTermUserLocksComplete(
    tx: DbTransaction,
    termIds: readonly string[],
    scope: LockedGovernanceScope,
): Promise<void> {
    const requiredUserIds = await collectCandidateTermLockUserIds(tx, termIds);
    const missingUserIds = requiredUserIds.filter((uid) => !scope.usersById.has(uid));
    if (missingUserIds.length > 0) {
        throw new LockScopeStaleError(missingUserIds);
    }
}

/** Retries term transitions when concurrent appointment changes widen the required user lock set before writes. */
export async function withTermLockRetry<T>(
    runAttempt: (extraUserIds: ReadonlySet<string>) => Promise<T>,
): Promise<T | { kind: "concurrent_modification" }> {
    const extraUserIds = new Set<string>();
    for (let attempt = 1; attempt <= MAX_TERM_LOCK_ATTEMPTS; attempt++) {
        try {
            return await runAttempt(extraUserIds);
        } catch (error) {
            if (error instanceof LockScopeStaleError) {
                for (const uid of error.missingUserIds) {
                    extraUserIds.add(uid);
                }
                continue;
            }
            throw error;
        }
    }
    return { kind: "concurrent_modification" };
}
