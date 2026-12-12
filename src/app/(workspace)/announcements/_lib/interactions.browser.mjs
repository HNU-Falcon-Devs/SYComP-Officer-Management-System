// Run with an authenticated Playwright Page against disposable fixtures only.
// The caller supplies an Executive page and a mutable published notice URL.
import assert from "node:assert/strict";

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
                    hasText: status === 502 ? /could not be saved/ : /could not be verified/,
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
        await dialog.getByText(/could not be saved/).waitFor();
        assert(await dialog.evaluate((node) => node.contains(document.activeElement)));
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await dialog.waitFor({ state: "detached" });
    } finally {
        pending.resolve();
        await page.unroute(path.href, intercept);
    }
}
