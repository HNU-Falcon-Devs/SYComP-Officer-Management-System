"use client";

import { FolderOpen } from "lucide-react";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import { formatFileSizeBytes, type DocumentDto } from "@/lib/drive/validation";
import {
    DocumentStatusBadge,
    StorageModeBadge,
} from "@/app/(workspace)/documents/_components/document-status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export interface DocumentsTableProps {
    items: DocumentDto[];
    loading?: boolean;
    emptyMessage?: string;
    showContextColumn?: boolean;
    onSelectDocument: (doc: DocumentDto) => void;
}

export function DocumentsTable({
    items,
    loading = false,
    emptyMessage = "No documents found.",
    showContextColumn = false,
    onSelectDocument,
}: DocumentsTableProps) {
    if (loading) {
        return (
            <div className="flex flex-col gap-2.5 border-t border-border p-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
            </div>
        );
    }

    if (items.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center gap-2 border-t border-border px-6 py-10 text-center">
                <FolderOpen
                    className="size-10 text-muted-foreground"
                    strokeWidth={1.5}
                    aria-hidden="true"
                />
                <p className="text-sm text-muted-foreground">{emptyMessage}</p>
            </div>
        );
    }

    return (
        <div className="overflow-x-auto border-t border-border">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead>
                    <tr className="border-b border-border bg-muted/60 text-xs font-medium text-muted-foreground">
                        <th className="px-4 py-3">Document</th>
                        <th className="px-4 py-3">Type</th>
                        {showContextColumn ? <th className="px-4 py-3">Context</th> : null}
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Source</th>
                        <th className="px-4 py-3">Uploaded (PHT)</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-border">
                    {items.map((doc) => (
                        <tr key={doc.id} className="hover:bg-muted/30">
                            <td className="px-4 py-3">
                                <div className="font-medium text-foreground">{doc.title}</div>
                                <div className="mt-0.5 max-w-md truncate font-mono text-xs text-muted-foreground">
                                    {doc.drivePathDisplay}
                                </div>
                            </td>
                            <td className="px-4 py-3 text-xs text-foreground">
                                {doc.documentType.name}
                            </td>
                            {showContextColumn ? (
                                <td className="px-4 py-3 text-xs">
                                    <div className="font-mono text-muted-foreground">
                                        {doc.academicTerm.code}
                                    </div>
                                    {doc.event ? (
                                        <div className="mt-0.5 text-foreground">
                                            Event: {doc.event.title}
                                        </div>
                                    ) : doc.meeting ? (
                                        <div className="mt-0.5 text-foreground">
                                            Meeting: {doc.meeting.title}
                                        </div>
                                    ) : (
                                        <div className="mt-0.5 text-muted-foreground">
                                            General Archive
                                        </div>
                                    )}
                                </td>
                            ) : null}
                            <td className="px-4 py-3">
                                <DocumentStatusBadge status={doc.status} />
                            </td>
                            <td className="px-4 py-3">
                                <div className="flex flex-col items-start gap-1">
                                    <StorageModeBadge mode={doc.storageMode} />
                                    <span className="font-mono text-xs text-muted-foreground">
                                        {formatFileSizeBytes(doc.fileSizeBytes)}
                                    </span>
                                </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                                {formatManilaTimestamp(doc.createdAt)}
                            </td>
                            <td className="px-4 py-3 text-right">
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => onSelectDocument(doc)}
                                >
                                    Inspect
                                </Button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
