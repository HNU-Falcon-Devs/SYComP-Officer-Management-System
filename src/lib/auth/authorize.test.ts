import { describe, expect, it, vi } from "vitest";
import type { AccountStatus, Permission, SystemRole } from "@/config/permissions";
import { AuthorizationError, authorize, type AuthorizeResourceContext } from "./authorize";
import { toSafeUserDto, toSessionActorDto } from "./dto";

function makeActor(overrides?: Partial<{
    id: string;
    systemRole: SystemRole;
    accountStatus: AccountStatus;
}>) {
    return {
        id: overrides?.id ?? "00000000-0000-0000-0000-000000000001",
        studentIdNumber: "2024-00001",
        firstName: "Test",
        middleName: null,
        lastName: "User",
        fullName: "Test User",
        universityEmail: "test.user@hnu.edu.ph",
        emailVerifiedAt: new Date("2026-08-01T00:00:00Z"),
        mustChangePassword: false,
        systemRole: overrides?.systemRole ?? "MEMBER",
        accountStatus: overrides?.accountStatus ?? "ACTIVE",
        statusReason: null,
        lastLoginAt: new Date("2026-08-02T00:00:00Z"),
    };
}

const termContext = { academicTermId: "term-1", termStatus: "ACTIVE" } as const;
const eventContext = { ...termContext, eventStatus: "PUBLISHED" } as const;
const meetingContext = { ...termContext, meetingStatus: "SCHEDULED" } as const;

