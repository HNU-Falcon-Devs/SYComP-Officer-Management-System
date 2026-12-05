import { describe, expect, it, vi } from "vitest";
import type { Database, DbTransaction } from "@/db";
import {
    academicTerms,
    events,
    meetings,
    officerAppointments,
    userSessions,
    users,
} from "@/db/schema";
import { lockGovernanceScope, runAuthorizedTransaction } from "./tx-guards";

interface LockCall {
    table: unknown;
    mode: string;
}

interface MockFixtures {
    isolation?: string;
    terms?: Record<string, unknown>[];
    events?: Record<string, unknown>[];
    meetings?: Record<string, unknown>[];
    users?: Record<string, unknown>[];
    appointments?: Record<string, unknown>[];
}

function createMockDb(fixtures: MockFixtures) {
    const lockCalls: LockCall[] = [];
    const queriedTables: unknown[] = [];
    const eventsLog: string[] = [];
    let txOpen = false;

    const tableRows = (table: unknown): Record<string, unknown>[] => {
        if (table === academicTerms) return fixtures.terms ?? [];
        if (table === events) return fixtures.events ?? [];
        if (table === meetings) return fixtures.meetings ?? [];
        if (table === users) return fixtures.users ?? [];
        if (table === officerAppointments) return fixtures.appointments ?? [];
        return [];
    };

    const tx = {
        execute: vi.fn(async () => [{ isolation: fixtures.isolation ?? "read committed" }]),
        select: vi.fn(() => ({
            from: (table: unknown) => {
                queriedTables.push(table);
                const rows = tableRows(table);
                const whereResult = {
                    orderBy: () => ({
                        for: async (mode: string) => {
                            lockCalls.push({ table, mode });
                            return rows;
                        },
                    }),
                    limit: async () => rows.slice(0, 1),
                };
                return {
                    where: () => whereResult,
                    innerJoin: () => ({
                        where: () => ({
                            limit: async () => rows.slice(0, 1),
                        }),
                    }),
                };
            },
        })),
        update: vi.fn(() => ({
            set: () => ({
                where: async () => {
                    eventsLog.push(txOpen ? "tx.update" : "outside.update");
                },
            }),
        })),
    };

    const db = {
        transaction: vi.fn(async (fn: (txArg: DbTransaction) => Promise<unknown>) => {
            txOpen = true;
            eventsLog.push("tx.start");
            try {
                const result = await fn(tx as unknown as DbTransaction);
                eventsLog.push("tx.commit");
                return result;
            } catch (error) {
                eventsLog.push("tx.rollback");
                throw error;
            } finally {
                txOpen = false;
            }
        }),
        update: vi.fn((table: unknown) => ({
            set: () => ({
                where: async () => {
                    if (table === userSessions) {
                        eventsLog.push(txOpen ? "db.update.whileTxOpen" : "db.update.afterTxClose");
                    }
                },
            }),
        })),
    };

    return {
        db: db as unknown as Database,
        tx: tx as unknown as DbTransaction,
        lockCalls,
        queriedTables,
        eventsLog,
    };
}

const TERM_ID = "00000000-0000-0000-0000-000000000010";
const EVENT_ID = "00000000-0000-0000-0000-000000000020";
const MEETING_ID = "00000000-0000-0000-0000-000000000030";
const ACTOR_ID = "00000000-0000-0000-0000-000000000001";
const TARGET_ID = "00000000-0000-0000-0000-000000000002";

function makeUser(overrides: Partial<{ id: string; systemRole: string; accountStatus: string }> = {}) {
    return {
        id: overrides.id ?? ACTOR_ID,
        studentIdNumber: "2024-00001",
        firstName: "Test",
        middleName: null,
        lastName: "User",
        fullName: "Test User",
        universityEmail: "test@hnu.edu.ph",
        emailVerifiedAt: new Date("2026-08-01T00:00:00Z"),
        mustChangePassword: false,
        systemRole: overrides.systemRole ?? "EXECUTIVE",
        accountStatus: overrides.accountStatus ?? "ACTIVE",
        statusReason: null,
        lastLoginAt: null,
    };
}

