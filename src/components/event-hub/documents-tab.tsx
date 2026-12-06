"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileUp, Link2, Lock } from "lucide-react";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import { apiFetch } from "@/lib/api-client";
import {
    DOCUMENTS_DEFAULT_LIMIT,
    type ActiveDocumentTypeOption,
    type DocumentDto,
    type DocumentEventOption,
    type DocumentTermOption,
} from "@/lib/drive/validation";
import { DocumentDetailDrawer } from "@/app/(workspace)/documents/_components/document-detail-drawer";
import { DocumentUploadDialog } from "@/app/(workspace)/documents/_components/document-upload-dialog";
import { DocumentsTable } from "@/components/shared/documents-table";
import { ErrorAlert } from "@/components/shared/error-alert";
import { PaginationBar } from "@/components/shared/pagination-bar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export interface EventDocumentsTabProps {
    eventId: string;
    eventStatus: string;
    userRole: SystemRole;
}

export function EventDocumentsTab({
    eventId,
    eventStatus,
    userRole,
}: EventDocumentsTabProps) {
    const [loading, setLoading] = useState(true);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [items, setItems] = useState<DocumentDto[]>([]);
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [documentTypes, setDocumentTypes] = useState<ActiveDocumentTypeOption[]>([]);
    const [activeTerm, setActiveTerm] = useState<DocumentTermOption | null>(null);
    const [eventMeta, setEventMeta] = useState<DocumentEventOption | null>(null);
    const [driveShareMode, setDriveShareMode] = useState<"domain" | "unlisted">("domain");
    const [maxUploadSizeBytes, setMaxUploadSizeBytes] = useState(15_728_640);

    const [uploadDialogMode, setUploadDialogMode] = useState<"upload" | "external" | null>(null);
    const [selectedDoc, setSelectedDoc] = useState<DocumentDto | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    const loadEventDocuments = useCallback(
        async (targetPage: number) => {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;

            try {
                const params = new URLSearchParams({
                    eventId,
                    includeMeta: "true",
                    page: String(targetPage),
                    limit: String(DOCUMENTS_DEFAULT_LIMIT),
                });
                const res = await apiFetch<{
                    items: DocumentDto[];
                    pagination: { page: number; total: number };
                    meta?: {
                        documentTypes: ActiveDocumentTypeOption[];
                        activeTerm: DocumentTermOption | null;
                        eventMeta: DocumentEventOption | null;
                        driveShareMode: "domain" | "unlisted";
                        maxUploadSizeBytes: number;
                    };
                }>(`${ROUTES.api.documents}?${params.toString()}`, {
                    signal: controller.signal,
                    fallbackError: "Failed to load event documents.",
                });

                if (controller.signal.aborted) return;

                if (!res.ok) {
                    if (!res.aborted) {
                        setErrorMsg(res.message);
                    }
                    return;
                }

                setErrorMsg(null);
                setItems(res.data.items);
                setPage(res.data.pagination.page);
                setTotal(res.data.pagination.total);
                if (res.data.meta) {
                    setDocumentTypes(res.data.meta.documentTypes);
                    setActiveTerm(res.data.meta.activeTerm);
                    setEventMeta(res.data.meta.eventMeta);
                    setDriveShareMode(res.data.meta.driveShareMode);
                    setMaxUploadSizeBytes(res.data.meta.maxUploadSizeBytes);
                }
            } finally {
                if (abortRef.current === controller) {
                    setLoading(false);
                }
            }
        },
        [eventId],
    );

    useEffect(() => {
        const controller = new AbortController();
        abortRef.current = controller;
        async function loadInitial() {
            const params = new URLSearchParams({
                eventId,
                includeMeta: "true",
                page: "1",
                limit: String(DOCUMENTS_DEFAULT_LIMIT),
            });
            const res = await apiFetch<{
                items: DocumentDto[];
                pagination: { page: number; total: number };
                meta?: {
                    documentTypes: ActiveDocumentTypeOption[];
                    activeTerm: DocumentTermOption | null;
                    eventMeta: DocumentEventOption | null;
                    driveShareMode: "domain" | "unlisted";
                    maxUploadSizeBytes: number;
                };
            }>(`${ROUTES.api.documents}?${params.toString()}`, {
                signal: controller.signal,
                fallbackError: "Failed to load event documents.",
            });
            if (controller.signal.aborted) return;

            if (!res.ok) {
                if (!res.aborted) {
                    setErrorMsg(res.message);
                }
            } else {
                setErrorMsg(null);
                setItems(res.data.items);
                setPage(res.data.pagination.page);
                setTotal(res.data.pagination.total);
                if (res.data.meta) {
                    setDocumentTypes(res.data.meta.documentTypes);
                    setActiveTerm(res.data.meta.activeTerm);
                    setEventMeta(res.data.meta.eventMeta);
                    setDriveShareMode(res.data.meta.driveShareMode);
                    setMaxUploadSizeBytes(res.data.meta.maxUploadSizeBytes);
                }
            }
            setLoading(false);
        }
        void loadInitial();
        return () => {
            controller.abort();
        };
    }, [eventId]);

    if (loading) {
        return (
            <div className="flex flex-col gap-4">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-56 w-full" />
            </div>
        );
    }

    const isLocked =
        eventStatus === "COMPLETED" ||
        eventStatus === "REJECTED" ||
        eventMeta?.academicTermStatus === "CLOSED";
    const canUpload =
        (userRole === "OFFICER" || userRole === "EXECUTIVE" || userRole === "SUPER_ADMIN") &&
        !isLocked &&
        Boolean(eventMeta);

    return (
        <div className="flex flex-col gap-6">
            <ErrorAlert message={errorMsg} />

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle>Event Documents</CardTitle>
                        <CardDescription>
                            Files routed to this event&apos;s Google Drive folder &bull; Status:{" "}
                            <span className="font-mono text-xs text-foreground">{eventStatus}</span>
                        </CardDescription>
                    </div>
                    {canUpload ? (
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setUploadDialogMode("external")}
                            >
                                <Link2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Link Drive URL</span>
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                onClick={() => setUploadDialogMode("upload")}
                            >
                                <FileUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                                <span>Upload Document</span>
                            </Button>
                        </div>
                    ) : null}
                </CardHeader>

                <CardContent className="p-0">
                    {isLocked ? (
                        <div className="flex items-center gap-2 border-t border-border bg-muted/50 px-4 py-2.5 text-xs text-muted-foreground">
                            <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                            <span>
                                Documents are permanently locked for finalized events and closed
                                academic terms.
                            </span>
                        </div>
                    ) : null}
                    <DocumentsTable
                        items={items}
                        emptyMessage="No documents or proposal attachments are linked to this event yet."
                        onSelectDocument={setSelectedDoc}
                    />
                    <PaginationBar
                        page={page}
                        limit={DOCUMENTS_DEFAULT_LIMIT}
                        total={total}
                        itemLabel="documents"
                        onPageChange={(nextPage) => void loadEventDocuments(nextPage)}
                    />
                </CardContent>
            </Card>

            <DocumentUploadDialog
                open={uploadDialogMode !== null}
                initialMode={uploadDialogMode ?? "upload"}
                documentTypes={documentTypes}
                activeTerm={activeTerm}
                lockedEvent={eventMeta}
                allowProposalToggle={
                    eventStatus === "DRAFT" || eventStatus === "NEEDS_REVISION"
                }
                maxUploadSizeBytes={maxUploadSizeBytes}
                onClose={() => setUploadDialogMode(null)}
                onSuccess={() => {
                    setUploadDialogMode(null);
                    void loadEventDocuments(1);
                }}
            />

            <DocumentDetailDrawer
                document={selectedDoc}
                userRole={userRole}
                driveShareMode={driveShareMode}
                onClose={() => setSelectedDoc(null)}
                onUpdated={(updated) => {
                    setSelectedDoc(updated);
                    setItems((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
                }}
            />
        </div>
    );
}
