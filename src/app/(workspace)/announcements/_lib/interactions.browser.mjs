// Run with an authenticated Playwright Page against disposable fixtures only.
// The caller supplies an Executive page and a mutable published notice URL.
import assert from "node:assert/strict";

const checkRecords =
    /could not be verified.*check the announcements list.*drafts.*before retrying/i;

export async function checkAnnouncementInteractions(page, noticeUrl) {
    const list = new URL("/announcements", noticeUrl).href;
    const button = (name) => page.getByRole("button", { name, exact: true });
    const section = page.locator("header").getByText("Announcements", { exact: true });
    await page.goto(list + "?status=DRAFT&audience=OFFICERS_ONLY");
    await section.waitFor();
    assert.equal(await page.locator("#status").inputValue(), "DRAFT");
    assert.equal(await page.locator("#audience").inputValue(), "OFFICERS_ONLY");
    await page.getByRole("link", { name: "Announcements", exact: true }).first().click();
    await page.waitForURL(list);
    await page.locator('#status:has(option[value="PUBLISHED"]:checked)').waitFor();
    assert.equal(await page.locator("#audience").inputValue(), "");
    await page.goto(noticeUrl);
    await section.waitFor();
    const confirm = button("Archive permanently");
    await button("Archive").click();
    await confirm.waitFor();
    await button("Edit published content").click();
    assert.equal(await confirm.count(), 0);
    await button("Cancel editing").click();
    assert.equal(await confirm.count(), 0);

    const api = new URL(noticeUrl);
    api.pathname = "/api" + api.pathname;
    const alert = page.locator("main").getByRole("alert");
    try {
        for (const status of [502, 200]) {
            await page.route(
                api.href,
                (route) => route.fulfill({ status, body: "<html>Gateway</html>" }),
                { times: 1 },
            );
            if (status === 502) {
                await button("Archive").click();
                await confirm.waitFor();
                await page.getByRole("button", { name: /^(Pin announcement|Unpin)$/ }).click();
            } else {
                await button("Edit published content").click();
                await page.getByLabel("Title", { exact: true }).fill("Retained changes");
                await button("Save changes").click();
            }
            await alert
                .filter({
                    hasText: checkRecords,
                })
                .waitFor();
            assert.doesNotMatch(await alert.innerText(), /Gateway|SyntaxError|Unexpected token/);
            assert.equal(await confirm.count(), 0);
        }
        assert.equal(
            await page.getByLabel("Title", { exact: true }).inputValue(),
            "Retained changes",
        );
        assert.equal(page.url(), noticeUrl);
    } finally {
        await page.unroute(api.href);
    }
}

// Reuse with each consumer's Super Admin trigger. Never confirm a real override.
export async function checkBreakGlassKeyboard(page, trigger) {
    const dialog = page.getByRole("dialog");
    const reason = dialog.getByRole("textbox");
    const focused = async (locator) =>
        assert(await locator.evaluate((node) => document.activeElement === node));
    await trigger.click();
    await reason.waitFor();
    await focused(reason);
    const close = dialog.getByRole("button", { name: /Close break-glass/ });
    const submit = dialog.getByRole("button", { name: "Confirm Override" });
    assert(await submit.isDisabled());
    await page.keyboard.press("Shift+Tab");
    await focused(close);
    await page.keyboard.press("Shift+Tab");
    await focused(dialog.getByRole("button", { name: "Cancel" }));
    await reason.fill("Synthetic keyboard check");
    await submit.focus();
    await page.keyboard.press("Tab");
    await focused(close);
    await page.mouse.click(3, 3);
    await page.keyboard.press("Tab");
    assert(await dialog.evaluate((node) => node.contains(document.activeElement)));
    await trigger.evaluate((node) => node.focus());
    assert(await dialog.evaluate((node) => node.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await focused(trigger);
}

// A pending override cannot be dismissed or double-submitted. Intercept the request
// so that the synthetic rejection also checks recovery without changing the notice.
export async function checkPendingOverride(page, trigger) {
    const dialog = page.getByRole("dialog");
    const path = new URL(page.url());
    path.pathname = "/api" + path.pathname;
    const pending = Promise.withResolvers();
    const intercept = async (route) => {
        await pending.promise;
        await route.fulfill({ status: 504, body: "<html>Gateway</html>" });
    };
    await page.route(path.href, intercept);
    try {
        await trigger.click();
        await dialog.getByRole("textbox").fill("Synthetic pending check");
        await dialog.getByRole("button", { name: "Confirm Override" }).click();
        await dialog.getByText("Applying Override...").waitFor();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Tab");
        assert(await dialog.evaluate((node) => node === document.activeElement));
        assert.equal(await dialog.locator("button:enabled,textarea:enabled").count(), 0);
        pending.resolve();
        await dialog.getByText(checkRecords).waitFor();
        assert(await dialog.evaluate((node) => node.contains(document.activeElement)));
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await dialog.waitFor({ state: "detached" });
    } finally {
        pending.resolve();
        await page.unroute(path.href, intercept);
    }
}

// Use a disposable Officer account. Let the server create one draft, then lose its reply.
export async function checkUnverifiedDraft(page, base, failure) {
    const api = new URL("/api/announcements", base).href;
    const url = new URL("/announcements/new", base).href;
    await page.goto(url);
    const title = "Committee briefing " + failure;
    const body = "<p>Bring the revised schedule.</p>";
    await page.fill("#announcement-title", title);
    await page.fill("#announcement-body", body);
    await page.selectOption("#announcement-audience", "OFFICERS_ONLY");
    await page.selectOption("#announcement-event", { index: 1 });
    const fields = page.locator("main input, main textarea, main select");
    const values = () => fields.evaluateAll((nodes) => nodes.map((node) => node.value));
    const before = await values();
    let posts = 0;
    let saved;
    const intercept = async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (++posts > 1) return route.abort();
        const response = await route.fetch();
        assert.equal(response.status(), 201);
        saved = (await response.json()).data.announcement;
        if (failure === "transport") return route.abort("connectionreset");
        return route.fulfill({ status: 504, body: "<html>Gateway timeout</html>" });
    };
    await page.route(api, intercept);
    try {
        await page.getByRole("button", { name: "Save draft" }).click();
        const alert = page.locator("main").getByRole("alert");
        await alert.filter({ hasText: checkRecords }).waitFor();
        assert.doesNotMatch(
            await alert.innerText(),
            /save again|try again|failed to fetch|gateway/i,
        );
        assert.equal(page.url(), url);
        assert.deepEqual(await values(), before);
        const detail = await page.request.get(api + "/" + saved.id);
        const draft = (await detail.json()).data.announcement;
        assert.equal(draft.status, "DRAFT");
        assert.equal(draft.title, title);
        assert.equal(draft.bodyHtml, body);
        assert.equal(posts, 1);
    } finally {
        await page.unroute(api, intercept);
    }
}
