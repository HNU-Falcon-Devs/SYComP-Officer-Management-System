import { redirect } from "next/navigation";
import { ROUTES } from "@/config/routes";
import { getDefaultHomeForRole, getServerSession } from "@/lib/auth/server";

export default async function HomePage(): Promise<never> {
    const session = await getServerSession();
    if (!session) {
        redirect(ROUTES.auth.login);
    }
    if (session.user.accountStatus !== "ACTIVE") {
        redirect(ROUTES.auth.accountHold);
    }
    redirect(getDefaultHomeForRole(session.user.systemRole));
}
