import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { buildDirectoryUserWhere } from "./directory";

const pgDialect = new PgDialect();

describe("buildDirectoryUserWhere", () => {
    it("returns undefined when all filters are empty or whitespace-only", () => {
        expect(buildDirectoryUserWhere({})).toBeUndefined();
        expect(buildDirectoryUserWhere({ q: "   ", status: "", role: "" })).toBeUndefined();
    });

    it("escapes LIKE wildcards and searches student ID, full name, and email", () => {
        const clause = buildDirectoryUserWhere({ q: "  50%_test\\path  " });
        expect(clause).toBeDefined();

        const compiled = pgDialect.sqlToQuery(clause as SQL);
        expect(compiled.sql).toContain('"student_id_number" ilike');
        expect(compiled.sql).toContain('"full_name" ilike');
        expect(compiled.sql).toContain('"university_email" ilike');
        expect(compiled.params).toEqual([
            "%50\\%\\_test\\\\path%",
            "%50\\%\\_test\\\\path%",
            "%50\\%\\_test\\\\path%",
        ]);
    });

    it("combines q, status, and role filters with AND", () => {
        const clause = buildDirectoryUserWhere({
            q: "juan",
            status: "ACTIVE",
            role: "OFFICER",
        });
        expect(clause).toBeDefined();

        const compiled = pgDialect.sqlToQuery(clause as SQL);
        expect(compiled.sql).toContain(" and ");
        expect(compiled.sql).toContain('"account_status" =');
        expect(compiled.sql).toContain('"system_role" =');
        expect(compiled.params).toContain("%juan%");
        expect(compiled.params).toContain("ACTIVE");
        expect(compiled.params).toContain("OFFICER");
    });
});
