import { describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/db";
import { loadActorSummariesByIds } from "./queries";

describe("loadActorSummariesByIds", () => {
    it("returns an empty map without querying when all IDs are empty or nullish", async () => {
        const select = vi.fn();
        const mockDb = { select } as unknown as DbExecutor;

        const result = await loadActorSummariesByIds(mockDb, [null, undefined, ""]);
        expect(result.size).toBe(0);
        expect(select).not.toHaveBeenCalled();
    });

    it("deduplicates IDs and indexes returned actor summaries by user ID", async () => {
        const rows = [
            {
                id: "11111111-1111-4111-8111-111111111111",
                studentIdNumber: "2026-0001",
                fullName: "Ada Lovelace",
                systemRole: "EXECUTIVE" as const,
            },
            {
                id: "22222222-2222-4222-8222-222222222222",
                studentIdNumber: "2026-0002",
                fullName: "Grace Hopper",
                systemRole: "OFFICER" as const,
            },
        ];
        const where = vi.fn().mockResolvedValue(rows);
        const from = vi.fn().mockReturnValue({ where });
        const select = vi.fn().mockReturnValue({ from });
        const mockDb = { select } as unknown as DbExecutor;

        const result = await loadActorSummariesByIds(mockDb, [
            rows[0].id,
            null,
            rows[0].id,
            rows[1].id,
            undefined,
        ]);

        expect(select).toHaveBeenCalledTimes(1);
        expect(result.size).toBe(2);
        expect(result.get(rows[0].id)).toEqual(rows[0]);
        expect(result.get(rows[1].id)).toEqual(rows[1]);
    });
});
