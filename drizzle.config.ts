import { defineConfig } from "drizzle-kit";

import { loadEnvFiles } from "./src/config/load-env";

loadEnvFiles("development");

export default defineConfig({
    schema: "./src/db/schema/index.ts",
    out: "./drizzle",
    dialect: "postgresql",
    dbCredentials: {
        url: process.env.DIRECT_DATABASE_URL ?? "",
    },
    strict: true,
    verbose: true,
});
