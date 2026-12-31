/**
 * Settings › Environments in a browser: the page at 390, 1024 and 1440 px in
 * light and dark, held to axe's WCAG 2.2 AA scan and never running off the
 * side; the environment it names is the one the server answers (the dev
 * server's site is local, the production server's live), with that
 * environment's sections and no other; reached from the Settings panel; and
 * read-only for someone who may read settings but not change them, whose
 * change the route refuses.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { fileAccount, test } from "./support/test";

const PAGE = "/settings/environments";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;

/** The admin's name for an environment: production is "Live". */
const NAMES: Readonly<Record<string, string>> = {
  local: "Local",
  staging: "Staging",
  production: "Live",
};

/** The environment the server says this site is in. */
async function environmentOf(api: APIRequestContext): Promise<string> {
  const res = await api.get("/admin/api/environment/settings");
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { environment: string }).environment;
}

async function openPage(page: Page, theme: Theme = "light") {
  await gotoAdmin(page, PAGE, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "Environments" })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "This site" })).toBeVisible();
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`the page at ${width} px (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page, theme);
      const environment = await environmentOf(page.request);
      const name = NAMES[environment];
      await expect(
        page
          .getByRole("region", { name: "This site" })
          .getByRole("img", { name: new RegExp(`^Environment: ${name}`) })
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Safety defaults in effect" })
      ).toBeVisible();
      // The test inbox and the webhook switches are staging's alone; held
      // sends are listed wherever a site holds them, never on live.
      await expect(
        page.getByRole("region", { name: "Test inbox" })
      ).toHaveCount(environment === "staging" ? 1 : 0);
      await expect(
        page.getByRole("region", {
          name: "Held newsletters and scheduled sends",
        })
      ).toHaveCount(environment === "production" ? 0 : 1);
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
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Environments", exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/settings\/environments$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Environments" })
  ).toBeVisible();
});

test.describe("for someone who may read settings but not change them", () => {
  let reader: LimitedUser | undefined;
  let admin: APIRequestContext | undefined;

  test.beforeAll(async ({ browser, playwright }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "";
    admin = await playwright.request.newContext({
      baseURL,
      storageState: await fileAccount(baseURL, testInfo),
    });
    reader = await signInAsLimitedUser(browser, admin, baseURL, [
      "read-settings",
    ]);
  });
  test.afterAll(async () => {
    await reader?.context.close();
    await admin?.dispose();
  });

  test("the page is read-only, saying why, and the route refuses a change", async ({}, testInfo) => {
    const page = await reader!.context.newPage();
    await openPage(page);
    await expect(
      page.getByText(
        "You can see these settings. Only admins and super admins can change them."
      )
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
    const refused = await page.request.patch(
      "/admin/api/environment/test-inbox",
      {
        data: { address: "qa@example.com" },
        headers: {
          Origin: new URL(testInfo.project.use.baseURL ?? "").origin,
        },
      }
    );
    expect(refused.status()).toBe(403);
    await expectNoAxeViolations(page);
  });
});
