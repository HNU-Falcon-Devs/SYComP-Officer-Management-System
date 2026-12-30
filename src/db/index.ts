import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getEnv } from "@/config/env";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbExecutor = Database | DbTransaction;

export interface DbConnection {
    db: Database;
    client: postgres.Sql;
}

export function createDb(connectionUrl: string, options?: { max?: number }): DbConnection {
    // Disable prepared statements/pipelining/pg_type fetch for Supavisor; drop stale sockets
    const client = postgres(connectionUrl, {
        prepare: false,
        max_pipeline: 1,
        fetch_types: false,
        max: options?.max ?? 5,
        idle_timeout: 20,
        connect_timeout: 10,
    });
    const db = drizzle(client, { schema });
    return { db, client };
}

const globalForDb = globalThis as unknown as {
    __sycompDbConnection?: DbConnection;
};

export function getDb(): Database {
    if (!globalForDb.__sycompDbConnection) {
        const connection = createDb(getEnv().DATABASE_URL);
        globalForDb.__sycompDbConnection = connection;
    }

    return globalForDb.__sycompDbConnection.db;
}
