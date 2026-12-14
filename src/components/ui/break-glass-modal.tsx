"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface BreakGlassModalProps {
    open: boolean;
    actionLabel: string;
    targetLabel: string;
    submitting?: boolean;
    error?: string | null;
    onCancel: () => void;
    onConfirm: (reason: string) => void | Promise<void>;
}

// Only the uppermost open shared modal owns the document keyboard/focus listeners.
const openDialogs: HTMLElement[] = [];

function controls(dialog: HTMLElement) {
    return Array.from(
        dialog.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)"),
    );
}

export function BreakGlassModal(props: BreakGlassModalProps) {
    if (!props.open) {
        return null;
    }
    return <BreakGlassModalBody {...props} />;
}

function BreakGlassModalBody({
    actionLabel,
    targetLabel,
    submitting = false,
    error = null,
    onCancel,
    onConfirm,
}: BreakGlassModalProps) {
    const [reason, setReason] = useState("");
    const dialogRef = useRef<HTMLDivElement>(null);
    const reasonRef = useRef<HTMLTextAreaElement>(null);
    const titleId = useId();
    const reasonId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const previous = document.activeElement;
        openDialogs.push(dialog);
        const keepFocus = () => {
            if (openDialogs.at(-1) === dialog && !dialog.contains(document.activeElement)) {
                (controls(dialog)[0] ?? dialog).focus();
            }
        };
        if (reasonRef.current && !reasonRef.current.disabled) reasonRef.current.focus();
        else (controls(dialog)[0] ?? dialog).focus();
        document.addEventListener("focusin", keepFocus);
        return () => {
            document.removeEventListener("focusin", keepFocus);
            const wasTop = openDialogs.at(-1) === dialog;
            const index = openDialogs.indexOf(dialog);
            if (index >= 0) openDialogs.splice(index, 1);
            if (wasTop && previous instanceof HTMLElement && previous.isConnected) previous.focus();
            const remaining = openDialogs.at(-1);
            if (wasTop && remaining && !remaining.contains(document.activeElement)) {
                (controls(remaining)[0] ?? remaining).focus();
            }
        };
    }, []);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog || openDialogs.at(-1) !== dialog) return;
        const active = document.activeElement;
        if (
            active === dialog ||
            !dialog.contains(active) ||
            (active instanceof HTMLElement && active.matches(":disabled"))
        ) {
            (controls(dialog)[0] ?? dialog).focus();
        }
    }, [submitting]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (openDialogs.at(-1) !== dialog || event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                if (!submitting) onCancel();
                return;
            }
            if (event.key !== "Tab") return;
            const items = controls(dialog);
            const first = items[0];
            const last = items.at(-1);
            const active = document.activeElement;
            if (
                !items.length ||
                !items.some((item) => item === active) ||
                (event.shiftKey ? active === first : active === last)
            ) {
                event.preventDefault();
                ((event.shiftKey ? last : first) ?? dialog).focus();
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [onCancel, submitting]);

    const trimmedLength = reason.trim().length;
    const canSubmit = trimmedLength >= 10 && !submitting;

    function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!canSubmit) return;
        void onConfirm(reason.trim());
    }

    return (
        <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/30 p-0 md:items-center md:p-4"
            ref={dialogRef}
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby={titleId}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) event.preventDefault();
            }}
        >
            <div
                className="w-full max-w-lg rounded-t-[14px] border border-border bg-card p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:rounded-[14px] md:pb-5"
                style={{ boxShadow: "var(--shadow-overlay-md)" }}
            >
                <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
                    <div className="flex items-center gap-2 text-warning">
                        <ShieldAlert
                            className="size-5 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <h2 id={titleId} className="text-base font-semibold text-foreground">
                            Break-Glass Administrative Override
                        </h2>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={submitting}
                        aria-label="Close break-glass modal"
                        onClick={onCancel}
                    >
                        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                </div>

                {error ? (
                    <div
                        role="alert"
                        aria-live="polite"
                        className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm font-medium text-destructive"
                    >
                        <AlertCircle
                            className="mt-0.5 size-4 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <span>{error}</span>
                    </div>
                ) : null}

                <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4">
                    <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-medium text-muted-foreground">
                                Action:
                            </span>
                            <span className="font-mono text-xs font-medium text-foreground">
                                {actionLabel}
                            </span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-foreground">{targetLabel}</p>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <label htmlFor={reasonId} className="text-xs font-medium">
                                Audit Reason (Required)
                            </label>
                            <span className="font-mono text-xs text-muted-foreground">
                                {trimmedLength} / 10 min
                            </span>
                        </div>
                        <textarea
                            id={reasonId}
                            ref={reasonRef}
                            rows={3}
                            required
                            disabled={submitting}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Document the administrative justification for this override..."
                            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:bg-card focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand-accent"
                        />
                    </div>

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={submitting}
                            onClick={onCancel}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            variant="destructive"
                            className="dark:text-background dark:hover:bg-destructive"
                            disabled={!canSubmit}
                        >
                            {submitting ? "Applying Override..." : "Confirm Override"}
                        </Button>
                    </div>
                </form>
            </div>
        </div>
    );
}
