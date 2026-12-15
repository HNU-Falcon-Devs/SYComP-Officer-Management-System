import { getDb } from "@/db";
import { requireServerAuth } from "@/lib/auth/server";
import { ExecutiveDashboard } from "./_components/executive-dashboard";
import { OfficerDashboard } from "./_components/officer-dashboard";
import { SuperAdminDashboard } from "./_components/super-admin-dashboard";
import {
    loadExecutiveDashboardData,
    loadOfficerDashboardData,
    loadSuperAdminDashboardData,
} from "./_lib/queries";

export default async function WorkspaceDashboardPage() {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();
    const now = new Date();

    if (actor.systemRole === "SUPER_ADMIN") {
        const data = await loadSuperAdminDashboardData(db, now);
        return (
            <SuperAdminDashboard
                actor={{
                    fullName: actor.fullName,
                    studentIdNumber: actor.studentIdNumber,
                }}
                data={data}
            />
        );
    }

    if (actor.systemRole === "EXECUTIVE") {
        const data = await loadExecutiveDashboardData(db, now);
        return (
            <ExecutiveDashboard
                actor={{
                    fullName: actor.fullName,
                    studentIdNumber: actor.studentIdNumber,
                }}
                data={data}
            />
        );
    }

    const data = await loadOfficerDashboardData(db, actor, now);
    return (
        <OfficerDashboard
            actor={{
                fullName: actor.fullName,
                studentIdNumber: actor.studentIdNumber,
            }}
            data={data}
            renderedAtIso={now.toISOString()}
        />
    );
}
