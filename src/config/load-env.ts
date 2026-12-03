import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export function loadEnvFiles(
    mode: "development" | "test",
    directory = process.cwd(),
    env: Record<string, string | undefined> = process.env,
): void {
    if (env.CI === "true" || env.CI === "1" || env.SKIP_DOTENV === "1") {
        return;
    }

    const files = mode === "test"
        ? [".env.test.local", ".env.test"]
        : [".env.local", ".env"];

    for (const file of files) {
        let content: string;
        try {
            content = readFileSync(join(directory, file), "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                continue;
            }
            throw error;
        }

        for (const [key, value] of Object.entries(parseEnv(content))) {
            if (env[key] === undefined) {
                env[key] = value;
            }
        }
    }
}
