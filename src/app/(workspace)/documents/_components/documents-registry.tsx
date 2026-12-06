"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
    FileUp,
    Link2,
    Loader2,
    RotateCcw,
    Search,
} from "lucide-react";
import type { SystemRole } from "@/config/permissions";
import { ROUTES } from "@/config/routes";
import { apiFetch } from "@/lib/api-client";
import {
    DOCUMENT_STATUSES,
    DOCUMENT_STORAGE_MODES,
    DOCUMENTS_DEFAULT_LIMIT,
    type ActiveDocumentTypeOption,
    type DocumentDto,
    type DocumentEventOption,
    type DocumentTermOption,
} from "@/lib/drive/validation";
import { DocumentsTable } from "@/components/shared/documents-table";
import { ErrorAlert } from "@/components/shared/error-alert";
import { PaginationBar } from "@/components/shared/pagination-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DocumentDetailDrawer } from "./document-detail-drawer";
import { DocumentUploadDialog } from "./document-upload-dialog";

interface DocumentsRegistryProps {
    userRole: SystemRole;
    initialItems: DocumentDto[];
    initialTotal: number;
    documentTypes: ActiveDocumentTypeOption[];
    terms: DocumentTermOption[];
    activeTerm: DocumentTermOption | null;
    events: DocumentEventOption[];
    driveShareMode: "domain" | "unlisted";
    maxUploadSizeBytes: number;
}

