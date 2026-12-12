"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Archive, ArrowLeft, FileEdit, Globe, Pin, Save, ShieldAlert, Users } from "lucide-react";
import type { SystemRole } from "@/config/permissions";
import type { AnnouncementDto } from "@/app/api/announcements/_lib/validation";
import { RichTextEditor, SafeHtmlDisplay } from "@/components/editor/rich-text-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BreakGlassModal } from "@/components/ui/break-glass-modal";

type Action = "CREATE" | "EDIT" | "PUBLISH" | "ARCHIVE" | "PIN" | "UNPIN";
interface Props {
    actorId: string;
    userRole: SystemRole;
    announcement?: AnnouncementDto;
    terms?: { id: string; code: string }[];
    events?: { id: string; title: string }[];
}

export function AnnouncementEditor({
    actorId,
    userRole,
    announcement,
    terms = [],
    events = [],
}: Props) {
    const router = useRouter();
    const [row, setRow] = useState(announcement);
    const [title, setTitle] = useState(announcement?.title ?? "");
    const [bodyHtml, setBodyHtml] = useState(announcement?.bodyHtml ?? "");
    const [audience, setAudience] = useState<AnnouncementDto["audience"]>(
        announcement?.audience ?? "ALL_MEMBERS",
    );
    const [termId, setTermId] = useState(terms[0]?.id ?? "");
    const [eventId, setEventId] = useState("");
    const [editing, setEditing] = useState(!announcement);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const [online, setOnline] = useState(true);
    const [error, setError] = useState<{ message: string; code?: string } | null>(null);
    const [notice, setNotice] = useState("");
    const [pending, setPending] = useState<Action | null>(null);
    const [archiveConfirm, setArchiveConfirm] = useState(false);
    const executive = userRole === "EXECUTIVE" || userRole === "SUPER_ADMIN";
    const readOnly = Boolean(row?.readOnlyReason);
    const canEdit =
        !readOnly &&
        (row?.status === "DRAFT"
            ? row.authoredBy === actorId
            : row?.status === "PUBLISHED" && executive);
    const dirty =
        row && (title !== row.title || bodyHtml !== row.bodyHtml || audience !== row.audience);
    const disabled = busy || !online;

    useEffect(() => {
        const update = () => setOnline(navigator.onLine);
        update();
        window.addEventListener("online", update);
        window.addEventListener("offline", update);
        return () => {
            window.removeEventListener("online", update);
            window.removeEventListener("offline", update);
        };
    }, []);

    // The shared modal supplies the presentation; keep keyboard focus inside this instance.
    useEffect(() => {
        if (!pending) return;
        const previous = document.activeElement as HTMLElement | null;
        const modal = document.querySelector<HTMLElement>('[role="dialog"]');
        const controls = () =>
            Array.from(
                modal?.querySelectorAll<HTMLElement>(
                    "button:not(:disabled), textarea:not(:disabled)",
                ) ?? [],
            );
        controls()[0]?.focus();
        const trap = (event: KeyboardEvent) => {
            if (event.key !== "Tab") return;
            const items = controls();
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        };
        document.addEventListener("keydown", trap);
        return () => {
            document.removeEventListener("keydown", trap);
            previous?.focus();
        };
    }, [pending]);

    async function mutate(action: Action, reason?: string) {
        if (inFlight.current || !navigator.onLine || readOnly) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        setNotice("");
        try {
            const content = { title, bodyHtml, audience };
            const payload =
                action === "CREATE"
                    ? { ...content, academicTermId: termId, eventId: eventId || null }
                    : {
                          action,
                          expectedUpdatedAt: row!.updatedAt,
                          ...(action === "EDIT" ? content : {}),
                      };
            const response = await fetch(
                row ? `/api/announcements/${row.id}` : "/api/announcements",
                {
                    method: row ? "PATCH" : "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        ...payload,
                        ...(reason ? { break_glass: true, reason } : {}),
                    }),
                },
            );
            const result = await response.json();
            if (!response.ok) {
                const issues = result.error?.details?.issues as { message: string }[] | undefined;
                setError({
                    code: result.error?.code,
                    message:
                        issues?.map((issue) => issue.message).join(" ") ||
                        result.error?.message ||
                        "Announcement could not be saved. Try again.",
                });
                return;
            }
            const saved = result.data.announcement as AnnouncementDto;
            setRow(saved);
            setTitle(saved.title);
            setBodyHtml(saved.bodyHtml);
            setAudience(saved.audience);
            setEditing(false);
            setPending(null);
            setArchiveConfirm(false);
            setNotice(
                action === "CREATE" || action === "EDIT"
                    ? "Announcement saved."
                    : "Announcement updated.",
            );
            if (action === "CREATE") router.replace(`/announcements/${saved.id}`);
            router.refresh();
        } catch (cause) {
            setError({
                message:
                    cause instanceof Error ? cause.message : "Check your connection and try again.",
            });
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    function requestAction(action: Action) {
        setError(null);
        if (userRole === "SUPER_ADMIN") setPending(action);
        else if (action === "ARCHIVE") setArchiveConfirm(true);
        else void mutate(action);
    }
    function save(event: FormEvent) {
        event.preventDefault();
        requestAction(row ? "EDIT" : "CREATE");
    }
    function cancelEdit() {
        if (row) {
            setTitle(row.title);
            setBodyHtml(row.bodyHtml);
            setAudience(row.audience);
            setEditing(false);
            setError(null);
        }
    }
    const inputClass =
        "min-h-11 w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-brand-accent";
    const auditAction =
        pending === "CREATE"
            ? "ANNOUNCEMENT_DRAFT_CREATED"
            : pending === "EDIT"
              ? row?.status === "DRAFT"
                  ? "ANNOUNCEMENT_DRAFT_UPDATED"
                  : "ANNOUNCEMENT_CONTENT_UPDATED"
              : pending === "PUBLISH"
                ? "ANNOUNCEMENT_PUBLISHED"
                : pending === "ARCHIVE"
                  ? "ANNOUNCEMENT_ARCHIVED"
                  : pending === "PIN"
                    ? "ANNOUNCEMENT_PINNED"
                    : "ANNOUNCEMENT_UNPINNED";

    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
            <Link
                href="/announcements"
                className="inline-flex min-h-11 items-center gap-2 self-start text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4" aria-hidden="true" />
                All announcements
            </Link>
            <header className="flex flex-col gap-3">
                <h1 className="break-words text-2xl font-semibold tracking-tight">
                    {row ? row.title : "New announcement"}
                </h1>
                <div className="flex flex-wrap gap-2">
                    <Badge
                        variant={row?.status === "PUBLISHED" ? "success" : "neutral"}
                        className="text-foreground"
                    >
                        <FileEdit className="size-3.5" aria-hidden="true" />
                        {row?.status.toLowerCase() ?? "Draft"}
                    </Badge>
                    {row ? (
                        <Badge>
                            <Users className="size-3.5" aria-hidden="true" />
                            {row.audience === "ALL_MEMBERS" ? "All members" : "Officers only"}
                        </Badge>
                    ) : null}
                    {row?.isPinned ? (
                        <Badge variant="brand">
                            <Pin className="size-3.5" aria-hidden="true" />
                            Pinned
                        </Badge>
                    ) : null}
                </div>
                {row?.publishedAt ? (
                    <p className="font-mono text-xs text-muted-foreground">
                        Published {row.publishedAt}
                    </p>
                ) : null}
            </header>
            <div aria-live="polite" className="text-sm">
                {error ? (
                    <p
                        role="alert"
                        className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive"
                    >
                        {error.message}{" "}
                        {error.code === "ANNOUNCEMENT_CHANGED" ? (
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="min-h-11 underline underline-offset-4"
                            >
                                Reload and discard unsaved changes
                            </button>
                        ) : editing ? (
                            "Your unsaved changes are kept here. Correct the content and save again."
                        ) : null}
                    </p>
                ) : null}
                {notice ? <p className="text-foreground">{notice}</p> : null}
                {!online ? (
                    <p className="text-warning">
                        You are offline. Reconnect before saving or publishing.
                    </p>
                ) : null}
            </div>
            {editing && !readOnly ? (
                <form
                    onSubmit={save}
                    className="flex flex-col gap-5 rounded-lg border border-border bg-card p-4 sm:p-5"
                >
                    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="announcement-title" className="text-sm font-medium">
                                Title
                            </label>
                            <input
                                id="announcement-title"
                                required
                                maxLength={200}
                                value={title}
                                onChange={(event) => setTitle(event.target.value)}
                                className={inputClass}
                            />
                            <p className="text-xs text-muted-foreground">
                                {title.length}/200 characters
                            </p>
                        </div>
                        <RichTextEditor
                            id="announcement-body"
                            label="Announcement content"
                            value={bodyHtml}
                            onChange={setBodyHtml}
                            disabled={disabled}
                            rows={12}
                        />
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="announcement-audience" className="text-sm font-medium">
                                Audience
                            </label>
                            <select
                                id="announcement-audience"
                                value={audience}
                                onChange={(event) =>
                                    setAudience(event.target.value as AnnouncementDto["audience"])
                                }
                                className={inputClass}
                            >
                                <option value="ALL_MEMBERS">All members</option>
                                <option value="OFFICERS_ONLY">Officers only</option>
                            </select>
                            <p className="text-xs text-muted-foreground">
                                Officers only notices never appear in the Member Portal.
                            </p>
                        </div>
                        {!row ? (
                            <>
                                <div className="flex flex-col gap-1.5">
                                    <label
                                        htmlFor="announcement-term"
                                        className="text-sm font-medium"
                                    >
                                        Academic term
                                    </label>
                                    <select
                                        id="announcement-term"
                                        required
                                        value={termId}
                                        onChange={(event) => setTermId(event.target.value)}
                                        className={`${inputClass} font-mono`}
                                    >
                                        <option value="">Select active term</option>
                                        {terms.map((term) => (
                                            <option key={term.id} value={term.id}>
                                                {term.code}
                                            </option>
                                        ))}
                                    </select>
                                    {!terms.length ? (
                                        <p className="text-sm text-warning">
                                            An active academic term is required before you can
                                            create a draft.
                                        </p>
                                    ) : null}
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <label
                                        htmlFor="announcement-event"
                                        className="text-sm font-medium"
                                    >
                                        Associated event (optional)
                                    </label>
                                    <select
                                        id="announcement-event"
                                        value={eventId}
                                        onChange={(event) => setEventId(event.target.value)}
                                        className={inputClass}
                                    >
                                        <option value="">General notice</option>
                                        {events.map((event) => (
                                            <option key={event.id} value={event.id}>
                                                {event.title}
                                            </option>
                                        ))}
                                    </select>
                                    <p className="text-xs text-muted-foreground">
                                        The term and event association stay fixed after creation.
                                    </p>
                                </div>
                            </>
                        ) : null}
                    </fieldset>
                    <div className="flex flex-wrap justify-end gap-2">
                        {row ? (
                            <Button variant="secondary" disabled={busy} onClick={cancelEdit}>
                                Cancel editing
                            </Button>
                        ) : null}
                        <Button
                            type="submit"
                            disabled={
                                disabled || !title.trim() || !bodyHtml.trim() || (!row && !termId)
                            }
                        >
                            <Save className="size-4" aria-hidden="true" />
                            {busy ? "Saving…" : row ? "Save changes" : "Save draft"}
                        </Button>
                    </div>
                </form>
            ) : (
                <article className="max-w-prose break-words rounded-lg border border-border bg-card p-5">
                    <h2 className="sr-only">Announcement content</h2>
                    <SafeHtmlDisplay
                        html={row?.bodyHtml ?? ""}
                        emptyLabel="No announcement content."
                    />
                </article>
            )}
            {row?.readOnlyReason ? (
                <p className="text-sm text-muted-foreground">{row.readOnlyReason}</p>
            ) : null}
            {row?.status === "DRAFT" && !canEdit && !readOnly ? (
                <p className="text-sm text-muted-foreground">
                    Only this draft’s author may edit its content. You can review it for publishing.
                </p>
            ) : null}
            {row && !editing && !readOnly ? (
                <div className="flex flex-wrap gap-2">
                    {canEdit ? (
                        <Button
                            variant="secondary"
                            disabled={disabled}
                            onClick={() => setEditing(true)}
                        >
                            <FileEdit className="size-4" aria-hidden="true" />
                            Edit {row.status === "DRAFT" ? "draft" : "published content"}
                        </Button>
                    ) : null}
                    {executive && row.status === "DRAFT" ? (
                        <Button
                            disabled={disabled || Boolean(dirty)}
                            onClick={() => requestAction("PUBLISH")}
                        >
                            <Globe className="size-4" aria-hidden="true" />
                            Publish announcement
                        </Button>
                    ) : null}
                    {executive && row.status === "PUBLISHED" ? (
                        <>
                            <Button
                                variant="secondary"
                                disabled={disabled}
                                onClick={() => requestAction(row.isPinned ? "UNPIN" : "PIN")}
                            >
                                <Pin className="size-4" aria-hidden="true" />
                                {row.isPinned ? "Unpin" : "Pin announcement"}
                            </Button>
                            <Button
                                variant="destructive"
                                disabled={disabled}
                                onClick={() => requestAction("ARCHIVE")}
                            >
                                <Archive className="size-4" aria-hidden="true" />
                                Archive
                            </Button>
                        </>
                    ) : null}
                </div>
            ) : null}
            {archiveConfirm ? (
                <div
                    role="alert"
                    className="flex flex-col gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4"
                >
                    <p className="text-sm">
                        Archive this announcement permanently? It will leave the feed and cannot be
                        restored or edited.
                    </p>
                    <div className="flex flex-wrap gap-2">
                        <Button
                            variant="destructive"
                            disabled={disabled}
                            onClick={() => void mutate("ARCHIVE")}
                        >
                            Archive permanently
                        </Button>
                        <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() => setArchiveConfirm(false)}
                        >
                            Keep published
                        </Button>
                    </div>
                </div>
            ) : null}
            {pending ? (
                <p className="flex items-center gap-2 text-sm text-warning">
                    <ShieldAlert className="size-4" aria-hidden="true" />
                    An audited administrative override is required.
                </p>
            ) : null}
            <BreakGlassModal
                open={pending !== null}
                actionLabel={auditAction}
                targetLabel={`${row?.id ?? "New draft"} — ${title}`}
                submitting={busy}
                error={error?.message}
                onCancel={() => {
                    if (!busy) setPending(null);
                }}
                onConfirm={(reason) => (pending ? mutate(pending, reason) : undefined)}
            />
        </div>
    );
}
