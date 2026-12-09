/**
 * Account settings › Notifications in a real browser: reached from the
 * Inbox's "Settings", and held to WCAG 2.2 AA by an axe scan in light and
 * dark.
 *
 * The section's rows are answered in the page, so every case it draws (a
 * switch on and off, a locked critical switch with its reason, a kind that
 * can never be emailed, the site's own switch) is on screen to scan; the
 * rules behind them are the integration tests'.
 *
 * @module tests/inbox-settings.spec
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { emptyScanReason, scanAxe } from "./support/axe-scan.mjs";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** One settings row, as the route answers it. */
function row(
  kind: string,
  label: string,
  options: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    kind,
    label,
    tab: "for-you",
    critical: false,
    inApp: true,
    email: true,
    defaults: { inApp: true, email: true },
    emailTiming: "ifUnread",
    locked: { inApp: false, email: false },
    siteEmail: "on",
    ...options,
  };
}

const ROWS = [
  row("workflows.assigned", "Assigned to you"),
  row("workflows.approved", "Approved", { siteEmail: "off" }),
  row("releases.stopped", "Release stopped", {
    tab: "alerts",
    critical: true,
    email: false,
    emailTiming: "immediate",
    locked: { inApp: true, email: false },
  }),
  row("email.not-sending", "Email isn't sending", {
    tab: "alerts",
    critical: true,
    email: false,
    defaults: { inApp: true, email: false },
    emailTiming: null,
    locked: { inApp: true, email: true },
  }),
];

/** The settings answered in the page; the Inbox's own reads left empty. */
async function serveSettings(page: Page): Promise<void> {
  await page.route("**/admin/api/notices**", async (route: Route) => {
    try {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/notices/settings")) {
        await route.fulfill({
          json: {
            items: ROWS,
            meta: { total: ROWS.length, page: 1, limit: ROWS.length },
          },
        });
        return;
      }
      if (url.pathname.endsWith("/notices/count")) {
        await route.fulfill({
          json: { total: 0, forYou: 0, alerts: 0, critical: 0 },
        });
        return;
      }
      await route.fulfill({
        json: {
          items: [],
          meta: { total: 0, page: 1, limit: 20, hasNext: false },
        },
      });
    } catch {
      // The page closed while answering.
    }
  });
}

/** Waits for the page to come to rest, then holds it to no axe findings. */
async function expectNoAxeFindings(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        animation =>
          animation.playState !== "running" ||
          animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY
      )
  );
  const { results, findings } = await scanAxe(page);
  expect(emptyScanReason(results)).toBeNull();
  expect(
    findings,
    `axe reported ${findings.length} violation(s):\n${JSON.stringify(findings, null, 2)}`
  ).toEqual([]);
}

test("the Inbox's 'Settings' opens Account settings at its Notifications section", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveSettings(page);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page.getByTestId("inbox-button").click();
  // The popover's own link: the rail draws a "Settings" link of its own,
  // to the site's Settings, beside it.
  await page
    .getByRole("dialog", { name: "Inbox", exact: true })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/account#notifications$/);
  const section = page.getByRole("region", { name: "Notifications" });
  await expect(section.getByRole("table", { name: "For you" })).toBeVisible();
  await expect(
    section.getByRole("switch", { name: "Assigned to you: Email" })
  ).toBeChecked();
  await expect(
    section.getByText("if unread after 1 hour").first()
  ).toBeVisible();
  await expect(section.getByText("Turned off for this site")).toBeVisible();
  await expect(
    section.getByText("Critical alerts always reach you one way")
  ).toBeVisible();
  await expect(section.getByText("can't email this one")).toBeVisible();
});

for (const theme of ["light", "dark"] as Theme[]) {
  test(`the Notifications section passes axe (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveSettings(page);
    await gotoAdmin(page, "/account#notifications", theme);
    await expect(
      page.getByRole("switch", { name: "Release stopped: In the app" })
    ).toBeDisabled();
    await expectNoAxeFindings(page);
  });
}
