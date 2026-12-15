import type { ReactElement } from "react";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus } from "@/config/permissions";
import { academicTerms, officerAppointments, users } from "@/db/schema";

const {
    requireServerAuthMock,
    apptsWhereMock,
    countWhereClauses,
    rowsWhereClauses,
    selectMock,
    mockState,
} = vi.hoisted(() => {
    const state = {
        terms: [
            {
                id: "11111111-1111-4111-8111-111111111111",
                code: "AY26-1",
                status: "ACTIVE" as const,
            },
        ],
        total: 1,
        users: [
            {
                id: "22222222-2222-4222-8222-222222222222",
                studentIdNumber: "2024-0001",
                fullName: "Juan Dela Cruz",
                universityEmail: "juan@hnu.edu.ph",
                systemRole: "MEMBER" as const,
                accountStatus: "NEEDS_REVIEW" as AccountStatus,
                statusReason: "Missing from latest masterlist",
            },
        ],
        appts: [] as Array<{
            userId: string;
            positionTitle: string;
            grantedSystemRole: string;
            isCurrent: boolean;
        }>,
    };

    const countWhere: unknown[] = [];
    const rowsWhere: unknown[] = [];
    const apptsWhere = vi.fn(async () => state.appts);

    const select = vi.fn((fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
            if (table === academicTerms) {
                return {
                    orderBy: async () => state.terms,
                };
            }
            if (table === officerAppointments) {
                return {
                    where: apptsWhere,
                };
            }
            if (table === users) {
                if (fields && "total" in fields) {
                    return {
                        where: async (clause: unknown) => {
                            countWhere.push(clause);
                            return [{ total: state.total }];
                        },
                    };
                }
                return {
                    where: (clause: unknown) => {
                        rowsWhere.push(clause);
                        return {
                            orderBy: () => ({
                                limit: async () => state.users,
                            }),
                        };
                    },
                };
            }
            throw new Error("Unexpected table queried in DirectoryPage test");
        },
    }));

    return {
        requireServerAuthMock: vi.fn(),
        apptsWhereMock: apptsWhere,
        countWhereClauses: countWhere,
        rowsWhereClauses: rowsWhere,
        selectMock: select,
        mockState: state,
    };
});

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

vi.mock("@/lib/auth/server", () => ({
    requireServerAuth: requireServerAuthMock,
}));

vi.mock("@/db", () => ({
    getDb: () => ({ select: selectMock }),
}));

import DirectoryPage from "./page";

const pgDialect = new PgDialect();

function expectStatusWhereClause(clause: unknown, expectedStatus: AccountStatus) {
    expect(clause).toBeDefined();
    const compiled = pgDialect.sqlToQuery(clause as SQL);
    expect(compiled.sql).toContain("account_status");
    expect(compiled.params).toEqual([expectedStatus]);
}

function getStatusSelectMarkup(html: string): string {
    const match = html.match(/<select[^>]*aria-label="Filter by account status"[\s\S]*?<\/select>/);
    expect(match).not.toBeNull();
    return match![0];
}

function expectSelectedStatusOption(html: string, expectedValue: AccountStatus | "") {
    const selectMarkup = getStatusSelectMarkup(html);
    const optionPattern = new RegExp(
        `<option\\b(?:[^>]*value="${expectedValue}"[^>]*\\bselected\\b|[^>]*\\bselected\\b[^>]*value="${expectedValue}")`,
    );
    expect(selectMarkup).toMatch(optionPattern);
}

