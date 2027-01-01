"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input, type InputProps } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface PasswordInputProps extends Omit<InputProps, "type"> {
    id: string;
    fieldLabel: string;
}

export function PasswordInput({
    id,
    fieldLabel,
    className,
    disabled,
    ...props
}: PasswordInputProps) {
    const [visible, setVisible] = useState(false);

    return (
        <div className="relative">
            <Input
                id={id}
                type={visible ? "text" : "password"}
                disabled={disabled}
                className={cn("min-h-11 pr-11 sm:min-h-11", className)}
                {...props}
            />
            <button
                type="button"
                disabled={disabled}
                aria-label={visible ? `Hide ${fieldLabel}` : `Show ${fieldLabel}`}
                aria-pressed={visible}
                aria-controls={id}
                onClick={() => setVisible((prev) => !prev)}
                className="absolute inset-y-0 right-0 flex min-h-11 w-11 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand-accent disabled:pointer-events-none disabled:opacity-50"
            >
                {visible ? (
                    <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                    <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
                )}
            </button>
        </div>
    );
}
