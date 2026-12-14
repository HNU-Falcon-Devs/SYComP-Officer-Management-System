import { Skeleton } from "@/components/ui/skeleton";

export default function LoadingAnnouncements() {
    return (
        <div role="status" aria-label="Loading announcements" className="flex flex-col gap-6">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-64 w-full" />
        </div>
    );
}
