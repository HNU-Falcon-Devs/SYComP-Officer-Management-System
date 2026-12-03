import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbConnection, type DbTransaction } from "./index";
import {
    academicTerms,
    attendanceCheckpoints,
    attendanceRecords,
    auditLogs,
    eventCommittees,
    events,
    meetings,
    officerAppointments,
    tasks,
    users,
    verificationTokens,
} from "./schema";
import { consumeVerificationOtp, issueVerificationOtp } from "@/lib/auth/otp";
import { hashPassword } from "@/lib/auth/password";
import { createSession, getSessionFromToken, revokeAllUserSessions } from "@/lib/auth/session";
import { consumeRateLimit } from "@/lib/security/rate-limit";

const ALL_21_TABLES = [
    "academic_terms",
    "announcements",
    "attendance_checkpoints",
    "attendance_records",
    "audit_logs",
    "document_types",
    "documents",
    "drive_folder_cache",
    "event_committee_members",
    "event_committees",
    "event_proposal_reviews",
    "events",
    "masterlist_imports",
    "meetings",
    "officer_appointments",
    "rate_limit_buckets",
    "task_assignees",
    "tasks",
    "user_sessions",
    "users",
    "verification_tokens",
];

const directUrl = process.env.DIRECT_DATABASE_URL;

