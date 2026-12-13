import { readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import manifest from "./manifest";

let options: {
    precacheEntries: string[];
    runtimeCaching: {
        method?: string;
        matcher: (input: object) => boolean;
        handler: (input: { request: Request }) => Promise<Response>;
    }[];
};
const matchPrecache = vi.fn();
vi.mock("serwist", () => ({
    Serwist: class {
        constructor(config: typeof options) {
            options = config;
        }
        addEventListeners() {}
        matchPrecache = matchPrecache;
    },
}));

beforeAll(async () => {
    vi.stubGlobal("self", { __SW_MANIFEST: ["/offline.html"] });
    await import("./sw");
});
afterEach(() => vi.unstubAllGlobals());

it("ships standalone metadata and correctly sized PNGs", () => {
    const app = manifest();
    expect(app).toMatchObject({ name: "SYComP OMS", start_url: "/", display: "standalone" });
    expect(app.icons).toHaveLength(3);
    expect(app.icons).toContainEqual(
        expect.objectContaining({ purpose: "maskable", sizes: "512x512" }),
    );
    for (const icon of [...app.icons!, { src: "/icons/apple-touch-icon.png", sizes: "180x180" }]) {
        const bytes = readFileSync("public" + icon.src);
        expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).toBe(icon.sizes);
    }
});

it("limits runtime handling to same-origin document navigations", () => {
    expect(options.precacheEntries).toEqual(["/offline.html"]);
    expect(options.runtimeCaching).toHaveLength(1);
    const [route] = options.runtimeCaching;
    expect(route.method ?? "GET").toBe("GET");
    const matches = (path: string, headers = {}, mode = "navigate", sameOrigin = true) =>
        route.matcher({
            request: { mode, destination: "document", headers: new Headers(headers) },
            url: new URL(path, "https://example.test"),
            sameOrigin,
        });
    expect(matches("/account")).toBe(true);
    expect(matches("/api/auth/session")).toBe(false);
    expect(matches("/account?_rsc=1")).toBe(false);
    expect(matches("/account", { RSC: "1" })).toBe(false);
    expect(matches("/portal", { "Next-Router-Prefetch": "1" })).toBe(false);
    expect(matches("/portal", { "Sec-Purpose": "prefetch" })).toBe(false);
    expect(matches("/portal", {}, "cors")).toBe(false);
    expect(matches("/portal", {}, "navigate", false)).toBe(false);
});

it("preserves HTTP errors and only uses the anonymous document on network failure", async () => {
    const [{ handler }] = options.runtimeCaching;
    const request = new Request("https://example.test/account");
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    for (const status of [200, 400, 403, 409, 500]) {
        const response = new Response(null, { status });
        network.mockResolvedValueOnce(response);
        expect(await handler({ request })).toBe(response);
    }
    expect(matchPrecache).not.toHaveBeenCalled();
    network.mockRejectedValue(new TypeError("offline"));
    const fallback = new Response(readFileSync("public/offline.html", "utf8"));
    matchPrecache.mockResolvedValueOnce(fallback);
    expect(await handler({ request })).toBe(fallback);
    expect(matchPrecache).toHaveBeenCalledWith("/offline.html");
    expect((await handler({ request })).type).toBe("error");
});