describe("DirectoryPage initial status filter", () => {
    beforeEach(() => {
        requireServerAuthMock.mockReset();
        apptsWhereMock.mockClear();
        selectMock.mockClear();
        countWhereClauses.length = 0;
        rowsWhereClauses.length = 0;
        mockState.total = 1;
        mockState.users = [
            {
                id: "22222222-2222-4222-8222-222222222222",
                studentIdNumber: "2024-0001",
                fullName: "Juan Dela Cruz",
                universityEmail: "juan@hnu.edu.ph",
                systemRole: "MEMBER",
                accountStatus: "NEEDS_REVIEW",
                statusReason: "Missing from latest masterlist",
            },
        ];
        mockState.appts = [];
        requireServerAuthMock.mockResolvedValue({
            actor: { id: "sa-1", systemRole: "SUPER_ADMIN" },
        });
    });

    it("rejects unauthorized callers before querying the database", async () => {
        requireServerAuthMock.mockRejectedValueOnce(new Error("REDIRECT:/portal"));

        await expect(
            DirectoryPage({ searchParams: Promise.resolve({ status: "NEEDS_REVIEW" }) }),
        ).rejects.toThrow("REDIRECT:/portal");

        expect(requireServerAuthMock).toHaveBeenCalledWith("directory:view");
        expect(selectMock).not.toHaveBeenCalled();
    });

    it.each(["NEEDS_REVIEW", "ACTIVE", "DISABLED"] as const)(
        "applies ?status=%s to both server queries, table key, select state, and CSV export link",
        async (status) => {
            mockState.users[0] = {
                ...mockState.users[0],
                accountStatus: status,
            };

            const element = await DirectoryPage({
                searchParams: Promise.resolve({ status }),
            });
            const html = renderToStaticMarkup(element);

            expect(requireServerAuthMock).toHaveBeenCalledWith("directory:view");
            expect(countWhereClauses).toHaveLength(1);
            expect(rowsWhereClauses).toHaveLength(1);
            expectStatusWhereClause(countWhereClauses[0], status);
            expectStatusWhereClause(rowsWhereClauses[0], status);

            const children = (element.props as { children: ReactElement[] }).children;
            const directoryTableElement = children[1];
            expect(directoryTableElement.key).toBe(status);

            expectSelectedStatusOption(html, status);
            expect(html).toContain(
                `href="/api/admin/directory/export?status=${status}&amp;termId=${mockState.terms[0].id}"`,
            );
        },
    );

    it("uses the first value when status is provided as a query array", async () => {
        const element = await DirectoryPage({
            searchParams: Promise.resolve({ status: ["NEEDS_REVIEW", "ACTIVE"] }),
        });
        const html = renderToStaticMarkup(element);

        expectStatusWhereClause(countWhereClauses[0], "NEEDS_REVIEW");
        expectStatusWhereClause(rowsWhereClauses[0], "NEEDS_REVIEW");
        expectSelectedStatusOption(html, "NEEDS_REVIEW");
    });

    it.each([
        {},
        { status: "" },
        { status: "INVALID" },
        { status: "needs_review" },
        { status: ["BOGUS", "ACTIVE"] },
    ])("falls back safely to unfiltered queries and All Statuses for %o", async (params) => {
        const element = await DirectoryPage({
            searchParams: Promise.resolve(params),
        });
        const html = renderToStaticMarkup(element);

        expect(countWhereClauses).toEqual([undefined]);
        expect(rowsWhereClauses).toEqual([undefined]);

        const children = (element.props as { children: ReactElement[] }).children;
        expect(children[1].key).toBe("");

        expectSelectedStatusOption(html, "");
        expect(html).toContain(
            `href="/api/admin/directory/export?termId=${mockState.terms[0].id}"`,
        );
        expect(html).not.toContain("/api/admin/directory/export?status=");
    });

    it("skips appointment lookup on empty ?status=NEEDS_REVIEW results while keeping filter state", async () => {
        mockState.total = 0;
        mockState.users = [];

        const element = await DirectoryPage({
            searchParams: Promise.resolve({ status: "NEEDS_REVIEW" }),
        });
        const html = renderToStaticMarkup(element);

        expectStatusWhereClause(countWhereClauses[0], "NEEDS_REVIEW");
        expectStatusWhereClause(rowsWhereClauses[0], "NEEDS_REVIEW");
        expect(apptsWhereMock).not.toHaveBeenCalled();
        expect(html).toContain("No matching accounts found.");
        expectSelectedStatusOption(html, "NEEDS_REVIEW");
        expect(html).toContain(
            `href="/api/admin/directory/export?status=NEEDS_REVIEW&amp;termId=${mockState.terms[0].id}"`,
        );
    });
});
