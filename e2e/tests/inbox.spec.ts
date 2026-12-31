/**
 * The Inbox at the rail's foot, in a real browser.
 *
 * - Read state is the server's: opening the Inbox marks nothing read, opening
 *   one of three unread items leaves two, a second browser signed in as the
 *   same person agrees once it is looked at again, and "Mark as unread" brings
 *   the count back in both. The items are real rows, read and written by the
 *   server: overdue releases of the signed-in person's own, each told to them
 *   as the release runner's pass tells it. The pass itself is not run, since
 *   it would then publish them, and a published release's alert is fixed and
 *   leaves the popover; the releases stay overdue, so their alerts stay open.
 * - The button and its popover are held to WCAG 2.2 AA: with more than nine
 *   unread items the count says "9+", and an axe scan of the dashboard with
 *   the popover open passes, in light and in dark. axe holds a two-character
 *   count to the full ratio and sets a one-character count aside, so "9+" is
 *   the case it judges.
 *
 * @module tests/inbox.spec
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { emptyScanReason, scanAxe } from "./support/axe-scan.mjs";
import { LOCK } from "./support/locks";
import { leaveReleasesAsTheRunnerWould } from "./support/release-states";
import { cancel, ok, post, release, schedule } from "./support/releases-api";
import { test } from "./support/test";

// Scans the dashboard as a whole, which other specs change; and leaves
// overdue releases, which a release spec's pass of the runner would publish
// from under it. See support/locks.ts.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.releases] });

const CELLS = '[data-testid^="widget-cell-"]';
const DAY = 24 * 60 * 60 * 1000;

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** The Inbox button, by the name it is given. */
const inbox = (page: Page) => page.getByTestId("inbox-button");

/** The dashboard drawn, every card's first answer in. */
async function dashboardSettled(page: Page, theme: Theme = "light") {
  await gotoAdmin(page, "/", theme);
  await expect(
    page.locator(CELLS).filter({ visible: true }).first()
  ).toBeVisible();
  await expect(
    page.locator('[data-testid="widget-card-body"][aria-busy="true"]')
  ).toHaveCount(0, { timeout: 30_000 });
}

/**
 * Twelve items for you and two open alerts, one critical and one a group,
 * answered for the Inbox's own reads, so the count draws "9+", the button its
 * critical mark, the Alerts tab its red count, and the popover has rows with
 * and without a link, read and unread, an alert drawn as critical and a
 * grouped one, to scan.
 */
async function twelveUnreadItems(page: Page): Promise<void> {
  const at = new Date().toISOString();
  const items = Array.from({ length: 12 }, (_, index) => ({
    id: `inbox-e2e-${index}`,
    kind: "workflows.assigned",
    title: `“Item ${index + 1}” was assigned to you for review`,
    subject: { type: "entry", id: `e${index}`, link: null, gone: false },
    createdAt: at,
    updatedAt: at,
    readAt: index % 3 === 0 ? at : null,
    intent: "activity",
    critical: false,
    resolvedAt: null,
    doneAt: null,
    group: null,
  }));
  const alerts = Array.from({ length: 2 }, (_, index) => ({
    id: `inbox-e2e-alert-${index}`,
    kind: "jobs.failed",
    title:
      index === 0
        ? "A background job failed (1)"
        : "3 background jobs failed (2)",
    subject: { type: "job", id: `j${index}`, link: "/admin", gone: false },
    createdAt: at,
    updatedAt: at,
    readAt: null,
    intent: "operational",
    critical: index === 0,
    resolvedAt: null,
    doneAt: null,
    group: index === 0 ? null : { key: "send-email", count: 3 },
  }));
  await page.route("**/admin/api/notices**", async route => {
    try {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/notices/count")) {
        // Eight unread for you and the two alerts; both alerts open, one
        // of them critical.
        await route.fulfill({
          json: { total: 10, forYou: 8, alerts: 2, critical: 1 },
        });
        return;
      }
      const tab = url.searchParams.get("tab");
      const shown = tab === "alerts" ? alerts : items;
      await route.fulfill({
        json: {
          items: shown,
          meta: { total: shown.length, page: 1, limit: 20, hasNext: false },
        },
      });
    } catch {
      // The page closed while answering.
    }
  });
}

/**
 * The Inbox button's name with `n` unread: the releases these specs leave
 * overdue are critical alerts, so the name also says how many are open,
 * however many an earlier spec's run left behind.
 */
function unreadWithAlerts(n: number): RegExp {
  return new RegExp(`^Inbox, ${n} unread, \\d+ critical alerts?$`);
}

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../apps/playground/data/e2e.db"
);

/**
 * Tell the signed-in person that each of their releases missed its time, as
 * the release runner's pass does before it runs anything: one unread, open,
 * critical "missed its time" alert per release, written to the suite's
 * database as the pass writes it. Their releases are left overdue, so the
 * Inbox finds each alert still open when it checks it.
 */
