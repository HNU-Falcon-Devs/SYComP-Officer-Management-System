import { describe, expect, it } from "vitest";
import { AuthorizationError } from "@/lib/auth/authorize";
import {
    LockScopeStaleError,
    MAX_TERM_LOCK_ATTEMPTS,
    withTermLockRetry,
} from "./term-locks";

describe("withTermLockRetry", () => {
    it("accumulates missingUserIds across LockScopeStaleError retries and succeeds within bound", async () => {
        const seenSets: string[][] = [];
        let calls = 0;

        const result = await withTermLockRetry(async (extraUserIds) => {
            calls++;
            seenSets.push(Array.from(extraUserIds).sort());
            if (calls === 1) {
                throw new LockScopeStaleError(["user-a"]);
            }
            if (calls === 2) {
                throw new LockScopeStaleError(["user-b"]);
            }
            return { kind: "ok" as const };
        });

        expect(result).toEqual({ kind: "ok" });
        expect(calls).toBe(3);
        expect(seenSets).toEqual([[], ["user-a"], ["user-a", "user-b"]]);
    });

    it("returns concurrent_modification when stale lock retries are exhausted", async () => {
        let calls = 0;
        const result = await withTermLockRetry(async () => {
            calls++;
            throw new LockScopeStaleError([`user-${calls}`]);
        });

        expect(calls).toBe(MAX_TERM_LOCK_ATTEMPTS);
        expect(result).toEqual({ kind: "concurrent_modification" });
    });

    it("rethrows non-stale errors immediately without retrying", async () => {
        let calls = 0;
        await expect(
            withTermLockRetry(async () => {
                calls++;
                throw new AuthorizationError(409, "LAST_SUPER_ADMIN", "Blocked");
            }),
        ).rejects.toMatchObject({ status: 409, code: "LAST_SUPER_ADMIN" });
        expect(calls).toBe(1);
    });
});
