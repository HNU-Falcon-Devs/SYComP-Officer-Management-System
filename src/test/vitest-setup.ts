import { vi } from "vitest";
import { loadEnvFiles } from "../config/load-env";

vi.mock("server-only", () => ({}));

loadEnvFiles("test");

const requireDbTests = process.env.REQUIRE_DB_TESTS === "1" || process.env.CI === "true" || process.env.CI === "1";

if (requireDbTests && !process.env.DIRECT_DATABASE_URL?.trim()) {
    throw new Error(
        "DIRECT_DATABASE_URL is required when CI=true or REQUIRE_DB_TESTS=1; refusing to skip database integration tests.",
    );
}