async function tellAsThePassWould(
  page: Page,
  releases: ReadonlyArray<{ id: string; title: string }>,
  dueAt: Date
): Promise<void> {
  const session = await page.request.get("/admin/api/auth/session");
  expect(session.ok(), await session.text()).toBe(true);
  const { user } = (await session.json()) as { user?: { id?: string } };
  expect(user?.id).toBeTruthy();
  // `created_at` in seconds, `updated_at` in milliseconds, as SQLite keeps them.
  const now = Date.now();
  const db = new DatabaseSync(E2E_DB);
  // The dev server holds the same file and may be writing: wait for its lock.
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    const insert = db.prepare(
      "INSERT INTO nextly_notices (id, user_id, kind, subject_type, subject_id, occurrence, " +
        "dedupe_key, data, created_at, updated_at, intent, critical) " +
        "VALUES (?, ?, 'releases.overdue', 'release', ?, ?, ?, ?, ?, ?, 'operational', 1)"
    );
    for (const { id, title } of releases) {
      insert.run(
        `inbox-e2e-${id}`,
        user!.id!,
        id,
        dueAt.toISOString(),
        `inbox-e2e-${id}`,
        JSON.stringify({
          title,
          scheduledAt: dueAt.toISOString(),
          timezone: "UTC",
          ranAt: null,
        }),
        Math.floor(now / 1000),
        now
      );
    }
  } finally {
    db.close();
  }
}

/** Waits for the page to come to rest, then holds it to no axe findings. */
async function expectNoAxeFindings(page: Page): Promise<void> {
  // Settled first: a color mid-animation is one the page never rests at.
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

for (const theme of ["light", "dark"] as Theme[]) {
  test(`the Inbox button and popover pass axe (${theme})`, async ({ page }) => {
    await twelveUnreadItems(page);
    await dashboardSettled(page, theme);
    await expect(page.getByTestId("inbox-badge")).toHaveText("9+");
    await expect(inbox(page)).toHaveAccessibleName(
      "Inbox, 9+ unread, 1 critical alert"
    );
    await expect(page.getByTestId("inbox-critical-mark")).toBeVisible();

    await inbox(page).click();
    const tabs = page.getByRole("tablist", { name: "Inbox" });
    await expect(tabs).toBeVisible();
    // It opens on Alerts, which has unread items: its red count, its
    // critical and grouped rows ("stays until fixed") and its links are
    // scanned there, then For you's rows without a link.
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText(
      "Alerts 2 open"
    );
    await expect(
      page.getByRole("link", { name: /3 background jobs failed \(2\)/ })
    ).toBeVisible();
    await expect(page.getByTestId("inbox-open-alert")).toHaveCount(2);
    await expectNoAxeFindings(page);

    await tabs.getByRole("tab", { name: /For you/ }).click();
    await expect(page.getByRole("button", { name: /Item 12/ })).toBeVisible();
    await expectNoAxeFindings(page);
  });
}

test("an item is read when it is opened, not when it is shown, in every browser the person uses", async ({
  page,
  browser,
}) => {
  // Seeding three releases, then up to a minute for the second browser's
  // count, on a server that compiles routes as asked.
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const seeded: Array<{ id: string; title: string }> = [];
  // The same person in a second browser: the session's cookies, nothing else.
  const second = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  try {
    // Whatever earlier specs told this person is read first, so the count
    // below is this spec's three alone.
    await ok(
      await page.request.post("/admin/api/notices/read", {
        data: { all: true },
      })
    );
    for (let n = 1; n <= 3; n += 1) {
      const title = `Inbox e2e ${n} ${stamp}`;
      const id = await release(page, title, await post(page, `${stamp}-${n}`));
      await schedule(page, id, new Date(Date.now() + 40 * DAY), "UTC");
      seeded.push({ id, title });
    }
    const dueAt = await leaveReleasesAsTheRunnerWould(
      page,
      seeded.map(({ id }) => ({ id, outcome: "overdue" as const }))
    );
    await tellAsThePassWould(page, seeded, dueAt);

    await gotoAdmin(page, "/");
    await expect(inbox(page)).toHaveAccessibleName(unreadWithAlerts(3));
    const other = await second.newPage();
    await other.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(other, "/");
    await expect(inbox(other)).toHaveAccessibleName(unreadWithAlerts(3));

    // Opened and closed without opening anything: still three. A release
    // that missed its time is an alert, so they are in Alerts, which the
    // Inbox opens on while it has unread items.
    await inbox(page).click();
    const alerts = page.getByRole("tabpanel", { name: /Alerts/ });
    for (const { title } of seeded) {
      await expect(
        alerts.getByRole("link", {
          name: new RegExp(`“${title}” missed its time`),
        })
      ).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(inbox(page)).toBeFocused();
    await page.reload();
    await expect(inbox(page)).toHaveAccessibleName(unreadWithAlerts(3));

    // Opening one marks it read and goes to it.
    const [opened] = seeded;
    await inbox(page).click();
    await page
      .getByRole("link", {
        name: new RegExp(`“${opened!.title}” missed its time`),
      })
      .click();
    await expect(page).toHaveURL(new RegExp(`/admin/releases/${opened!.id}$`));
    await expect(inbox(page)).toHaveAccessibleName(unreadWithAlerts(2));

    // The other browser learns it when it is looked at again.
    await other.bringToFront();
    await other.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))
    );
    await expect(inbox(other)).toHaveAccessibleName(unreadWithAlerts(2), {
      timeout: 70_000,
    });

    // Marked unread again from its menu: three, in both.
    await page.bringToFront();
    await inbox(page).click();
    await page
      .getByRole("button", {
        name: new RegExp(`More actions for “${opened!.title}” missed its time`),
      })
      .click();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(inbox(page)).toHaveAccessibleName(unreadWithAlerts(3));
    await other.bringToFront();
    await other.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))
    );
    await expect(inbox(other)).toHaveAccessibleName(unreadWithAlerts(3), {
      timeout: 70_000,
    });
  } finally {
    // Left as they were found: an overdue release of this spec's would show
    // in every later spec's strip and card.
    for (const { id } of seeded) await cancel(page, id).catch(() => undefined);
    await second.close();
  }
});
