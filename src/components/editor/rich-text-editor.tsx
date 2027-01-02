"use client";

import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type RefObject,
} from "react";
import { Placeholder } from "@tiptap/extensions/placeholder";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
    Bold,
    Heading2,
    Heading3,
    Italic,
    Link2,
    List,
    ListOrdered,
    Quote,
    Redo2,
    Underline,
    Undo2,
    Unlink,
} from "lucide-react";
import { extractSafeHref, parseSafeHref, SafeHtmlDisplay } from "./safe-html-display";

export { extractSafeHref, parseSafeHref, SafeHtmlDisplay };

export const LINK_URL_VALIDATION_ERROR = "Enter a valid https:// or mailto: URL.";

export interface RichTextEditorProps {
    id: string;
    label: string;
    value: string;
    onChange: (html: string) => void;
    disabled?: boolean;
    placeholder?: string;
    rows?: number;
}

interface ToolbarState {
    h2: boolean;
    h3: boolean;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    bulletList: boolean;
    orderedList: boolean;
    blockquote: boolean;
    link: boolean;
    canUndo: boolean;
    canRedo: boolean;
}

const DEFAULT_TOOLBAR_STATE: ToolbarState = {
    h2: false,
    h3: false,
    bold: false,
    italic: false,
    underline: false,
    bulletList: false,
    orderedList: false,
    blockquote: false,
    link: false,
    canUndo: false,
    canRedo: false,
};

const EDITOR_SURFACE_CLASS =
    "max-w-[72ch] break-words px-3 py-2.5 text-sm leading-relaxed text-foreground focus:outline-none [&_p]:my-1.5 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_strong]:font-semibold [&_em]:italic [&_u]:underline [&_s]:line-through [&_ul]:my-2 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_a]:dark:text-brand-accent [&_hr]:my-3 [&_hr]:border-border [&_.is-editor-empty:first-child::before]:pointer-events-none [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 [&_.is-editor-empty:first-child::before]:text-muted-foreground [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]";

/** Collapse empty Tiptap output (`<p></p>`) to `""` so parent required-field guards stay accurate. */
export function normalizeEditorHtml(html: string, isEmpty: boolean, plainText: string): string {
    if (isEmpty || (plainText.trim().length === 0 && !/<hr\b/i.test(html))) {
        return "";
    }
    return html;
}

export function buildRichTextExtensions(placeholder: string) {
    return [
        StarterKit.configure({
            heading: { levels: [2, 3] },
            link: {
                openOnClick: false,
                autolink: true,
                linkOnPaste: true,
                defaultProtocol: "https",
                protocols: [],
                isAllowedUri: (url) => parseSafeHref(url) !== null,
                shouldAutoLink: (url) => parseSafeHref(url) !== null,
                HTMLAttributes: {
                    rel: "noopener noreferrer",
                    target: "_blank",
                },
            },
        }),
        Placeholder.configure({ placeholder }),
    ];
}

export interface RichTextLinkBarProps {
    inputId: string;
    errorId: string;
    inputRef?: RefObject<HTMLInputElement | null>;
    value: string;
    error: string | null;
    hasActiveLink: boolean;
    onChange: (value: string) => void;
    onApply: () => void;
    onRemove: () => void;
    onCancel: () => void;
}

export function RichTextLinkBar({
    inputId,
    errorId,
    inputRef,
    value,
    error,
    hasActiveLink,
    onChange,
    onApply,
    onRemove,
    onCancel,
}: RichTextLinkBarProps) {
    function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (event.key === "Enter") {
            event.preventDefault();
            onApply();
        } else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
        }
    }

    return (
        <div className="flex flex-col gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={inputId} className="sr-only">
                    Link URL
                </label>
                <input
                    ref={inputRef}
                    id={inputId}
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="https://hnu.edu.ph or mailto:sycomp@hnu.edu.ph"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    className="min-h-11 min-w-0 flex-1 rounded-md border border-border bg-card px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-brand-accent sm:min-h-8"
                />
                <button
                    type="button"
                    onClick={onApply}
                    className="inline-flex min-h-11 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 sm:min-h-8"
                >
                    Apply
                </button>
                {hasActiveLink ? (
                    <button
                        type="button"
                        onClick={onRemove}
                        className="inline-flex min-h-11 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-destructive hover:bg-muted sm:min-h-8"
                    >
                        <Unlink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Remove</span>
                    </button>
                ) : null}
                <button
                    type="button"
                    onClick={onCancel}
                    className="inline-flex min-h-11 items-center rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-card hover:text-foreground sm:min-h-8"
                >
                    Cancel
                </button>
            </div>
            {error ? (
                <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
                    {error}
                </p>
            ) : null}
        </div>
    );
}

