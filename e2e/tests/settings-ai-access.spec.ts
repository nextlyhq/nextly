/**
 * Settings › AI › Access in a browser, on a site with the AI package:
 *
 * - The page at 390, 1024 and 1440 px in light and dark, held to axe's WCAG
 *   2.2 AA scan and never running off the side: the four levels and their
 *   lines, and the question Full asks.
 * - First in the Settings panel's AI group, ahead of the package's own pages.
 * - From the keyboard: the arrow keys save nothing, Space saves the level it
 *   is pressed on, and the server holds it after a reload.
 * - Full is asked about, and cancelling leaves the level as it was.
 * - An admin and an editor, who don't manage AI access, reach it from the
 *   Settings panel and read the level, with nothing to change; the server
 *   answers them the level alone and refuses them a change.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInWithSiteRole, type LimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

const PAGE = "/settings/ai/access";
const ROUTE = "/admin/api/ai-access";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;
const READ_ONLY = "Only people who manage AI access can change this.";

// One level for the whole site, set and read here; users of the site's roles.
// Each test sets the level it starts from, so one that fails skips no other.
test.describe.configure({ lock: [LOCK.aiAccess, LOCK.usersRoles] });

let admin: APIRequestContext;
const readers: LimitedUser[] = [];

/** The level the server holds. */
async function levelNow(): Promise<string> {
  const answer = await admin.get(ROUTE);
  expect(answer.ok(), await answer.text()).toBe(true);
  return ((await answer.json()) as { level: string }).level;
}

/** Puts the site at `to`, whatever it is at. */
async function setLevel(to: string, origin: string): Promise<void> {
  const answer = await admin.patch(ROUTE, {
    data: { from: await levelNow(), to },
    headers: { origin },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL ?? "";
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
});

test.beforeEach(async ({ baseURL }) => {
  await setLevel("off", new URL(baseURL ?? "").origin);
});

test.afterAll(async ({}, testInfo) => {
  await setLevel("off", new URL(testInfo.project.use.baseURL ?? "").origin);
  for (const reader of readers) await reader.context.close();
  await admin.dispose();
});

const settingsPanel = (page: Page) => page.getByTestId("sub-sidebar");
const levels = (page: Page) =>
  page.getByRole("radiogroup", { name: "What agents may do" });
const level = (page: Page, name: string) =>
  levels(page).getByRole("radio", { name, exact: true });

async function openPage(page: Page, theme: Theme = "light"): Promise<void> {
  await gotoAdmin(page, PAGE, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "AI access" })
  ).toBeVisible();
}

/** Nothing runs off the side, and axe finds nothing. */
async function expectFitsAndPassesAxe(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
  );
  expect(overflow).toBe(false);
  await expectNoAxeViolations(page);
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`the page, and the question before Full, at ${width} px (${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page, theme);
      await expect(levels(page).getByRole("radio")).toHaveCount(4);
      await expect(level(page, "Off")).toBeChecked();
      await expect(
        page.getByText("The command line can't reach the live site either.")
      ).toBeVisible();
      await expectFitsAndPassesAxe(page);

      await level(page, "Full").click();
      const question = page.getByRole("alertdialog", {
        name: "Set AI access to Full?",
      });
      await expect(question).toBeVisible();
      await expectFitsAndPassesAxe(page);
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toHaveCount(0);
      await expect(level(page, "Off")).toBeChecked();
      expect(await levelNow()).toBe("off");
    });
  }
}

test("is first in the Settings panel's one AI group, ahead of the package's pages", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  const panel = settingsPanel(page);
  await expect(panel.getByRole("link", { name: "Models" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(panel.getByText("AI", { exact: true })).toHaveCount(1);
  const inAI = await panel
    .locator('a[href^="/admin/settings/ai/"]')
    .allInnerTexts();
  expect(inAI.map(text => text.trim())).toEqual([
    "Access",
    "Models",
    "Usage",
    "Instructions",
  ]);
  await panel.getByRole("link", { name: "Access", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/settings\/ai\/access$/);
});

test("from the keyboard, saves the level Space is pressed on and none passed on the way", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  // Every change the page asks for, in order.
  const asked: unknown[] = [];
  page.on("request", request => {
    if (request.method() === "PATCH" && request.url().endsWith(ROUTE)) {
      asked.push(request.postDataJSON());
    }
  });

  await level(page, "Off").focus();
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Read only")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Drafts")).toBeFocused();
  await expect(level(page, "Off")).toBeChecked();
  // Every owner is emailed about a change, and by now the suite has made many:
  // the answer can wait behind the emails of the change before it.
  const answered = page.waitForResponse(
    response =>
      response.request().method() === "PATCH" && response.url().endsWith(ROUTE),
    { timeout: 30_000 }
  );
  await page.keyboard.press("Space");

  expect((await answered).ok()).toBe(true);
  await expect(page.getByText("AI access set to Drafts")).toBeVisible();
  await expect(level(page, "Drafts")).toBeChecked();
  await expect(level(page, "Drafts")).toBeFocused();
  expect(asked).toEqual([{ from: "off", to: "drafts" }]);

  await page.reload();
  await expect(level(page, "Drafts")).toBeChecked({ timeout: 30_000 });
});

test("a double click on Full only asks, and the confirm sets it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page);
  await level(page, "Full").dblclick();
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await levelNow()).toBe("off");

  // The confirm answers nothing in its first moment, so press until it does.
  await expect(async () => {
    await question.getByRole("button", { name: "Set to Full" }).click();
    await expect(question).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await expect(level(page, "Full")).toBeChecked();
  expect(await levelNow()).toBe("full");
});

test("shows the level somebody else set meanwhile, and says so", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  await expect(level(page, "Off")).toBeChecked();
  await setLevel("read-only", new URL(baseURL ?? "").origin);

  await level(page, "Drafts").click();
  await expect(
    page.getByText(/somebody else set AI access to Read only meanwhile/)
  ).toBeVisible();
  await expect(level(page, "Read only")).toBeChecked();
  expect(await levelNow()).toBe("read-only");
});

for (const role of ["editor", "admin"] as const) {
  test(`the ${role} role reaches it from Settings and reads the level, with nothing to change`, async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "";
    const { origin } = new URL(baseURL);
    await setLevel("drafts", origin);
    const reader = await signInWithSiteRole(browser, admin, baseURL, role);
    readers.push(reader);
    const page = await reader.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await gotoAdmin(page, "/");
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await settingsPanel(page)
      .getByRole("link", { name: "Access", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "AI access" })
    ).toBeVisible();
    await expect(page.getByText(READ_ONLY)).toBeVisible();
    await expect(
      page.locator("main").getByText("Drafts", { exact: true })
    ).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expectFitsAndPassesAxe(page);

    const read = await page.request.get(ROUTE);
    expect(await read.json()).toEqual({ level: "drafts", turnedOff: false });
    const change = await page.request.patch(ROUTE, {
      data: { from: "drafts", to: "full" },
      headers: { origin },
    });
    expect(change.status()).toBe(403);
    expect(await levelNow()).toBe("drafts");
  });
}
