import { describe, expect, it, vi } from "vitest";
import type { AccountStatus, SystemRole } from "@/config/permissions";
import { redactAuditState } from "@/lib/audit";
import { authorize } from "@/lib/auth/authorize";
import { resolveNotificationActionUrl } from "./recipients";
import {
    decodeNotificationCursor,
    deletePushSubscriptionSchema,
    encodeNotificationCursor,
    htmlToPlainTextSummary,
    isAllowedPushEndpoint,
    normalizePlainTextSummary,
    registerPushSubscriptionSchema,
    sanitizeActionUrl,
} from "./validation";

function makeActor(overrides?: Partial<{ id: string; systemRole: SystemRole; accountStatus: AccountStatus }>) {
    return {
        id: overrides?.id ?? "00000000-0000-0000-0000-000000000001",
        studentIdNumber: "2024-00001",
        firstName: "Test",
        middleName: null,
        lastName: "User",
        fullName: "Test User",
        universityEmail: "test@hnu.edu.ph",
        emailVerifiedAt: new Date("2026-08-01T00:00:00Z"),
        mustChangePassword: false,
        systemRole: overrides?.systemRole ?? "MEMBER",
        accountStatus: overrides?.accountStatus ?? "ACTIVE",
        statusReason: null,
        lastLoginAt: null,
    };
}

const VALID_P256DH = Buffer.alloc(65, 9).toString("base64url");
const VALID_AUTH = Buffer.alloc(16, 5).toString("base64url");

