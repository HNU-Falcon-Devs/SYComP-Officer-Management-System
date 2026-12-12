import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { academicTerms, events } from "@/db/schema";
import { requireServerAuth } from "@/lib/auth/server";
import { AnnouncementEditor } from "../_components/announcement-editor";

export default async function NewAnnouncementPage() {
    const { actor } = await requireServerAuth("announcement:officers:view");
    const db = getDb();
    const terms = await db
        .select({ id: academicTerms.id, code: academicTerms.code })
        .from(academicTerms)
        .where(eq(academicTerms.status, "ACTIVE"));
    const options = terms[0]
        ? await db
              .select({ id: events.id, title: events.title })
              .from(events)
              .where(
                  and(
                      eq(events.academicTermId, terms[0].id),
                      inArray(events.status, ["APPROVED", "PUBLISHED"]),
                  ),
              )
              .orderBy(asc(events.title))
        : [];
    return (
        <AnnouncementEditor
            actorId={actor.id}
            userRole={actor.systemRole}
            terms={terms}
            events={options}
        />
    );
}
