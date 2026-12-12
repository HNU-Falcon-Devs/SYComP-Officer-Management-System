import { describe, expect, it } from "vitest";
import { config, evaluateProxyRequest } from "./proxy";

describe("Next.js 16 proxy route preflight", () => {
    it("redirects unauthenticated requests on protected routes to /login with sanitized next path", () => {
        expect(evaluateProxyRequest("/portal", "", false)).toEqual({
            action: "redirect",
            location: "/login?next=%2Fportal",
        });

        expect(evaluateProxyRequest("/dashboard", "?tab=overview", false)).toEqual({
            action: "redirect",
            location: "/login?next=%2Fdashboard%3Ftab%3Doverview",
        });

        expect(evaluateProxyRequest("/meetings/123", "", false)).toEqual({
            action: "redirect",
            location: "/login?next=%2Fmeetings%2F123",
        });
    });

    it("rejects protocol-relative or backslash open redirects in next param", () => {
        expect(evaluateProxyRequest("//evil.example.com", "", false)).toEqual({
            action: "next",
        });
        expect(evaluateProxyRequest("/portal", "", false)).toEqual({
            action: "redirect",
            location: "/login?next=%2Fportal",
        });
    });

    it("allows /login, /forgot-password, and /account-hold even when a stale session cookie exists", () => {
        expect(evaluateProxyRequest("/login", "", true)).toEqual({ action: "next" });
        expect(evaluateProxyRequest("/forgot-password", "", true)).toEqual({ action: "next" });
        expect(evaluateProxyRequest("/account-hold", "", true)).toEqual({ action: "next" });
    });

    it("allows protected routes through when session cookie is present (server authorize verifies DB)", () => {
        expect(evaluateProxyRequest("/portal/attendance", "", true)).toEqual({ action: "next" });
        expect(evaluateProxyRequest("/dashboard", "", true)).toEqual({ action: "next" });
    });

    it("excludes /sw.js, /manifest.webmanifest, /offline.html, and /favicon.ico in config.matcher", () => {
        const matcherRegex = new RegExp(`^${config.matcher[0]}$`);

        expect(matcherRegex.test("/sw.js")).toBe(false);
        expect(matcherRegex.test("/manifest.webmanifest")).toBe(false);
        expect(matcherRegex.test("/offline.html")).toBe(false);
        expect(matcherRegex.test("/favicon.ico")).toBe(false);

        expect(matcherRegex.test("/faviconXico")).toBe(true);
        expect(matcherRegex.test("/portal")).toBe(true);
        expect(matcherRegex.test("/dashboard")).toBe(true);
        expect(matcherRegex.test("/admin")).toBe(true);
    });

    it("passes through PWA assets while still redirecting unauthenticated protected routes", () => {
        expect(evaluateProxyRequest("/sw.js", "", false)).toEqual({ action: "next" });
        expect(evaluateProxyRequest("/manifest.webmanifest", "", false)).toEqual({
            action: "next",
        });
        expect(evaluateProxyRequest("/offline.html", "", false)).toEqual({ action: "next" });
        expect(evaluateProxyRequest("/sw.js", "", true)).toEqual({ action: "next" });

        expect(evaluateProxyRequest("/admin", "", false)).toEqual({
            action: "redirect",
            location: "/login?next=%2Fadmin",
        });
    });
});