describe("notification validation, SSRF allowlist, sanitization, and RBAC", () => {
    it("allows only vetted HTTPS push service endpoints", () => {
        const allowed = [
            "https://fcm.googleapis.com/fcm/send/abc123",
            "https://updates.push.services.mozilla.com/wpush/v2/abc",
            "https://web.push.apple.com/Qxyz123",
            "https://us.push.apple.com/Qxyz123",
            "https://wns2-bl2p.notify.windows.com/w/?token=abc",
            "https://eu-west-1.push.samsungosp.com/v1/send/abc",
            "https://fcm.googleapis.com:443/fcm/send/abc",
        ];
        for (const url of allowed) {
            expect(isAllowedPushEndpoint(url), url).toBe(true);
        }

        const rejected = [
            "http://fcm.googleapis.com/fcm/send/abc",
            "https://127.0.0.1/fcm/send/abc",
            "https://169.254.169.254/latest/meta-data",
            "https://[::1]/wpush/v2/abc",
            "https://user:pass@fcm.googleapis.com/fcm/send/abc",
            "https://fcm.googleapis.com:8443/fcm/send/abc",
            "https://fcm.googleapis.com/",
            "https://fcm.googleapis.com",
            "https://notify.windows.com/w/bare",
            "https://push.apple.com/bare",
            "https://push.samsungosp.com/bare",
            "https://evil-notify.windows.com/w/fake",
            "https://fcm.googleapis.com.evil.com/fcm/send/abc",
            `https://fcm.googleapis.com/fcm/send/${"a".repeat(2040)}`,
        ];
        for (const url of rejected) {
            expect(isAllowedPushEndpoint(url), url).toBe(false);
        }
    });

    it("validates p256dh (65 bytes) and auth (16 bytes) base64url keys and delete selector", () => {
        const ok = registerPushSubscriptionSchema.safeParse({
            endpoint: "https://fcm.googleapis.com/fcm/send/valid-id",
            keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
            deviceLabel: "  Chrome\nMobile  ",
        });
        expect(ok.success).toBe(true);
        if (ok.success) {
            expect(ok.data.deviceLabel).toBe("Chrome Mobile");
        }

        expect(
            registerPushSubscriptionSchema.safeParse({
                endpoint: "https://fcm.googleapis.com/fcm/send/valid-id",
                keys: { p256dh: Buffer.alloc(64, 9).toString("base64url"), auth: VALID_AUTH },
            }).success,
        ).toBe(false);
        expect(
            registerPushSubscriptionSchema.safeParse({
                endpoint: "https://fcm.googleapis.com/fcm/send/valid-id",
                keys: { p256dh: VALID_P256DH, auth: Buffer.alloc(15, 5).toString("base64url") },
            }).success,
        ).toBe(false);
        expect(
            deletePushSubscriptionSchema.safeParse({
                allDevices: true,
                endpoint: "https://fcm.googleapis.com/fcm/send/extra",
            }).success,
        ).toBe(false);
    });

    it("sanitizes relative action URLs and strips HTML without double-unescaping", () => {
        expect(sanitizeActionUrl("/portal/announcements", "/")).toBe("/portal/announcements");
        expect(sanitizeActionUrl("//evil.com", "/portal")).toBe("/portal");
        expect(sanitizeActionUrl("/\\evil.com", "/portal")).toBe("/portal");
        expect(sanitizeActionUrl("https://evil.com", "/portal")).toBe("/portal");

        expect(
            htmlToPlainTextSummary("<p>Hel<strong>lo</strong></p><p>A &amp; B</p><script>alert(1)</script>"),
        ).toBe("Hello A & B");
        expect(htmlToPlainTextSummary("<p>Keep &amp;lt;tag&amp;gt;</p>")).toBe("Keep &lt;tag&gt;");
        expect(htmlToPlainTextSummary("<p>A very long notification message body</p>", 15)).toBe(
            "A very long...",
        );

        const id = "11111111-1111-4111-8111-111111111111";
        const createdAtRaw = "2026-12-30T23:59:59.999999Z";
        const cursor = encodeNotificationCursor({ createdAt: createdAtRaw, id });
        expect(decodeNotificationCursor(cursor)).toEqual({
            createdAt: new Date(createdAtRaw),
            createdAtRaw,
            id,
        });
        const leapCursor = encodeNotificationCursor({ createdAt: "2024-02-29T23:59:59.999999Z", id });
        expect(decodeNotificationCursor(leapCursor)).toEqual({
            createdAt: new Date("2024-02-29T23:59:59.999999Z"),
            createdAtRaw: "2024-02-29T23:59:59.999999Z",
            id,
        });
        for (const badTimestamp of [
            "2026-02-31T00:00:00Z",
            "2026-02-29T00:00:00Z",
            "2026-04-31T12:00:00.123456Z",
            "0000-01-01T00:00:00Z",
            "2026-02-28T24:00:00Z",
        ]) {
            const badCursor = Buffer.from(JSON.stringify({ t: badTimestamp, id }), "utf8").toString(
                "base64url",
            );
            expect(decodeNotificationCursor(badCursor), badTimestamp).toBeNull();
        }
        expect(decodeNotificationCursor("not-a-valid-cursor")).toBeNull();
    });

    it("redacts push/vapid/private_key/endpoint fields in audit state while keeping authoredBy", () => {
        const redacted = redactAuditState({
            authoredBy: "user-123",
            endpoint: "https://fcm.googleapis.com/fcm/send/raw-endpoint",
            pushEndpoint: "https://updates.push.services.mozilla.com/wpush/v2/raw",
            p256dh: "secret-p256dh",
            p256dhKey: "secret-p256dh-key",
            vapidPublicKey: "pub",
            vapidPrivateKey: "priv",
            private_key: "pk",
            privateKey: "pk2",
            authSecret: "auth-secret",
            status: "ACTIVE",
        });

        expect(redacted).toEqual({
            authoredBy: "user-123",
            status: "ACTIVE",
        });
    });

    it("enforces self-only notification RBAC across all 4 active roles and blocks holds/IDOR", async () => {
        await expect(authorize({ actor: null }, "notification:self:view")).rejects.toMatchObject({
            status: 401,
        });

        const revokeAllUserSessions = vi.fn().mockResolvedValue(undefined);
        for (const accountStatus of ["DISABLED", "NEEDS_REVIEW"] as const) {
            await expect(
                authorize(
                    { actor: makeActor({ systemRole: "OFFICER", accountStatus }) },
                    "notification:self:manage",
                    { targetUserId: "00000000-0000-0000-0000-000000000001" },
                    { revokeAllUserSessions },
                ),
            ).rejects.toMatchObject({ status: 403, code: "ACCOUNT_HOLD" });
        }
        expect(revokeAllUserSessions).toHaveBeenCalledTimes(2);

        for (const systemRole of ["SUPER_ADMIN", "EXECUTIVE", "OFFICER", "MEMBER"] as const) {
            const actor = makeActor({ systemRole });
            for (const perm of ["notification:self:view", "notification:self:manage"] as const) {
                await expect(
                    authorize({ actor }, perm, { targetUserId: "other-user" }),
                ).rejects.toMatchObject({ status: 403, code: "IDOR_FORBIDDEN" });
                await expect(
                    authorize({ actor }, perm, { targetUserId: actor.id }),
                ).resolves.toMatchObject({ actor: { id: actor.id } });
            }
        }
    });

    it("resolves shell-aware action URLs for MEMBER vs OFFICER+", () => {
        expect(resolveNotificationActionUrl("MEMBER", { kind: "announcement" })).toBe(
            "/portal/announcements",
        );
        expect(resolveNotificationActionUrl("OFFICER", { kind: "announcement" })).toBe(
            "/announcements",
        );
        expect(resolveNotificationActionUrl("MEMBER", { kind: "event", slug: "tech-summit" })).toBe(
            "/portal/calendar",
        );
        expect(
            resolveNotificationActionUrl("OFFICER", { kind: "event", slug: "tech-summit", tab: "overview" }),
        ).toBe("/events/tech-summit?tab=overview");
        expect(resolveNotificationActionUrl("MEMBER", { kind: "task", eventSlug: "tech-summit" })).toBe(
            "/portal",
        );
        expect(resolveNotificationActionUrl("EXECUTIVE", { kind: "task", eventSlug: "tech-summit" })).toBe(
            "/events/tech-summit?tab=tasks",
        );
        expect(resolveNotificationActionUrl("OFFICER", { kind: "task" })).toBe("/tasks");
    });

    it("preserves plain-text computing titles with angle brackets while normalizing whitespace and length", () => {
        expect(normalizePlainTextSummary("C++ Workshop: vector<int>")).toBe(
            "C++ Workshop: vector<int>",
        );
        expect(normalizePlainTextSummary("Preventing <script> XSS")).toBe(
            "Preventing <script> XSS",
        );
        expect(normalizePlainTextSummary("<style> & CSS Grid Basics")).toBe(
            "<style> & CSS Grid Basics",
        );
        expect(
            normalizePlainTextSummary("TypeScript Record<string, number> &amp; Map<K, V>"),
        ).toBe("TypeScript Record<string, number> &amp; Map<K, V>");
        expect(normalizePlainTextSummary("  Line 1\r\n\tLine 2\u0000  ")).toBe("Line 1 Line 2");
        expect(normalizePlainTextSummary("  \n\t\u0000  ")).toBe("");
        expect(normalizePlainTextSummary("A".repeat(170), 160)).toBe(`${"A".repeat(157)}...`);
        expect(normalizePlainTextSummary("A".repeat(170), 160)).toHaveLength(160);
        expect(normalizePlainTextSummary("ABCDEF", 3)).toBe("ABC");
    });
});
