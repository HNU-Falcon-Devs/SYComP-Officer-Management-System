import { Fragment, type ReactNode } from "react";

const SAFE_TAGS = new Set([
    "p",
    "br",
    "h1",
    "h2",
    "h3",
    "h4",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "blockquote",
    "code",
    "pre",
    "a",
    "hr",
]);

const SKIP_CONTENT_TAGS = new Set(["script", "style", "iframe", "object", "embed", "svg"]);
const VOID_TAGS = new Set(["br", "hr"]);

function decodeEntities(text: string): string {
    return text
        .replace(/&nbsp;/gi, " ")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, "&");
}

function escapeHtmlAttribute(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

export function parseSafeHref(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "https:") {
            return parsed.toString();
        }
        if (parsed.protocol === "mailto:" && parsed.pathname.trim().length > 0) {
            return parsed.toString();
        }
    } catch {
        return null;
    }
    return null;
}

export function serializeSafeLinkOpenTag(rawHref: string): string | null {
    const safeHref = parseSafeHref(rawHref);
    if (!safeHref) return null;
    return `<a href="${escapeHtmlAttribute(safeHref)}">`;
}

export function extractSafeHref(attrString: string): string | null {
    const attrRe = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match: RegExpExecArray | null;
    while ((match = attrRe.exec(attrString)) !== null) {
        if (match[1].toLowerCase() !== "href") continue;
        const raw = match[2] ?? match[3] ?? match[4] ?? "";
        return parseSafeHref(decodeEntities(raw));
    }
    return null;
}

interface ParsedNode {
    tag: string | null;
    href?: string;
    text?: string;
    children: ParsedNode[];
}

function parseAllowlistedHtml(html: string): ParsedNode[] {
    const root: ParsedNode = { tag: null, children: [] };
    const stack: ParsedNode[] = [root];
    const tokenRe = /<\/?([a-zA-Z0-9-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;

    let skipDepth = 0;
    let skipTagName: string | null = null;
    let match: RegExpExecArray | null;

    while ((match = tokenRe.exec(html)) !== null) {
        if (match[3] !== undefined) {
            if (skipDepth === 0) {
                const text = decodeEntities(match[3]);
                if (text) {
                    stack[stack.length - 1].children.push({
                        tag: null,
                        text,
                        children: [],
                    });
                }
            }
            continue;
        }

        const rawFull = match[0];
        const tag = match[1].toLowerCase();
        const attrs = match[2] ?? "";
        const isClosing = rawFull.startsWith("</");
        const isSelfClosing = rawFull.endsWith("/>") || VOID_TAGS.has(tag);

        if (SKIP_CONTENT_TAGS.has(tag)) {
            if (isClosing && skipTagName === tag && skipDepth > 0) {
                skipDepth -= 1;
                if (skipDepth === 0) skipTagName = null;
            } else if (!isClosing && !isSelfClosing) {
                if (skipDepth === 0) skipTagName = tag;
                if (skipTagName === tag) skipDepth += 1;
            }
            continue;
        }

        if (skipDepth > 0 || !SAFE_TAGS.has(tag)) {
            continue;
        }

        if (isClosing) {
            for (let i = stack.length - 1; i >= 1; i -= 1) {
                if (stack[i].tag === tag) {
                    stack.length = i;
                    break;
                }
            }
            continue;
        }

        const node: ParsedNode = {
            tag,
            href: tag === "a" ? (extractSafeHref(attrs) ?? undefined) : undefined,
            children: [],
        };
        stack[stack.length - 1].children.push(node);
        if (!isSelfClosing) {
            stack.push(node);
        }
    }

    return root.children;
}

function hasVisibleContent(nodes: ParsedNode[]): boolean {
    for (const node of nodes) {
        if (node.tag === null && node.text && node.text.trim().length > 0) {
            return true;
        }
        if (node.tag === "hr") {
            return true;
        }
        if (node.children.length > 0 && hasVisibleContent(node.children)) {
            return true;
        }
    }
    return false;
}

function renderParsedNodes(nodes: ParsedNode[], keyPrefix: string): ReactNode[] {
    return nodes.map((node, index) => {
        const key = `${keyPrefix}-${index}`;
        if (node.tag === null) {
            return <Fragment key={key}>{node.text}</Fragment>;
        }
        const children = renderParsedNodes(node.children, key);

        switch (node.tag) {
            case "br":
                return <br key={key} />;
            case "hr":
                return <hr key={key} className="my-3 border-border" />;
            case "h1":
            case "h2":
                return (
                    <h3 key={key} className="mt-3 mb-1.5 text-base font-semibold text-foreground">
                        {children}
                    </h3>
                );
            case "h3":
            case "h4":
                return (
                    <h4 key={key} className="mt-2.5 mb-1 text-sm font-semibold text-foreground">
                        {children}
                    </h4>
                );
            case "p":
                return (
                    <p key={key} className="my-1.5 text-sm leading-relaxed text-foreground">
                        {children}
                    </p>
                );
            case "strong":
            case "b":
                return (
                    <strong key={key} className="font-semibold">
                        {children}
                    </strong>
                );
            case "em":
            case "i":
                return (
                    <em key={key} className="italic">
                        {children}
                    </em>
                );
            case "u":
                return (
                    <u key={key} className="underline">
                        {children}
                    </u>
                );
            case "s":
                return (
                    <s key={key} className="line-through">
                        {children}
                    </s>
                );
            case "ul":
                return (
                    <ul key={key} className="my-2 list-disc space-y-1 pl-5 text-sm text-foreground">
                        {children}
                    </ul>
                );
            case "ol":
                return (
                    <ol
                        key={key}
                        className="my-2 list-decimal space-y-1 pl-5 text-sm text-foreground"
                    >
                        {children}
                    </ol>
                );
            case "li":
                return <li key={key}>{children}</li>;
            case "blockquote":
                return (
                    <blockquote
                        key={key}
                        className="my-2 border-l-2 border-border pl-3 text-sm text-muted-foreground"
                    >
                        {children}
                    </blockquote>
                );
            case "code":
                return (
                    <code
                        key={key}
                        className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
                    >
                        {children}
                    </code>
                );
            case "pre":
                return (
                    <pre
                        key={key}
                        className="my-2 overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs text-foreground"
                    >
                        {children}
                    </pre>
                );
            case "a":
                if (!node.href) {
                    return <Fragment key={key}>{children}</Fragment>;
                }
                return (
                    <a
                        key={key}
                        href={node.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-primary underline underline-offset-2 hover:opacity-80 dark:text-brand-accent"
                    >
                        {children}
                    </a>
                );
            default:
                return <Fragment key={key}>{children}</Fragment>;
        }
    });
}

export function SafeHtmlDisplay({
    html,
    emptyLabel,
}: {
    html: string | null | undefined;
    emptyLabel: string;
}) {
    if (!html || !html.trim()) {
        return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
    }
    const nodes = parseAllowlistedHtml(html);
    if (nodes.length === 0 || !hasVisibleContent(nodes)) {
        return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
    }
    return <div className="max-w-[72ch] break-words">{renderParsedNodes(nodes, "rt")}</div>;
}