export function DocumentsRegistry({
    userRole,
    initialItems,
    initialTotal,
    documentTypes,
    terms,
    activeTerm,
    events,
    driveShareMode,
    maxUploadSizeBytes,
}: DocumentsRegistryProps) {
    const [items, setItems] = useState<DocumentDto[]>(initialItems);
    const [total, setTotal] = useState(initialTotal);
    const [page, setPage] = useState(1);

    const [q, setQ] = useState("");
    const [academicTermId, setAcademicTermId] = useState("");
    const [documentTypeId, setDocumentTypeId] = useState("");
    const [status, setStatus] = useState("");
    const [storageMode, setStorageMode] = useState("");
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");

    const [loading, setLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [uploadDialogMode, setUploadDialogMode] = useState<"upload" | "external" | null>(null);
    const [selectedDoc, setSelectedDoc] = useState<DocumentDto | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
        };
    }, []);

    const hasActiveFilters = Boolean(
        q.trim() || academicTermId || documentTypeId || status || storageMode || fromDate || toDate,
    );

    function buildParams(targetPage: number) {
        const params = new URLSearchParams({
            page: String(targetPage),
            limit: String(DOCUMENTS_DEFAULT_LIMIT),
        });
        if (q.trim()) params.set("q", q.trim());
        if (academicTermId) params.set("academicTermId", academicTermId);
        if (documentTypeId) params.set("documentTypeId", documentTypeId);
        if (status) params.set("status", status);
        if (storageMode) params.set("storageMode", storageMode);
        if (fromDate) params.set("from", fromDate);
        if (toDate) params.set("to", toDate);
        return params;
    }

    async function fetchDocuments(targetPage: number, reset = false) {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setLoading(true);
        setErrorMsg(null);
        try {
            const params = reset
                ? new URLSearchParams({
                      page: "1",
                      limit: String(DOCUMENTS_DEFAULT_LIMIT),
                  })
                : buildParams(targetPage);

            const res = await apiFetch<{
                items: DocumentDto[];
                pagination: { page: number; total: number };
            }>(`${ROUTES.api.documents}?${params.toString()}`, {
                signal: controller.signal,
                fallbackError: "Failed to load documents.",
            });
            if (!res.ok) {
                if (!res.aborted) {
                    setErrorMsg(res.message);
                }
                return;
            }
            setItems(res.data.items);
            setTotal(res.data.pagination.total);
            setPage(res.data.pagination.page);
        } finally {
            if (abortRef.current === controller) {
                setLoading(false);
            }
        }
    }

    function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (fromDate && toDate && toDate < fromDate) {
            setErrorMsg("'To' date must be on or after 'From' date.");
            return;
        }
        void fetchDocuments(1);
    }

    function handleResetFilters() {
        setQ("");
        setAcademicTermId("");
        setDocumentTypeId("");
        setStatus("");
        setStorageMode("");
        setFromDate("");
        setToDate("");
        void fetchDocuments(1, true);
    }

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm text-muted-foreground">
                    Showing <span className="font-mono text-foreground">{total}</span>{" "}
                    {total === 1 ? "document" : "documents"}
                    {activeTerm ? (
                        <>
                            {" "}
                            &bull; Active Term:{" "}
                            <span className="font-mono text-foreground">{activeTerm.code}</span>
                        </>
                    ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => setUploadDialogMode("external")}
                    >
                        <Link2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Link Drive URL</span>
                    </Button>
                    <Button type="button" onClick={() => setUploadDialogMode("upload")}>
                        <FileUp className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Upload Document</span>
                    </Button>
                </div>
            </div>

            <ErrorAlert message={errorMsg} />

            <div className="overflow-hidden rounded-lg border border-border bg-card">
                <form
                    onSubmit={handleFilterSubmit}
                    className="grid gap-3 border-b border-border bg-muted/40 p-4 md:grid-cols-6"
                >
                    <div className="relative md:col-span-2">
                        <Search
                            className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <Input
                            aria-label="Search documents"
                            placeholder="Search title, filename, event..."
                            className="pl-9"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                        />
                    </div>
                    <select
                        aria-label="Filter by document type"
                        value={documentTypeId}
                        onChange={(e) => setDocumentTypeId(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Document Types</option>
                        {documentTypes.map((dt) => (
                            <option key={dt.id} value={dt.id}>
                                {dt.name}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by document status"
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Statuses</option>
                        {DOCUMENT_STATUSES.map((st) => (
                            <option key={st} value={st}>
                                {st === "FOR_REVIEW" ? "FOR REVIEW" : st}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by academic term"
                        value={academicTermId}
                        onChange={(e) => setAcademicTermId(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Terms</option>
                        {terms.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.code}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by storage mode"
                        value={storageMode}
                        onChange={(e) => setStorageMode(e.target.value)}
                        className="min-h-11 rounded-md border border-border bg-card px-3 text-sm sm:min-h-10"
                    >
                        <option value="">All Sources</option>
                        {DOCUMENT_STORAGE_MODES.map((m) => (
                            <option key={m} value={m}>
                                {m === "DRIVE_UPLOAD" ? "Drive Upload" : "External Link"}
                            </option>
                        ))}
                    </select>

                    <div className="flex items-center gap-2 md:col-span-2">
                        <Input
                            aria-label="From date (PHT)"
                            type="date"
                            className="font-mono text-xs"
                            value={fromDate}
                            onChange={(e) => setFromDate(e.target.value)}
                        />
                        <Input
                            aria-label="To date (PHT)"
                            type="date"
                            className="font-mono text-xs"
                            value={toDate}
                            onChange={(e) => setToDate(e.target.value)}
                        />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2 md:col-span-4">
                        {hasActiveFilters ? (
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={loading}
                                onClick={handleResetFilters}
                            >
                                <RotateCcw className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                <span>Reset</span>
                            </Button>
                        ) : null}
                        <Button type="submit" variant="secondary" disabled={loading}>
                            {loading ? (
                                <Loader2 className="size-4 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                                <Search className="size-4" strokeWidth={1.75} aria-hidden="true" />
                            )}
                            <span>Apply Filters</span>
                        </Button>
                    </div>
                </form>

                <DocumentsTable
                    items={items}
                    loading={loading}
                    showContextColumn
                    emptyMessage={
                        hasActiveFilters
                            ? "No documents match the current filters."
                            : "No documents have been archived in this workspace yet."
                    }
                    onSelectDocument={setSelectedDoc}
                />

                <PaginationBar
                    page={page}
                    limit={DOCUMENTS_DEFAULT_LIMIT}
                    total={total}
                    disabled={loading}
                    itemLabel="documents"
                    onPageChange={(nextPage) => void fetchDocuments(nextPage)}
                />
            </div>

            <DocumentUploadDialog
                open={uploadDialogMode !== null}
                initialMode={uploadDialogMode ?? "upload"}
                documentTypes={documentTypes}
                activeTerm={activeTerm}
                events={events}
                maxUploadSizeBytes={maxUploadSizeBytes}
                onClose={() => setUploadDialogMode(null)}
                onSuccess={() => {
                    setUploadDialogMode(null);
                    void fetchDocuments(1);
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
