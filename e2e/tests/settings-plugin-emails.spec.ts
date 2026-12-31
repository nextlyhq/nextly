/**
 * Settings › Plugin emails in a browser, as the site's owner sees it and as
 * no one else does:
 *
 * - The page at 390, 1024 and 1440 px in light and dark, held to axe's WCAG
 *   2.2 AA scan and never running off the side: the AI package's card, its
 *   email's words and limit, and the switch named for it.
 * - Reached from the Settings panel.
 * - The switch turns the email off from the keyboard, says so, keeps it off
 *   after a reload as the server holds it, and turns it back on.
 * - An editor and an admin who is not an owner find no link to it in the
 *   panel, and are refused the page at its address.
 *
 * The AI package is on the suite's own servers (`NEXTLY_E2E_STYLE_FIXTURE`),
 * and it declares one email to the owners.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInWithSiteRole, type LimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

const PAGE = "/settings/plugin-emails";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;
const AI_PACKAGE = "@nextlyhq/plugin-ai";
const SWITCH = "Send: AI providers changed in the config";

/**
 * The Settings panel, found as the other shell specs find it: the panel is
 * an `<aside>`, not a navigation landmark, so a link looked for under
 * `getByRole("navigation")` is never there to find.
 */
const settingsPanel = (page: Page) => page.getByTestId("sub-sidebar");

async function openPage(page: Page, theme: Theme = "light") {
  await gotoAdmin(page, PAGE, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "Plugin emails" })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: AI_PACKAGE })).toBeVisible();
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`the page at ${width} px (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page, theme);
      const card = page.getByRole("region", { name: AI_PACKAGE });
      await expect(
        card.getByText("AI providers changed in the config", { exact: true })
      ).toBeVisible();
      await expect(
        card.getByText(
          "Content may now be sent to an AI provider or address it was not sent to before."
        )
      ).toBeVisible();
      await expect(card.getByText("Up to 3 a day")).toBeVisible();
      await expect(card.getByRole("switch", { name: SWITCH })).toBeVisible();
      // Nothing runs off the side of a phone.
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth
      );
      expect(overflow).toBe(false);
      await expectNoAxeViolations(page);
    });
  }
}

// Its place in the panel's order is the navigation table's own test.
test("the Settings panel leads to it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  await settingsPanel(page)
    .getByRole("link", { name: "Plugin emails", exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/settings\/plugin-emails$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Plugin emails" })
  ).toBeVisible();
});

test("the switch turns the email off from the keyboard, says so, holds after a reload, and turns it back on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  const toggle = page.getByRole("switch", { name: SWITCH });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  try {
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(page.getByText("Turned off", { exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toBeFocused();

    // The server holds it: a fresh load shows it off.
    await page.reload();
    await expect(page.getByRole("switch", { name: SWITCH })).toHaveAttribute(
      "aria-checked",
      "false"
    );
  } finally {
    // Back on whatever happened above, so no later run starts with it off.
    const again = page.getByRole("switch", { name: SWITCH });
    if ((await again.getAttribute("aria-checked")) === "false") {
      await again.click();
      await expect(page.getByText("Turned on", { exact: true })).toBeVisible();
    }
  }
  await expect(page.getByRole("switch", { name: SWITCH })).toHaveAttribute(
    "aria-checked",
    "true"
  );
});

test.describe("for anyone who is not an owner", () => {
  // Makes users of the site's roles, as the other role specs do.
  test.describe.configure({ mode: "serial", lock: [LOCK.usersRoles] });

  let admin: APIRequestContext | undefined;
  const readers: LimitedUser[] = [];

  test.beforeAll(async ({ playwright }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "";
    admin = await playwright.request.newContext({
      baseURL,
      storageState: await fileAccount(baseURL, testInfo),
    });
  });
  test.afterAll(async () => {
    for (const reader of readers) await reader.context.close();
    await admin?.dispose();
  });

  // An editor, and an admin, who holds nearly every grant but is not an
  // owner: neither is offered the page, and neither may open it.
  for (const role of ["editor", "admin"] as const) {
    test(`the ${role} role finds no link and is refused the page`, async ({
      browser,
    }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL ?? "";
      const reader = await signInWithSiteRole(browser, admin!, baseURL, role);
      readers.push(reader);
      const page = await reader.context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });

      if (role === "admin") {
        // The control: this reader reaches the Settings panel and its other
        // destinations, so the missing link is the owners-only rule.
        await gotoAdmin(page, "/settings/environments");
        await expect(
          settingsPanel(page).getByRole("link", {
            name: "Environments",
            exact: true,
          })
        ).toBeVisible();
        await expect(
          settingsPanel(page).getByRole("link", {
            name: "Plugin emails",
            exact: true,
          })
        ).toHaveCount(0);
      }

      await gotoAdmin(page, PAGE);
      await expect(
        page.getByRole("heading", {
          name: "You don't have access to this page",
        })
      ).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/settings\/plugin-emails$/);
      await expect(page.getByRole("switch")).toHaveCount(0);
      // The server refuses the list as well.
      const listed = await page.request.get(
        "/admin/api/plugin-super-admin-emails"
      );
      expect(listed.status()).toBe(403);
    });
  }
});
