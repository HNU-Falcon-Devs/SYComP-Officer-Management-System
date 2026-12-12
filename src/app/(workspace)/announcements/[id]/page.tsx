import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { announcementDto, loadAnnouncement } from "@/app/api/announcements/_lib/queries";
import { announcementIdSchema } from "@/app/api/announcements/_lib/validation";
import { AnnouncementEditor } from "../_components/announcement-editor";

export default async function AnnouncementPage({ params }: { params: Promise<{ id: string }> }) {
    const { actor } = await requireServerAuth("announcement:officers:view");
    const parsed = announcementIdSchema.safeParse((await params).id);
    if (!parsed.success) notFound();
    const row = await loadAnnouncement(getDb(), actor, parsed.data);
    if (!row) notFound();
    return (
        <AnnouncementEditor
            actorId={actor.id}
            userRole={actor.systemRole}
            announcement={announcementDto(row)}
        />
    );
}
