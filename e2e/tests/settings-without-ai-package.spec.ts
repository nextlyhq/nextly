/**
 * Settings on a site with no AI package: the AI group is there all the same,
 * holding core's Access alone, since agents reach a site through the command
 * line with no package at all; and the level can be changed there.
 *
 * Runs only on a playground started without the package
 * (`E2E_AI_SITE=no-package`, see e2e/playwright.config.ts).
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

const ROUTE = "/admin/api/ai-access";

test.describe.configure({ lock: [LOCK.aiAccess] });

let admin: APIRequestContext;

/** Puts the site at Off, whatever an earlier try left it at. */
async function turnOff(baseURL: string): Promise<void> {
  const now = await admin.get(ROUTE);
  expect(now.ok(), await now.text()).toBe(true);
  const { level } = (await now.json()) as { level: string };
  const answer = await admin.patch(ROUTE, {
    data: { from: level, to: "off" },
    headers: { origin: new URL(baseURL).origin },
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

test.beforeEach(({ baseURL }) => turnOff(baseURL ?? ""));

test.afterEach(({ baseURL }) => turnOff(baseURL ?? ""));

test.afterAll(() => admin.dispose());

test("the AI group holds Access alone, and its page sets the level", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  const panel = page.getByTestId("sub-sidebar");
  const inAI = panel.locator('a[href^="/admin/settings/ai/"]');
  await expect(inAI).toHaveText(["Access"], { timeout: 30_000 });
  await expect(panel.getByText("AI", { exact: true })).toBeVisible();

  await inAI.click();
  const levels = page.getByRole("radiogroup", { name: "What agents may do" });
  await levels.getByRole("radio", { name: "Read only", exact: true }).click();
  await expect(page.getByText("AI access set to Read only")).toBeVisible();
});
