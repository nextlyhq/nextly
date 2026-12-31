import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";

import { signIn } from "../support/production-sign-in";
import { ok, post, release, schedule } from "../support/releases-api";
import { test } from "../support/visible";

/**
 * The Inbox's two alerts that can't be dismissed, on a PRODUCTION build with
 * no scheduler, as a super admin:
 *
 * - "Scheduled work isn't running", critical once a release was missed, with
 *   Run now in the alert itself; pressing it runs a pass and the alert
 *   clears by itself.
 * - "Webhook disabled: {name}" for an endpoint the site disabled, with Enable
 *   opening the endpoint; enabling it clears the alert by itself.
 * - Account settings › Notifications shows "Webhook disabled" with its email
 *   locked on and the reason, once the site can send email. Until then it says
 *   in words that email isn't set up, and offers no switch.
 *
 * Production only: under `next dev` scheduled work is never reported. The
 * database is written because nothing a request does makes a release
 * overdue, forgets the site's last jobs pass, or makes the site disable an
 * endpoint after a day of failing; this writes the production suite's own
 * file, as `scheduled-work-warnings.spec.ts` does, and each write must change
 * exactly one row. The endpoint's address is the loopback, which the
 * delivery engine refuses, so nothing leaves the machine.
 *
 * @module tests/production/webhook-and-runner-alerts
 */

/** The production suite's own database, never the dev suite's or a dev server's. */
const PROD_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/playground/data/e2e-prod.db"
);

const HOUR = 60 * 60 * 1000;
const API = "/admin/api";

/** Opens the production suite's database, waiting on the server's lock. */
function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(PROD_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/** Each write must change exactly the one row it names. */
function writeOne(
  db: DatabaseSync,
  sql: string,
  values: Array<string | number | null>,
  what: string
): void {
  expect(db.prepare(sql).run(...values).changes, what).toBe(1);
}

/**
 * Leaves the site as one with no scheduler, started two hours ago with no
 * jobs pass recorded, and `overdue` an hour past its time.
 */
function leaveWithoutAScheduler(overdue: string): void {
  const db = openDatabase();
  try {
    writeOne(
      db,
      "UPDATE nextly_meta SET value = ? WHERE key = ?",
      [
        JSON.stringify(new Date(Date.now() - 2 * HOUR).toISOString()),
        "site.firstStartedAt",
      ],
      "the site's first start was not recorded"
    );
    db.prepare("DELETE FROM nextly_meta WHERE key = ?").run(
      "jobs.lastPassStartedAt"
    );
    writeOne(
      db,
      "UPDATE nextly_releases SET scheduled_at = ? WHERE id = ?",
      [Math.floor((Date.now() - HOUR) / 1000), overdue],
      `release ${overdue} was not written`
    );
  } finally {
    db.close();
  }
}

/** Leaves the endpoint as the site leaves one it disabled an hour ago. */
function leaveDisabledBySite(id: string): void {
  const now = Math.floor(Date.now() / 1000);
  const db = openDatabase();
  try {
    writeOne(
      db,
      `UPDATE nextly_webhooks SET url = ?, enabled = 0, failure_count = 6,
         failing_since = ?, switched_off_at = ?, switched_off_reason = ?,
         switched_off_until = NULL WHERE id = ?`,
      [
        "https://127.0.0.1/nextly-e2e",
        now - 26 * 60 * 60,
        now - 60 * 60,
        "503 Service Unavailable",
        id,
      ],
      `endpoint ${id} was not written`
    );
  } finally {
    db.close();
  }
}

/**
 * Leaves the site without the email provider this file set up, as it was: the
 * API refuses to delete the default one, which a site's only one is.
 */
function removeEmailProvider(id: string): void {
  const db = openDatabase();
  try {
    writeOne(
      db,
      "DELETE FROM email_providers WHERE id = ?",
      [id],
      `email provider ${id} was not removed`
    );
  } finally {
    db.close();
  }
}

const inboxButton = (page: Page) => page.getByTestId("inbox-button");

/** The Inbox popover, opened on its Alerts tab. */
async function openAlerts(page: Page) {
  await page.goto("/admin");
  await inboxButton(page).click();
  const tabs = page.getByRole("tablist", { name: "Inbox" });
  await tabs.getByRole("tab", { name: /Alerts/ }).click();
  return page.getByRole("tabpanel", { name: /Alerts/ });
}

let admin: Page;
let missed = "";
let endpoint = "";
let emailProvider = "";
const NAME = `Stock sync ${Date.now().toString(36)}`;

// Serial: the scheduled work state is the site's own. Each test loads admin
// screens cold on a production server, which takes longer than the default.
test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async ({ browser }) => {
  admin = await browser.newPage();
  await admin.setViewportSize({ width: 1440, height: 900 });
  const api = await signIn(admin);
  const requester = { request: api };
  const stamp = `alerts-${Date.now().toString(36)}`;
  missed = await release(
    requester,
    `Missed launch ${stamp}`,
    await post(requester, `${stamp}-missed`)
  );
  await schedule(requester, missed, new Date(Date.now() + HOUR), "UTC");
  leaveWithoutAScheduler(missed);

  const { item } = await ok<{ item: { doc: { id: string } } }>(
    await api.post(`${API}/webhooks`, {
      data: {
        name: NAME,
        // A public literal address passes the create-time check without a
        // lookup; it is replaced by the loopback before anything is sent.
        url: "https://93.184.215.14/nextly-e2e",
        eventTypes: ["entry.created"],
        enabled: false,
      },
    })
  );
  endpoint = item.doc.id;
  leaveDisabledBySite(endpoint);
});

