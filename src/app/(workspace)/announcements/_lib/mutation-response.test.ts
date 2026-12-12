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

describe("announcement mutation response", () => {
    it.each([502, 504, 200, 201])("rejects HTML at HTTP %s without parser text", async (status) => {
        const result = await readAnnouncementResponse(
            new Response("<html>Gateway</html>", { status }),
        );
        expect(result.ok).toBe(false);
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
        expect((await readAnnouncementResponse(Response.json(body))).ok).toBe(false);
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
        expect(await readAnnouncementResponse(Response.json(body, { status: 502 }))).toEqual({
            ok: false,
            error: { message: "Announcement could not be saved. Try again." },
        });
    });
    it("rejects an empty response", async () => {
        expect((await readAnnouncementResponse(new Response(null, { status: 204 }))).ok).toBe(
            false,
        );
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
