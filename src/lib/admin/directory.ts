import { and, eq, ilike, or, type SQL } from "drizzle-orm";
import type { AccountStatus, SystemRole } from "@/config/permissions";
import { users } from "@/db/schema";
import { escapeLikePattern } from "@/lib/admin/audit-logs";

export interface DirectoryUserFilter {
    q?: string;
    status?: AccountStatus | "";
    role?: SystemRole | "";
}

export function buildDirectoryUserWhere(filter: DirectoryUserFilter): SQL | undefined {
    const conditions: SQL[] = [];
    const trimmedQ = filter.q?.trim();

    if (trimmedQ) {
        const pattern = `%${escapeLikePattern(trimmedQ)}%`;
        const searchExpr = or(
            ilike(users.studentIdNumber, pattern),
            ilike(users.fullName, pattern),
            ilike(users.universityEmail, pattern),
        );
        if (searchExpr) {
            conditions.push(searchExpr);
        }
    }

    if (filter.status) {
        conditions.push(eq(users.accountStatus, filter.status));
    }

    if (filter.role) {
        conditions.push(eq(users.systemRole, filter.role));
    }

    return conditions.length > 0 ? and(...conditions) : undefined;
}
