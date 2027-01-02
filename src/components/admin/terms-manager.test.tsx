import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

import { TermsManager, type TermDto } from "./terms-manager";

function makeTerm(overrides: Partial<TermDto> = {}): TermDto {
    return {
        id: "term-1",
        code: "AY2026-2027-S1",
        name: "AY 2026-2027 - 1st Sem",
        startDate: "2026-08-01",
        endDate: "2026-12-31",
        status: "ACTIVE",
        appointmentCount: 3,
        ...overrides,
    };
}

describe("TermsManager overdue active term warning", () => {
    it("renders a non-blocking amber banner and badge for SUPER_ADMIN when active term is past endDate", () => {
        const html = renderToStaticMarkup(
            <TermsManager
                isSuperAdmin={true}
                todayManilaDate="2027-01-01"
                initialTerms={[makeTerm()]}
                initialSelectedTermId="term-1"
                initialAppointments={[]}
                activeUsers={[]}
            />,
        );

        expect(html).toContain('role="status"');
        expect(html).toContain("Active term has passed its end date");
        expect(html).toContain("Past end date");
        expect(html).toContain("AY2026-2027-S1");
        expect(html).toContain("2026-12-31");
        expect(html).toContain("Create and activate the next academic term when ready");
        expect(html).toContain("Create Draft Term");
    });

    it("renders executive-appropriate guidance when active term is past endDate", () => {
        const html = renderToStaticMarkup(
            <TermsManager
                isSuperAdmin={false}
                todayManilaDate="2027-01-01"
                initialTerms={[makeTerm()]}
                initialSelectedTermId="term-1"
                initialAppointments={[]}
                activeUsers={[]}
            />,
        );

        expect(html).toContain("Active term has passed its end date");
        expect(html).toContain("Contact a Super Admin when ready to roll over");
        expect(html).not.toContain("Create and activate the next academic term");
    });

    it("hides the overdue warning on the inclusive endDate, before endDate, or when no ACTIVE term exists", () => {
        const onEndDateHtml = renderToStaticMarkup(
            <TermsManager
                isSuperAdmin={true}
                todayManilaDate="2026-12-31"
                initialTerms={[makeTerm()]}
                initialSelectedTermId="term-1"
                initialAppointments={[]}
                activeUsers={[]}
            />,
        );
        expect(onEndDateHtml).not.toContain("Active term has passed its end date");
        expect(onEndDateHtml).not.toContain("Past end date");

        const beforeEndDateHtml = renderToStaticMarkup(
            <TermsManager
                isSuperAdmin={true}
                todayManilaDate="2026-12-01"
                initialTerms={[makeTerm()]}
                initialSelectedTermId="term-1"
                initialAppointments={[]}
                activeUsers={[]}
            />,
        );
        expect(beforeEndDateHtml).not.toContain("Active term has passed its end date");

        const draftOnlyHtml = renderToStaticMarkup(
            <TermsManager
                isSuperAdmin={true}
                todayManilaDate="2027-01-01"
                initialTerms={[makeTerm({ status: "DRAFT" })]}
                initialSelectedTermId="term-1"
                initialAppointments={[]}
                activeUsers={[]}
            />,
        );
        expect(draftOnlyHtml).not.toContain("Active term has passed its end date");
    });
});
