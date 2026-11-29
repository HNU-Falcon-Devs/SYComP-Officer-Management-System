import { vi } from "vitest";

vi.mock("server-only", () => ({}));

if (process.env.SKIP_DOTENV !== "1") {
    try {
        process.loadEnvFile?.();
    } catch {
        // Ignore when .env does not exist (e.g., DB-less local unit runs)
    }
}

const requireDbTests = process.env.REQUIRE_DB_TESTS === "1" || process.env.CI === "true";

if (requireDbTests && !process.env.DIRECT_DATABASE_URL?.trim()) {
    throw new Error(
        "DIRECT_DATABASE_URL is required when CI=true or REQUIRE_DB_TESTS=1; refusing to skip database integration tests.",
    );
}
