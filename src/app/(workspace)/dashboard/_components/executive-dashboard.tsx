import Link from "next/link";
import { QrCode, UserCheck } from "lucide-react";
import { ROUTES } from "@/config/routes";
import type { ExecutiveDashboardData } from "../_lib/queries";
import {
    ActiveEventsOverviewCard,
    AuditHighlightsCard,
    CommitteeHeadWarningsBanner,
    GovernanceAttentionStrip,
    UpcomingMeetingCard,
} from "./oversight-sections";

interface ExecutiveDashboardProps {
    actor: {
        fullName: string;
        studentIdNumber: string;
    };
    data: ExecutiveDashboardData;
}

export function ExecutiveDashboard({ actor, data }: ExecutiveDashboardProps) {
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        Executive Operations Cockpit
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

                <div className="flex flex-wrap items-center gap-2.5">
                    <Link
                        href={ROUTES.workspace.scanner}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 sm:min-h-10"
                    >
                        <QrCode className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>QR Scanner</span>
                    </Link>
                    <Link
                        href={ROUTES.workspace.account}
                        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-3.5 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 sm:min-h-10"
                    >
                        <UserCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        <span>Account security</span>
                    </Link>
                </div>
            </div>

            {!data.activeTerm ? (
                <div className="rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
                    No academic term is currently active. Active-term proposals, deliverables,
                    events, and meetings will populate once a Super Admin activates a term.
                </div>
            ) : null}

            <GovernanceAttentionStrip
                activeTerm={data.activeTerm}
                oversight={data.oversight}
                heading="Governance Attention"
            />

            <CommitteeHeadWarningsBanner warnings={data.oversight.reassignmentWarnings} />

            <ActiveEventsOverviewCard
                activeTerm={data.activeTerm}
                oversight={data.oversight}
            />

            <div className="grid gap-6 lg:grid-cols-2">
                <UpcomingMeetingCard oversight={data.oversight} />
                <AuditHighlightsCard
                    title="Recent High-Impact Audit Highlights"
                    description="Latest 5 governance, approval, attendance, and break-glass actions"
                    entries={data.auditHighlights}
                />
            </div>
        </div>
    );
}
