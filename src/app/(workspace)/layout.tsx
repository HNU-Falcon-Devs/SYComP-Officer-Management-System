import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { academicTerms } from "@/db/schema";
import { requireServerAuth } from "@/lib/auth/server";
import { ShellB } from "@/components/shells/shell-b";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
    const { actor } = await requireServerAuth("event:workspace:view");
    const db = getDb();

    const [activeTerm] = await db
        .select({ code: academicTerms.code, name: academicTerms.name })
        .from(academicTerms)
        .where(eq(academicTerms.status, "ACTIVE"))
        .limit(1);

    return (
        <ShellB actor={actor} activeTerm={activeTerm ?? null}>
            {children}
        </ShellB>
    );
}