describe("tx-guards", () => {
    it("deduplicates mixed-case UUIDs, upgrades share to update, batches uniform locks, and rejects non-READ COMMITTED", async () => {
        const uniform = createMockDb({
            users: [makeUser({ id: ACTOR_ID }), makeUser({ id: TARGET_ID })],
        });
        const scope = await lockGovernanceScope(uniform.tx, {
            users: [
                { id: TARGET_ID.toUpperCase(), mode: "share" },
                { id: ` ${ACTOR_ID.toUpperCase()} `, mode: "share" },
                { id: TARGET_ID.toLowerCase(), mode: "share" },
            ],
        });
        expect(scope.usersById.size).toBe(2);
        // Uniform share mode batches into 1 lock query instead of 2.
        expect(uniform.lockCalls).toEqual([{ table: users, mode: "share" }]);

        const upgraded = createMockDb({ users: [makeUser({ id: ACTOR_ID })] });
        await lockGovernanceScope(upgraded.tx, {
            users: [
                { id: ACTOR_ID.toUpperCase(), mode: "share" },
                { id: ACTOR_ID.toLowerCase(), mode: "update" },
            ],
        });
        // Single deduplicated target upgraded to update => 1 query with mode "update".
        expect(upgraded.lockCalls).toEqual([{ table: users, mode: "update" }]);

        const mixed = createMockDb({
            users: [makeUser({ id: ACTOR_ID }), makeUser({ id: TARGET_ID })],
        });
        await lockGovernanceScope(mixed.tx, {
            users: [
                { id: TARGET_ID, mode: "update" },
                { id: ACTOR_ID, mode: "share" },
            ],
        });
        expect(mixed.lockCalls).toEqual([
            { table: users, mode: "share" },
            { table: users, mode: "update" },
        ]);

        const repeatable = createMockDb({ isolation: "repeatable read" });
        await expect(
            lockGovernanceScope(repeatable.tx, { academicTerms: [{ id: TERM_ID }] }),
        ).rejects.toThrow(/READ COMMITTED/);
    });

    it("rejects missing or unknown actorUserId with 401 and normalizes uppercase UUIDs", async () => {
        const emptyActor = createMockDb({});
        await expect(
            runAuthorizedTransaction(
                emptyActor.db,
                { actorUserId: "   ", permission: "event:workspace:view" },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });

        const unknownActor = createMockDb({ users: [] });
        await expect(
            runAuthorizedTransaction(
                unknownActor.db,
                { actorUserId: ACTOR_ID.toUpperCase(), permission: "event:workspace:view" },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });

        const valid = createMockDb({
            terms: [{ id: TERM_ID, status: "ACTIVE" }],
            events: [{ id: EVENT_ID, academicTermId: TERM_ID, status: "PUBLISHED" }],
            users: [makeUser({ id: ACTOR_ID, systemRole: "EXECUTIVE" })],
        });
        const result = await runAuthorizedTransaction(
            valid.db,
            {
                actorUserId: ACTOR_ID.toUpperCase(),
                permission: "committee:manage",
                academicTermId: TERM_ID.toUpperCase(),
                eventId: EVENT_ID.toUpperCase(),
            },
            async (_tx, ctx) => ctx.event?.id,
        );
        expect(result).toBe(EVENT_ID);
    });

    it("enforces cross-term ownership and rejects dual-parent event + missing meetingId", async () => {
        const wrongEventTerm = createMockDb({
            terms: [{ id: TERM_ID, status: "ACTIVE" }],
            events: [{ id: EVENT_ID, academicTermId: "other-term", status: "PUBLISHED" }],
            users: [makeUser({ id: ACTOR_ID })],
        });
        await expect(
            runAuthorizedTransaction(
                wrongEventTerm.db,
                {
                    actorUserId: ACTOR_ID,
                    permission: "committee:manage",
                    academicTermId: TERM_ID,
                    eventId: EVENT_ID,
                },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

        const wrongMeetingTerm = createMockDb({
            terms: [{ id: TERM_ID, status: "ACTIVE" }],
            meetings: [{ id: MEETING_ID, academicTermId: "other-term", status: "SCHEDULED" }],
            users: [makeUser({ id: ACTOR_ID })],
        });
        await expect(
            runAuthorizedTransaction(
                wrongMeetingTerm.db,
                {
                    actorUserId: ACTOR_ID,
                    permission: "meeting:minutes:edit",
                    academicTermId: TERM_ID,
                    meetingId: MEETING_ID,
                },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

        const missingDualMeeting = createMockDb({
            terms: [{ id: TERM_ID, status: "ACTIVE" }],
            events: [{ id: EVENT_ID, academicTermId: TERM_ID, status: "PUBLISHED" }],
            meetings: [],
            users: [makeUser({ id: ACTOR_ID })],
        });
        await expect(
            runAuthorizedTransaction(
                missingDualMeeting.db,
                {
                    actorUserId: ACTOR_ID,
                    permission: "checkpoint:manage",
                    academicTermId: TERM_ID,
                    eventId: EVENT_ID,
                    meetingId: MEETING_ID,
                },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    });

    it("revokes sessions strictly after ACCOUNT_HOLD transaction rollback and skips extra users query on MEMBER scan", async () => {
        const held = createMockDb({
            users: [makeUser({ id: ACTOR_ID, accountStatus: "DISABLED" })],
        });
        await expect(
            runAuthorizedTransaction(
                held.db,
                { actorUserId: ACTOR_ID, permission: "event:public:view" },
                async () => "ok",
            ),
        ).rejects.toMatchObject({ status: 403, code: "ACCOUNT_HOLD" });

        expect(held.eventsLog).toEqual(["tx.start", "tx.rollback", "db.update.afterTxClose"]);

        const scan = createMockDb({
            terms: [{ id: TERM_ID, status: "ACTIVE" }],
            events: [{ id: EVENT_ID, academicTermId: TERM_ID, status: "PUBLISHED" }],
            users: [
                makeUser({ id: ACTOR_ID, systemRole: "OFFICER" }),
                makeUser({ id: TARGET_ID, systemRole: "MEMBER" }),
            ],
            appointments: [],
        });
        await runAuthorizedTransaction(
            scan.db,
            {
                actorUserId: ACTOR_ID,
                permission: "attendance:scan",
                academicTermId: TERM_ID,
                eventId: EVENT_ID,
                targetUserId: TARGET_ID,
            },
            async (_tx, ctx) => {
                expect(ctx.targetUser?.id).toBe(TARGET_ID);
            },
        );
        // Only the single batched lock query hits `users`, followed by `officerAppointments` only.
        expect(scan.queriedTables).toEqual([academicTerms, events, users, officerAppointments]);
    });
});