describe("authorize() 6-stage RBAC pipeline", () => {
    it("rejects missing session with 401", async () => {
        await expect(authorize({ actor: null }, "portal" as never)).rejects.toThrow();
        await expect(authorize({ actor: null }, "attendance:self:view")).rejects.toMatchObject({
            status: 401,
            code: "UNAUTHENTICATED",
        });
    });

    it("revokes sessions and returns 403 for DISABLED and NEEDS_REVIEW accounts (SEC-TEST-05)", async () => {
        const revokeAllUserSessions = vi.fn().mockResolvedValue(undefined);

        for (const accountStatus of ["DISABLED", "NEEDS_REVIEW"] as const) {
            await expect(
                authorize(
                    { actor: makeActor({ systemRole: "EXECUTIVE", accountStatus }) },
                    "event:public:view",
                    {},
                    { revokeAllUserSessions },
                ),
            ).rejects.toMatchObject({ status: 403, code: "ACCOUNT_HOLD" });
        }

        expect(revokeAllUserSessions).toHaveBeenCalledTimes(2);
    });

    it("enforces strict MEMBER isolation & IDOR protection (SEC-TEST-01)", async () => {
        const member = makeActor({ id: "member-1", systemRole: "MEMBER" });

        for (const perm of [
            "meeting:view",
            "event:draft:view",
            "committee:manage",
            "document:view",
            "audit_log:view",
            "checkpoint:manage",
        ] as const) {
            await expect(authorize({ actor: member }, perm)).rejects.toMatchObject({
                status: 403,
            });
        }

        await expect(
            authorize({ actor: member }, "attendance:self:view", { targetUserId: "member-2" }),
        ).rejects.toMatchObject({ status: 403, code: "IDOR_FORBIDDEN" });

        const ok = await authorize({ actor: member }, "attendance:self:view", {
            targetUserId: "member-1",
        });
        expect(ok.actor.id).toBe("member-1");
    });

    it("prevents OFFICER privilege escalation and enforces contextual Committee Head boundary (SEC-TEST-02 & 03)", async () => {
        const officer = makeActor({ id: "officer-1", systemRole: "OFFICER" });

        for (const perm of [
            "event:review:decide",
            "event:lifecycle:manage",
            "committee:manage",
            "checkpoint:manage",
            "announcement:publish",
            "appointment:manage",
        ] as const) {
            await expect(authorize({ actor: officer }, perm)).rejects.toMatchObject({
                status: 403,
            });
        }

        const isCommitteeHead = vi.fn(async (_uid: string, cid: string) => cid === "committee-a");

        for (const perm of ["committee:members:manage", "task:committee:manage", "task:review:complete"] as const) {
            await expect(
                authorize(
                    { actor: officer },
                    perm,
                    { ...eventContext, committeeId: "committee-a" },
                    { isCommitteeHead },
                ),
            ).rejects.toMatchObject({ status: 403, code: "COMMITTEE_HEAD_REQUIRED" });
        }
        expect(isCommitteeHead).not.toHaveBeenCalled();

        await expect(
            authorize(
                { actor: officer },
                "task:committee:manage",
                { ...eventContext, eventId: "event-1", committeeId: "committee-b" },
                { isCommitteeHead },
            ),
        ).rejects.toMatchObject({ status: 403, code: "COMMITTEE_HEAD_REQUIRED" });
        expect(isCommitteeHead).toHaveBeenCalledWith(
            officer.id,
            "committee-b",
            termContext.academicTermId,
            "event-1",
        );

        const allowed = await authorize(
            { actor: officer },
            "task:committee:manage",
            { ...eventContext, eventId: "event-1", committeeId: "committee-a" },
            { isCommitteeHead },
        );
        expect(allowed.actor.systemRole).toBe("OFFICER");
        expect(isCommitteeHead).toHaveBeenLastCalledWith(
            officer.id,
            "committee-a",
            termContext.academicTermId,
            "event-1",
        );

        const isTaskAssignee = vi.fn(async () => true);
        await expect(
            authorize(
                { actor: officer },
                "task:assignee:progress",
                { ...eventContext, taskId: "task-1" },
                { isTaskAssignee },
            ),
        ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
        expect(isTaskAssignee).not.toHaveBeenCalled();

        await authorize(
            { actor: officer },
            "task:assignee:progress",
            { ...eventContext, eventId: "event-1", taskId: "task-1" },
            { isTaskAssignee },
        );
        expect(isTaskAssignee).toHaveBeenLastCalledWith(
            officer.id,
            "task-1",
            termContext.academicTermId,
            "event-1",
        );

        await authorize(
            { actor: officer },
            "task:assignee:progress",
            { ...termContext, eventStatus: null, taskId: "task-2" },
            { isTaskAssignee },
        );
        expect(isTaskAssignee).toHaveBeenLastCalledWith(
            officer.id,
            "task-2",
            termContext.academicTermId,
            null,
        );
    });

    it("blocks OFFICER from scanning active Officer/Executive or non-ACTIVE targets (SEC-TEST-04 / BR-ATT-05)", async () => {
        const officer = makeActor({ id: "officer-1", systemRole: "OFFICER" });
        const exec = makeActor({ id: "exec-1", systemRole: "EXECUTIVE" });

        await expect(
            authorize({ actor: officer }, "attendance:scan", {
                ...eventContext,
                targetUserId: "officer-2",
                targetSystemRole: "OFFICER",
                targetAccountStatus: "ACTIVE",
            }),
        ).rejects.toMatchObject({ status: 403, code: "OFFICER_SCAN_RESTRICTED" });

        await expect(
            authorize({ actor: exec }, "attendance:scan", {
                ...eventContext,
                targetUserId: "member-2",
                targetSystemRole: "MEMBER",
                targetAccountStatus: "DISABLED",
            }),
        ).rejects.toMatchObject({ status: 403, code: "TARGET_ACCOUNT_HOLD" });

        const scanOk = await authorize({ actor: officer }, "attendance:scan", {
            ...eventContext,
            targetUserId: "member-1",
            targetSystemRole: "MEMBER",
            targetAccountStatus: "ACTIVE",
        }, { isTargetActiveOfficer: async () => false });
        expect(scanOk.isBreakGlass).toBe(false);
    });

    it("enforces SUPER_ADMIN Break-Glass on active operational records and blocks permanent locks (SEC-TEST-08 / BR-SYS-05)", async () => {
        const superAdmin = makeActor({ id: "sa-1", systemRole: "SUPER_ADMIN" });
        const exec = makeActor({ id: "exec-1", systemRole: "EXECUTIVE" });
        const officer = makeActor({ id: "off-1", systemRole: "OFFICER" });
        const validBgReason = "President unavailable during live event check-in.";

        await expect(authorize({ actor: superAdmin }, "checkpoint:manage")).rejects.toMatchObject({
            status: 400,
            code: "BREAK_GLASS_REASON_REQUIRED",
        });

        await expect(
            authorize({ actor: superAdmin, breakGlass: true, reason: "too short" }, "checkpoint:manage"),
        ).rejects.toMatchObject({ status: 400, code: "BREAK_GLASS_REASON_REQUIRED" });

        const bgActiveAllowed = await authorize(
            { actor: superAdmin, breakGlass: true, reason: validBgReason },
            "checkpoint:manage",
            eventContext,
        );
        expect(bgActiveAllowed).toMatchObject({ isBreakGlass: true, isHistoricalOverride: false });

        await expect(
            authorize({ actor: exec }, "checkpoint:manage", { ...eventContext, eventStatus: "COMPLETED" }),
        ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });

        // Permanent non-overridable locks block even SUPER_ADMIN with breakGlass: true + valid reason
        const permanentLockCases: [Permission, AuthorizeResourceContext, { hasActiveAppointment?: () => Promise<boolean> }?][] = [
            // CLOSED term
            ["term:manage", { academicTermId: "term-1", termStatus: "CLOSED" }],
            ["appointment:manage", { academicTermId: "term-1", termStatus: "CLOSED" }],
            ["masterlist:import", { academicTermId: "term-1", termStatus: "CLOSED" }],
            ["event:proposal:create", { academicTermId: "term-1", termStatus: "CLOSED" }],
            ["event:proposal:create", { academicTermId: "term-1", termStatus: "CLOSED" }, { hasActiveAppointment: async () => true }],
            ["document:upload", { academicTermId: "term-1", termStatus: "CLOSED", eventStatus: null, meetingStatus: null }],
            ["announcement:publish", { academicTermId: "term-1", termStatus: "CLOSED", eventStatus: null }],
            // COMPLETED event
            ["event:lifecycle:manage", { ...eventContext, eventStatus: "COMPLETED" }],
            ["committee:manage", { ...eventContext, eventStatus: "COMPLETED" }],
            ["task:committee:manage", { ...eventContext, eventStatus: "COMPLETED" }],
            ["task:general:manage", { ...eventContext, eventStatus: "COMPLETED" }],
            ["checkpoint:manage", { ...eventContext, eventStatus: "COMPLETED" }],
            [
                "attendance:scan",
                {
                    ...eventContext,
                    eventStatus: "COMPLETED",
                    targetUserId: "member-1",
                    targetSystemRole: "MEMBER",
                    targetAccountStatus: "ACTIVE",
                },
            ],
            ["document:upload", { ...eventContext, eventStatus: "COMPLETED", meetingStatus: null }],
            ["document:approve", { ...eventContext, eventStatus: "COMPLETED", meetingStatus: null }],
            // REJECTED event
            ["event:proposal:edit", { ...eventContext, eventStatus: "REJECTED" }],
            ["event:review:decide", { ...eventContext, eventStatus: "REJECTED" }],
            ["event:lifecycle:manage", { ...eventContext, eventStatus: "REJECTED" }],
            ["attendance:override", { ...eventContext, eventStatus: "REJECTED" }],
            // COMPLETED / CANCELLED meeting
            ["meeting:manage", { ...meetingContext, meetingStatus: "COMPLETED" }],
            ["meeting:minutes:edit", { ...meetingContext, meetingStatus: "COMPLETED" }],
            ["checkpoint:manage", { ...meetingContext, meetingStatus: "COMPLETED" }],
            [
                "attendance:scan",
                {
                    ...meetingContext,
                    meetingStatus: "COMPLETED",
                    targetUserId: "member-1",
                    targetSystemRole: "MEMBER",
                    targetAccountStatus: "ACTIVE",
                },
            ],
            ["meeting:manage", { ...meetingContext, meetingStatus: "CANCELLED" }],
            ["meeting:minutes:edit", { ...meetingContext, meetingStatus: "CANCELLED" }],
            ["checkpoint:manage", { ...meetingContext, meetingStatus: "CANCELLED" }],
            [
                "attendance:scan",
                {
                    ...meetingContext,
                    meetingStatus: "CANCELLED",
                    targetUserId: "member-1",
                    targetSystemRole: "MEMBER",
                    targetAccountStatus: "ACTIVE",
                },
            ],
            ["attendance:override", { ...meetingContext, meetingStatus: "CANCELLED" }],
        ];

        for (const [permission, resource, deps] of permanentLockCases) {
            await expect(
                authorize(
                    { actor: superAdmin, breakGlass: true, reason: "Authorized emergency archival correction." },
                    permission,
                    resource,
                    deps,
                ),
            ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
        }

        // Verify OFFICER is also blocked on active vs completed with 403/409 appropriately
        await expect(
            authorize({ actor: officer }, "event:proposal:edit", {
                ...eventContext,
                eventStatus: "REJECTED",
                ownerUserId: officer.id,
            }),
        ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
    });

    it("allows allowlisted historical attendance:override on COMPLETED/CLOSED records for EXECUTIVE and SUPER_ADMIN BG, but blocks REJECTED/CANCELLED", async () => {
        const superAdmin = makeActor({ id: "sa-1", systemRole: "SUPER_ADMIN" });
        const exec = makeActor({ id: "exec-1", systemRole: "EXECUTIVE" });
        const officer = makeActor({ id: "off-1", systemRole: "OFFICER" });
        const member = makeActor({ id: "mem-1", systemRole: "MEMBER" });
        const validReason = "Late attendance sheet verified by committee head.";

        // Active record override does not mark isHistoricalOverride
        await expect(
            authorize({ actor: exec, reason: validReason }, "attendance:override", eventContext),
        ).resolves.toMatchObject({ isBreakGlass: false, isHistoricalOverride: false, reason: validReason });

        await expect(
            authorize({ actor: exec }, "attendance:override", {
                ...eventContext,
                eventStatus: "COMPLETED",
            }),
        ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });

        await expect(
            authorize({ actor: exec, reason: "short" }, "attendance:override", {
                ...meetingContext,
                meetingStatus: "COMPLETED",
            }),
        ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });

        await expect(
            authorize({ actor: exec, reason: validReason }, "attendance:override", {
                ...eventContext,
                eventStatus: "COMPLETED",
            }),
        ).resolves.toMatchObject({ isBreakGlass: false, isHistoricalOverride: true, reason: validReason });

        await expect(
            authorize({ actor: exec, reason: validReason }, "attendance:override", {
                ...eventContext,
                termStatus: "CLOSED",
                eventStatus: "COMPLETED",
            }),
        ).resolves.toMatchObject({ isBreakGlass: false, isHistoricalOverride: true, reason: validReason });

        await expect(
            authorize({ actor: exec, reason: validReason }, "attendance:override", {
                ...meetingContext,
                meetingStatus: "COMPLETED",
            }),
        ).resolves.toMatchObject({ isBreakGlass: false, isHistoricalOverride: true, reason: validReason });

        // SUPER_ADMIN break-glass on allowlisted historical attendance:override
        await expect(
            authorize({ actor: superAdmin }, "attendance:override", {
                ...eventContext,
                eventStatus: "COMPLETED",
            }),
        ).rejects.toMatchObject({ status: 400, code: "BREAK_GLASS_REASON_REQUIRED" });

        await expect(
            authorize(
                { actor: superAdmin, breakGlass: true, reason: "short" },
                "attendance:override",
                { ...meetingContext, termStatus: "CLOSED", meetingStatus: "COMPLETED" },
            ),
        ).rejects.toMatchObject({ status: 400, code: "BREAK_GLASS_REASON_REQUIRED" });

        await expect(
            authorize(
                { actor: superAdmin, breakGlass: true, reason: validReason },
                "attendance:override",
                { ...eventContext, termStatus: "CLOSED", eventStatus: "COMPLETED" },
            ),
        ).resolves.toMatchObject({ isBreakGlass: true, isHistoricalOverride: true, reason: validReason });

        await expect(
            authorize(
                { actor: superAdmin, breakGlass: true, reason: validReason },
                "attendance:override",
                { ...meetingContext, meetingStatus: "COMPLETED" },
            ),
        ).resolves.toMatchObject({ isBreakGlass: true, isHistoricalOverride: true, reason: validReason });

        // OFFICER and MEMBER remain forbidden
        for (const nonExec of [officer, member]) {
            await expect(
                authorize({ actor: nonExec, reason: validReason }, "attendance:override", {
                    ...eventContext,
                    eventStatus: "COMPLETED",
                }),
            ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
        }

        // Permanent locks on REJECTED / CANCELLED block both EXECUTIVE and SUPER_ADMIN BG
        for (const lockedResource of [
            { ...eventContext, eventStatus: "REJECTED" as const },
            { ...meetingContext, meetingStatus: "CANCELLED" as const },
        ]) {
            await expect(
                authorize({ actor: exec, reason: validReason }, "attendance:override", lockedResource),
            ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
            await expect(
                authorize(
                    { actor: superAdmin, breakGlass: true, reason: validReason },
                    "attendance:override",
                    lockedResource,
                ),
            ).rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
        }
    });

    it.each(["SUPER_ADMIN", "EXECUTIVE", "OFFICER", "MEMBER"] as const)(
        "enforces self-service identity for %s",
        async (systemRole) => {
            const actor = makeActor({ systemRole });
            for (const permission of ["account:self:update", "attendance:self:view"] as const) {
                await expect(authorize({ actor }, permission)).rejects.toMatchObject({ status: 403 });
                await expect(authorize({ actor }, permission, { targetUserId: "other" }))
                    .rejects.toMatchObject({ status: 403, code: "IDOR_FORBIDDEN" });
                await expect(authorize({ actor }, permission, { targetUserId: actor.id }))
                    .resolves.toMatchObject({ actor: { id: actor.id } });
            }
        },
    );

    it("requires complete appointment context for officer minutes edits", async () => {
        const actor = makeActor({ systemRole: "OFFICER" });
        const active = vi.fn(async () => true);
        for (const resource of [{}, { meetingStatus: "SCHEDULED" }, termContext] as AuthorizeResourceContext[]) {
            await expect(authorize({ actor }, "meeting:minutes:edit", resource, { hasActiveAppointment: active }))
                .rejects.toMatchObject({ status: 403 });
        }
        expect(active).not.toHaveBeenCalled();
        await expect(authorize({ actor }, "meeting:minutes:edit", meetingContext))
            .rejects.toMatchObject({ status: 403, code: "INACTIVE_APPOINTMENT" });
        await expect(authorize({ actor }, "meeting:minutes:edit", meetingContext, {
            hasActiveAppointment: async () => false,
        })).rejects.toMatchObject({ status: 403, code: "INACTIVE_APPOINTMENT" });
        await expect(authorize({ actor }, "meeting:minutes:edit", meetingContext, {
            hasActiveAppointment: active,
        })).resolves.toMatchObject({ isBreakGlass: false });
        expect(active).toHaveBeenCalledWith(actor.id, termContext.academicTermId);
    });

    it("requires complete attendance target context and officer verification", async () => {
        const actor = makeActor({ systemRole: "OFFICER" });
        const target = {
            ...eventContext,
            targetUserId: "member-1",
            targetSystemRole: "MEMBER",
            targetAccountStatus: "ACTIVE",
        } as const;
        const verify = vi.fn(async () => false);
        for (const key of ["targetUserId", "targetSystemRole", "targetAccountStatus", "academicTermId", "termStatus", "eventStatus"] as const) {
            await expect(authorize({ actor }, "attendance:scan", { ...target, [key]: undefined }, {
                isTargetActiveOfficer: verify,
            })).rejects.toMatchObject({ status: 403 });
        }
        expect(verify).not.toHaveBeenCalled();
        await expect(authorize({ actor }, "attendance:scan", target))
            .rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor }, "attendance:scan", target, {
            isTargetActiveOfficer: async () => true,
        })).rejects.toMatchObject({ status: 403, code: "OFFICER_SCAN_RESTRICTED" });
        await expect(authorize({ actor }, "attendance:scan", target, { isTargetActiveOfficer: verify }))
            .resolves.toMatchObject({ isBreakGlass: false });
        expect(verify).toHaveBeenCalledWith(target.targetUserId, termContext.academicTermId);

        const executive = makeActor({ systemRole: "EXECUTIVE" });
        for (const targetAccountStatus of ["DISABLED", "NEEDS_REVIEW"] as const) {
            await expect(authorize({ actor: executive }, "attendance:scan", { ...target, targetAccountStatus }))
                .rejects.toMatchObject({ status: 403, code: "TARGET_ACCOUNT_HOLD" });
        }
        await expect(authorize({ actor: executive }, "attendance:scan", { ...target, targetAccountStatus: undefined }))
            .rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor: executive }, "attendance:scan", target))
            .resolves.toMatchObject({ isBreakGlass: false });
    });

    it("requires the applicable lifecycle context without inventing an absent parent", async () => {
        const actor = makeActor({ systemRole: "EXECUTIVE" });
        const cases: [Permission, AuthorizeResourceContext][] = [
            ["event:proposal:create", termContext],
            ["event:proposal:edit", eventContext],
            ["event:review:comment", eventContext],
            ["event:review:decide", eventContext],
            ["event:lifecycle:manage", eventContext],
            ["committee:manage", eventContext],
            ["committee:members:manage", eventContext],
            ["task:committee:manage", eventContext],
            ["task:general:manage", { ...termContext, eventStatus: null }],
            ["task:assignee:progress", eventContext],
            ["task:review:complete", { ...termContext, eventStatus: null }],
            ["meeting:manage", { ...termContext, meetingStatus: null }],
            ["meeting:minutes:edit", meetingContext],
            ["checkpoint:manage", eventContext],
            ["attendance:override", meetingContext],
            ["document:upload", { ...termContext, eventStatus: null, meetingStatus: null }],
            ["document:approve", { ...eventContext, meetingStatus: null }],
            ["announcement:draft", { ...termContext, eventStatus: null }],
            ["announcement:publish", eventContext],
        ];
        for (const [permission, resource] of cases) {
            await expect(authorize({ actor }, permission)).rejects.toMatchObject({ status: 403 });
            for (const key of Object.keys(resource) as (keyof AuthorizeResourceContext)[]) {
                await expect(authorize({ actor }, permission, { ...resource, [key]: undefined }))
                    .rejects.toMatchObject({ status: 403 });
            }
            await expect(authorize({ actor }, permission, resource)).resolves.toMatchObject({ isBreakGlass: false });
        }
        await expect(authorize({ actor }, "checkpoint:manage", { ...eventContext, meetingStatus: "SCHEDULED" }))
            .rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor }, "checkpoint:manage", { ...eventContext, meetingId: "meeting-1" }))
            .rejects.toMatchObject({ status: 403 });
        await expect(
            authorize({ actor }, "attendance:scan", {
                ...eventContext,
                meetingId: "meeting-1",
                targetUserId: "member-1",
                targetSystemRole: "MEMBER",
                targetAccountStatus: "ACTIVE",
            }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
            authorize({ actor, reason: "Late attendance sheet verified by committee head." }, "attendance:override", {
                ...eventContext,
                meetingId: "meeting-1",
            }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor }, "task:general:manage", { ...termContext, eventId: "event-1", eventStatus: null }))
            .rejects.toMatchObject({ status: 403 });
        const superAdmin = makeActor({ systemRole: "SUPER_ADMIN" });
        for (const permission of ["masterlist:import", "appointment:manage"] as const) {
            await expect(authorize({ actor: superAdmin }, permission)).rejects.toMatchObject({ status: 403 });
            await expect(authorize({ actor: superAdmin }, permission, termContext))
                .resolves.toMatchObject({ isBreakGlass: false });
        }
        await expect(authorize({ actor: superAdmin }, "term:manage")).rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor: superAdmin }, "term:manage", { termStatus: null }))
            .resolves.toMatchObject({ isBreakGlass: false });
        await expect(authorize({ actor: superAdmin }, "term:manage", termContext))
            .resolves.toMatchObject({ isBreakGlass: false });
        await expect(authorize({ actor: superAdmin }, "term:manage", { academicTermId: "term-1", termStatus: null }))
            .rejects.toMatchObject({ status: 403 });
        const bg = { actor: superAdmin, breakGlass: true, reason: "Authorized emergency intervention" };
        await expect(authorize(bg, "checkpoint:manage")).rejects.toMatchObject({ status: 403 });
        await expect(authorize({ actor }, "attendance:override", { ...eventContext, termStatus: "CLOSED" }))
            .rejects.toMatchObject({ status: 409, code: "RESOURCE_LOCKED" });
        await expect(authorize({ actor, reason: "Authorized historical correction" }, "attendance:override", {
            ...eventContext, termStatus: "CLOSED",
        })).resolves.toMatchObject({ isBreakGlass: false, isHistoricalOverride: true });
        await expect(authorize({ actor }, "event:workspace:view")).resolves.toMatchObject({ isBreakGlass: false });
    });

    it("never exposes passwordHash or tokenHash in SafeUserDto / SessionActorDto", () => {
        const raw = {
            ...makeActor(),
            passwordHash: "scrypt$16384$8$1$abc$def",
            tokenHash: "deadbeef",
        };
        const safeUser = toSafeUserDto(raw);
        const sessionActor = toSessionActorDto(raw);

        expect(JSON.stringify(safeUser)).not.toContain("passwordHash");
        expect(JSON.stringify(safeUser)).not.toContain("tokenHash");
        expect(JSON.stringify(sessionActor)).not.toContain("passwordHash");
        expect(JSON.stringify(sessionActor)).not.toContain("tokenHash");
        expect(AuthorizationError).toBeDefined();
    });
});
