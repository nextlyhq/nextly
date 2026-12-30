/**
 * Retry and Cancel on Settings › Background Jobs, in a real browser, by
 * keyboard alone.
 *
 * A failed job is retried from its row's "…" menu: it shows as waiting,
 * "Retried by you", since the person reading did it, and the outcome is said
 * in a polite live region. A waiting
 * job is cancelled: Cancel asks once, in its status's line, and the row then
 * shows Cancelled and who cancelled it. A job whose run-as person no longer
 * exists is refused, in the words its reason chooses. The Cancelled filter
 * then shows only cancelled jobs. axe holds the open menu, the open question
 * and the result to WCAG 2.2 AA, in light and dark.
 *
 * The jobs are written to the suite's own database, as
 * `tests/support/release-states.ts` writes releases: nothing a request can
 * make leaves a job failed. Their kinds are registered by nothing, so a jobs
 * pass another spec runs leaves them waiting rather than running them, and
 * each row's slug is this run's own, so the screen is filtered to it.
 *
 * @module tests/jobs-retry-and-cancel.spec
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { emptyScanReason, scanAxe } from "./support/axe-scan.mjs";
import { test } from "./support/test";

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../apps/playground/data/e2e.db"
);

const RUN = Date.now().toString(36);
const HOUR = 60 * 60;

/** This run's jobs, by what each is for. */
const SLUG = {
  retry: `e2e-retry-${RUN}`,
  refused: `e2e-refused-${RUN}`,
  cancel: { light: `e2e-cancel-${RUN}`, dark: `e2e-cancel-dark-${RUN}` },
} as const;

/** Every job row this file wrote, so it is taken down after the file. */
const written: string[] = [];

