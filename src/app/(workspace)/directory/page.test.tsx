import type { ReactElement } from "react";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus, SystemRole } from "@/config/permissions";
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
                status: "ACTIVE" as "DRAFT" | "ACTIVE" | "CLOSED",
            },
            {
                id: "33333333-3333-4333-8333-333333333333",
                code: "AY25-2",
                status: "CLOSED" as "DRAFT" | "ACTIVE" | "CLOSED",
            },
        ],
        total: 1,
        users: [
            {
                id: "22222222-2222-4222-8222-222222222222",
                studentIdNumber: "2024-0001",
                fullName: "Juan Dela Cruz",
                universityEmail: "juan@hnu.edu.ph",
                systemRole: "MEMBER" as SystemRole,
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
    const apptsWhere = vi.fn(async (clause: unknown) => {
        void clause;
        return state.appts;
    });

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

import {
    buildDirectoryHref,
    buildDirectoryQueryParams,
} from "@/components/admin/directory-table";
import DirectoryPage from "./page";

const pgDialect = new PgDialect();

function expectStatusWhereClause(clause: unknown, expectedStatus: AccountStatus) {
    expect(clause).toBeDefined();
    const compiled = pgDialect.sqlToQuery(clause as SQL);
    expect(compiled.sql).toContain("account_status");
    expect(compiled.params).toEqual([expectedStatus]);
}

function expectSelectedOption(html: string, ariaLabel: string, expectedValue: string) {
    const pattern = new RegExp(
        `<select[^>]*aria-label="${ariaLabel}"[\\s\\S]*?<\\/select>`,
    );
    const match = html.match(pattern);
    expect(match).not.toBeNull();
    const selectMarkup = match![0];
    const optionPattern = new RegExp(
        `<option\\b(?:[^>]*value="${expectedValue}"[^>]*\\bselected\\b|[^>]*\\bselected\\b[^>]*value="${expectedValue}")`,
    );
    expect(selectMarkup).toMatch(optionPattern);
}

function expectSelectedStatusOption(html: string, expectedValue: AccountStatus | "") {
    expectSelectedOption(html, "Filter by account status", expectedValue);
}

function expectSelectedRoleOption(html: string, expectedValue: SystemRole | "") {
    expectSelectedOption(html, "Filter by system role", expectedValue);
}

function expectSelectedTermOption(html: string, expectedValue: string) {
    expectSelectedOption(html, "Filter appointments by academic term", expectedValue);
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
            expect(directoryTableElement.key).toBe(`|${status}||${mockState.terms[0].id}`);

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
        expect(children[1].key).toBe(`|||${mockState.terms[0].id}`);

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

    it("hydrates q, role, and non-active termId filters from searchParams and escapes LIKE wildcards", async () => {
        const previousTermId = mockState.terms[1].id;
        const element = await DirectoryPage({
            searchParams: Promise.resolve({
                q: ["  50%_test  ", "ignored"],
                role: "OFFICER",
                termId: previousTermId,
            }),
        });
        const html = renderToStaticMarkup(element);

        const compiledCount = pgDialect.sqlToQuery(countWhereClauses[0] as SQL);
        expect(compiledCount.sql).toContain("ilike");
        expect(compiledCount.sql).toContain("system_role");
        expect(compiledCount.params).toContain("%50\\%\\_test%");
        expect(compiledCount.params).toContain("OFFICER");

        const compiledRows = pgDialect.sqlToQuery(rowsWhereClauses[0] as SQL);
        expect(compiledRows.params).toEqual(compiledCount.params);

        const compiledAppts = pgDialect.sqlToQuery(
            apptsWhereMock.mock.calls[0]?.[0] as SQL,
        );
        expect(compiledAppts.params).toContain(previousTermId);

        const children = (element.props as { children: ReactElement[] }).children;
        expect(children[1].key).toBe(`50%_test||OFFICER|${previousTermId}`);
        expectSelectedRoleOption(html, "OFFICER");
        expectSelectedTermOption(html, previousTermId);
        expect(html).toContain('value="50%_test"');
        expect(html).toContain('maxLength="100"');
        expect(html).toContain(
            `href="/api/admin/directory/export?q=50%25_test&amp;role=OFFICER&amp;termId=${previousTermId}"`,
        );
    });

    it("falls back safely for invalid role, oversized q, and unknown termId", async () => {
        const element = await DirectoryPage({
            searchParams: Promise.resolve({
                q: "a".repeat(101),
                role: "INVALID_ROLE",
                termId: "99999999-9999-4999-8999-999999999999",
            }),
        });
        const html = renderToStaticMarkup(element);

        expect(countWhereClauses).toEqual([undefined]);
        expect(rowsWhereClauses).toEqual([undefined]);
        const compiledAppts = pgDialect.sqlToQuery(
            apptsWhereMock.mock.calls[0]?.[0] as SQL,
        );
        expect(compiledAppts.params).toContain(mockState.terms[0].id);
        expectSelectedRoleOption(html, "");
        expectSelectedTermOption(html, mockState.terms[0].id);
    });

    it("renders General Member only for unappointed MEMBER accounts and em-dash otherwise", async () => {
        mockState.total = 4;
        mockState.users = [
            {
                ...mockState.users[0],
                id: "u-sa",
                studentIdNumber: "ADMIN-0001",
                systemRole: "SUPER_ADMIN",
            },
            {
                ...mockState.users[0],
                id: "u-exec",
                studentIdNumber: "2024-0002",
                systemRole: "EXECUTIVE",
            },
            {
                ...mockState.users[0],
                id: "u-off",
                studentIdNumber: "2024-0003",
                systemRole: "OFFICER",
            },
            {
                ...mockState.users[0],
                id: "u-mem",
                studentIdNumber: "2024-0004",
                systemRole: "MEMBER",
            },
        ];

        const element = await DirectoryPage({
            searchParams: Promise.resolve({}),
        });
        const html = renderToStaticMarkup(element);

        const matchesGeneralMember = html.match(/General Member/g) ?? [];
        const matchesEmDash = html.match(/>—<\/td>/g) ?? [];
        expect(matchesGeneralMember).toHaveLength(1);
        expect(matchesEmDash).toHaveLength(3);
        expect(html).toContain(">4</span> accounts");
    });

    it("uses singular account copy when total is 1", async () => {
        mockState.total = 1;
        const element = await DirectoryPage({
            searchParams: Promise.resolve({}),
        });
        const html = renderToStaticMarkup(element);

        expect(html).toContain(">1</span> account");
        expect(html).not.toContain(">1</span> accounts");
    });
});

describe("directory URL helpers", () => {
    const activeTermId = "11111111-1111-4111-8111-111111111111";
    const historicalTermId = "33333333-3333-4333-8333-333333333333";

    it("omits default active termId from browser href while keeping it for export params", () => {
        const filters = {
            q: "  juan  ",
            status: "ACTIVE" as AccountStatus,
            role: "OFFICER" as SystemRole,
            termId: activeTermId,
            defaultTermId: activeTermId,
        };

        expect(buildDirectoryHref(filters)).toBe("/directory?q=juan&status=ACTIVE&role=OFFICER");
        expect(
            buildDirectoryQueryParams({ ...filters, includeDefaultTerm: true }).toString(),
        ).toBe(`q=juan&status=ACTIVE&role=OFFICER&termId=${activeTermId}`);
    });

    it("preserves historical termId in both browser href and export params", () => {
        const filters = {
            q: "50%_test",
            status: "NEEDS_REVIEW" as AccountStatus,
            role: "MEMBER" as SystemRole,
            termId: historicalTermId,
            defaultTermId: activeTermId,
        };

        const expectedQs = `q=50%25_test&status=NEEDS_REVIEW&role=MEMBER&termId=${historicalTermId}`;
        expect(buildDirectoryHref(filters)).toBe(`/directory?${expectedQs}`);
        expect(
            buildDirectoryQueryParams({ ...filters, includeDefaultTerm: true }).toString(),
        ).toBe(expectedQs);
    });

    it("returns bare /directory with no trailing question mark when filters are cleared", () => {
        expect(
            buildDirectoryHref({
                q: "   ",
                status: "",
                role: "",
                termId: activeTermId,
                defaultTermId: activeTermId,
            }),
        ).toBe("/directory");
        expect(
            buildDirectoryHref({
                q: "",
                status: "",
                role: "",
                termId: "",
                defaultTermId: activeTermId,
            }),
        ).toBe("/directory");
    });
});
