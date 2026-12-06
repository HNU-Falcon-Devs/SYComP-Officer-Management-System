import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api-client";

describe("apiFetch", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("returns parsed data envelope on 200 JSON responses", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () =>
                new Response(JSON.stringify({ data: { count: 3 } }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
            ),
        );

        const result = await apiFetch<{ count: number }>("/api/test");
        expect(result).toEqual({ ok: true, status: 200, data: { count: 3 } });
    });

    it("extracts API error code, message, and details from error envelopes", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        error: {
                            code: "VALIDATION_ERROR",
                            message: "Invalid field",
                            details: { field: "title" },
                        },
                    }),
                    { status: 400, headers: { "content-type": "application/json" } },
                ),
            ),
        );

        const result = await apiFetch("/api/test");
        expect(result).toEqual({
            ok: false,
            status: 400,
            code: "VALIDATION_ERROR",
            message: "Invalid field",
            details: { field: "title" },
        });
    });

    it("handles non-JSON 502 responses without throwing", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502 })),
        );

        const result = await apiFetch("/api/test", { fallbackError: "Unable to load data." });
        expect(result).toEqual({
            ok: false,
            status: 502,
            code: "INVALID_RESPONSE",
            message: "Unable to load data.",
        });
    });

    it("handles network failures and AbortError cleanly", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw new TypeError("Failed to fetch");
            }),
        );

        const networkErr = await apiFetch("/api/test");
        expect(networkErr.ok).toBe(false);
        if (!networkErr.ok) {
            expect(networkErr.code).toBe("NETWORK_ERROR");
            expect(networkErr.aborted).toBeUndefined();
        }

        const abort = new Error("Aborted");
        abort.name = "AbortError";
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw abort;
            }),
        );

        const aborted = await apiFetch("/api/test");
        expect(aborted.ok).toBe(false);
        if (!aborted.ok) {
            expect(aborted.code).toBe("ABORTED");
            expect(aborted.aborted).toBe(true);
        }
    });
});