test.afterAll(async () => {
  // A pass, so a failure above leaves no overdue release for later specs,
  // then what this file made.
  const api = admin?.request;
  if (api !== undefined) {
    // First, so the pass below sends nothing through it.
    if (emailProvider !== "") removeEmailProvider(emailProvider);
    await api.post(`${API}/jobs/run`, {
      headers: { Origin: new URL(admin.url()).origin },
    });
    if (missed !== "") {
      await api.post(`${API}/releases/${missed}/cancel`, { data: {} });
    }
    if (endpoint !== "") await api.delete(`${API}/webhooks/${endpoint}`);
  }
  await admin?.close();
});

test("the webhook disabled alert offers Enable, and clears itself once the endpoint is enabled", async () => {
  const row = admin
    .getByRole("tabpanel", { name: /Alerts/ })
    .getByTestId("inbox-open-alert")
    .filter({ hasText: `Webhook disabled: ${NAME}` });
  // The endpoint was written behind the server's back, so the alert comes with
  // the server's own check, made at most every half minute, and an open Inbox
  // asks once a minute. Opened again, it asks at once.
  await expect(async () => {
    await openAlerts(admin);
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(row).toContainText("last error 503 Service Unavailable");
  await expect(row).toContainText(
    "Can't be dismissed. Clears itself when the endpoint is enabled or deleted."
  );
  const enable = row.getByRole("link", { name: `Enable: open ${NAME}` });
  await enable.click();
  await expect(admin).toHaveURL(new RegExp(`/webhooks/edit/${endpoint}`));

  await ok(
    await admin.request.patch(`${API}/webhooks/${endpoint}`, {
      data: { enabled: true },
    })
  );
  const after = await openAlerts(admin);
  await expect(after.getByText(`Webhook disabled: ${NAME}`)).toHaveCount(0);
});

test("the scheduled work alert is critical, with Run now in it, and clears itself after a pass", async () => {
  const alerts = await openAlerts(admin);
  const row = alerts.getByTestId("inbox-open-alert").filter({
    hasText: "Scheduled work isn't running: a scheduled release was missed",
  });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row).toContainText("It has never run.");
  await expect(row.getByRole("link", { name: /^Setup guide/ })).toHaveAttribute(
    "href",
    "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops"
  );

  const pass = admin.waitForResponse(
    response =>
      new URL(response.url()).pathname === `${API}/jobs/run` &&
      response.request().method() === "POST"
  );
  await row.getByRole("button", { name: "Run now" }).click();
  expect((await pass).ok()).toBe(true);
  await expect(
    alerts.getByText(
      "Scheduled work isn't running: a scheduled release was missed"
    )
  ).toHaveCount(0, { timeout: 30_000 });
});

/** Account settings › Notifications, loaded anew, and the alert's row in it. */
async function openWebhookDisabledRow() {
  await admin.goto("/admin");
  await admin.goto("/admin/account#notifications");
  const row = admin.getByRole("row", { name: /Webhook disabled/ });
  await expect(row).toBeVisible({ timeout: 60_000 });
  return row;
}

const emailSwitch = (kind: string) =>
  admin.getByRole("switch", { name: `${kind}: Email` });

test("Notifications offers no email switch while the site can't send email, and says so", async () => {
  const row = await openWebhookDisabledRow();
  await expect(row).toContainText("Email isn't set up on this site");
  await expect(emailSwitch("Webhook disabled")).toHaveCount(0);
  // The alert still reaches the Inbox, whose switch is there as ever.
  await expect(
    row.getByRole("switch", { name: "Webhook disabled: In the app" })
  ).toBeVisible();
});

test("Notifications shows the Webhook disabled email locked on, with why, once the site can send email", async () => {
  // A mail server on this machine's loopback, at a port nothing answers on:
  // enough for the site to have email set up, and nothing leaves the machine.
  const { item } = await ok<{ item: { id: string } }>(
    await admin.request.post(`${API}/email-providers`, {
      data: {
        name: `Loopback ${NAME}`,
        type: "smtp",
        fromEmail: "alerts@nextly-e2e.test",
        configuration: {
          host: "127.0.0.1",
          port: 9,
          auth: { user: "", pass: "" },
        },
        isDefault: true,
      },
    })
  );
  emailProvider = item.id;

  const row = await openWebhookDisabledRow();
  const email = emailSwitch("Webhook disabled");
  await expect(email).toBeVisible();
  await expect(email).toBeChecked();
  await expect(email).toBeDisabled();
  await expect(row).toContainText(
    "Always sent: a disabled webhook's missed events can expire before they're resent."
  );
  await expect(row).not.toContainText("Email isn't set up on this site");
  await expect(emailSwitch("Scheduled work isn't running")).not.toBeChecked();
});
