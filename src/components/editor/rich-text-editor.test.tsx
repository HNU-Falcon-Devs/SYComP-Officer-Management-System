import { isValidElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
    buildRichTextExtensions,
    extractSafeHref,
    LINK_URL_VALIDATION_ERROR,
    normalizeEditorHtml,
    parseSafeHref,
    RichTextEditor,
    RichTextLinkBar,
    SafeHtmlDisplay,
} from "./rich-text-editor";

function findElements(
    node: ReactNode,
    predicate: (element: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
    if (Array.isArray(node)) {
        return node.flatMap((child) => findElements(child, predicate));
    }
    if (!isValidElement<Record<string, unknown>>(node)) {
        return [];
    }
    const matches = predicate(node) ? [node] : [];
    const children = node.props.children as ReactNode;
    return children ? [...matches, ...findElements(children, predicate)] : matches;
}

describe("rich-text link parsing and safe rendering", () => {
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
        expect(parseSafeHref("hnu.edu.ph")).toBeNull();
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

    it("decouples unfinished link drafts from native parent form validation", () => {
        const html = renderToStaticMarkup(
            <form>
                <RichTextLinkBar
                    inputId="announcement-body-link-url"
                    errorId="announcement-body-link-error"
                    value="hnu.edu.ph"
                    error={null}
                    hasActiveLink={false}
                    onChange={() => undefined}
                    onApply={() => undefined}
                    onRemove={() => undefined}
                    onCancel={() => undefined}
                />
                <button type="submit">Save</button>
            </form>,
        );

        expect(html.match(/<form\b/g)).toHaveLength(1);
        const inputTag = html.match(/<input\b[^>]*id="announcement-body-link-url"[^>]*>/)?.[0];
        expect(inputTag).toBeDefined();
        expect(inputTag).toContain('type="text"');
        expect(inputTag).toContain('inputMode="url"');
        expect(inputTag).toContain('value="hnu.edu.ph"');
        expect(inputTag).toContain('autoCapitalize="none"');
        expect(inputTag).toContain('autoCorrect="off"');
        expect(inputTag).toContain('spellCheck="false"');
        expect(inputTag).not.toContain('type="url"');
        expect(inputTag).not.toMatch(/\s(?:required|pattern|minlength|maxlength|name)(?:=|[\s>/])/);

        const applyTag = html.match(/<button\b[^>]*>Apply<\/button>/)?.[0];
        const cancelTag = html.match(/<button\b[^>]*>Cancel<\/button>/)?.[0];
        expect(applyTag).toContain('type="button"');
        expect(cancelTag).toContain('type="button"');
        expect(html).not.toContain(">Remove<");
        expect(html).toContain('<button type="submit">Save</button>');

        const withActiveLink = renderToStaticMarkup(
            <RichTextLinkBar
                inputId="announcement-body-link-url"
                errorId="announcement-body-link-error"
                value="https://hnu.edu.ph"
                error={null}
                hasActiveLink={true}
                onChange={() => undefined}
                onApply={() => undefined}
                onRemove={() => undefined}
                onCancel={() => undefined}
            />,
        );
        const removeTag = withActiveLink.match(
            /<button\b[^>]*>[\s\S]*?<span>Remove<\/span><\/button>/,
        )?.[0];
        expect(removeTag).toContain('type="button"');
    });

    it("keeps explicit Apply error alerts accessible and handles keyboard without submitting parent forms", () => {
        const html = renderToStaticMarkup(
            <form>
                <RichTextLinkBar
                    inputId="announcement-body-link-url"
                    errorId="announcement-body-link-error"
                    value="hnu.edu.ph"
                    error={LINK_URL_VALIDATION_ERROR}
                    hasActiveLink={true}
                    onChange={() => undefined}
                    onApply={() => undefined}
                    onRemove={() => undefined}
                    onCancel={() => undefined}
                />
                <button type="submit">Save</button>
            </form>,
        );

        const inputTag = html.match(/<input\b[^>]*id="announcement-body-link-url"[^>]*>/)?.[0];
        expect(inputTag).toBeDefined();
        expect(inputTag).toContain('type="text"');
        expect(inputTag).toContain('inputMode="url"');
        expect(inputTag).toContain('aria-invalid="true"');
        expect(inputTag).toContain('aria-describedby="announcement-body-link-error"');
        expect(inputTag).not.toMatch(/\s(?:required|pattern|minlength|maxlength|name)(?:=|[\s>/])/);
        expect(html).toContain(
            `<p id="announcement-body-link-error" role="alert" class="text-xs font-medium text-destructive">${LINK_URL_VALIDATION_ERROR}</p>`,
        );

        const onChange = vi.fn();
        const onApply = vi.fn();
        const onRemove = vi.fn();
        const onCancel = vi.fn();
        const tree = RichTextLinkBar({
            inputId: "announcement-body-link-url",
            errorId: "announcement-body-link-error",
            value: "hnu.edu.ph",
            error: LINK_URL_VALIDATION_ERROR,
            hasActiveLink: true,
            onChange,
            onApply,
            onRemove,
            onCancel,
        });

        const [input] = findElements(tree, (el) => el.type === "input");
        const onKeyDown = input.props.onKeyDown as (event: KeyboardEvent<HTMLInputElement>) => void;

        const enterPrevent = vi.fn();
        onKeyDown({
            key: "Enter",
            preventDefault: enterPrevent,
        } as unknown as KeyboardEvent<HTMLInputElement>);
        expect(enterPrevent).toHaveBeenCalledTimes(1);
        expect(onApply).toHaveBeenCalledTimes(1);
        expect(onCancel).not.toHaveBeenCalled();

        const escapePrevent = vi.fn();
        onKeyDown({
            key: "Escape",
            preventDefault: escapePrevent,
        } as unknown as KeyboardEvent<HTMLInputElement>);
        expect(escapePrevent).toHaveBeenCalledTimes(1);
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onApply).toHaveBeenCalledTimes(1);

        const charPrevent = vi.fn();
        onKeyDown({
            key: "a",
            preventDefault: charPrevent,
        } as unknown as KeyboardEvent<HTMLInputElement>);
        expect(charPrevent).not.toHaveBeenCalled();
        expect(onApply).toHaveBeenCalledTimes(1);
        expect(onCancel).toHaveBeenCalledTimes(1);

        const buttons = findElements(tree, (el) => el.type === "button");
        expect(buttons).toHaveLength(3);
        (buttons[0].props.onClick as () => void)();
        (buttons[1].props.onClick as () => void)();
        (buttons[2].props.onClick as () => void)();
        expect(onApply).toHaveBeenCalledTimes(2);
        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(onCancel).toHaveBeenCalledTimes(2);
    });
});