describe.skipIf(!directUrl)("M1 real-PostgreSQL schema, RLS, triggers, and security integration", () => {
    let conn: DbConnection;

    beforeAll(() => {
        conn = createDb(directUrl!, { max: 2 });
    });

    afterAll(async () => {
        await conn.client.end({ timeout: 5 });
    });

    it("enables RLS with zero anon/authenticated policies on all 21 tables", async () => {
        const tables = await conn.client<{ tablename: string; rowsecurity: boolean }[]>`
            SELECT tablename, rowsecurity
            FROM pg_tables
            WHERE schemaname = 'public'
            ORDER BY tablename
        `;

        const tableMap = new Map(tables.map((t) => [t.tablename, t.rowsecurity]));
        for (const name of ALL_21_TABLES) {
            expect(tableMap.get(name), `Missing or RLS-disabled table: ${name}`).toBe(true);
        }

        const policies = await conn.client<{ tablename: string; policyname: string }[]>`
            SELECT tablename, policyname
            FROM pg_policies
            WHERE schemaname = 'public'
        `;
        expect(policies).toHaveLength(0);
    });

    it("denies PostgREST anon and authenticated roles from reading/writing tables", async () => {
        for (const role of ["anon", "authenticated"] as const) {
            await conn.db
                .transaction(async (tx) => {
                    const [fixture] = await tx.insert(users).values({
                        studentIdNumber: `RLS-${randomUUID().slice(0, 8)}`,
                        firstName: "RLS",
                        lastName: "Fixture",
                        fullName: "RLS Fixture",
                        passwordHash: await hashPassword("TestPass1234!"),
                    }).returning({ id: users.id });
                    const readFixture = () => tx.select({ id: users.id }).from(users)
                        .where(eq(users.id, fixture.id));
                    const assertIsolated = async () => expect(await readFixture()).toHaveLength(0);

                    // The same assertion must detect the visible row in a privileged control.
                    expect(await readFixture()).toEqual([{ id: fixture.id }]);
                    await expect(assertIsolated()).rejects.toThrow();

                    await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
                    const [context] = await tx.execute<{
                        active_role: string;
                        can_read: boolean;
                        can_write: boolean;
                        bypass: boolean;
                    }>(sql`
                        SELECT current_user::text AS active_role,
                            has_table_privilege(current_user, 'public.users', 'SELECT') AS can_read,
                            has_table_privilege(current_user, 'public.audit_logs', 'INSERT') AS can_write,
                            (rolsuper OR rolbypassrls) AS bypass
                        FROM pg_roles WHERE rolname = current_user
                    `);
                    expect(context).toEqual({
                        active_role: role, can_read: true, can_write: true, bypass: false,
                    });
                    await assertIsolated();

                    await tx.execute(sql`SAVEPOINT sp_rls`);
                    await expect(
                        tx.insert(auditLogs).values({
                            action: "BYPASS_TEST",
                            entityType: "user",
                            entityId: randomUUID(),
                        }),
                    ).rejects.toThrow();
                    await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_rls`);
                    await tx.execute(sql`RESET ROLE`);
                    expect(await readFixture()).toEqual([{ id: fixture.id }]);

                    tx.rollback();
                })
                .catch((err) => {
                    if (!(err instanceof Error && err.message === "Rollback")) {
                        throw err;
                    }
                });
        }
    });

    it("enforces audit_logs immutability and historical zero-hard-delete triggers", async () => {
        await conn.db
            .transaction(async (tx) => {
                const pwHash = await hashPassword("TestPass1234!");
                const [u] = await tx
                    .insert(users)
                    .values({
                        studentIdNumber: `TEST-${randomUUID().slice(0, 8)}`,
                        firstName: "Hist",
                        lastName: "Guard",
                        fullName: "Hist Guard",
                        passwordHash: pwHash,
                    })
                    .returning();

                const [term] = await tx
                    .insert(academicTerms)
                    .values({
                        code: `T-${randomUUID().slice(0, 8)}`,
                        name: `Term ${randomUUID().slice(0, 8)}`,
                        startDate: "2027-01-01",
                        endDate: "2027-05-01",
                        status: "DRAFT",
                        createdBy: u.id,
                    })
                    .returning();

                const [appt] = await tx
                    .insert(officerAppointments)
                    .values({
                        userId: u.id,
                        academicTermId: term.id,
                        positionTitle: "Secretary",
                        grantedSystemRole: "OFFICER",
                        appointedBy: u.id,
                    })
                    .returning();

                const [ev] = await tx
                    .insert(events)
                    .values({
                        academicTermId: term.id,
                        title: "Sample Event",
                        slug: `ev-${randomUUID().slice(0, 8)}`,
                        descriptionHtml: "<p>Hello</p>",
                        startAt: new Date("2027-02-01T08:00:00Z"),
                        endAt: new Date("2027-02-01T12:00:00Z"),
                        createdBy: u.id,
                    })
                    .returning();

                const [mtg] = await tx
                    .insert(meetings)
                    .values({
                        academicTermId: term.id,
                        title: "Sample Meeting",
                        scheduledStartAt: new Date("2027-02-02T08:00:00Z"),
                        createdBy: u.id,
                    })
                    .returning();

                const [cp] = await tx
                    .insert(attendanceCheckpoints)
                    .values({
                        eventId: ev.id,
                        label: "Check-In",
                        createdBy: u.id,
                    })
                    .returning();

                const [att] = await tx
                    .insert(attendanceRecords)
                    .values({
                        checkpointId: cp.id,
                        userId: u.id,
                        recordedBy: u.id,
                    })
                    .returning();

                const [log] = await tx
                    .insert(auditLogs)
                    .values({
                        actorId: u.id,
                        action: "TEST_LOG",
                        entityType: "user",
                        entityId: u.id,
                    })
                    .returning();

                // Verify savepoints around each prohibited operation inside the rolled-back tx
                for (const stmt of [
                    sql`UPDATE audit_logs SET reason = 'tampered' WHERE id = ${log.id}`,
                    sql`DELETE FROM audit_logs WHERE id = ${log.id}`,
                    sql`DELETE FROM attendance_records WHERE id = ${att.id}`,
                    sql`DELETE FROM meetings WHERE id = ${mtg.id}`,
                    sql`DELETE FROM events WHERE id = ${ev.id}`,
                    sql`DELETE FROM officer_appointments WHERE id = ${appt.id}`,
                    sql`DELETE FROM academic_terms WHERE id = ${term.id}`,
                    sql`DELETE FROM users WHERE id = ${u.id}`,
                ]) {
                    await tx.execute(sql`SAVEPOINT sp_guard`);
                    await expect(tx.execute(stmt)).rejects.toThrow();
                    await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_guard`);
                }

                tx.rollback();
            })
            .catch((err) => {
                if (!(err instanceof Error && err.message === "Rollback")) {
                    throw err;
                }
            });
    });

    it("enforces relational invariants, session revocation, OTP 5-attempt lockout, and rate limits", async () => {
        await conn.db
            .transaction(async (tx) => {
                const pwHash = await hashPassword("TestPass1234!");
                const [u] = await tx
                    .insert(users)
                    .values({
                        studentIdNumber: `SEC-${randomUUID().slice(0, 8)}`,
                        firstName: "Sec",
                        lastName: "Tester",
                        fullName: "Sec Tester",
                        passwordHash: pwHash,
                        systemRole: "EXECUTIVE",
                    })
                    .returning();

                // 1. Session create -> lookup -> revokeAllUserSessions
                const sess = await createSession(tx, {
                    userId: u.id,
                    roleTierSnapshot: u.systemRole,
                });
                const active = await getSessionFromToken(tx, sess.token);
                expect(active?.user.id).toBe(u.id);

                await revokeAllUserSessions(tx, u.id);
                const revoked = await getSessionFromToken(tx, sess.token);
                expect(revoked).toBeNull();

                // 2. OTP 5-attempt lockout & replay guard
                const secret = "test-otp-hmac-secret-at-least-32-characters";
                const otp1 = await issueVerificationOtp(tx, {
                    userId: u.id,
                    purpose: "EMAIL_VERIFICATION",
                    targetEmail: "sec.tester@hnu.edu.ph",
                    universityDomain: "hnu.edu.ph",
                    hmacSecret: secret,
                });

                for (let i = 0; i < 4; i++) {
                    const bad = await consumeVerificationOtp(tx, {
                        userId: u.id,
                        purpose: "EMAIL_VERIFICATION",
                        targetEmail: "sec.tester@hnu.edu.ph",
                        code: otp1.code === "999999" ? "888888" : "999999",
                        universityDomain: "hnu.edu.ph",
                        hmacSecret: secret,
                    });
                    expect(bad).toEqual({ ok: false, reason: "INVALID_CODE" });
                }

                const fifth = await consumeVerificationOtp(tx, {
                    userId: u.id,
                    purpose: "EMAIL_VERIFICATION",
                    targetEmail: "sec.tester@hnu.edu.ph",
                    code: otp1.code === "999999" ? "888888" : "999999",
                    universityDomain: "hnu.edu.ph",
                    hmacSecret: secret,
                });
                expect(fifth).toEqual({ ok: false, reason: "MAX_ATTEMPTS" });

                const otp2 = await issueVerificationOtp(tx, {
                    userId: u.id,
                    purpose: "EMAIL_VERIFICATION",
                    targetEmail: "sec.tester@hnu.edu.ph",
                    universityDomain: "hnu.edu.ph",
                    hmacSecret: secret,
                });
                const ok = await consumeVerificationOtp(tx, {
                    userId: u.id,
                    purpose: "EMAIL_VERIFICATION",
                    targetEmail: "sec.tester@hnu.edu.ph",
                    code: otp2.code,
                    universityDomain: "hnu.edu.ph",
                    hmacSecret: secret,
                });
                expect(ok.ok).toBe(true);

                const replay = await consumeVerificationOtp(tx, {
                    userId: u.id,
                    purpose: "EMAIL_VERIFICATION",
                    targetEmail: "sec.tester@hnu.edu.ph",
                    code: otp2.code,
                    universityDomain: "hnu.edu.ph",
                    hmacSecret: secret,
                });
                expect(replay).toEqual({ ok: false, reason: "INVALID_OR_EXPIRED" });

                // 3. Composite FK on tasks (committee_id, event_id)
                const [term] = await tx
                    .insert(academicTerms)
                    .values({
                        code: `T2-${randomUUID().slice(0, 8)}`,
                        name: `Term2 ${randomUUID().slice(0, 8)}`,
                        startDate: "2027-06-01",
                        endDate: "2027-10-01",
                        status: "DRAFT",
                        createdBy: u.id,
                    })
                    .returning();

                const [evA] = await tx
                    .insert(events)
                    .values({
                        academicTermId: term.id,
                        title: "Event A",
                        slug: `a-${randomUUID().slice(0, 8)}`,
                        descriptionHtml: "<p>A</p>",
                        startAt: new Date("2027-07-01T08:00:00Z"),
                        endAt: new Date("2027-07-01T10:00:00Z"),
                        createdBy: u.id,
                    })
                    .returning();

                const [evB] = await tx
                    .insert(events)
                    .values({
                        academicTermId: term.id,
                        title: "Event B",
                        slug: `b-${randomUUID().slice(0, 8)}`,
                        descriptionHtml: "<p>B</p>",
                        startAt: new Date("2027-07-02T08:00:00Z"),
                        endAt: new Date("2027-07-02T10:00:00Z"),
                        createdBy: u.id,
                    })
                    .returning();

                const [commA] = await tx
                    .insert(eventCommittees)
                    .values({
                        eventId: evA.id,
                        name: "Logistics",
                        headUserId: u.id,
                        createdBy: u.id,
                    })
                    .returning();

                await tx.execute(sql`SAVEPOINT sp_fk`);
                await expect(
                    tx.insert(tasks).values({
                        academicTermId: term.id,
                        eventId: evB.id,
                        committeeId: commA.id,
                        title: "Cross-event mismatch",
                        createdBy: u.id,
                    }),
                ).rejects.toThrow();
                await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_fk`);

                // 4. Rate limit bucket atomic cap
                const rlKey = `test:login:${randomUUID()}`;
                const r1 = await consumeRateLimit(tx, { key: rlKey, limit: 2, windowMs: 60_000 });
                const r2 = await consumeRateLimit(tx, { key: rlKey, limit: 2, windowMs: 60_000 });
                const r3 = await consumeRateLimit(tx, { key: rlKey, limit: 2, windowMs: 60_000 });
                expect(r1.allowed).toBe(true);
                expect(r2.allowed).toBe(true);
                expect(r3.allowed).toBe(false);
                expect(r3.remaining).toBe(0);

                // Avoid unused import warning for eq
                expect(eq).toBeDefined();

                tx.rollback();
            })
            .catch((err) => {
                if (!(err instanceof Error && err.message === "Rollback")) {
                    throw err;
                }
            });
    });

    it("serializes verification-token transactions across independent connections", async () => {
        // Committed synthetic fixtures must never be written to the configured database.
        const databaseName = `sycomp_otp_${randomUUID().replaceAll("-", "")}`;
        const url = new URL(directUrl!);
        url.pathname = `/${databaseName}`;
        let created = false;
        const connections: DbConnection[] = [];
        const errors: unknown[] = [];

        try {
            await conn.client.unsafe(`CREATE DATABASE "${databaseName}"`);
            created = true;
            const a = createDb(url.toString(), { max: 1 });
            connections.push(a);
            const b = createDb(url.toString(), { max: 1 });
            connections.push(b);
            await migrate(a.db, { migrationsFolder: "./drizzle" });

            const [{ pid: aPid }] = await a.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            const [{ pid: bPid }] = await b.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            expect(aPid).not.toBe(bPid);

            // Observe PostgreSQL's blocking relationship, rather than scheduling by sleeps.
            async function ordered<T, U>(
                first: (tx: DbTransaction) => Promise<T>,
                second: (tx: DbTransaction) => Promise<U>,
            ): Promise<[T, U]> {
                let pending: Promise<PromiseSettledResult<U>> | undefined;
                let settled = false;
                try {
                    const firstResult = await a.db.transaction(async (tx) => {
                        await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
                        const result = await first(tx);
                        pending = b.db.transaction(async (other) => {
                            await other.execute(sql`SET LOCAL statement_timeout = '10s'`);
                            return second(other);
                        }).then(
                            (value): PromiseSettledResult<U> => {
                                settled = true;
                                return { status: "fulfilled", value };
                            },
                            (reason): PromiseSettledResult<U> => {
                                settled = true;
                                return { status: "rejected", reason };
                            },
                        );
                        const deadline = Date.now() + 5_000;
                        while (Date.now() < deadline && !settled) {
                            const [row] = await conn.client<{ blocked: boolean }[]>`
                                SELECT ${aPid}::int = ANY(pg_blocking_pids(${bPid}::int)) AS blocked
                            `;
                            if (row.blocked) {
                                return result;
                            }
                        }
                        throw new Error("Expected database transaction serialization was not observed.");
                    });
                    const secondResult = await pending!;
                    if (secondResult.status === "rejected") {
                        throw secondResult.reason;
                    }
                    return [firstResult, secondResult.value];
                } finally {
                    // The first transaction has released its locks even when the assertion fails.
                    await pending;
                }
            }

            const passwordHash = await hashPassword("TestPass1234!");
            const [user, otherUser] = await a.db.insert(users).values([
                { studentIdNumber: "OTP-01", firstName: "Otp", lastName: "One", fullName: "Otp One", passwordHash },
                { studentIdNumber: "OTP-02", firstName: "Otp", lastName: "Two", fullName: "Otp Two", passwordHash },
            ]).returning({ id: users.id });
            const input = {
                userId: user.id,
                purpose: "EMAIL_VERIFICATION",
                targetEmail: "first@hnu.edu.ph",
                universityDomain: "hnu.edu.ph",
                hmacSecret: "synthetic-test-otp-secret-at-least-32-characters",
            } as const;
            const replacement = { ...input, targetEmail: "second@hnu.edu.ph" };
            const activeTokens = (userId = user.id) => a.db.select({
                id: verificationTokens.id,
                purpose: verificationTokens.purpose,
            }).from(verificationTokens).where(and(
                eq(verificationTokens.userId, userId),
                isNull(verificationTokens.consumedAt),
            ));

            // First issuance has no pre-existing token; both calls use separate transactions.
            const [old, latest] = await ordered(
                (tx) => issueVerificationOtp(tx, input),
                (tx) => issueVerificationOtp(tx, replacement),
            );
            expect(await activeTokens()).toEqual([{ id: latest.tokenId, purpose: input.purpose }]);
            await expect(consumeVerificationOtp(a.db, { ...input, code: old.code }))
                .resolves.toEqual({ ok: false, reason: "INVALID_OR_EXPIRED" });

            // Same-email replacement preserves the same singleton invariant.
            const [, sameEmail] = await ordered(
                (tx) => issueVerificationOtp(tx, replacement),
                (tx) => issueVerificationOtp(tx, replacement),
            );
            expect(await activeTokens()).toEqual([{ id: sameEmail.tokenId, purpose: input.purpose }]);

            // A failed insert must roll back the invalidation, even on a root executor.
            await expect(issueVerificationOtp(a.db, {
                ...input,
                targetEmail: `${"x".repeat(256)}@hnu.edu.ph`,
            })).rejects.toThrow();
            expect(await activeTokens()).toEqual([{ id: sameEmail.tokenId, purpose: input.purpose }]);

            // Older transaction snapshots cannot establish the replacement invariant.
            await expect(a.db.transaction((tx) => issueVerificationOtp(tx, input), {
                isolationLevel: "repeatable read",
            })).rejects.toThrow(/READ COMMITTED/);
            expect(await activeTokens()).toEqual([{ id: sameEmail.tokenId, purpose: input.purpose }]);

            const reset = await issueVerificationOtp(a.db, { ...input, purpose: "PASSWORD_RESET" });
            const independent = await issueVerificationOtp(b.db, { ...input, userId: otherUser.id });
            expect(await activeTokens()).toEqual(expect.arrayContaining([
                { id: sameEmail.tokenId, purpose: input.purpose },
                { id: reset.tokenId, purpose: "PASSWORD_RESET" },
            ]));
            expect(await activeTokens()).toHaveLength(2);
            expect(await activeTokens(otherUser.id)).toEqual([{ id: independent.tokenId, purpose: input.purpose }]);

            const [newest, stale] = await ordered(
                (tx) => issueVerificationOtp(tx, input),
                (tx) => consumeVerificationOtp(tx, { ...replacement, code: sameEmail.code }),
            );
            expect(stale).toEqual({ ok: false, reason: "INVALID_OR_EXPIRED" });
            const [consumed, next] = await ordered(
                (tx) => consumeVerificationOtp(tx, { ...input, code: newest.code }),
                (tx) => issueVerificationOtp(tx, replacement),
            );
            expect(consumed).toMatchObject({ ok: true, tokenId: newest.tokenId });
            expect(await activeTokens()).toEqual(expect.arrayContaining([
                { id: next.tokenId, purpose: input.purpose },
                { id: reset.tokenId, purpose: "PASSWORD_RESET" },
            ]));
            expect(await activeTokens()).toHaveLength(2);

            await expect(consumeVerificationOtp(b.db, { ...replacement, code: next.code }))
                .resolves.toMatchObject({ ok: true, tokenId: next.tokenId });
            await expect(consumeVerificationOtp(a.db, { ...replacement, code: next.code }))
                .resolves.toEqual({ ok: false, reason: "INVALID_OR_EXPIRED" });
            expect(await activeTokens()).toEqual([{ id: reset.tokenId, purpose: "PASSWORD_RESET" }]);
            expect(await activeTokens(otherUser.id)).toEqual([{ id: independent.tokenId, purpose: input.purpose }]);
        } catch (error) {
            errors.push(error);
        } finally {
            const closed = await Promise.allSettled(connections.map(({ client }) => client.end({ timeout: 5 })));
            for (const result of closed) {
                if (result.status === "rejected") {
                    errors.push(result.reason);
                }
            }
            if (created) {
                try {
                    await conn.client.unsafe(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
                } catch (error) {
                    errors.push(error);
                }
            }
        }
        if (errors.length === 1) {
            throw errors[0];
        }
        if (errors.length > 1) {
            throw new AggregateError(errors, "Verification-token integration or cleanup failed.");
        }
    }, 60_000);
});
