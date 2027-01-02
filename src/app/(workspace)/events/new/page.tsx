import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { academicTerms } from "@/db/schema";
import { requireServerAuth } from "@/lib/auth/server";
import { loadActiveDocumentTypesForUpload } from "@/lib/drive/queries";
import { hasActiveTermOfficerAppointment } from "@/app/api/events/_lib/queries";
import { NewProposalForm } from "../_components/new-proposal-form";

export default async function NewEventProposalPage() {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();
    const env = getEnv();

    const [documentTypes, activeTermRows] = await Promise.all([
        loadActiveDocumentTypesForUpload(db),
        db
            .select({
                id: academicTerms.id,
                code: academicTerms.code,
                name: academicTerms.name,
                status: academicTerms.status,
                startDate: academicTerms.startDate,
                endDate: academicTerms.endDate,
            })
            .from(academicTerms)
            .where(eq(academicTerms.status, "ACTIVE"))
            .limit(1),
    ]);
    const activeTerm = activeTermRows[0] ?? null;
    const hasActiveAppointment =
        actor.systemRole === "SUPER_ADMIN" && activeTerm
            ? await hasActiveTermOfficerAppointment(db, actor.id, activeTerm.id)
            : true;

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">New Event Proposal</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Draft a structured proposal with rich-text program details and optional Google
                    Drive supporting attachments.
                </p>
            </div>
            <NewProposalForm
                activeTerm={activeTerm}
                documentTypes={documentTypes}
                maxUploadSizeBytes={env.MAX_UPLOAD_SIZE_BYTES}
                requiresBreakGlass={actor.systemRole === "SUPER_ADMIN" && !hasActiveAppointment}
            />
        </div>
    );
}
