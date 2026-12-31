import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbConnection, type DbTransaction } from "./index";
import {
    academicTerms,
    attendanceCheckpoints,
    attendanceRecords,
    auditLogs,
    documentTypes,
    eventCommittees,
    events,
    meetings,
    notifications,
    officerAppointments,
    pushSubscriptions,
    taskAssignees,
    tasks,
    userSessions,
    users,
    verificationTokens,
} from "./schema";
import { seedDatabase } from "./seed";
import { writeAuditLog } from "@/lib/audit";
import { authorize, createDrizzleAuthorizeDeps } from "@/lib/auth/authorize";
import { lockGovernanceScope, runAuthorizedTransaction } from "@/lib/auth/tx-guards";
import { consumeVerificationOtp, issueVerificationOtp } from "@/lib/auth/otp";
import { hashPassword, normalizeDefaultPassword, verifyPassword } from "@/lib/auth/password";
import {
    createSession,
    getSessionFromToken,
    revokeAllUserSessions,
    revokeSessionByToken,
    SESSION_IDLE_TIMEOUT_PRIVILEGED_MS,
    SESSION_IDLE_TIMEOUT_STANDARD_MS,
} from "@/lib/auth/session";
import { consumeRateLimit } from "@/lib/security/rate-limit";

const ALL_23_TABLES = [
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
    "notifications",
    "officer_appointments",
    "push_subscriptions",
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

    async function withDisposableDb(
        prefix: string,
        run: (dbUrl: string) => Promise<void>,
    ): Promise<void> {
        const databaseName = `${prefix}_${randomUUID().replaceAll("-", "")}`;
        const url = new URL(directUrl!);
        url.pathname = `/${databaseName}`;
        let created = false;
        const errors: unknown[] = [];
        try {
            await conn.client.unsafe(`CREATE DATABASE "${databaseName}"`);
            created = true;
            await run(url.toString());
        } catch (error) {
            errors.push(error);
        } finally {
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
            throw new AggregateError(errors, `Disposable DB test (${prefix}) or cleanup failed.`);
        }
    }

    function createOrderedRunner(a: DbConnection, b: DbConnection, aPid: number, bPid: number) {
        async function raw<T, U>(
            first: (tx: DbTransaction) => Promise<T>,
            second: () => Promise<U>,
        ): Promise<[T, U]> {
            let pending: Promise<PromiseSettledResult<U>> | undefined;
            let settled = false;
            try {
                const firstResult = await a.db.transaction(async (tx) => {
                    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
                    const result = await first(tx);
                    pending = second().then(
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
                        await new Promise((resolve) => setTimeout(resolve, 10));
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

        const ordered = <T, U>(
            first: (tx: DbTransaction) => Promise<T>,
            second: (tx: DbTransaction) => Promise<U>,
        ) =>
            raw(first, () =>
                b.db.transaction(async (other) => {
                    await other.execute(sql`SET LOCAL statement_timeout = '10s'`);
                    return second(other);
                }),
            );

        return Object.assign(ordered, { raw });
    }

    it("enables RLS with zero anon/authenticated policies on all 23 tables", async () => {
        const tables = await conn.client<{ tablename: string; rowsecurity: boolean }[]>`
            SELECT tablename, rowsecurity
            FROM pg_tables
            WHERE schemaname = 'public'
            ORDER BY tablename
        `;

        const tableMap = new Map(tables.map((t) => [t.tablename, t.rowsecurity]));
        for (const name of ALL_23_TABLES) {
            expect(tableMap.get(name), `Missing or RLS-disabled table: ${name}`).toBe(true);
        }

        const policies = await conn.client<{ tablename: string; policyname: string }[]>`
            SELECT tablename, policyname
            FROM pg_policies
            WHERE schemaname = 'public'
        `;
        expect(policies).toHaveLength(0);
    });

    it("enforces notifications action_url CHECK, partial dedupe_key uniqueness, push endpoint uniqueness, and PostgREST RLS isolation", async () => {
        await conn.db
            .transaction(async (tx) => {
                const pwHash = await hashPassword("TestPass1234!");
                const [u1, u2] = await tx
                    .insert(users)
                    .values([
                        {
                            studentIdNumber: `NTF-1-${randomUUID().slice(0, 6)}`,
                            firstName: "Notif",
                            lastName: "One",
                            fullName: "Notif One",
                            passwordHash: pwHash,
                        },
                        {
                            studentIdNumber: `NTF-2-${randomUUID().slice(0, 6)}`,
                            firstName: "Notif",
                            lastName: "Two",
                            fullName: "Notif Two",
                            passwordHash: pwHash,
                        },
                    ])
                    .returning();

                const entityId = randomUUID();
                for (const validUrl of ["/", "/portal/announcements", "/events/demo?tab=overview"]) {
                    await tx.insert(notifications).values({
                        userId: u1.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Valid",
                        body: "Valid relative URL",
                        actionUrl: validUrl,
                        entityType: "event",
                        entityId,
                        dedupeKey: null,
                    });
                }

                // Multiple NULL dedupe_key rows allowed; invalid action_url rejected
                for (const invalidUrl of ["//evil.com", "/\\evil.com", "https://evil.com", ""]) {
                    await tx.execute(sql`SAVEPOINT sp_action_url`);
                    await expect(
                        tx.insert(notifications).values({
                            userId: u1.id,
                            category: "EVENT_PUBLISHED",
                            visibility: "ALL_MEMBERS",
                            title: "Bad",
                            body: "Invalid URL",
                            actionUrl: invalidUrl,
                            entityType: "event",
                            entityId,
                        }),
                    ).rejects.toThrow();
                    await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_action_url`);
                }

                // Non-null dedupe_key unique per user, allowed across users
                const sharedKey = `event:${entityId}:published`;
                await tx.insert(notifications).values([
                    {
                        userId: u1.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Event",
                        body: "Published",
                        actionUrl: "/portal/calendar",
                        entityType: "event",
                        entityId,
                        dedupeKey: sharedKey,
                    },
                    {
                        userId: u2.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Event",
                        body: "Published",
                        actionUrl: "/portal/calendar",
                        entityType: "event",
                        entityId,
                        dedupeKey: sharedKey,
                    },
                ]);

                await tx.execute(sql`SAVEPOINT sp_dedupe`);
                await expect(
                    tx.insert(notifications).values({
                        userId: u1.id,
                        category: "EVENT_PUBLISHED",
                        visibility: "ALL_MEMBERS",
                        title: "Dup",
                        body: "Duplicate dedupe key",
                        actionUrl: "/portal/calendar",
                        entityType: "event",
                        entityId,
                        dedupeKey: sharedKey,
                    }),
                ).rejects.toThrow();
                await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_dedupe`);

                // push_subscriptions endpoint UNIQUE and hard-delete allowed
                const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
                const [sub] = await tx
                    .insert(pushSubscriptions)
                    .values({
                        userId: u1.id,
                        endpoint,
                        p256dhKey: Buffer.alloc(65, 2).toString("base64url"),
                        authSecret: Buffer.alloc(16, 3).toString("base64url"),
                    })
                    .returning();

                await tx.execute(sql`SAVEPOINT sp_endpoint`);
                await expect(
                    tx.insert(pushSubscriptions).values({
                        userId: u2.id,
                        endpoint,
                        p256dhKey: Buffer.alloc(65, 4).toString("base64url"),
                        authSecret: Buffer.alloc(16, 5).toString("base64url"),
                    }),
                ).rejects.toThrow();
                await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_endpoint`);

                // PostgREST anon/authenticated roles see 0 rows and cannot insert
                for (const role of ["anon", "authenticated"] as const) {
                    await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
                    expect(await tx.select().from(notifications).where(eq(notifications.userId, u1.id))).toHaveLength(0);
                    expect(await tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id))).toHaveLength(0);
                    await tx.execute(sql`SAVEPOINT sp_ntf_rls`);
                    await expect(
                        tx.insert(notifications).values({
                            userId: u1.id,
                            category: "EVENT_PUBLISHED",
                            visibility: "ALL_MEMBERS",
                            title: "Blocked",
                            body: "Blocked",
                            actionUrl: "/",
                            entityType: "event",
                            entityId,
                        }),
                    ).rejects.toThrow();
                    await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_ntf_rls`);
                    await tx.execute(sql`SAVEPOINT sp_push_rls`);
                    await expect(
                        tx.insert(pushSubscriptions).values({
                            userId: u1.id,
                            endpoint: `https://fcm.googleapis.com/fcm/send/blocked-${role}`,
                            p256dhKey: Buffer.alloc(65, 2).toString("base64url"),
                            authSecret: Buffer.alloc(16, 3).toString("base64url"),
                        }),
                    ).rejects.toThrow();
                    await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_push_rls`);
                    await tx.execute(sql`RESET ROLE`);
                }

                const deletedSubs = await tx
                    .delete(pushSubscriptions)
                    .where(eq(pushSubscriptions.id, sub.id))
                    .returning({ id: pushSubscriptions.id });
                expect(deletedSubs).toHaveLength(1);

                tx.rollback();
            })
            .catch((err) => {
                if (!(err instanceof Error && err.message === "Rollback")) {
                    throw err;
                }
            });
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
        await withDisposableDb("sycomp_otp", async (dbUrl) => {
            const a = createDb(dbUrl, { max: 1 });
            const b = createDb(dbUrl, { max: 1 });
            const errors: unknown[] = [];
            try {
                await migrate(a.db, { migrationsFolder: "./drizzle" });

                const [{ pid: aPid }] = await a.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                const [{ pid: bPid }] = await b.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                expect(aPid).not.toBe(bPid);

                // Observe PostgreSQL's blocking relationship, rather than scheduling by sleeps.
                const ordered = createOrderedRunner(a, b, aPid, bPid);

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
            await a.db.execute(
                sql.raw(
                    "ALTER TABLE verification_tokens ADD CONSTRAINT test_fail_insert_chk CHECK (target_email <> 'rollback-trigger@hnu.edu.ph')",
                ),
            );
            try {
                let caught: unknown;
                try {
                    await issueVerificationOtp(a.db, {
                        ...input,
                        targetEmail: "rollback-trigger@hnu.edu.ph",
                    });
                } catch (err) {
                    caught = err;
                }
                expect(caught).toBeInstanceOf(Error);
                const errText = `${caught instanceof Error ? caught.message : String(caught)} ${
                    caught instanceof Error && caught.cause instanceof Error ? caught.cause.message : ""
                }`;
                expect(errText).toContain("test_fail_insert_chk");
            } finally {
                await a.db.execute(
                    sql.raw("ALTER TABLE verification_tokens DROP CONSTRAINT IF EXISTS test_fail_insert_chk"),
                );
            }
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
                const closed = await Promise.allSettled([a, b].map(({ client }) => client.end({ timeout: 5 })));
                for (const result of closed) {
                    if (result.status === "rejected") {
                        errors.push(result.reason);
                    }
                }
            }
            if (errors.length === 1) {
                throw errors[0];
            }
            if (errors.length > 1) {
                throw new AggregateError(errors, "Verification-token integration or connection close failed.");
            }
        });
    }, 60_000);

    it("enforces createDrizzleAuthorizeDeps queries including cross-event and cross-term isCommitteeHead isolation", async () => {
        await conn.db
            .transaction(async (tx) => {
                const pwHash = await hashPassword("TestPass1234!");
                const [exec, headOfficer, plainMember, termMember] = await tx
                    .insert(users)
                    .values([
                        {
                            studentIdNumber: `DEP-E-${randomUUID().slice(0, 6)}`,
                            firstName: "Exec",
                            lastName: "One",
                            fullName: "Exec One",
                            passwordHash: pwHash,
                            systemRole: "EXECUTIVE",
                        },
                        {
                            studentIdNumber: `DEP-O-${randomUUID().slice(0, 6)}`,
                            firstName: "Head",
                            lastName: "Officer",
                            fullName: "Head Officer",
                            passwordHash: pwHash,
                            systemRole: "OFFICER",
                        },
                        {
                            studentIdNumber: `DEP-M-${randomUUID().slice(0, 6)}`,
                            firstName: "Plain",
                            lastName: "Member",
                            fullName: "Plain Member",
                            passwordHash: pwHash,
                            systemRole: "MEMBER",
                        },
                        {
                            studentIdNumber: `DEP-T-${randomUUID().slice(0, 6)}`,
                            firstName: "Term",
                            lastName: "Officer",
                            fullName: "Term Officer",
                            passwordHash: pwHash,
                            systemRole: "MEMBER",
                        },
                    ])
                    .returning();

                const [term1, term2] = await tx
                    .insert(academicTerms)
                    .values([
                        {
                            code: `D1-${randomUUID().slice(0, 8)}`,
                            name: `Deps Term 1 ${randomUUID().slice(0, 6)}`,
                            startDate: "2027-01-01",
                            endDate: "2027-05-01",
                            status: "DRAFT",
                            createdBy: exec.id,
                        },
                        {
                            code: `D2-${randomUUID().slice(0, 8)}`,
                            name: `Deps Term 2 ${randomUUID().slice(0, 6)}`,
                            startDate: "2027-06-01",
                            endDate: "2027-10-01",
                            status: "DRAFT",
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                await tx.insert(officerAppointments).values([
                    {
                        userId: headOfficer.id,
                        academicTermId: term1.id,
                        positionTitle: "Committee Lead",
                        grantedSystemRole: "OFFICER",
                        isCurrent: true,
                        appointedBy: exec.id,
                    },
                    {
                        userId: headOfficer.id,
                        academicTermId: term2.id,
                        positionTitle: "Former Lead",
                        grantedSystemRole: "OFFICER",
                        isCurrent: false,
                        endedAt: new Date("2027-05-02T00:00:00Z"),
                        appointedBy: exec.id,
                    },
                    {
                        userId: termMember.id,
                        academicTermId: term1.id,
                        positionTitle: "Assistant",
                        grantedSystemRole: "OFFICER",
                        isCurrent: true,
                        appointedBy: exec.id,
                    },
                ]);

                const [ev1, ev2, evTerm2] = await tx
                    .insert(events)
                    .values([
                        {
                            academicTermId: term1.id,
                            title: "Term 1 Event 1",
                            slug: `t1e1-${randomUUID().slice(0, 6)}`,
                            descriptionHtml: "<p>1</p>",
                            venue: "HNU Main Auditorium",
                            publicSummary: "Term 1 opening assembly.",
                            startAt: new Date("2027-02-01T08:00:00Z"),
                            endAt: new Date("2027-02-01T12:00:00Z"),
                            status: "PUBLISHED",
                            publishedBy: exec.id,
                            publishedAt: new Date("2027-01-20T08:00:00Z"),
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: term1.id,
                            title: "Term 1 Event 2",
                            slug: `t1e2-${randomUUID().slice(0, 6)}`,
                            descriptionHtml: "<p>2</p>",
                            venue: "CCS AVR",
                            publicSummary: "Term 1 technical workshop.",
                            startAt: new Date("2027-02-02T08:00:00Z"),
                            endAt: new Date("2027-02-02T12:00:00Z"),
                            status: "PUBLISHED",
                            publishedBy: exec.id,
                            publishedAt: new Date("2027-01-20T08:00:00Z"),
                            createdBy: exec.id,
                        },
                        {
                            academicTermId: term2.id,
                            title: "Term 2 Event",
                            slug: `t2e1-${randomUUID().slice(0, 6)}`,
                            descriptionHtml: "<p>3</p>",
                            venue: "Online (Zoom)",
                            publicSummary: "Term 2 general orientation.",
                            startAt: new Date("2027-07-01T08:00:00Z"),
                            endAt: new Date("2027-07-01T12:00:00Z"),
                            status: "PUBLISHED",
                            publishedBy: exec.id,
                            publishedAt: new Date("2027-06-20T08:00:00Z"),
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                const [commEv1, commTerm2] = await tx
                    .insert(eventCommittees)
                    .values([
                        {
                            eventId: ev1.id,
                            name: "Program",
                            headUserId: headOfficer.id,
                            createdBy: exec.id,
                        },
                        {
                            eventId: evTerm2.id,
                            name: "Tech",
                            headUserId: headOfficer.id,
                            createdBy: exec.id,
                        },
                    ])
                    .returning();

                const [task] = await tx
                    .insert(tasks)
                    .values({
                        academicTermId: term1.id,
                        eventId: ev1.id,
                        committeeId: commEv1.id,
                        title: "Verify sound check",
                        createdBy: exec.id,
                    })
                    .returning();

                await tx.insert(taskAssignees).values({
                    taskId: task.id,
                    userId: headOfficer.id,
                    assignedBy: exec.id,
                });

                const deps = createDrizzleAuthorizeDeps(tx);

                expect(await deps.hasActiveAppointment!(headOfficer.id, term1.id)).toBe(true);
                expect(await deps.hasActiveAppointment!(headOfficer.id, term2.id)).toBe(false);
                expect(await deps.hasActiveAppointment!(plainMember.id, term1.id)).toBe(false);

                expect(await deps.isCommitteeHead!(headOfficer.id, commEv1.id, term1.id, ev1.id)).toBe(true);
                expect(await deps.isCommitteeHead!(headOfficer.id, commEv1.id, term1.id, ev2.id)).toBe(false);
                expect(await deps.isCommitteeHead!(headOfficer.id, commEv1.id, term2.id, ev1.id)).toBe(false);
                expect(await deps.isCommitteeHead!(headOfficer.id, commTerm2.id, term1.id, evTerm2.id)).toBe(false);
                expect(await deps.isCommitteeHead!(headOfficer.id, commTerm2.id, term2.id, evTerm2.id)).toBe(false);
                expect(await deps.isCommitteeHead!(plainMember.id, commEv1.id, term1.id, ev1.id)).toBe(false);

                await expect(
                    authorize(
                        { actor: headOfficer },
                        "task:committee:manage",
                        {
                            academicTermId: term1.id,
                            termStatus: "ACTIVE",
                            eventId: ev2.id,
                            eventStatus: "PUBLISHED",
                            committeeId: commEv1.id,
                        },
                        deps,
                    ),
                ).rejects.toMatchObject({ status: 403, code: "COMMITTEE_HEAD_REQUIRED" });

                expect(await deps.isTaskAssignee!(headOfficer.id, task.id, term1.id, ev1.id)).toBe(true);
                expect(await deps.isTaskAssignee!(headOfficer.id, task.id, term2.id, ev1.id)).toBe(false);
                expect(await deps.isTaskAssignee!(headOfficer.id, task.id, term1.id, ev2.id)).toBe(false);
                expect(await deps.isTaskAssignee!(headOfficer.id, task.id, term1.id, null)).toBe(false);
                expect(await deps.isTaskAssignee!(plainMember.id, task.id, term1.id, ev1.id)).toBe(false);

                expect(await deps.isTargetActiveOfficer!(exec.id, term1.id)).toBe(true);
                expect(await deps.isTargetActiveOfficer!(plainMember.id, term1.id)).toBe(false);
                expect(await deps.isTargetActiveOfficer!(termMember.id, term1.id)).toBe(true);
                expect(await deps.isTargetActiveOfficer!(termMember.id, term2.id)).toBe(false);

                const sess = await createSession(tx, {
                    userId: headOfficer.id,
                    roleTierSnapshot: headOfficer.systemRole,
                });
                expect(await getSessionFromToken(tx, sess.token)).not.toBeNull();
                await deps.revokeAllUserSessions!(headOfficer.id);
                expect(await getSessionFromToken(tx, sess.token)).toBeNull();

                tx.rollback();
            })
            .catch((err) => {
                if (!(err instanceof Error && err.message === "Rollback")) {
                    throw err;
                }
            });
    });

    it("enforces 8h/24h session idle timeouts and single-session revocation", async () => {
        await conn.db
            .transaction(async (tx) => {
                const pwHash = await hashPassword("TestPass1234!");
                const [exec, member] = await tx
                    .insert(users)
                    .values([
                        {
                            studentIdNumber: `IDL-E-${randomUUID().slice(0, 6)}`,
                            firstName: "Idle",
                            lastName: "Exec",
                            fullName: "Idle Exec",
                            passwordHash: pwHash,
                            systemRole: "EXECUTIVE",
                        },
                        {
                            studentIdNumber: `IDL-M-${randomUUID().slice(0, 6)}`,
                            firstName: "Idle",
                            lastName: "Member",
                            fullName: "Idle Member",
                            passwordHash: pwHash,
                            systemRole: "MEMBER",
                        },
                    ])
                    .returning();

                const baseTime = new Date("2027-01-01T00:00:00Z");

                const execSess = await createSession(tx, {
                    userId: exec.id,
                    roleTierSnapshot: exec.systemRole,
                    now: baseTime,
                });
                expect(
                    await getSessionFromToken(tx, execSess.token, {
                        now: new Date(baseTime.getTime() + SESSION_IDLE_TIMEOUT_PRIVILEGED_MS - 60_000),
                        touchActivity: false,
                    }),
                ).not.toBeNull();
                expect(
                    await getSessionFromToken(tx, execSess.token, {
                        now: new Date(baseTime.getTime() + SESSION_IDLE_TIMEOUT_PRIVILEGED_MS + 1),
                    }),
                ).toBeNull();
                const [execRow] = await tx
                    .select({ revokedAt: userSessions.revokedAt })
                    .from(userSessions)
                    .where(eq(userSessions.id, execSess.sessionId));
                expect(execRow.revokedAt).not.toBeNull();

                const memberSess1 = await createSession(tx, {
                    userId: member.id,
                    roleTierSnapshot: member.systemRole,
                    now: baseTime,
                });
                const memberSess2 = await createSession(tx, {
                    userId: member.id,
                    roleTierSnapshot: member.systemRole,
                    now: baseTime,
                });
                expect(
                    await getSessionFromToken(tx, memberSess1.token, {
                        now: new Date(baseTime.getTime() + SESSION_IDLE_TIMEOUT_STANDARD_MS - 60_000),
                        touchActivity: false,
                    }),
                ).not.toBeNull();
                expect(
                    await getSessionFromToken(tx, memberSess1.token, {
                        now: new Date(baseTime.getTime() + SESSION_IDLE_TIMEOUT_STANDARD_MS + 1),
                    }),
                ).toBeNull();

                // Revoking one token keeps the other session active
                await revokeSessionByToken(tx, memberSess1.token, baseTime);
                expect(
                    await getSessionFromToken(tx, memberSess2.token, {
                        now: new Date(baseTime.getTime() + 60_000),
                    }),
                ).not.toBeNull();
                await revokeSessionByToken(tx, memberSess2.token, baseTime);
                expect(
                    await getSessionFromToken(tx, memberSess2.token, {
                        now: new Date(baseTime.getTime() + 60_000),
                    }),
                ).toBeNull();

                tx.rollback();
            })
            .catch((err) => {
                if (!(err instanceof Error && err.message === "Rollback")) {
                    throw err;
                }
            });
    });

    it("seeds database idempotently across repeated seedDatabase() runs", async () => {
        await withDisposableDb("sycomp_seed", async (dbUrl) => {
            const verifyConn = createDb(dbUrl, { max: 1 });
            const previousSeedIncludeDemo = process.env.SEED_INCLUDE_DEMO;
            try {
                delete process.env.SEED_INCLUDE_DEMO;
                await migrate(verifyConn.db, { migrationsFolder: "./drizzle" });

                await seedDatabase(dbUrl);

                const defaultUsers = await verifyConn.db.select().from(users);
                const defaultTerms = await verifyConn.db.select().from(academicTerms);
                const defaultDocTypes = await verifyConn.db.select().from(documentTypes);
                const defaultAppointments = await verifyConn.db.select().from(officerAppointments);

                expect(defaultUsers).toHaveLength(1);
                expect(defaultUsers[0]?.studentIdNumber).toBe("ADMIN-0001");
                expect(defaultTerms).toHaveLength(1);
                expect(defaultTerms[0]).toMatchObject({ code: "AY2026-2027-S1", status: "ACTIVE" });
                expect(defaultDocTypes).toHaveLength(4);
                expect(defaultAppointments).toHaveLength(0);

                await seedDatabase(dbUrl, { includeDemo: true });
                await seedDatabase(dbUrl, { includeDemo: true });

                const allUsers = await verifyConn.db.select().from(users);
                const allTerms = await verifyConn.db.select().from(academicTerms);
                const allDocTypes = await verifyConn.db.select().from(documentTypes);
                const allAppointments = await verifyConn.db.select().from(officerAppointments);

                expect(allUsers).toHaveLength(5);
                expect(allTerms).toHaveLength(1);
                expect(allTerms[0]).toMatchObject({ code: "AY2026-2027-S1", status: "ACTIVE" });
                expect(allDocTypes).toHaveLength(4);
                expect(allAppointments).toHaveLength(2);

                const admin = allUsers.find((u) => u.studentIdNumber === "ADMIN-0001");
                expect(admin).toBeDefined();
                expect(
                    await verifyPassword(normalizeDefaultPassword("Adviser", "ADMIN-0001"), admin!.passwordHash),
                ).toBe(true);
            } finally {
                if (previousSeedIncludeDemo === undefined) {
                    delete process.env.SEED_INCLUDE_DEMO;
                } else {
                    process.env.SEED_INCLUDE_DEMO = previousSeedIncludeDemo;
                }
                await verifyConn.client.end({ timeout: 5 });
            }
        });
    }, 60_000);

    it("enforces WP05 event publication content and completed metadata checks across fresh and upgraded databases", async () => {
        const drizzleDir = join(process.cwd(), "drizzle");
        const journal = JSON.parse(readFileSync(join(drizzleDir, "meta/_journal.json"), "utf8")) as {
            version: string;
            dialect: string;
            entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>;
        };
        expect(journal.entries.slice(0, 3).map((entry) => entry.tag)).toEqual([
            "0000_lush_the_fury",
            "0001_security_hardening",
            "0002_next_magma",
        ]);
        const hashMigrationFile = (tag: string) =>
            createHash("sha256").update(readFileSync(join(drizzleDir, `${tag}.sql`), "utf8")).digest("hex");

        const expectedAllLedgerEntries = journal.entries.map((entry) => ({
            hash: hashMigrationFile(entry.tag),
            created_at: String(entry.when),
        }));
        const expectedBaselineLedgerEntries = expectedAllLedgerEntries.slice(0, 2);
        const expectedPostBaselineLedgerEntries = expectedAllLedgerEntries.slice(2);
        const expectedWp05Constraints = [
            "events_completed_published_meta_chk",
            "events_publication_content_chk",
        ];

        const withBaselineMigrationsFolder = async <T>(
            run: (baselineDir: string) => Promise<T>,
        ): Promise<T> => {
            const baselineDir = mkdtempSync(join(tmpdir(), "sycomp-wp05-baseline-"));
            try {
                mkdirSync(join(baselineDir, "meta"), { recursive: true });
                for (const entry of journal.entries.slice(0, 2)) {
                    copyFileSync(join(drizzleDir, `${entry.tag}.sql`), join(baselineDir, `${entry.tag}.sql`));
                }
                writeFileSync(
                    join(baselineDir, "meta/_journal.json"),
                    JSON.stringify({ ...journal, entries: journal.entries.slice(0, 2) }, null, 2),
                    "utf8",
                );
                return await run(baselineDir);
            } finally {
                rmSync(baselineDir, { recursive: true, force: true });
            }
        };

        const readMigrationLedger = async (client: DbConnection["client"]) => {
            const rows = await client<{ id: number | string; hash: string; created_at: string }[]>`
                SELECT id, hash, created_at::text AS created_at
                FROM drizzle.__drizzle_migrations
                ORDER BY id ASC
            `;
            return rows.map((row) => ({
                id: Number(row.id),
                hash: row.hash,
                created_at: row.created_at,
            }));
        };

        const readWp05EventConstraints = async (client: DbConnection["client"]) => {
            const rows = await client<{ conname: string }[]>`
                SELECT conname
                FROM pg_constraint
                WHERE conrelid = 'public.events'::regclass
                  AND contype = 'c'
                  AND conname IN ('events_publication_content_chk', 'events_completed_published_meta_chk')
                ORDER BY conname ASC
            `;
            return rows.map((row) => row.conname);
        };

        const extractPgError = (
            err: unknown,
        ): { code?: string; constraint_name?: string } | undefined => {
            if (!err || typeof err !== "object") {
                return undefined;
            }
            const record = err as { code?: string; constraint_name?: string; cause?: unknown };
            if (typeof record.code === "string") {
                return { code: record.code, constraint_name: record.constraint_name };
            }
            if (record.cause && typeof record.cause === "object") {
                const cause = record.cause as { code?: string; constraint_name?: string };
                if (typeof cause.code === "string") {
                    return { code: cause.code, constraint_name: cause.constraint_name };
                }
            }
            return undefined;
        };

        // 1. Fresh migration + positive/negative INSERT and UPDATE checks
        await withDisposableDb("sycomp_wp05", async (dbUrl) => {
            const testConn = createDb(dbUrl, { max: 1 });
            try {
                await migrate(testConn.db, { migrationsFolder: "./drizzle" });
                expect(await readWp05EventConstraints(testConn.client)).toEqual(expectedWp05Constraints);
                expect(
                    (await readMigrationLedger(testConn.client)).map(({ hash, created_at }) => ({
                        hash,
                        created_at,
                    })),
                ).toEqual(expectedAllLedgerEntries);
                const pwHash = await hashPassword("TestPass1234!");
                const [exec] = await testConn.db
                    .insert(users)
                    .values({
                        studentIdNumber: "WP05-01",
                        firstName: "Pub",
                        lastName: "Check",
                        fullName: "Pub Check",
                        passwordHash: pwHash,
                        systemRole: "EXECUTIVE",
                    })
                    .returning();
                const [term] = await testConn.db
                    .insert(academicTerms)
                    .values({
                        code: "WP05-T1",
                        name: "WP05 Term 1",
                        startDate: "2027-01-01",
                        endDate: "2027-05-01",
                        status: "ACTIVE",
                        createdBy: exec.id,
                    })
                    .returning();

                const baseDates = {
                    startAt: new Date("2027-02-01T08:00:00Z"),
                    endAt: new Date("2027-02-01T12:00:00Z"),
                };
                const now = new Date("2027-01-15T00:00:00Z");

                // Pre-publication statuses allow NULL venue & publicSummary
                for (const status of ["DRAFT", "PENDING_REVIEW", "NEEDS_REVISION", "REJECTED", "APPROVED"] as const) {
                    const [inserted] = await testConn.db
                        .insert(events)
                        .values({
                            academicTermId: term.id,
                            title: `Event ${status}`,
                            slug: `ev-${status.toLowerCase()}`,
                            descriptionHtml: "<p>Desc</p>",
                            venue: null,
                            publicSummary: null,
                            status,
                            createdBy: exec.id,
                            ...baseDates,
                        })
                        .returning();
                    expect(inserted.status).toBe(status);
                }

                // Positive PUBLISHED and COMPLETED
                const [pubEv] = await testConn.db
                    .insert(events)
                    .values({
                        academicTermId: term.id,
                        title: "Valid Published",
                        slug: "valid-published",
                        descriptionHtml: "<p>Pub</p>",
                        venue: "Main Hall",
                        publicSummary: "Open to all BSCS and BSIT students.",
                        status: "PUBLISHED",
                        publishedBy: exec.id,
                        publishedAt: now,
                        createdBy: exec.id,
                        ...baseDates,
                    })
                    .returning();
                expect(pubEv.status).toBe("PUBLISHED");

                const [compEv] = await testConn.db
                    .update(events)
                    .set({ status: "COMPLETED", completedBy: exec.id, completedAt: now })
                    .where(eq(events.id, pubEv.id))
                    .returning();
                expect(compEv.status).toBe("COMPLETED");

                // Negative INSERT & UPDATE for blank / Unicode-whitespace venue & publicSummary
                const invalidStrings = [null, "", "   ", "\t\n", "\u00A0"] as const;
                for (const targetStatus of ["PUBLISHED", "COMPLETED"] as const) {
                    for (const bad of invalidStrings) {
                        for (const field of ["venue", "publicSummary"] as const) {
                            await expect(
                                testConn.db.insert(events).values({
                                    academicTermId: term.id,
                                    title: "Bad Insert",
                                    slug: `bad-ins-${randomUUID().slice(0, 8)}`,
                                    descriptionHtml: "<p>Bad</p>",
                                    venue: field === "venue" ? bad : "Main Hall",
                                    publicSummary: field === "publicSummary" ? bad : "Valid summary.",
                                    status: targetStatus,
                                    publishedBy: exec.id,
                                    publishedAt: now,
                                    completedBy: targetStatus === "COMPLETED" ? exec.id : null,
                                    completedAt: targetStatus === "COMPLETED" ? now : null,
                                    createdBy: exec.id,
                                    ...baseDates,
                                }),
                            ).rejects.toThrow();

                            await expect(
                                testConn.db
                                    .update(events)
                                    .set({
                                        status: targetStatus,
                                        venue: field === "venue" ? bad : "Main Hall",
                                        publicSummary: field === "publicSummary" ? bad : "Valid summary.",
                                        publishedBy: exec.id,
                                        publishedAt: now,
                                        completedBy: targetStatus === "COMPLETED" ? exec.id : null,
                                        completedAt: targetStatus === "COMPLETED" ? now : null,
                                    })
                                    .where(eq(events.id, compEv.id)),
                            ).rejects.toThrow();
                        }
                    }
                }

                // Negative INSERT & UPDATE for COMPLETED missing publishedBy or publishedAt
                for (const missingField of ["publishedBy", "publishedAt"] as const) {
                    await expect(
                        testConn.db.insert(events).values({
                            academicTermId: term.id,
                            title: "Missing Pub Meta",
                            slug: `bad-meta-${randomUUID().slice(0, 8)}`,
                            descriptionHtml: "<p>Bad</p>",
                            venue: "Main Hall",
                            publicSummary: "Valid summary.",
                            status: "COMPLETED",
                            publishedBy: missingField === "publishedBy" ? null : exec.id,
                            publishedAt: missingField === "publishedAt" ? null : now,
                            completedBy: exec.id,
                            completedAt: now,
                            createdBy: exec.id,
                            ...baseDates,
                        }),
                    ).rejects.toThrow();

                    await expect(
                        testConn.db
                            .update(events)
                            .set({
                                [missingField]: null,
                            })
                            .where(eq(events.id, compEv.id)),
                    ).rejects.toThrow();
                }
            } finally {
                await testConn.client.end({ timeout: 5 });
            }
        });

        await withBaselineMigrationsFolder(async (baselineDir) => {
            // 2. Populated compatible upgrade via tracked Drizzle migrator preserves prior ledger and exact rows
            await withDisposableDb("sycomp_wp05_compat", async (dbUrl) => {
                const testConn = createDb(dbUrl, { max: 1 });
                try {
                    await migrate(testConn.db, { migrationsFolder: baselineDir });
                    const baselineLedger = await readMigrationLedger(testConn.client);
                    expect(baselineLedger.map(({ hash, created_at }) => ({ hash, created_at }))).toEqual(
                        expectedBaselineLedgerEntries,
                    );
                    expect(await readWp05EventConstraints(testConn.client)).toEqual([]);

                    const pwHash = await hashPassword("TestPass1234!");
                    const [exec] = await testConn.db
                        .insert(users)
                        .values({
                            studentIdNumber: "WP05-C1",
                            firstName: "Compat",
                            lastName: "User",
                            fullName: "Compat User",
                            passwordHash: pwHash,
                            systemRole: "EXECUTIVE",
                        })
                        .returning();
                    const [term] = await testConn.db
                        .insert(academicTerms)
                        .values({
                            code: "WP05-TC",
                            name: "WP05 Compat Term",
                            startDate: "2027-01-01",
                            endDate: "2027-05-01",
                            status: "ACTIVE",
                            createdBy: exec.id,
                        })
                        .returning();
                    const now = new Date("2027-01-15T00:00:00Z");
                    await testConn.db.insert(events).values([
                        {
                            academicTermId: term.id,
                            title: "Draft Row",
                            slug: "draft-row",
                            descriptionHtml: "<p>D</p>",
                            status: "DRAFT",
                            createdBy: exec.id,
                            startAt: new Date("2027-02-01T08:00:00Z"),
                            endAt: new Date("2027-02-01T10:00:00Z"),
                        },
                        {
                            academicTermId: term.id,
                            title: "Published Row",
                            slug: "published-row",
                            descriptionHtml: "<p>P</p>",
                            venue: "Room 301",
                            publicSummary: "Compatible published event.",
                            status: "PUBLISHED",
                            publishedBy: exec.id,
                            publishedAt: now,
                            createdBy: exec.id,
                            startAt: new Date("2027-02-02T08:00:00Z"),
                            endAt: new Date("2027-02-02T10:00:00Z"),
                        },
                        {
                            academicTermId: term.id,
                            title: "Completed Row",
                            slug: "completed-row",
                            descriptionHtml: "<p>C</p>",
                            venue: "Gymnasium",
                            publicSummary: "Compatible completed event.",
                            status: "COMPLETED",
                            publishedBy: exec.id,
                            publishedAt: now,
                            completedBy: exec.id,
                            completedAt: now,
                            createdBy: exec.id,
                            startAt: new Date("2027-02-03T08:00:00Z"),
                            endAt: new Date("2027-02-03T10:00:00Z"),
                        },
                    ]);

                    const beforeRows = await testConn.db.select().from(events).orderBy(asc(events.id));

                    await migrate(testConn.db, { migrationsFolder: "./drizzle" });

                    const upgradedLedger = await readMigrationLedger(testConn.client);
                    expect(upgradedLedger).toHaveLength(expectedAllLedgerEntries.length);
                    expect(upgradedLedger.slice(0, 2)).toEqual(baselineLedger);
                    expect(
                        upgradedLedger.slice(2).map(({ hash, created_at }) => ({
                            hash,
                            created_at,
                        })),
                    ).toEqual(expectedPostBaselineLedgerEntries);
                    expect(await readWp05EventConstraints(testConn.client)).toEqual(expectedWp05Constraints);

                    const afterRows = await testConn.db.select().from(events).orderBy(asc(events.id));
                    expect(afterRows).toEqual(beforeRows);

                    // Idempotent re-run leaves ledger and retained rows unchanged
                    await migrate(testConn.db, { migrationsFolder: "./drizzle" });
                    expect(await readMigrationLedger(testConn.client)).toEqual(upgradedLedger);
                    expect(await testConn.db.select().from(events).orderBy(asc(events.id))).toEqual(beforeRows);
                } finally {
                    await testConn.client.end({ timeout: 5 });
                }
            });

            // 3. Incompatible existing rows roll back schema + ledger atomically, preserve rows, and retry cleanly once remediated
            for (const [scenario, prefix] of [
                ["whitespace_published", "sycomp_wp05_ws"],
                ["missing_pub_meta_completed", "sycomp_wp05_meta"],
            ] as const) {
                await withDisposableDb(prefix, async (dbUrl) => {
                    const testConn = createDb(dbUrl, { max: 1 });
                    try {
                        await migrate(testConn.db, { migrationsFolder: baselineDir });
                        const baselineLedger = await readMigrationLedger(testConn.client);
                        expect(baselineLedger.map(({ hash, created_at }) => ({ hash, created_at }))).toEqual(
                            expectedBaselineLedgerEntries,
                        );
                        expect(await readWp05EventConstraints(testConn.client)).toEqual([]);

                        const pwHash = await hashPassword("TestPass1234!");
                        const [exec] = await testConn.db
                            .insert(users)
                            .values({
                                studentIdNumber: "WP05-INC",
                                firstName: "Incompat",
                                lastName: "User",
                                fullName: "Incompat User",
                                passwordHash: pwHash,
                                systemRole: "EXECUTIVE",
                            })
                            .returning();
                        const [term] = await testConn.db
                            .insert(academicTerms)
                            .values({
                                code: "WP05-TI",
                                name: "WP05 Incompat Term",
                                startDate: "2027-01-01",
                                endDate: "2027-05-01",
                                status: "ACTIVE",
                                createdBy: exec.id,
                            })
                            .returning();
                        const now = new Date("2027-01-15T00:00:00Z");

                        const [, badRow] = await testConn.db
                            .insert(events)
                            .values([
                                {
                                    academicTermId: term.id,
                                    title: "Valid Sibling Published",
                                    slug: "valid-sibling-published",
                                    descriptionHtml: "<p>Valid</p>",
                                    venue: "Room 101",
                                    publicSummary: "Valid sibling event.",
                                    status: "PUBLISHED",
                                    publishedBy: exec.id,
                                    publishedAt: now,
                                    createdBy: exec.id,
                                    startAt: new Date("2027-02-01T08:00:00Z"),
                                    endAt: new Date("2027-02-01T10:00:00Z"),
                                },
                                scenario === "whitespace_published"
                                    ? {
                                          academicTermId: term.id,
                                          title: "Bad Published",
                                          slug: "bad-published",
                                          descriptionHtml: "<p>Bad</p>",
                                          venue: "\u00A0  ",
                                          publicSummary: "Has summary",
                                          status: "PUBLISHED",
                                          publishedBy: exec.id,
                                          publishedAt: now,
                                          createdBy: exec.id,
                                          startAt: new Date("2027-02-02T08:00:00Z"),
                                          endAt: new Date("2027-02-02T10:00:00Z"),
                                      }
                                    : {
                                          academicTermId: term.id,
                                          title: "Bad Completed",
                                          slug: "bad-completed",
                                          descriptionHtml: "<p>Bad</p>",
                                          venue: "Main Hall",
                                          publicSummary: "Has summary",
                                          status: "COMPLETED",
                                          publishedBy: null,
                                          publishedAt: null,
                                          completedBy: exec.id,
                                          completedAt: now,
                                          createdBy: exec.id,
                                          startAt: new Date("2027-02-02T08:00:00Z"),
                                          endAt: new Date("2027-02-02T10:00:00Z"),
                                      },
                            ])
                            .returning();

                        const beforeRows = await testConn.db.select().from(events).orderBy(asc(events.id));

                        let migrationErr: unknown;
                        try {
                            await migrate(testConn.db, { migrationsFolder: "./drizzle" });
                        } catch (err) {
                            migrationErr = err;
                        }
                        expect(migrationErr).toBeDefined();
                        const pgErr = extractPgError(migrationErr);
                        expect(pgErr?.code).toBe("23514");
                        expect(pgErr?.constraint_name).toBe(
                            scenario === "whitespace_published"
                                ? "events_publication_content_chk"
                                : "events_completed_published_meta_chk",
                        );

                        // Atomic schema & ledger rollback: zero partial constraints and ledger untouched
                        expect(await readWp05EventConstraints(testConn.client)).toEqual([]);
                        expect(await readMigrationLedger(testConn.client)).toEqual(baselineLedger);

                        // Exact pre-existing rows remain untouched
                        expect(await testConn.db.select().from(events).orderBy(asc(events.id))).toEqual(beforeRows);

                        // Remediating the incompatible synthetic row allows clean retry via tracked migrator
                        await testConn.db
                            .update(events)
                            .set(
                                scenario === "whitespace_published"
                                    ? { venue: "Main Hall" }
                                    : { publishedBy: exec.id, publishedAt: now },
                            )
                            .where(eq(events.id, badRow.id));

                        const remediatedRows = await testConn.db.select().from(events).orderBy(asc(events.id));

                        await migrate(testConn.db, { migrationsFolder: "./drizzle" });

                        expect(await readWp05EventConstraints(testConn.client)).toEqual(expectedWp05Constraints);
                        const retriedLedger = await readMigrationLedger(testConn.client);
                        expect(retriedLedger).toHaveLength(expectedAllLedgerEntries.length);
                        expect(retriedLedger.slice(0, 2)).toEqual(baselineLedger);
                        expect(
                            retriedLedger.slice(2).map(({ hash, created_at }) => ({
                                hash,
                                created_at,
                            })),
                        ).toEqual(expectedPostBaselineLedgerEntries);
                        expect(await testConn.db.select().from(events).orderBy(asc(events.id))).toEqual(
                            remediatedRows,
                        );
                    } finally {
                        await testConn.client.end({ timeout: 5 });
                    }
                });
            }
        });
    }, 60_000);

    it("serializes WP02 governance transactions across connections with durable ACCOUNT_HOLD revocation and atomic audit rollbacks", async () => {
        await withDisposableDb("sycomp_wp02", async (dbUrl) => {
            const a = createDb(dbUrl, { max: 1 });
            // max: 1 proves post-rollback session revocation never self-deadlocks on a 1-slot pool.
            const b = createDb(dbUrl, { max: 1 });
            const errors: unknown[] = [];
            try {
                await migrate(a.db, { migrationsFolder: "./drizzle" });
                await b.client.unsafe("SET statement_timeout = '10s'");

                const [{ pid: aPid }] = await a.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                const [{ pid: bPid }] = await b.client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                const orderedWithTxPid = createOrderedRunner(a, b, aPid, bPid);

            const pwHash = await hashPassword("TestPass1234!");
            const [admin, exec, officer, headOfficer] = await a.db
                .insert(users)
                .values([
                    {
                        studentIdNumber: "WP02-A",
                        firstName: "Admin",
                        lastName: "One",
                        fullName: "Admin One",
                        passwordHash: pwHash,
                        systemRole: "SUPER_ADMIN",
                    },
                    {
                        studentIdNumber: "WP02-E",
                        firstName: "Exec",
                        lastName: "One",
                        fullName: "Exec One",
                        passwordHash: pwHash,
                        systemRole: "EXECUTIVE",
                    },
                    {
                        studentIdNumber: "WP02-O",
                        firstName: "Officer",
                        lastName: "One",
                        fullName: "Officer One",
                        passwordHash: pwHash,
                        systemRole: "OFFICER",
                    },
                    {
                        studentIdNumber: "WP02-H",
                        firstName: "Head",
                        lastName: "One",
                        fullName: "Head One",
                        passwordHash: pwHash,
                        systemRole: "OFFICER",
                    },
                ])
                .returning();

            const [term1, term2] = await a.db
                .insert(academicTerms)
                .values([
                    {
                        code: "WP02-T1",
                        name: "WP02 Term 1",
                        startDate: "2027-01-01",
                        endDate: "2027-05-01",
                        status: "ACTIVE",
                        createdBy: admin.id,
                    },
                    {
                        code: "WP02-T2",
                        name: "WP02 Term 2",
                        startDate: "2027-06-01",
                        endDate: "2027-10-01",
                        status: "DRAFT",
                        createdBy: admin.id,
                    },
                ])
                .returning();

            await a.db.insert(officerAppointments).values([
                {
                    userId: officer.id,
                    academicTermId: term1.id,
                    positionTitle: "Officer",
                    grantedSystemRole: "OFFICER",
                    isCurrent: true,
                    appointedBy: admin.id,
                },
                {
                    userId: headOfficer.id,
                    academicTermId: term1.id,
                    positionTitle: "Committee Lead",
                    grantedSystemRole: "OFFICER",
                    isCurrent: true,
                    appointedBy: admin.id,
                },
            ]);

            const [ev, evActive] = await a.db
                .insert(events)
                .values([
                    {
                        academicTermId: term1.id,
                        title: "Published Governance Event",
                        slug: "gov-event",
                        descriptionHtml: "<p>Gov</p>",
                        venue: "Auditorium",
                        publicSummary: "Governance concurrency check.",
                        startAt: new Date("2027-02-01T08:00:00Z"),
                        endAt: new Date("2027-02-01T12:00:00Z"),
                        status: "PUBLISHED",
                        publishedBy: exec.id,
                        publishedAt: new Date("2027-01-20T08:00:00Z"),
                        createdBy: exec.id,
                    },
                    {
                        academicTermId: term1.id,
                        title: "Active Committee Governance Event",
                        slug: "gov-event-active",
                        descriptionHtml: "<p>Gov Active</p>",
                        venue: "Room 201",
                        publicSummary: "Appointment-end concurrency check.",
                        startAt: new Date("2027-02-05T08:00:00Z"),
                        endAt: new Date("2027-02-05T12:00:00Z"),
                        status: "PUBLISHED",
                        publishedBy: exec.id,
                        publishedAt: new Date("2027-01-20T08:00:00Z"),
                        createdBy: exec.id,
                    },
                ])
                .returning();

            const [committeeActive] = await a.db
                .insert(eventCommittees)
                .values({
                    eventId: evActive.id,
                    name: "Programs",
                    headUserId: headOfficer.id,
                    createdBy: exec.id,
                })
                .returning();

            // 1. Event completion (FOR UPDATE) blocks child committee creation (FOR SHARE + runAuthorizedTransaction)
            await expect(
                orderedWithTxPid.raw(
                    async (tx) => {
                        await lockGovernanceScope(tx, {
                            academicTerms: [{ id: term1.id, mode: "share" }],
                            events: [{ id: ev.id, mode: "update" }],
                        });
                        await tx
                            .update(events)
                            .set({ status: "COMPLETED", completedBy: exec.id, completedAt: new Date() })
                            .where(eq(events.id, ev.id));
                    },
                    () =>
                        runAuthorizedTransaction(
                            b.db,
                            {
                                actorUserId: exec.id,
                                permission: "committee:manage",
                                academicTermId: term1.id,
                                eventId: ev.id,
                            },
                            async (bTx) => {
                                await bTx.insert(eventCommittees).values({
                                    eventId: ev.id,
                                    name: "Late Committee",
                                    headUserId: officer.id,
                                    createdBy: exec.id,
                                });
                            },
                        ),
                ),
            ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
            expect(await a.db.select().from(eventCommittees).where(eq(eventCommittees.eventId, ev.id))).toHaveLength(0);

            // 2a. Ending officer appointment on a PUBLISHED event blocks Committee Head write with COMMITTEE_HEAD_REQUIRED
            await expect(
                orderedWithTxPid.raw(
                    async (tx) => {
                        await lockGovernanceScope(tx, {
                            users: [{ id: headOfficer.id, mode: "update" }],
                        });
                        await tx
                            .update(officerAppointments)
                            .set({ isCurrent: false, endedAt: new Date() })
                            .where(
                                and(
                                    eq(officerAppointments.userId, headOfficer.id),
                                    eq(officerAppointments.academicTermId, term1.id),
                                ),
                            );
                    },
                    () =>
                        runAuthorizedTransaction(
                            b.db,
                            {
                                actorUserId: headOfficer.id,
                                permission: "task:committee:manage",
                                academicTermId: term1.id,
                                eventId: evActive.id,
                                resource: { committeeId: committeeActive.id },
                            },
                            async () => undefined,
                        ),
                ),
            ).rejects.toMatchObject({ status: 403, code: "COMMITTEE_HEAD_REQUIRED" });

            // 2b. Role downgrade to MEMBER blocks operational write at Stage 3 (FORBIDDEN)
            await expect(
                orderedWithTxPid.raw(
                    async (tx) => {
                        await lockGovernanceScope(tx, {
                            users: [{ id: headOfficer.id, mode: "update" }],
                        });
                        await tx
                            .update(users)
                            .set({ systemRole: "MEMBER" })
                            .where(eq(users.id, headOfficer.id));
                    },
                    () =>
                        runAuthorizedTransaction(
                            b.db,
                            {
                                actorUserId: headOfficer.id,
                                permission: "task:committee:manage",
                                academicTermId: term1.id,
                                eventId: evActive.id,
                                resource: { committeeId: committeeActive.id },
                            },
                            async () => undefined,
                        ),
                ),
            ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

            // 3. Account disable blocks operational write AND durably revokes sessions on max: 1 pool
            const officerSession = await createSession(a.db, {
                userId: officer.id,
                roleTierSnapshot: officer.systemRole,
            });
            expect(await getSessionFromToken(a.db, officerSession.token)).not.toBeNull();

            await expect(
                orderedWithTxPid.raw(
                    async (tx) => {
                        await lockGovernanceScope(tx, {
                            users: [{ id: officer.id, mode: "update" }],
                        });
                        await tx
                            .update(users)
                            .set({
                                accountStatus: "DISABLED",
                                disabledAt: new Date(),
                                disabledBy: admin.id,
                                statusReason: "Mid-term hold",
                            })
                            .where(eq(users.id, officer.id));
                    },
                    () =>
                        runAuthorizedTransaction(
                            b.db,
                            {
                                actorUserId: officer.id,
                                permission: "event:proposal:create",
                                academicTermId: term1.id,
                            },
                            async () => undefined,
                        ),
                ),
            ).rejects.toMatchObject({ status: 403, code: "ACCOUNT_HOLD" });

            // Session revocation executed on root b.db survived B's transaction rollback
            expect(await getSessionFromToken(a.db, officerSession.token)).toBeNull();
            const [revokedRow] = await a.db
                .select({ revokedAt: userSessions.revokedAt })
                .from(userSessions)
                .where(eq(userSessions.id, officerSession.sessionId));
            expect(revokedRow.revokedAt).not.toBeNull();

            // 4. Term close (FOR UPDATE) blocks non-attendance operational write (FOR SHARE + runAuthorizedTransaction)
            await expect(
                orderedWithTxPid.raw(
                    async (tx) => {
                        await lockGovernanceScope(tx, {
                            academicTerms: [{ id: term1.id, mode: "update" }],
                        });
                        await tx
                            .update(academicTerms)
                            .set({ status: "CLOSED", closedAt: new Date() })
                            .where(eq(academicTerms.id, term1.id));
                    },
                    () =>
                        runAuthorizedTransaction(
                            b.db,
                            {
                                actorUserId: exec.id,
                                permission: "event:proposal:create",
                                academicTermId: term1.id,
                            },
                            async (bTx) => {
                                await bTx.insert(events).values({
                                    academicTermId: term1.id,
                                    title: "Blocked Proposal",
                                    slug: "blocked-proposal",
                                    descriptionHtml: "<p>Blocked</p>",
                                    startAt: new Date("2027-03-01T08:00:00Z"),
                                    endAt: new Date("2027-03-01T10:00:00Z"),
                                    createdBy: exec.id,
                                });
                            },
                        ),
                ),
            ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
            expect(await a.db.select().from(events).where(eq(events.slug, "blocked-proposal"))).toHaveLength(0);

            // 5. Atomic state + writeAuditLog rollback (both mid-tx throw and invalid historicalOverride audit)
            await expect(
                a.db.transaction(async (tx) => {
                    const [task] = await tx
                        .insert(tasks)
                        .values({
                            academicTermId: term2.id,
                            title: "Rollback Task 1",
                            createdBy: exec.id,
                        })
                        .returning();
                    await writeAuditLog(tx, {
                        actorId: exec.id,
                        action: "TASK_CREATED",
                        entityType: "task",
                        entityId: task.id,
                        afterState: { title: task.title },
                    });
                    throw new Error("Simulated failure after audit insert");
                }),
            ).rejects.toThrow(/Simulated failure/);

            await expect(
                a.db.transaction(async (tx) => {
                    const [task] = await tx
                        .insert(tasks)
                        .values({
                            academicTermId: term2.id,
                            title: "Rollback Task 2",
                            createdBy: exec.id,
                        })
                        .returning();
                    await writeAuditLog(tx, {
                        actorId: exec.id,
                        action: "TASK_CREATED",
                        entityType: "task",
                        entityId: task.id,
                        historicalOverride: true,
                        reason: "short",
                    });
                }),
            ).rejects.toThrow(/10 characters/);

            expect(await a.db.select().from(tasks)).toHaveLength(0);
            expect(await a.db.select().from(auditLogs)).toHaveLength(0);

            // 6. Deadlock-free canonical ID ordering across opposite input orders
            const [scopeA, scopeB] = await orderedWithTxPid(
                (tx) =>
                    lockGovernanceScope(tx, {
                        users: [
                            { id: admin.id, mode: "update" },
                            { id: exec.id, mode: "update" },
                        ],
                    }),
                (tx) =>
                    lockGovernanceScope(tx, {
                        users: [
                            { id: exec.id, mode: "update" },
                            { id: admin.id, mode: "update" },
                        ],
                    }),
            );
            expect(scopeA.usersById.size).toBe(2);
            expect(scopeB.usersById.size).toBe(2);

            // 7. Rejects non-READ COMMITTED transactions
            await expect(
                a.db.transaction(
                    (tx) => lockGovernanceScope(tx, { academicTerms: [{ id: term1.id }] }),
                    { isolationLevel: "repeatable read" },
                ),
            ).rejects.toThrow(/READ COMMITTED/);
            } catch (error) {
                errors.push(error);
            } finally {
                const closed = await Promise.allSettled([a, b].map(({ client }) => client.end({ timeout: 5 })));
                for (const result of closed) {
                    if (result.status === "rejected") {
                        errors.push(result.reason);
                    }
                }
            }
            if (errors.length === 1) {
                throw errors[0];
            }
            if (errors.length > 1) {
                throw new AggregateError(errors, "WP02 concurrency integration or connection close failed.");
            }
        });
    }, 60_000);
});
