import { describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/db";
import { redactAuditState, writeAuditLog } from "./audit";

describe("audit logger & credential redaction", () => {
    it("recursively strips credential keys before storing audit snapshots", () => {
        const redacted = redactAuditState({
            studentIdNumber: "2024-00001",
            password_hash: "scrypt$secret",
            passwordHash: "scrypt$secret",
            tokenHash: "sha256$secret",
            nested: {
                otpSecret: "top-secret",
                cookieValue: "session=xyz",
                status: "ACTIVE",
            },
        });

        expect(redacted).toEqual({
            studentIdNumber: "2024-00001",
            nested: {
                status: "ACTIVE",
            },
        });
    });

    it("tags break_glass: true and validates mandatory break-glass reason", async () => {
        const returning = vi.fn().mockResolvedValue([{ id: "audit-1" }]);
        const values = vi.fn().mockReturnValue({ returning });
        const insert = vi.fn().mockReturnValue({ values });
        const fakeTx = { insert } as unknown as DbExecutor;

        await expect(
            writeAuditLog(fakeTx, {
                actorId: "sa-1",
                action: "CHECKPOINT_STATE_CHANGED",
                entityType: "attendance_checkpoint",
                entityId: "cp-1",
                breakGlass: true,
                reason: "short",
            }),
        ).rejects.toThrow(/10 characters/);

        await writeAuditLog(fakeTx, {
            actorId: "sa-1",
            action: "CHECKPOINT_STATE_CHANGED",
            entityType: "attendance_checkpoint",
            entityId: "cp-1",
            beforeState: { status: "SCHEDULED", token_hash: "hidden" },
            afterState: { status: "OPEN", passwordHash: "hidden" },
            breakGlass: true,
            reason: "Emergency live checkpoint opening approved by VP Internal.",
        });

        expect(values).toHaveBeenCalledWith(
            expect.objectContaining({
                beforeState: { status: "SCHEDULED" },
                afterState: { status: "OPEN", break_glass: true },
                reason: "Emergency live checkpoint opening approved by VP Internal.",
            }),
        );
    });

    it("truncates ipAddress to 45 characters before inserting", async () => {
        const returning = vi.fn().mockResolvedValue([{ id: "audit-2" }]);
        const values = vi.fn().mockReturnValue({ returning });
        const insert = vi.fn().mockReturnValue({ values });
        const fakeTx = { insert } as unknown as DbExecutor;
        const longForwardedFor = "2001:0db8:85a3:0000:0000:8a2e:0370:7334, 198.51.100.1";

        await writeAuditLog(fakeTx, {
            actorId: "sa-1",
            action: "LOGIN_SUCCESS",
            entityType: "user",
            entityId: "u-1",
            ipAddress: longForwardedFor,
        });

        expect(values).toHaveBeenCalledWith(
            expect.objectContaining({
                ipAddress: longForwardedFor.slice(0, 45),
            }),
        );
    });

    it("tags historical_override: true without conflating break_glass and enforces reason length", async () => {
        const returning = vi.fn().mockResolvedValue([{ id: "audit-3" }]);
        const values = vi.fn().mockReturnValue({ returning });
        const insert = vi.fn().mockReturnValue({ values });
        const fakeTx = { insert } as unknown as DbExecutor;

        await expect(
            writeAuditLog(fakeTx, {
                actorId: "exec-1",
                action: "ATTENDANCE_OVERRIDDEN",
                entityType: "attendance_record",
                entityId: "att-1",
                historicalOverride: true,
                reason: "short",
            }),
        ).rejects.toThrow(/10 characters/);

        await writeAuditLog(fakeTx, {
            actorId: "exec-1",
            action: "ATTENDANCE_OVERRIDDEN",
            entityType: "attendance_record",
            entityId: "att-1",
            beforeState: { status: "ABSENT" },
            afterState: { status: "PRESENT" },
            historicalOverride: true,
            reason: "Verified signed physical attendance sheet for completed event.",
        });

        expect(values).toHaveBeenLastCalledWith(
            expect.objectContaining({
                afterState: { status: "PRESENT", historical_override: true },
            }),
        );
        const execAfter = values.mock.calls[0][0].afterState as Record<string, unknown>;
        expect(execAfter).not.toHaveProperty("break_glass");

        await writeAuditLog(fakeTx, {
            actorId: "sa-1",
            action: "ATTENDANCE_OVERRIDDEN",
            entityType: "attendance_record",
            entityId: "att-2",
            beforeState: { status: "ABSENT" },
            afterState: { status: "EXCUSED" },
            historicalOverride: true,
            breakGlass: true,
            reason: "Emergency historical correction authorized by Executive.",
        });

        expect(values).toHaveBeenLastCalledWith(
            expect.objectContaining({
                afterState: {
                    status: "EXCUSED",
                    break_glass: true,
                    historical_override: true,
                },
            }),
        );
    });
});
