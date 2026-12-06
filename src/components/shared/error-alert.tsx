"use client";

import { AlertCircle, X } from "lucide-react";

export interface ErrorAlertProps {
    message: string | null | undefined;
    onDismiss?: () => void;
    className?: string;
}

export function ErrorAlert({ message, onDismiss, className = "" }: ErrorAlertProps) {
    if (!message) {
        return null;
    }

    return (
        <div
            role="alert"
            aria-live="polite"
            className={`flex items-start justify-between gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3.5 text-sm font-medium text-destructive ${className}`.trim()}
        >
            <div className="flex items-start gap-2.5">
                <AlertCircle
                    className="mt-0.5 size-4 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                />
                <span>{message}</span>
            </div>
            {onDismiss ? (
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss error"
                    className="-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-destructive/80 hover:bg-destructive/15 hover:text-destructive"
                >
                    <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </button>
            ) : null}
        </div>
    );
}
