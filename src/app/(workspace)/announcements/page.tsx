import Link from "next/link";
import { formatAnnouncementDate } from "./_lib/presentation";
import { FileEdit, Megaphone, Pin, Plus, ShieldAlert, Users } from "lucide-react";
import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { queryAnnouncements, ANNOUNCEMENTS_PAGE_SIZE } from "@/app/api/announcements/_lib/queries";
import { announcementListSchema } from "@/app/api/announcements/_lib/validation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";

export default async function AnnouncementsPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { actor } = await requireServerAuth("announcement:officers:view");
    const isSuperAdmin = actor.systemRole === "SUPER_ADMIN";
    const parsed = announcementListSchema.safeParse(await searchParams);
    const query = parsed.success ? parsed.data : announcementListSchema.parse({});
    const result = await queryAnnouncements(getDb(), actor, query);
    const pageLink = (page: number) =>
        `?${new URLSearchParams({ status: query.status, ...(query.audience ? { audience: query.audience } : {}), page: String(page) })}`;
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">Announcements</h1>
                    <p className="mt-1 max-w-prose text-sm text-muted-foreground">
                        Prepare notices for Executive review and manage published updates.
                    </p>
                </div>
                <Link href="/announcements/new" className={buttonVariants()}>
                    {isSuperAdmin ? (
                        <ShieldAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                        <Plus className="size-4" aria-hidden="true" />
                    )}
                    {isSuperAdmin ? "New draft (Break-Glass)" : "New draft"}
                </Link>
            </div>
            <form
                key={`${query.status}:${query.audience ?? ""}`}
                className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4"
            >
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="status" className="text-xs font-medium">
                        Status
                    </label>
                    <select
                        id="status"
                        name="status"
                        defaultValue={query.status}
                        className="min-h-11 rounded-md border border-border bg-background px-3 text-sm"
                    >
                        <option value="PUBLISHED">Published</option>
                        <option value="DRAFT">Drafts</option>
                        <option value="ARCHIVED">Archived</option>
                    </select>
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="audience" className="text-xs font-medium">
                        Audience
                    </label>
                    <select
                        id="audience"
                        name="audience"
                        defaultValue={query.audience ?? ""}
                        className="min-h-11 rounded-md border border-border bg-background px-3 text-sm"
                    >
                        <option value="">All audiences</option>
                        <option value="ALL_MEMBERS">All members</option>
                        <option value="OFFICERS_ONLY">Officers only</option>
                    </select>
                </div>
                <Button type="submit" variant="secondary">
                    Apply filters
                </Button>
            </form>
            {query.status === "DRAFT" ? (
                <p className="text-sm text-muted-foreground">
                    {actor.systemRole === "EXECUTIVE"
                        ? "You can review every draft. Only its author can edit it."
                        : "Only your own drafts appear here. Executives can review and publish them."}
                </p>
            ) : null}
            <div className="overflow-hidden rounded-lg border border-border bg-card">
                {result.items.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                        <Megaphone
                            className="size-10 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <p className="text-sm text-muted-foreground">
                            No {query.status.toLowerCase()} announcements match these filters.
                        </p>
                        {query.status === "DRAFT" ? (
                            <Link
                                href="/announcements/new"
                                className={buttonVariants({ variant: "secondary" })}
                            >
                                {isSuperAdmin ? (
                                    <ShieldAlert
                                        className="size-4"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                    />
                                ) : null}
                                {isSuperAdmin
                                    ? "Create your first draft (Break-Glass)"
                                    : "Create your first draft"}
                            </Link>
                        ) : null}
                    </div>
                ) : (
                    <ul className="divide-y divide-border">
                        {result.items.map((item) => (
                            <li key={item.id}>
                                <Link
                                    href={`/announcements/${item.id}`}
                                    className="flex min-h-20 flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-brand-accent focus-visible:-outline-offset-2"
                                >
                                    <div className="min-w-0 flex-1 basis-56">
                                        <h2 className="break-words text-base font-semibold">
                                            {item.title}
                                        </h2>
                                        <p className="mt-1 font-mono text-xs text-muted-foreground">
                                            {formatAnnouncementDate(item.publishedAt ?? item.createdAt)}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {item.isPinned ? (
                                            <Badge variant="brand">
                                                <Pin className="size-3.5" aria-hidden="true" />
                                                Pinned
                                            </Badge>
                                        ) : null}
                                        <Badge>
                                            <Users className="size-3.5" aria-hidden="true" />
                                            {item.audience === "ALL_MEMBERS"
                                                ? "All members"
                                                : "Officers only"}
                                        </Badge>
                                        <Badge
                                            className="text-foreground"
                                            variant={
                                                item.status === "PUBLISHED" ? "success" : "neutral"
                                            }
                                        >
                                            <FileEdit className="size-3.5" aria-hidden="true" />
                                            {item.status.toLowerCase()}
                                        </Badge>
                                    </div>
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <nav
                aria-label="Announcement pages"
                className="flex flex-wrap items-center justify-between gap-3"
            >
                <p className="text-sm text-muted-foreground">
                    {result.total} {result.total === 1 ? "notice" : "notices"} · Page {query.page}
                </p>
                <div className="flex gap-2">
                    {query.page > 1 ? (
                        <Link
                            href={pageLink(query.page - 1)}
                            className={buttonVariants({ variant: "secondary" })}
                        >
                            Previous
                        </Link>
                    ) : null}
                    {query.page * ANNOUNCEMENTS_PAGE_SIZE < result.total ? (
                        <Link
                            href={pageLink(query.page + 1)}
                            className={buttonVariants({ variant: "secondary" })}
                        >
                            Next
                        </Link>
                    ) : null}
                </div>
            </nav>
        </div>
    );
}
