import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockClient, mockDb, mockDrizzle, mockPostgres } = vi.hoisted(() => {
    const client = { __mockClient: true };
    const db = { __mockDb: true };
    return {
        mockClient: client,
        mockDb: db,
        mockDrizzle: vi.fn(() => db),
        mockPostgres: vi.fn(() => client),
    };
});

vi.mock("postgres", () => ({
    default: mockPostgres,
}));

vi.mock("drizzle-orm/postgres-js", () => ({
    drizzle: mockDrizzle,
}));

import { createDb } from "./index";

describe("createDb", () => {
    const testUrl = "postgresql://user:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres";

    beforeEach(() => {
        mockPostgres.mockClear();
        mockDrizzle.mockClear();
    });

    it("configures Supavisor-safe pooling and serverless timeouts by default", () => {
        const result = createDb(testUrl);

        expect(mockPostgres).toHaveBeenCalledTimes(1);
        expect(mockPostgres).toHaveBeenCalledWith(testUrl, {
            prepare: false,
            max_pipeline: 1,
            fetch_types: false,
            max: 5,
            idle_timeout: 20,
            connect_timeout: 10,
        });
        expect(mockDrizzle).toHaveBeenCalledTimes(1);
        expect(mockDrizzle).toHaveBeenCalledWith(mockClient, { schema: expect.any(Object) });
        expect(result).toEqual({ db: mockDb, client: mockClient });
    });

    it("allows overriding max pool size while keeping serverless timeouts", () => {
        createDb(testUrl, { max: 1 });

        expect(mockPostgres).toHaveBeenCalledTimes(1);
        expect(mockPostgres).toHaveBeenCalledWith(testUrl, {
            prepare: false,
            max_pipeline: 1,
            fetch_types: false,
            max: 1,
            idle_timeout: 20,
            connect_timeout: 10,
        });
    });
});
