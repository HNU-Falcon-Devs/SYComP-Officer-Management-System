import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockConnection, mockExecute } = vi.hoisted(() => ({
    mockConnection: vi.fn(async (): Promise<void> => undefined),
    mockExecute: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
    const actual = await importOriginal<typeof import("next/server")>();
    return {
        ...actual,
        connection: mockConnection,
    };
});

vi.mock("@/db", () => ({
    getDb: () => ({
        execute: mockExecute,
    }),
}));

import { GET } from "./route";

describe("GET /api/health", () => {
    beforeEach(() => {
        mockConnection.mockReset();
        mockConnection.mockResolvedValue(undefined);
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
        expect(mockConnection).toHaveBeenCalledTimes(1);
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
        expect(mockConnection).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(body)).not.toContain("connection refused");
    });

    it("awaits connection() before executing the database health query", async () => {
        let resolveConnection!: () => void;
        mockConnection.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                resolveConnection = resolve;
            }),
        );
        mockExecute.mockResolvedValueOnce([{ "?column?": 1 }]);

        const pending = GET();
        await vi.waitFor(() => expect(mockConnection).toHaveBeenCalledTimes(1));
        expect(mockExecute).not.toHaveBeenCalled();

        resolveConnection();
        const response = await pending;

        expect(response.status).toBe(200);
        expect(mockExecute).toHaveBeenCalledTimes(1);
    });

    it("propagates connection() bailout errors instead of returning 503", async () => {
        mockConnection.mockRejectedValueOnce(new Error("NEXT_PRERENDER_INTERRUPTED"));

        await expect(GET()).rejects.toThrow("NEXT_PRERENDER_INTERRUPTED");
        expect(mockExecute).not.toHaveBeenCalled();
    });
});
