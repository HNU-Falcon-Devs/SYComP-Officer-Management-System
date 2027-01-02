import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
    buildRichTextExtensions,
    extractSafeHref,
    normalizeEditorHtml,
    parseSafeHref,
    RichTextEditor,
    SafeHtmlDisplay,
    serializeSafeLinkOpenTag,
} from "./rich-text-editor";

describe("rich-text link parsing, serialization, and safe rendering", () => {
    it("preserves permitted https: and mailto: URLs and rejects disallowed or malformed schemes", () => {
        expect(parseSafeHref("https://hnu.edu.ph/sycomp?a=1&b=2")).toBe(
            "https://hnu.edu.ph/sycomp?a=1&b=2",
        );
        expect(parseSafeHref("HTTPS://HNU.EDU.PH/Path")).toBe("https://hnu.edu.ph/Path");
        expect(parseSafeHref("mailto:sycomp@hnu.edu.ph?subject=Notice")).toBe(
            "mailto:sycomp@hnu.edu.ph?subject=Notice",
        );

        expect(parseSafeHref("http://hnu.edu.ph")).toBeNull();
        expect(parseSafeHref("javascript:alert(1)")).toBeNull();
        expect(parseSafeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
        expect(parseSafeHref("//evil.example/path")).toBeNull();
        expect(parseSafeHref("https://")).toBeNull();
        expect(parseSafeHref("mailto:")).toBeNull();
        expect(parseSafeHref("https://hnu.edu.ph/\npath")).toBeNull();
    });

    it("ignores non-href attributes such as data-href and quoted href substrings inside other attributes", () => {
        expect(extractSafeHref(' data-href="https://evil.example"')).toBeNull();
        expect(
            extractSafeHref(' data-href="https://evil.example" href="https://hnu.edu.ph/ok"'),
        ).toBe("https://hnu.edu.ph/ok");
        expect(extractSafeHref(` title="href='https://evil.example'"`)).toBeNull();
        expect(
            extractSafeHref(` title="href='https://evil.example'" href="https://hnu.edu.ph/safe"`),
        ).toBe("https://hnu.edu.ph/safe");
        expect(
            extractSafeHref(' href="https://hnu.edu.ph/first" href="https://evil.example/second"'),
        ).toBe("https://hnu.edu.ph/first");
        expect(
            extractSafeHref(' rel="noopener noreferrer" href="https://hnu.edu.ph/?a=1&amp;b=2"'),
        ).toBe("https://hnu.edu.ph/?a=1&b=2");
    });

    it("serializes safe link open tags without allowing attribute breakout", () => {
        expect(serializeSafeLinkOpenTag("https://hnu.edu.ph/events?a=1&b=2")).toBe(
            '<a href="https://hnu.edu.ph/events?a=1&amp;b=2">',
        );

        const quoteAttempt = serializeSafeLinkOpenTag('https://hnu.edu.ph/" onclick="alert(1)');
        expect(quoteAttempt).toBe('<a href="https://hnu.edu.ph/%22%20onclick=%22alert(1)">');
        expect(quoteAttempt).not.toContain('" onclick=');

        const mailtoAttempt = serializeSafeLinkOpenTag(
            'mailto:sycomp@hnu.edu.ph?subject=Hi&body="><script>alert(1)</script>',
        );
        expect(mailtoAttempt).toBeTruthy();
        expect(mailtoAttempt).toMatch(/^<a href="mailto:[^"]+">$/);
        expect(mailtoAttempt).not.toContain("<script>");

        expect(serializeSafeLinkOpenTag("javascript:alert(1)")).toBeNull();
        expect(serializeSafeLinkOpenTag("http://hnu.edu.ph")).toBeNull();
    });

    it("renders allowlisted HTML safely via SafeHtmlDisplay including quoted > in attributes", () => {
        const html = renderToStaticMarkup(
            <SafeHtmlDisplay
                html={
                    '<p>Hello</p><script>alert(1)</script>' +
                    '<a data-href="https://evil.example">NoHref</a>' +
                    '<a title="a>b" href="https://hnu.edu.ph/portal?x=1&amp;y=2">Portal</a>' +
                    '<a href="mailto:sycomp@hnu.edu.ph">Email</a>' +
                    '<a href="javascript:alert(1)">Bad</a>'
                }
                emptyLabel="Empty"
            />,
        );

        expect(html).not.toContain("<script");
        expect(html).not.toContain("evil.example");
        expect(html).not.toContain("javascript:");
        expect(html).toContain("NoHref");
        expect(html).toContain(
            '<a href="https://hnu.edu.ph/portal?x=1&amp;y=2" target="_blank" rel="noopener noreferrer"',
        );
        expect(html).toContain(
            '<a href="mailto:sycomp@hnu.edu.ph" target="_blank" rel="noopener noreferrer"',
        );
    });

    it("renders emptyLabel for empty or whitespace-only paragraph HTML in SafeHtmlDisplay", () => {
        expect(renderToStaticMarkup(<SafeHtmlDisplay html="<p></p>" emptyLabel="Empty" />)).toBe(
            '<p class="text-sm text-muted-foreground">Empty</p>',
        );
        expect(
            renderToStaticMarkup(<SafeHtmlDisplay html="<p>   </p>" emptyLabel="Empty" />),
        ).toBe('<p class="text-sm text-muted-foreground">Empty</p>');
        expect(renderToStaticMarkup(<SafeHtmlDisplay html="<hr>" emptyLabel="Empty" />)).toContain(
            "<hr",
        );
    });
});

describe("Tiptap RichTextEditor helpers and SSR rendering", () => {
    it("normalizes empty editor HTML to an empty string while preserving hr and formatted content", () => {
        expect(normalizeEditorHtml("<p></p>", true, "")).toBe("");
        expect(normalizeEditorHtml("<p>   </p>", false, "   ")).toBe("");
        expect(normalizeEditorHtml("<hr>", false, "")).toBe("<hr>");
        expect(normalizeEditorHtml("<p><strong>Hello</strong></p>", false, "Hello")).toBe(
            "<p><strong>Hello</strong></p>",
        );
    });

    it("configures StarterKit heading/link allowlist and Placeholder extension", () => {
        const extensions = buildRichTextExtensions("Write event details...");
        const starterKit = extensions.find((ext) => ext.name === "starterKit") as
            | {
                  options: {
                      heading: { levels: number[] };
                      link: {
                          openOnClick: boolean;
                          isAllowedUri: (url: string, ctx: unknown) => boolean;
                          shouldAutoLink: (url: string) => boolean;
                      };
                  };
              }
            | undefined;
        const placeholderExt = extensions.find((ext) => ext.name === "placeholder") as
            | { options: { placeholder: string } }
            | undefined;

        expect(starterKit).toBeDefined();
        expect(placeholderExt?.options.placeholder).toBe("Write event details...");
        expect(starterKit?.options.heading.levels).toEqual([2, 3]);
        expect(starterKit?.options.link.openOnClick).toBe(false);

        const link = starterKit!.options.link;
        expect(link.isAllowedUri("https://hnu.edu.ph/sycomp", {})).toBe(true);
        expect(link.isAllowedUri("mailto:sycomp@hnu.edu.ph", {})).toBe(true);
        expect(link.shouldAutoLink("https://hnu.edu.ph/sycomp")).toBe(true);
        expect(link.shouldAutoLink("mailto:sycomp@hnu.edu.ph")).toBe(true);

        for (const blocked of [
            "http://hnu.edu.ph",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "//evil.example/path",
        ]) {
            expect(link.isAllowedUri(blocked, {})).toBe(false);
            expect(link.shouldAutoLink(blocked)).toBe(false);
        }
    });

    it("renders accessible toolbar, label association, disabled state, and zero emojis during SSR", () => {
        const html = renderToStaticMarkup(
            <RichTextEditor
                id="proposal-body"
                label="Proposal Body"
                value=""
                onChange={() => undefined}
                disabled={true}
                placeholder="Write proposal details..."
            />,
        );

        expect(html).toContain('for="proposal-body"');
        expect(html).toContain('id="proposal-body"');
        expect(html).toContain('role="toolbar"');
        expect(html).toContain('aria-label="Proposal Body formatting"');
        expect(html).toContain('aria-disabled="true"');
        expect(html).toContain("Write proposal details...");
        expect(html).toContain(
            "Rich-text content is sanitized server-side against the SYComP allowlist before storage.",
        );
        expect(html).not.toMatch(/\p{Extended_Pictographic}/u);

        const expectedButtons = [
            "Insert heading 2",
            "Insert heading 3",
            "Bold text",
            "Italic text",
            "Underline text",
            "Insert bulleted list",
            "Insert numbered list",
            "Insert quote",
            "Insert link",
            "Undo edit",
            "Redo edit",
        ];
        for (const label of expectedButtons) {
            const match = html.match(new RegExp(`<button\\b[^>]*aria-label="${label}"[^>]*>`));
            expect(match?.[0]).toBeDefined();
            expect(match?.[0]).toMatch(/\sdisabled(?:=|[\s>])/);
        }
    });
});
