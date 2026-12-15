import Link from "next/link";
import {
    FileSpreadsheet,
    GraduationCap,
    ScrollText,
    Settings,
    ShieldAlert,
    Users,
} from "lucide-react";
import { ROUTES } from "@/config/routes";
import { formatManilaTimestamp } from "@/lib/admin/audit-logs";
import type { SuperAdminDashboardData } from "../_lib/queries";
import {
    ActiveEventsOverviewCard,
    AuditHighlightsCard,
    CommitteeHeadWarningsBanner,
    GovernanceAttentionStrip,
    UpcomingMeetingCard,
} from "./oversight-sections";

interface SuperAdminDashboardProps {
    actor: {
        fullName: string;
        studentIdNumber: string;
    };
    data: SuperAdminDashboardData;
}

export function SuperAdminDashboard({ actor, data }: SuperAdminDashboardProps) {
    const flaggedDirectoryHref = `${ROUTES.workspace.directory}?status=NEEDS_REVIEW`;

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        System Governance Cockpit
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Signed in as {actor.fullName} (
                        <span className="font-mono text-foreground">{actor.studentIdNumber}</span>)
                        {data.activeTerm ? (
                            <>
                                {" "}
                                &middot; Active Term:{" "}
                                <span className="font-mono text-foreground">
                                    {data.activeTerm.code}
                                </span>
                            </>
                        ) : (
                            <> &middot; No active academic term</>
                        )}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <Link
                        href={ROUTES.admin.masterlist}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 sm:min-h-10"
                    >
                        <FileSpreadsheet className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Import Masterlist</span>
                    </Link>
                    <Link
                        href={ROUTES.admin.terms}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-3.5 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-10"
                    >
                        <GraduationCap className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Manage Term &amp; Appointments</span>
                    </Link>
                    <Link
                        href={ROUTES.admin.auditLogs}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-3.5 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-10"
                    >
                        <ScrollText className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Inspect Audit Logs</span>
                    </Link>
                    <Link
                        href={ROUTES.admin.settings}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-3.5 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-10"
                    >
                        <Settings className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>System Settings</span>
                    </Link>
                </div>
            </div>

            <section
                aria-label="System health"
                className="overflow-hidden rounded-lg border border-border bg-card"
            >
                <div className="border-b border-border bg-muted px-4 py-2.5 text-xs font-medium text-muted-foreground">
                    System Health
                </div>
                <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
                    <Link
                        href={ROUTES.admin.terms}
                        className="flex flex-col justify-between gap-2 p-4 transition-colors hover:bg-muted/40"
                    >
                        <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                            <GraduationCap
                                className="size-4 text-brand-accent"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            Active Term
                        </span>
                        <div>
                            <p className="font-mono text-sm font-semibold text-foreground">
                                {data.activeTerm ? data.activeTerm.code : "No Active Term"}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {data.activeTerm
                                    ? data.activeTerm.name
                                    : "Activate a term to begin operations"}
                            </p>
                        </div>
                    </Link>

                    <Link
                        href={flaggedDirectoryHref}
                        className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-muted/40"
                    >
                        <div className="min-w-0">
                            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                <ShieldAlert
                                    className="size-4 shrink-0 text-warning"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Accounts Flagged NEEDS_REVIEW</span>
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Open directory resolution queue
                            </p>
                        </div>
                        <span className="font-mono text-xl font-semibold tabular-nums">
                            {data.needsReviewAccountsCount}
                        </span>
                    </Link>

                    <Link
                        href={ROUTES.workspace.directory}
                        className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-muted/40"
                    >
                        <div className="min-w-0">
                            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                <Users
                                    className="size-4 shrink-0 text-info"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                                <span>Active Accounts</span>
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                All active organizational accounts
                            </p>
                        </div>
                        <span className="font-mono text-xl font-semibold tabular-nums">
                            {data.activeAccountsCount}
                        </span>
                    </Link>

                    <Link
                        href={ROUTES.admin.masterlist}
                        className="flex flex-col justify-between gap-2 p-4 transition-colors hover:bg-muted/40"
                    >
                        <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                            <FileSpreadsheet
                                className="size-4 text-muted-foreground"
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                            Last Masterlist Import
                        </span>
                        {data.latestMasterlistImport ? (
                            <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-foreground">
                                    {data.latestMasterlistImport.sourceFilename}
                                </p>
                                <p className="mt-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                                    {data.latestMasterlistImport.totalRows} rows &middot; +
                                    {data.latestMasterlistImport.createdCount} new &middot;{" "}
                                    {data.latestMasterlistImport.flaggedReviewCount} flagged
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                                    {formatManilaTimestamp(data.latestMasterlistImport.createdAt)}
                                </p>
                            </div>
                        ) : (
                            <p className="text-xs text-muted-foreground">
                                No masterlist imports recorded yet.
                            </p>
                        )}
                    </Link>
                </div>
            </section>

            <AuditHighlightsCard
                title="Recent Break-Glass & System Audit Activity"
                description="Account, masterlist, term, officer appointment, and break-glass override entries"
                entries={data.auditHighlights}
            />

            <div className="flex flex-col gap-4 border-t border-border pt-6">
                <div>
                    <h2 className="text-lg font-semibold tracking-tight">
                        Operational Oversight (Read-Only)
                    </h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                        Visibility into active-term operational status. Executive actions on target
                        screens continue to require explicit Break-Glass justification.
                    </p>
                </div>

                {!data.activeTerm ? (
                    <div className="rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
                        No academic term is currently active. Activate an academic term in Terms
                        &amp; Officers to view active-term operational oversight.
                    </div>
                ) : (
                    <>
                        <GovernanceAttentionStrip
                            activeTerm={data.activeTerm}
                            oversight={data.oversight}
                            heading="Active-Term Operational Snapshot (Read-Only)"
                        />

                        <CommitteeHeadWarningsBanner
                            warnings={data.oversight.reassignmentWarnings}
                            readOnly
                        />

                        <ActiveEventsOverviewCard
                            activeTerm={data.activeTerm}
                            oversight={data.oversight}
                        />

                        <UpcomingMeetingCard oversight={data.oversight} readOnly />
                    </>
                )}
            </div>
        </div>
    );
}
