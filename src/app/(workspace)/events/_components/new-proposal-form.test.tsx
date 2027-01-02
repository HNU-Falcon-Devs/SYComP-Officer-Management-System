import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

import { NewProposalForm } from "./new-proposal-form";

describe("NewProposalForm active term window display", () => {
    it("displays active term startDate and endDate when provided", () => {
        const html = renderToStaticMarkup(
            <NewProposalForm
                activeTerm={{
                    id: "term-1",
                    code: "AY2026-2027-S1",
                    name: "AY 2026-2027 - 1st Sem",
                    status: "ACTIVE",
                    startDate: "2026-08-01",
                    endDate: "2026-12-31",
                }}
                documentTypes={[]}
                maxUploadSizeBytes={15_728_640}
                requiresBreakGlass={false}
            />,
        );

        expect(html).toContain("AY2026-2027-S1");
        expect(html).toContain("2026-08-01");
        expect(html).toContain("2026-12-31");
        expect(html).not.toContain("Outside active term window:");
    });

    it("renders cleanly when activeTerm lacks date bounds", () => {
        const html = renderToStaticMarkup(
            <NewProposalForm
                activeTerm={{
                    id: "term-1",
                    code: "AY2026-2027-S1",
                    name: "AY 2026-2027 - 1st Sem",
                    status: "ACTIVE",
                }}
                documentTypes={[]}
                maxUploadSizeBytes={15_728_640}
                requiresBreakGlass={false}
            />,
        );

        expect(html).toContain("AY2026-2027-S1");
        expect(html).not.toContain("undefined");
        expect(html).not.toContain("Outside active term window:");
    });

    it("renders the no-active-term fallback when activeTerm is null", () => {
        const html = renderToStaticMarkup(
            <NewProposalForm
                activeTerm={null}
                documentTypes={[]}
                maxUploadSizeBytes={15_728_640}
                requiresBreakGlass={false}
            />,
        );

        expect(html).toContain("No Active Academic Term Configured");
    });
});
