import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { getServerSession, resolvePostLoginRedirect, sanitizeNextPath } from "@/lib/auth/server";

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ next?: string }>;
}) {
    const params = await searchParams;
    const safeNext = sanitizeNextPath(params.next);
    const session = await getServerSession();

    // Only redirect off /login when PostgreSQL validates an ACTIVE session
    if (session && session.user.accountStatus === "ACTIVE") {
        redirect(resolvePostLoginRedirect(session.user.systemRole, safeNext));
    }

    return <LoginForm nextPath={safeNext} />;
}
