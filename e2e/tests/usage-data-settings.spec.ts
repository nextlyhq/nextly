/**
 * Settings › General › Usage data in a browser: the section at 390, 1024 and
 * 1440 px in light and dark, held to axe's WCAG 2.2 AA scan; the switch
 * saving at once and keeping what it saved across a reload; the section
 * read-only for someone who may read but not change general settings; and
 * the admin sending nothing to the usage-data ingest address while all of
 * that happens, with the switch's own requests seen, so the recorder is shown
 * to have been listening.
 *
 * The suite's server holds no usage-data variable, so the switch is never
 * locked here: the locked state is `usage-data-first-admin.spec.ts`'s, on a
 * server of its own. This file is the only one that changes the switch, and
 * it puts it back as it found it.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { fileAccount, test } from "./support/test";

const ROUTE = "/admin/api/usage-data";
const INGEST_HOST = "telemetry.nextlyhq.com";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;

const usageSwitch = (page: Page) =>
  page.getByRole("switch", { name: "Share anonymous usage data" });

/** The section, by the name it is announced by. */
const usageSection = (page: Page) =>
  page.getByRole("region", { name: "Usage data" });

async function openSettings(page: Page, theme: Theme = "light") {
  await gotoAdmin(page, "/settings", theme);
  await expect(usageSwitch(page)).toBeVisible();
}

/** Set the switch through its route, as the site's own page would. */
async function setSwitch(
  api: APIRequestContext,
  baseURL: string,
  enabled: boolean
) {
  const res = await api.patch(ROUTE, {
    data: { enabled },
    headers: { Origin: new URL(baseURL).origin },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

async function readSwitch(api: APIRequestContext): Promise<boolean> {
  const res = await api.get(ROUTE);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { enabled: boolean }).enabled;
}

let startedOn = true;
let baseURL = "";

test.beforeAll(async ({ playwright }, testInfo) => {
  baseURL = testInfo.project.use.baseURL ?? "";
  if (!baseURL) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    startedOn = await readSwitch(admin);
    // Every test starts from on, the switch's own default.
    await setSwitch(admin, baseURL, true);
  } finally {
    await admin.dispose();
  }
});

test.afterAll(async ({ playwright }, testInfo) => {
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    await setSwitch(admin, baseURL, startedOn);
  } finally {
    await admin.dispose();
  }
});

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`the section at ${width} px (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openSettings(page, theme);
      const section = usageSection(page);
      await section.scrollIntoViewIfNeeded();
      await expect(usageSwitch(page)).toBeChecked();
      await expect(section.getByText("On", { exact: true })).toBeVisible();
      await expect(
        section.getByText(
          "Counts like how many collections you have, never your content, users or emails."
        )
      ).toBeVisible();
      await expect(
        section.getByRole("link", { name: /What we collect/ })
      ).toBeVisible();
      // No site ID and no last summary: only the switch, its line and the link.
      await expect(section).not.toContainText(/site ID|summary/i);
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

test("a link to /admin/settings#usage-data lands on the section with focus on the switch", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await gotoAdmin(page, "/settings#usage-data");
  await expect(usageSwitch(page)).toBeFocused();
  await expect(usageSection(page)).toBeInViewport();
});

test("the switch saves at once, keeps it across a reload, and the admin sends nothing to the ingest address", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await openSettings(page);

  await usageSwitch(page).click();
  await expect(page.getByText("Usage data turned off")).toBeVisible();
  await expect(usageSwitch(page)).not.toBeChecked();
  await expect(page.getByText("Off. This site sends nothing.")).toBeVisible();
  await page.reload();
  await expect(usageSwitch(page)).not.toBeChecked();
  expect(await readSwitch(page.request)).toBe(false);

  // By keyboard: focus it and press Space.
  await usageSwitch(page).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Usage data turned on")).toBeVisible();
  await expect(usageSwitch(page)).toBeChecked();
  await expect(usageSwitch(page)).toBeFocused();
  expect(await readSwitch(page.request)).toBe(true);

  // The control: the recorder saw the switch's own changes go out.
  const changes = requests.filter(url => new URL(url).pathname === ROUTE);
  expect(changes.length).toBeGreaterThanOrEqual(2);
  expect(requests.filter(url => new URL(url).host === INGEST_HOST)).toEqual([]);
});

test.describe("for someone who may read general settings but not change them", () => {
  let reader: LimitedUser | undefined;
  let admin: APIRequestContext | undefined;

  test.beforeAll(async ({ browser, playwright }, testInfo) => {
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

  test("the switch is read-only, saying why, and the route refuses a change", async () => {
    const page = await reader!.context.newPage();
    await openSettings(page);
    await expect(usageSwitch(page)).toBeChecked();
    await expect(usageSwitch(page)).toBeDisabled();
    await expect(
      page.getByText(
        "Only people who can change general settings can change this."
      )
    ).toBeVisible();
    const refused = await page.request.patch(ROUTE, {
      data: { enabled: false },
      headers: { Origin: new URL(baseURL).origin },
    });
    expect(refused.status()).toBe(403);
    expect(await readSwitch(admin!)).toBe(true);
    await expectNoAxeViolations(page);
  });
});