export function RichTextEditor({
    id,
    label,
    value,
    onChange,
    disabled = false,
    placeholder = "Write formatted content...",
    rows = 8,
}: RichTextEditorProps) {
    const labelId = `${id}-label`;
    const linkInputId = `${id}-link-url`;
    const linkErrorId = `${id}-link-error`;
    const minHeight = `${Math.max(rows, 4) * 1.5}rem`;

    const onChangeRef = useRef(onChange);
    const lastEmittedRef = useRef(value);
    const linkInputRef = useRef<HTMLInputElement | null>(null);

    const [linkBarOpen, setLinkBarOpen] = useState(false);
    const [linkUrl, setLinkUrl] = useState("");
    const [linkError, setLinkError] = useState<string | null>(null);

    useEffect(() => {
        onChangeRef.current = onChange;
    }, [onChange]);

    const extensions = useMemo(() => buildRichTextExtensions(placeholder), [placeholder]);

    const editor = useEditor({
        extensions,
        content: value || "",
        editable: !disabled,
        immediatelyRender: false,
        editorProps: {
            attributes: {
                id,
                role: "textbox",
                "aria-multiline": "true",
                "aria-labelledby": labelId,
                class: EDITOR_SURFACE_CLASS,
            },
        },
        onUpdate: ({ editor: current }) => {
            const next = normalizeEditorHtml(
                current.getHTML(),
                current.isEmpty,
                current.getText(),
            );
            if (next !== lastEmittedRef.current) {
                lastEmittedRef.current = next;
                onChangeRef.current(next);
            }
        },
    });

    useEffect(() => {
        if (!editor || value === lastEmittedRef.current) {
            return;
        }
        lastEmittedRef.current = value;
        editor.commands.setContent(value || "", { emitUpdate: false });
    }, [editor, value]);

    useEffect(() => {
        if (editor && editor.isEditable === disabled) {
            editor.setEditable(!disabled, false);
        }
    }, [editor, disabled]);

    const toolbarState = useEditorState({
        editor,
        selector: ({ editor: current }): ToolbarState => {
            if (!current) {
                return DEFAULT_TOOLBAR_STATE;
            }
            return {
                h2: current.isActive("heading", { level: 2 }),
                h3: current.isActive("heading", { level: 3 }),
                bold: current.isActive("bold"),
                italic: current.isActive("italic"),
                underline: current.isActive("underline"),
                bulletList: current.isActive("bulletList"),
                orderedList: current.isActive("orderedList"),
                blockquote: current.isActive("blockquote"),
                link: current.isActive("link"),
                canUndo: current.can().undo(),
                canRedo: current.can().redo(),
            };
        },
    });
    const active = toolbarState ?? DEFAULT_TOOLBAR_STATE;

    const showLinkBar = linkBarOpen && !disabled && Boolean(editor);
    const controlsDisabled = disabled || !editor;

    function openOrToggleLinkBar() {
        if (controlsDisabled || !editor) return;
        if (linkBarOpen) {
            setLinkBarOpen(false);
            setLinkError(null);
            editor.commands.focus();
            return;
        }
        const currentHref = editor.getAttributes("link")?.href;
        setLinkUrl(typeof currentHref === "string" ? currentHref : "");
        setLinkError(null);
        setLinkBarOpen(true);
        requestAnimationFrame(() => {
            linkInputRef.current?.focus();
        });
    }

    function closeLinkBar() {
        setLinkBarOpen(false);
        setLinkError(null);
        editor?.commands.focus();
    }

    function applyLink() {
        if (!editor || disabled) return;
        const safeHref = parseSafeHref(linkUrl);
        if (!safeHref) {
            setLinkError(LINK_URL_VALIDATION_ERROR);
            return;
        }
        if (!editor.state.selection.empty || editor.isActive("link")) {
            editor.chain().focus().extendMarkRange("link").setLink({ href: safeHref }).run();
        } else {
            editor
                .chain()
                .focus()
                .insertContent({
                    type: "text",
                    text: safeHref,
                    marks: [{ type: "link", attrs: { href: safeHref } }],
                })
                .run();
        }
        setLinkBarOpen(false);
        setLinkError(null);
    }

    function removeLink() {
        if (!editor || disabled) return;
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
        setLinkBarOpen(false);
        setLinkError(null);
    }

    function toolbarBtnClass(isActive: boolean) {
        return `inline-flex size-11 items-center justify-center rounded transition-colors disabled:opacity-40 sm:size-8 ${
            isActive
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-card hover:text-foreground"
        }`;
    }

    return (
        <div className="flex flex-col gap-1.5">
            <label
                id={labelId}
                htmlFor={id}
                onClick={() => {
                    if (!disabled) {
                        editor?.commands.focus();
                    }
                }}
                className="cursor-pointer self-start text-xs font-medium"
            >
                {label}
            </label>

            <div
                className={`overflow-hidden rounded-md border border-border bg-card focus-within:border-primary focus-within:ring-2 focus-within:ring-brand-accent/40 ${
                    disabled ? "opacity-60" : ""
                }`}
            >
                <div
                    role="toolbar"
                    aria-label={`${label} formatting`}
                    className="flex flex-wrap items-center gap-1 border-b border-border bg-muted/60 px-2 py-1.5"
                >
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Heading 2"
                        aria-label="Insert heading 2"
                        aria-pressed={active.h2}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
                        className={toolbarBtnClass(active.h2)}
                    >
                        <Heading2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Heading 3"
                        aria-label="Insert heading 3"
                        aria-pressed={active.h3}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
                        className={toolbarBtnClass(active.h3)}
                    >
                        <Heading3 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Bold"
                        aria-label="Bold text"
                        aria-pressed={active.bold}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleBold().run()}
                        className={toolbarBtnClass(active.bold)}
                    >
                        <Bold className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Italic"
                        aria-label="Italic text"
                        aria-pressed={active.italic}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleItalic().run()}
                        className={toolbarBtnClass(active.italic)}
                    >
                        <Italic className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Underline"
                        aria-label="Underline text"
                        aria-pressed={active.underline}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleUnderline().run()}
                        className={toolbarBtnClass(active.underline)}
                    >
                        <Underline className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Bulleted list"
                        aria-label="Insert bulleted list"
                        aria-pressed={active.bulletList}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleBulletList().run()}
                        className={toolbarBtnClass(active.bulletList)}
                    >
                        <List className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Numbered list"
                        aria-label="Insert numbered list"
                        aria-pressed={active.orderedList}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
                        className={toolbarBtnClass(active.orderedList)}
                    >
                        <ListOrdered className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Blockquote"
                        aria-label="Insert quote"
                        aria-pressed={active.blockquote}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
                        className={toolbarBtnClass(active.blockquote)}
                    >
                        <Quote className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        title="Insert or edit link"
                        aria-label="Insert link"
                        aria-pressed={active.link || showLinkBar}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={openOrToggleLinkBar}
                        className={toolbarBtnClass(active.link || showLinkBar)}
                    >
                        <Link2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
                    <button
                        type="button"
                        disabled={controlsDisabled || !active.canUndo}
                        title="Undo"
                        aria-label="Undo edit"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().undo().run()}
                        className={toolbarBtnClass(false)}
                    >
                        <Undo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled || !active.canRedo}
                        title="Redo"
                        aria-label="Redo edit"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => editor?.chain().focus().redo().run()}
                        className={toolbarBtnClass(false)}
                    >
                        <Redo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                </div>

                {showLinkBar ? (
                    <RichTextLinkBar
                        inputId={linkInputId}
                        errorId={linkErrorId}
                        inputRef={linkInputRef}
                        value={linkUrl}
                        error={linkError}
                        hasActiveLink={active.link}
                        onChange={(nextValue) => {
                            setLinkUrl(nextValue);
                            if (linkError) setLinkError(null);
                        }}
                        onApply={applyLink}
                        onRemove={removeLink}
                        onCancel={closeLinkBar}
                    />
                ) : null}

                {editor ? (
                    <div
                        aria-disabled={disabled ? "true" : undefined}
                        style={{ minHeight }}
                        className={disabled ? "pointer-events-none" : "cursor-text"}
                        onClick={(e) => {
                            if (!disabled && e.target === e.currentTarget) {
                                editor.commands.focus();
                            }
                        }}
                    >
                        <EditorContent editor={editor} />
                    </div>
                ) : (
                    <div
                        id={id}
                        role="textbox"
                        aria-multiline="true"
                        aria-labelledby={labelId}
                        aria-disabled={disabled ? "true" : undefined}
                        style={{ minHeight }}
                        className="px-3 py-2.5 text-sm text-muted-foreground"
                    >
                        {value ? null : placeholder}
                    </div>
                )}
            </div>

            <p className="text-xs text-muted-foreground">
                Rich-text content is sanitized server-side against the SYComP allowlist before
                storage.
            </p>
        </div>
    );
}
