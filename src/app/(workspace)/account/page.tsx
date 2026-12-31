import { NotificationPreferences } from "@/components/shells/notification-preferences";
import { InstallApp } from "@/components/shells/pwa";
import { AccountSecurityForms } from "@/components/auth/account-security-forms";
import { requireServerAuth } from "@/lib/auth/server";

export default async function WorkspaceAccountPage() {
    const { actor } = await requireServerAuth("account:self:update", (user) => ({
        targetUserId: user.id,
    }));
    const universityDomain = process.env.UNIVERSITY_EMAIL_DOMAIN ?? "hnu.edu.ph";

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">Account Security</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Bind your official university email and update your officer password.
                </p>
            </div>
            <InstallApp />
            <NotificationPreferences />
            <AccountSecurityForms actor={actor} universityDomain={universityDomain} />
        </div>
    );
}
