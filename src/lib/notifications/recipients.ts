import { and, eq, inArray, ne, type SQL } from "drizzle-orm";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import type { DbExecutor } from "@/db";
import { users } from "@/db/schema";
import type {
    EligibleRecipient,
    NotificationAudienceScope,
    NotificationVisibility,
} from "./types";
import { sanitizeActionUrl } from "./validation";

export const OFFICER_PLUS_ROLES: readonly SystemRole[] = [
    "OFFICER",
    "EXECUTIVE",
    "SUPER_ADMIN",
];

export function visibilityForAudience(
    audience: NotificationAudienceScope,
): NotificationVisibility {
    return audience === "ALL_MEMBERS" ? "ALL_MEMBERS" : "OFFICERS_ONLY";
}

export function canRoleReadVisibility(
    role: SystemRole,
    visibility: NotificationVisibility,
): boolean {
    return role === "MEMBER" ? visibility === "ALL_MEMBERS" : true;
}

export interface ResolveEligibleRecipientsInput {
    audience: NotificationAudienceScope;
    targetUserIds?: readonly string[];
    excludeActorId?: string | null;
}

export async function resolveEligibleRecipients(
    executor: DbExecutor,
    input: ResolveEligibleRecipientsInput,
): Promise<EligibleRecipient[]> {
    const conditions: SQL[] = [eq(users.accountStatus, "ACTIVE")];

    if (input.audience === "OFFICERS_ONLY") {
        conditions.push(inArray(users.systemRole, [...OFFICER_PLUS_ROLES]));
    } else if (input.audience === "EXECUTIVES_ONLY") {
        conditions.push(eq(users.systemRole, "EXECUTIVE"));
    }

    if (input.targetUserIds !== undefined) {
        const uniqueTargetIds = Array.from(
            new Set(input.targetUserIds.map((id) => id.trim()).filter(Boolean)),
        );
        if (uniqueTargetIds.length === 0) {
            return [];
        }
        conditions.push(inArray(users.id, uniqueTargetIds));
    }

    if (input.excludeActorId) {
        conditions.push(ne(users.id, input.excludeActorId));
    }

    const rows = await executor
        .select({
            id: users.id,
            systemRole: users.systemRole,
        })
        .from(users)
        .where(and(...conditions));

    return rows.map((row) => ({
        userId: row.id,
        systemRole: row.systemRole,
    }));
}

export type NotificationRouteTarget =
    | { kind: "announcement" }
    | { kind: "event"; slug: string; tab?: "overview" | "committees" | "tasks" | "attendance" | "documents" }
    | { kind: "task"; eventSlug?: string | null };

export function resolveNotificationActionUrl(
    role: SystemRole,
    target: NotificationRouteTarget,
): string {
    const fallback = role === "MEMBER" ? ROUTES.portal.home : ROUTES.workspace.dashboard;

    let raw: string;
    if (target.kind === "announcement") {
        raw = role === "MEMBER" ? ROUTES.portal.announcements : ROUTES.workspace.announcements;
    } else if (target.kind === "event") {
        if (role === "MEMBER") {
            raw = ROUTES.portal.calendar;
        } else {
            const base = ROUTES.workspace.eventDetail(target.slug);
            raw = target.tab ? `${base}?tab=${target.tab}` : base;
        }
    } else {
        if (role === "MEMBER") {
            raw = ROUTES.portal.home;
        } else if (target.eventSlug) {
            raw = `${ROUTES.workspace.eventDetail(target.eventSlug)}?tab=tasks`;
        } else {
            raw = ROUTES.workspace.tasks;
        }
    }

    return sanitizeActionUrl(raw, fallback);
}
