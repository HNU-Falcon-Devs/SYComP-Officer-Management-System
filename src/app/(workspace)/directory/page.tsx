import { and, asc, count, desc, eq, ilike, inArray, or } from "drizzle-orm";
import {
    ACCOUNT_STATUSES,
    SYSTEM_ROLES,
    type AccountStatus,
    type SystemRole,
} from "@/config/permissions";
import { getDb } from "@/db";
import { academicTerms, officerAppointments, users } from "@/db/schema";
import { escapeLikePattern } from "@/lib/admin/audit-logs";
import { requireServerAuth } from "@/lib/auth/server";
import {
    DirectoryTable,
    type DirectoryUserItem,
    type TermOption,
} from "@/components/admin/directory-table";

interface DirectoryPageProps {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(raw: string | string[] | undefined): string | undefined {
    return Array.isArray(raw) ? raw[0] : raw;
}

function parseInitialStatusFilter(raw: string | string[] | undefined): AccountStatus | "" {
    const candidate = firstParam(raw);
    if (candidate && (ACCOUNT_STATUSES as readonly string[]).includes(candidate)) {
        return candidate as AccountStatus;
    }
    return "";
}

function parseInitialRoleFilter(raw: string | string[] | undefined): SystemRole | "" {
    const candidate = firstParam(raw);
    if (candidate && (SYSTEM_ROLES as readonly string[]).includes(candidate)) {
        return candidate as SystemRole;
    }
    return "";
}

function parseInitialSearchQuery(raw: string | string[] | undefined): string {
    const candidate = firstParam(raw)?.trim() ?? "";
    return candidate.length <= 100 ? candidate : "";
}

export default async function DirectoryPage({ searchParams }: DirectoryPageProps) {
    const { actor } = await requireServerAuth("directory:view");
    const resolvedSearchParams = await searchParams;
    const initialQ = parseInitialSearchQuery(resolvedSearchParams.q);
    const initialStatusFilter = parseInitialStatusFilter(resolvedSearchParams.status);
    const initialRoleFilter = parseInitialRoleFilter(resolvedSearchParams.role);
    const requestedTermId = firstParam(resolvedSearchParams.termId);

    const conditions = [];
    if (initialQ) {
        const pattern = `%${escapeLikePattern(initialQ)}%`;
        conditions.push(
            or(
                ilike(users.studentIdNumber, pattern),
                ilike(users.fullName, pattern),
                ilike(users.universityEmail, pattern),
            ),
        );
    }
    if (initialStatusFilter) {
        conditions.push(eq(users.accountStatus, initialStatusFilter));
    }
    if (initialRoleFilter) {
        conditions.push(eq(users.systemRole, initialRoleFilter));
    }
    const userWhereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const db = getDb();

    const [termsRows, [{ total }], userRows] = await Promise.all([
        db
            .select({
                id: academicTerms.id,
                code: academicTerms.code,
                status: academicTerms.status,
            })
            .from(academicTerms)
            .orderBy(desc(academicTerms.startDate)),
        db.select({ total: count() }).from(users).where(userWhereClause),
        db
            .select({
                id: users.id,
                studentIdNumber: users.studentIdNumber,
                fullName: users.fullName,
                universityEmail: users.universityEmail,
                systemRole: users.systemRole,
                accountStatus: users.accountStatus,
                statusReason: users.statusReason,
            })
            .from(users)
            .where(userWhereClause)
            .orderBy(asc(users.lastName), asc(users.firstName))
            .limit(25),
    ]);

    const activeTerm = termsRows.find((t) => t.status === "ACTIVE") ?? termsRows[0] ?? null;
    const selectedTerm =
        (requestedTermId ? termsRows.find((t) => t.id === requestedTermId) : undefined) ??
        activeTerm;
    const userIds = userRows.map((u) => u.id);

    const appts =
        selectedTerm && userIds.length > 0
            ? await db
                  .select({
                      userId: officerAppointments.userId,
                      positionTitle: officerAppointments.positionTitle,
                      grantedSystemRole: officerAppointments.grantedSystemRole,
                      isCurrent: officerAppointments.isCurrent,
                  })
                  .from(officerAppointments)
                  .where(
                      and(
                          eq(officerAppointments.academicTermId, selectedTerm.id),
                          inArray(officerAppointments.userId, userIds),
                      ),
                  )
            : [];

    const apptsByUser = new Map<string, DirectoryUserItem["appointments"]>();
    for (const a of appts) {
        const list = apptsByUser.get(a.userId) ?? [];
        list.push({
            positionTitle: a.positionTitle,
            grantedSystemRole: a.grantedSystemRole,
            isCurrent: a.isCurrent,
        });
        apptsByUser.set(a.userId, list);
    }

    const initialItems: DirectoryUserItem[] = userRows.map((u) => ({
        ...u,
        appointments: apptsByUser.get(u.id) ?? [],
    }));

    const termOptions: TermOption[] = termsRows;

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                    Officer &amp; Member Directory
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Search active and historical records by Student ID, name, role, or lifecycle
                    status.
                </p>
            </div>
            <DirectoryTable
                key={`${initialQ}|${initialStatusFilter}|${initialRoleFilter}|${selectedTerm?.id ?? ""}`}
                isSuperAdmin={actor.systemRole === "SUPER_ADMIN"}
                initialItems={initialItems}
                initialTotal={Number(total)}
                terms={termOptions}
                initialTermId={selectedTerm?.id ?? ""}
                initialQ={initialQ}
                initialStatusFilter={initialStatusFilter}
                initialRoleFilter={initialRoleFilter}
            />
        </div>
    );
}
