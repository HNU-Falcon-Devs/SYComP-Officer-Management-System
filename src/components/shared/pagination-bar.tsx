"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface PaginationBarProps {
    page: number;
    limit: number;
    total: number;
    onPageChange: (nextPage: number) => void;
    disabled?: boolean;
    itemLabel?: string;
    className?: string;
}

export function PaginationBar({
    page,
    limit,
    total,
    onPageChange,
    disabled = false,
    itemLabel = "items",
    className = "",
}: PaginationBarProps) {
    if (total <= 0) {
        return null;
    }

    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit + 1;
    const end = Math.min(page * limit, total);

    return (
        <div
            className={`flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-4 py-2.5 text-xs ${className}`.trim()}
        >
            <span className="text-muted-foreground">
                Showing{" "}
                <span className="font-mono text-foreground">
                    {start}–{end}
                </span>{" "}
                of <span className="font-mono text-foreground">{total}</span> {itemLabel}{" "}
                <span className="font-mono text-muted-foreground">
                    (Page {page} of {totalPages})
                </span>
            </span>
            <div className="flex items-center gap-2">
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={disabled || page <= 1}
                    onClick={() => onPageChange(page - 1)}
                >
                    <ChevronLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>Previous</span>
                </Button>
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={disabled || page >= totalPages}
                    onClick={() => onPageChange(page + 1)}
                >
                    <span>Next</span>
                    <ChevronRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
            </div>
        </div>
    );
}
