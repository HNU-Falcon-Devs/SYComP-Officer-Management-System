import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeRichTextDisplay, parseAllowlistedHtml } from "./meeting-rich-text-editor";

describe("SafeRichTextDisplay / parseAllowlistedHtml", () => {
    it("preserves bare < characters alongside comparisons while keeping safe tags", () => {
        const html = "<p>Budget < 500 and variance <5% while a < b && c > d.</p>";
        const nodes = parseAllowlistedHtml(html);
        expect(nodes).toHaveLength(1);

        const rendered = renderToStaticMarkup(
            createElement(SafeRichTextDisplay, { html, emptyLabel: "None" }),
        );
        expect(rendered).toContain("Budget &lt; 500");
        expect(rendered).toContain("variance &lt;5%");
        expect(rendered).toContain("a &lt; b &amp;&amp; c &gt; d.");
    });

    it("strips unsafe tags, script blocks, event handlers, and javascript: links", () => {
        const html =
            '<p>Notes < 10<script>alert(1)</script><img src="x" onerror="alert(2)"> <a href="javascript:alert(3)" onclick="x()">bad</a> <a href="https://hnu.edu.ph">HNU</a></p>';
        const rendered = renderToStaticMarkup(
            createElement(SafeRichTextDisplay, { html, emptyLabel: "None" }),
        );

        expect(rendered).toContain("Notes &lt; 10");
        expect(rendered).not.toContain("<script");
        expect(rendered).not.toContain("alert(1)");
        expect(rendered).not.toContain("<img");
        expect(rendered).not.toContain("onerror");
        expect(rendered).not.toContain("javascript:");
        expect(rendered).not.toContain("onclick");
        expect(rendered).toContain('href="https://hnu.edu.ph/"');
        expect(rendered).toContain(">HNU</a>");
    });

    it("does not allow malformed leading < inside tag attributes to smuggle script blocks", () => {
        const html = "<p <script>alert(9)</script>Safe text</p>";
        const rendered = renderToStaticMarkup(
            createElement(SafeRichTextDisplay, { html, emptyLabel: "None" }),
        );

        expect(rendered).not.toContain("alert(9)");
        expect(rendered).not.toContain("<script");
        expect(rendered).toContain("Safe text");
    });
});
