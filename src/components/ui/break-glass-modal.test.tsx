import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BreakGlassModal } from "./break-glass-modal";

const props = {
    open: true,
    actionLabel: "SYNTHETIC_OVERRIDE",
    targetLabel: "Synthetic fixture",
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
};

describe("BreakGlassModal structure", () => {
    it("gives each mounted dialog and reason input its own accessible identity", () => {
        const html = renderToStaticMarkup(
            <>
                <BreakGlassModal {...props} />
                <BreakGlassModal {...props} />
            </>,
        );
        const titleIds = Array.from(
            html.matchAll(/aria-labelledby="([^"]+)"/g),
            (match) => match[1],
        );
        const reasonIds = Array.from(
            html.matchAll(/<label[^>]*for="([^"]+)"/g),
            (match) => match[1],
        );
        expect(new Set(titleIds).size).toBe(2);
        expect(new Set(reasonIds).size).toBe(2);
        for (const id of [...titleIds, ...reasonIds]) expect(html).toContain(`id="${id}"`);
    });
    it("does not render a closed modal and disables submission during an override", () => {
        expect(renderToStaticMarkup(<BreakGlassModal {...props} open={false} />)).toBe("");
        const html = renderToStaticMarkup(<BreakGlassModal {...props} submitting />);
        expect(html).toContain("Applying Override...");
        expect(html).toMatch(/<textarea[^>]*disabled=""/);
        expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    });
});
