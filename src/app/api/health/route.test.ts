import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockExecute } = vi.hoisted(() => ({
    mockExecute: vi.fn(),
}));

vi.mock("@/db", () => ({
    getDb: () => ({
        execute: mockExecute,
    }),
}));

import { GET } from "./route";

describe("GET /api/health", () => {
    beforeEach(() => {
        mockExecute.mockReset();
    });

    it("returns 200 with Cache-Control: no-store when the database responds", async () => {
        mockExecute.mockResolvedValueOnce([{ "?column?": 1 }]);

        const response = await GET();
        const body = (await response.json()) as {
            data: { status: string; timestamp: string };
        };

        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(body.data.status).toBe("ok");
        expect(Number.isNaN(Date.parse(body.data.timestamp))).toBe(false);
        expect(mockExecute).toHaveBeenCalledTimes(1);
    });

    it("returns 503 with Cache-Control: no-store when the database query fails", async () => {
        mockExecute.mockRejectedValueOnce(new Error("connection refused"));

        const response = await GET();
        const body = (await response.json()) as {
            error: { code: string; message: string };
        };

        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(body.error.code).toBe("DB_UNAVAILABLE");
        expect(body.error.message).toBe("Database health check failed.");
        expect(JSON.stringify(body)).not.toContain("connection refused");
    });
});
