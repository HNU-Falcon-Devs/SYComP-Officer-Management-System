import { describe, expect, it } from "vitest";
import { readAnnouncementResponse } from "./mutation-response";

const id = "11111111-1111-4111-8111-111111111111";
const stamp = "2026-12-12T16:30:00.000Z";
const announcement = {
    id,
    academicTermId: id,
    eventId: null,
    eventTitle: null,
    eventSlug: null,
    readOnlyReason: null,
    title: "Synthetic notice",
    bodyHtml: "<p>Notice</p>",
    audience: "ALL_MEMBERS",
    status: "DRAFT",
    isPinned: false,
    authoredBy: id,
    publishedBy: null,
    publishedAt: null,
    updatedAt: stamp,
    createdAt: stamp,
};

const unverified = {
    ok: false,
    error: {
        code: "ANNOUNCEMENT_RESPONSE_UNVERIFIED",
        message: expect.stringMatching(/check the announcements list.*drafts.*before retrying/i),
    },
};

describe("announcement mutation response", () => {
    it.each([408, 500, 502, 503, 504])(
        "does not trust a typed error at HTTP %s",
        async (status) => {
            const body = { error: { code: "UPSTREAM", message: "Try again." } };
            expect(await readAnnouncementResponse(Response.json(body, { status }))).toEqual(
                unverified,
            );
        },
    );
    it("keeps a definitive permission rejection", async () => {
        const error = { code: "FORBIDDEN", message: "Permission denied." };
        expect(await readAnnouncementResponse(Response.json({ error }, { status: 403 }))).toEqual({
            ok: false,
            error,
        });
    });
    it.each([502, 504, 200, 201])("rejects HTML at HTTP %s without parser text", async (status) => {
        const result = await readAnnouncementResponse(
            new Response("<html>Gateway</html>", { status }),
        );
        expect(result).toEqual(unverified);
        expect(JSON.stringify(result)).not.toMatch(/Unexpected token|Gateway|SyntaxError/);
    });
    it.each(
        [
            null,
            [],
            {},
            { data: {} },
            { data: { announcement: {} } },
            { data: { announcement: { ...announcement, updatedAt: "invalid" } } },
        ].map((body) => ({ body })),
    )("rejects malformed success $body", async ({ body }) => {
        expect(await readAnnouncementResponse(Response.json(body))).toEqual(unverified);
    });
    it.each(
        [
            null,
            {},
            { error: "Gateway" },
            { error: { code: "BAD", message: ["Gateway"] } },
            { data: {}, error: { code: "BAD", message: "Gateway" } },
        ].map((body) => ({ body })),
    )("uses safe fallback for invalid error $body", async ({ body }) => {
        expect(await readAnnouncementResponse(Response.json(body, { status: 400 }))).toEqual(
            unverified,
        );
    });
    it.each([204, 502, 504])("treats an empty HTTP %s response as unverified", async (status) => {
        expect(await readAnnouncementResponse(new Response(null, { status }))).toEqual(unverified);
    });
    it("retains typed conflict and validation messages", async () => {
        expect(
            await readAnnouncementResponse(
                Response.json(
                    { error: { code: "ANNOUNCEMENT_CHANGED", message: "Reload" } },
                    { status: 409 },
                ),
            ),
        ).toEqual({ ok: false, error: { code: "ANNOUNCEMENT_CHANGED", message: "Reload" } });
        expect(
            await readAnnouncementResponse(
                Response.json(
                    {
                        error: {
                            code: "VALIDATION_ERROR",
                            message: "Invalid",
                            details: { issues: [{ message: "Title required" }] },
                        },
                    },
                    { status: 400 },
                ),
            ),
        ).toEqual({ ok: false, error: { code: "VALIDATION_ERROR", message: "Title required" } });
    });
    it("rejects mismatched identity but accepts a valid result", async () => {
        expect(
            (await readAnnouncementResponse(Response.json({ data: { announcement } }), "different"))
                .ok,
        ).toBe(false);
        expect(
            await readAnnouncementResponse(Response.json({ data: { announcement } }), id),
        ).toEqual({ ok: true, announcement });
    });
});