/** Opens the suite's database, waiting on the server's lock. */
function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(E2E_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/**
 * Writes one job as the runner leaves it: failed for good after its
 * attempts, or waiting for a time two hours away. `runAs` names a person
 * who does not exist, for the refused Retry.
 */
function writeJob(
  slug: string,
  state: "failed" | "waiting",
  runAs: string | null = null
): void {
  const now = Math.floor(Date.now() / 1000);
  const id = `${slug}-${state}`;
  const db = openDatabase();
  try {
    const { changes } = db
      .prepare(
        `INSERT INTO nextly_jobs (id, slug, input, state, run_at, run_as_user_id,
          attempt_count, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        slug,
        "{}",
        state === "failed" ? "failed" : "pending",
        state === "failed" ? null : now + 2 * HOUR,
        runAs,
        state === "failed" ? 5 : 0,
        state === "failed" ? "Upstream answered 503" : null,
        now - 60,
        now - 60
      );
    expect(changes, `job ${id} was not written`).toBe(1);
    written.push(id);
  } finally {
    db.close();
  }
}

test.beforeAll(() => {
  writeJob(SLUG.retry, "failed");
  writeJob(SLUG.refused, "failed", `gone-${RUN}`);
  writeJob(SLUG.cancel.light, "waiting");
  writeJob(SLUG.cancel.dark, "waiting");
});

test.afterAll(() => {
  const db = openDatabase();
  try {
    const remove = db.prepare("DELETE FROM nextly_jobs WHERE id = ?");
    for (const id of written) remove.run(id);
  } finally {
    db.close();
  }
});

/** Background Jobs, showing only `slug`'s jobs. */
async function openJobs(page: Page, slug: string, theme: Theme) {
  await gotoAdmin(
    page,
    `/settings/background-jobs?slug=${encodeURIComponent(slug)}`,
    theme
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Background Jobs" })
  ).toBeVisible();
}

/** The job's row in the wide table. */
function row(page: Page, slug: string): Locator {
  return page
    .getByRole("table", { name: "Background jobs" })
    .getByRole("row")
    .filter({ hasText: slug });
}

/** A message saying `text` inside a polite live region, as a screen reader hears it. */
function saidPolitely(page: Page, text: string): Locator {
  return page
    .locator('[aria-live="polite"] [data-sonner-toast]')
    .filter({ hasText: text });
}

/** Tab forward until `target` has focus, as a keyboard user reaches it. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 150; presses += 1) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("the control was not reached by Tab");
}

/** axe's AA scan of the page as it stands, failing on any finding. */
async function expectNoAxeFindings(page: Page, surface: string) {
  const { results, findings } = await scanAxe(page);
  expect(emptyScanReason(results), surface).toBeNull();
  expect(
    findings,
    `${surface}: axe reported ${findings.length} violation(s):\n${JSON.stringify(findings, null, 2)}`
  ).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.describe.configure({ mode: "serial" });

test("a failed job is retried from its row's menu, by keyboard, and says who retried it", async ({
  page,
}) => {
  await openJobs(page, SLUG.retry, "light");
  const menu = row(page, SLUG.retry).getByRole("button", {
    name: new RegExp(`^Actions for ${SLUG.retry}, failed, last activity`),
  });
  await tabTo(page, menu);
  await page.keyboard.press("Enter");
  const items = page.getByRole("menu");
  // A job that already stopped working is discarded; one still to run, cancelled.
  await expect(items.getByRole("menuitem")).toHaveText(["Retry", "Discard…"]);
  await expectNoAxeFindings(page, "the open row menu (light)");

  await expect(items.getByRole("menuitem", { name: "Retry" })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(saidPolitely(page, "Job queued again")).toBeVisible();
  await expect(row(page, SLUG.retry)).toContainText("Waiting");
  await expect(row(page, SLUG.retry)).toContainText(
    "Retried by you · just now"
  );
});

test("a refused Retry says why, from its reason", async ({ page }) => {
  await openJobs(page, SLUG.refused, "dark");
  const menu = row(page, SLUG.refused).getByRole("button", {
    name: new RegExp(`^Actions for ${SLUG.refused}, failed`),
  });
  await tabTo(page, menu);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menu").getByRole("menuitem", { name: "Retry" })
  ).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(saidPolitely(page, "Can’t retry this job")).toContainText(
    "It runs as a person whose account no longer exists, so it would only fail again. Cancel it instead."
  );
  await expect(row(page, SLUG.refused)).toContainText("Failed");
  await expectNoAxeFindings(page, "a refused Retry (dark)");
});

for (const theme of ["light", "dark"] as const) {
  test(`Cancel asks once, then the job shows Cancelled and who cancelled it (${theme})`, async ({
    page,
  }) => {
    const slug = SLUG.cancel[theme];
    await openJobs(page, slug, theme);
    const menu = row(page, slug).getByRole("button", {
      name: new RegExp(`^Actions for ${slug}, waiting`),
    });
    await tabTo(page, menu);
    await page.keyboard.press("Enter");
    const cancelItem = page
      .getByRole("menu")
      .getByRole("menuitem", { name: "Cancel…" });
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Cancel…",
    ]);
    await expect(cancelItem).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("alertdialog", { name: "Cancel this job?" });
    await expect(dialog).toContainText(
      `${slug} hasn’t started yet. Cancelled, it never runs.`
    );
    await expect(
      dialog.getByRole("heading", { name: "Cancel this job?" })
    ).toBeFocused();
    await expectNoAxeFindings(page, `the Cancel question (${theme})`);

    // Keep it, then the question again: nothing is sent until it is confirmed.
    await tabTo(page, dialog.getByRole("button", { name: "Keep it" }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(row(page, slug)).toContainText("Waiting");

    await page.keyboard.press("Enter");
    await expect(cancelItem).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await tabTo(page, dialog.getByRole("button", { name: "Cancel job" }));
    await page.keyboard.press("Enter");

    await expect(saidPolitely(page, "Job cancelled")).toBeVisible();
    await expect(row(page, slug)).toContainText("Cancelled");
    await expect(row(page, slug)).toContainText("Cancelled by you · just now");
    // The row has nothing left to offer, and focus is on the page's heading
    // rather than lost with the menu.
    await expect(
      row(page, slug).getByRole("button", { name: /^Actions for/ })
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { level: 1, name: "Background Jobs" })
    ).toBeFocused();
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`the Cancelled filter shows only cancelled jobs (${theme})`, async ({
    page,
  }) => {
    await gotoAdmin(page, "/settings/background-jobs", theme);
    const status = page.getByRole("combobox", { name: "Status" });
    await tabTo(page, status);
    await page.keyboard.press("Enter");
    // Cancelled is the last status: End reaches it, Enter chooses it.
    await page.keyboard.press("End");
    await expect(page.getByRole("option", { name: "Cancelled" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(status).toHaveText("Cancelled");

    const table = page.getByRole("table", { name: "Background jobs" });
    for (const slug of Object.values(SLUG.cancel)) {
      await expect(row(page, slug)).toContainText("Cancelled by you");
    }
    // Every status cell the filtered table shows says Cancelled.
    const statuses = table.getByRole("row").locator("td:first-child");
    const said = await statuses.allTextContents();
    expect(said.length).toBeGreaterThan(0);
    expect(new Set(said)).toEqual(new Set(["Cancelled"]));
    await expect(row(page, SLUG.retry)).toHaveCount(0);
    await expectNoAxeFindings(page, `the Cancelled filter (${theme})`);
  });
}
