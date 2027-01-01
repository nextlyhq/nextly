/**
 * Settings › AI › AI apps in a browser. Every test here is skipped on a site
 * whose MCP plugin hosts no such page, which is every site until the plugin
 * serves AI apps signing in: until then this file shows nothing about the page.
 * On a site that has it, with signing in off, which is how the suite's own site
 * is set up:
 *
 * - The page and its Connect dialog at 390, 1024 and 1440 px in light and dark,
 *   held to axe's WCAG 2.2 AA scan and never running off the side.
 * - Last in the Settings panel's AI group.
 * - From the keyboard: the button opens the dialog, the copy button copies the
 *   address, and Escape closes it and gives the focus back.
 * - What is said of AI apps, and of connecting one, while AI access is Off.
 * - An editor reaches it from the Settings panel and has the Connect button,
 *   with neither the way to add an app by hand nor the line that turns signing
 *   in on.
 *
 * Not here: a site with signing in on, so nothing of the apps added by hand or
 * of the number of connected ones; and no app is connected.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInWithSiteRole, type LimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { fileAccount, includingHidden, test } from "./support/test";

const PAGE = "/settings/ai/apps";
const LEVEL = "/admin/api/ai-access";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;
const CONNECT = "Connect an AI app";

// The site's one AI access level, set and read here, and a user of its roles.
test.describe.configure({ lock: [LOCK.aiAccess, LOCK.usersRoles] });

let admin: APIRequestContext;
let hasPage = false;
const readers: LimitedUser[] = [];

/** Puts the site at `to`, whatever it is at. */
async function setLevel(to: string, origin: string): Promise<void> {
  const now = await admin.get(LEVEL);
  expect(now.ok(), await now.text()).toBe(true);
  const { level } = (await now.json()) as { level: string };
  const answer = await admin.patch(LEVEL, {
    data: { from: level, to },
    headers: { origin },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

/** Whether the site's MCP plugin hosts the page. */
async function hostsPage(): Promise<boolean> {
  const answer = await admin.get("/admin/api/admin-meta/workspace");
  expect(answer.ok(), await answer.text()).toBe(true);
  const { plugins = [] } = (await answer.json()) as {
    plugins?: { settingsPages?: { group: string; path: string }[] }[];
  };
  return plugins
    .flatMap(plugin => plugin.settingsPages ?? [])
    .some(({ group, path }) => group === "ai" && path === "apps");
}

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL ?? "";
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  hasPage = await hostsPage();
});

test.beforeEach(async ({ baseURL }) => {
  test.skip(!hasPage, "the site's MCP plugin hosts no AI apps page");
  await setLevel("drafts", new URL(baseURL ?? "").origin);
});

test.afterAll(async ({}, testInfo) => {
  await setLevel("off", new URL(testInfo.project.use.baseURL ?? "").origin);
  for (const reader of readers) await reader.context.close();
  await admin.dispose();
});

const settingsPanel = (page: Page) => page.getByTestId("sub-sidebar");
const connect = (page: Page) => page.getByRole("button", { name: CONNECT });
const dialog = (page: Page) => page.getByRole("dialog", { name: CONNECT });

async function openPage(page: Page, theme: Theme = "light"): Promise<void> {
  await gotoAdmin(page, PAGE, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "AI apps" })
  ).toBeVisible();
  await expect(connect(page)).toBeVisible();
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
    test(`the page, and each app's steps, at ${width} px (${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page, theme);
      await expectFitsAndPassesAxe(page);

      await connect(page).click();
      await expect(dialog(page)).toBeVisible();
      for (const tab of await dialog(page).getByRole("tab").all()) {
        await tab.click();
        await expect(dialog(page).getByRole("tabpanel")).toBeVisible();
        // A long command scrolls in its own box, never the dialog around it.
        const runsOff = await dialog(page).evaluate(
          element => element.scrollWidth > element.clientWidth
        );
        expect(runsOff, (await tab.textContent()) ?? "").toBe(false);
      }
      await expectFitsAndPassesAxe(page);
    });
  }
}

test("is last in the Settings panel's one AI group", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  const inAI = settingsPanel(page).locator('a[href^="/admin/settings/ai/"]');
  await expect(inAI.last()).toHaveText("AI apps", { timeout: 30_000 });
  await inAI.last().click();
  await expect(page).toHaveURL(/\/admin\/settings\/ai\/apps$/);
});

test("from the keyboard: opens, copies the address, closes with Escape and gives the focus back", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1024, height: 900 });
  await openPage(page);
  await connect(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();

  const address = "This site’s address for AI apps";
  await dialog(page)
    .getByRole("button", { name: `Copy: ${address}` })
    .press("Enter");
  await expect(
    dialog(page).getByRole("button", { name: `Copied: ${address}` })
  ).toBeVisible();
  const shown = await dialog(page)
    .getByRole("textbox", { name: address })
    .textContent();
  expect(shown).toMatch(/\/admin\/api\/mcp$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shown);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(connect(page)).toBeFocused();
});

test("says that nothing gets in while AI access is Off, and what connecting waits for", async ({
  page,
  baseURL,
}) => {
  await setLevel("off", new URL(baseURL ?? "").origin);
  await openPage(page);
  await expect(page.getByText("Nothing. AI access is Off.")).toBeVisible();
  await expect(connect(page)).toHaveAccessibleDescription(
    "Connecting will wait until someone who manages AI access turns it on."
  );
});

test("the editor role reaches it from Settings and can connect an app, with nothing to manage", async ({
  browser,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL ?? "";
  const editor = await signInWithSiteRole(browser, admin, baseURL, "editor");
  readers.push(editor);
  const page = await editor.context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings/ai/access");
  await settingsPanel(page)
    .getByRole("link", { name: "AI apps", exact: true })
    .click();
  await expect(connect(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add an app by hand" })
  ).toHaveCount(0);
  await expect(includingHidden(page).getByText("aiAppPassPlugins")).toHaveCount(
    0
  );
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expectFitsAndPassesAxe(page);
});
