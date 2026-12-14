"use client";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function AnnouncementsError({ reset }: { reset: () => void }) {
    return (
        <div
            role="alert"
            className="flex flex-col items-start gap-4 rounded-lg border border-border bg-card p-5"
        >
            <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
            <h2 className="text-lg font-semibold">Announcements could not be loaded</h2>
            <p className="text-sm text-muted-foreground">Check your connection, then try again.</p>
            <Button onClick={reset}>Try again</Button>
        </div>
    );
}
