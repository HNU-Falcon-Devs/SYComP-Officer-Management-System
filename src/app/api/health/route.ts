import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDb } from "@/db";
import { apiError, apiJson } from "@/lib/auth/server";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function GET() {
    await connection();

    try {
        await getDb().execute(sql`SELECT 1`);
        return apiJson(
            { status: "ok", timestamp: new Date().toISOString() },
            200,
            NO_STORE_HEADERS,
        );
    } catch {
        return apiError(
            503,
            "DB_UNAVAILABLE",
            "Database health check failed.",
            undefined,
            NO_STORE_HEADERS,
        );
    }
}
