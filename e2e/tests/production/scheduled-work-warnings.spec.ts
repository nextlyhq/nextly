import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { signInAsLimitedUser, type LimitedUser } from "../support/limited-user";
import { signIn } from "../support/production-sign-in";
import {
  ok,
  post,
  release,
  schedule,
  scheduleDocument,
  type Requester,
} from "../support/releases-api";
import { includingHidden, test } from "../support/visible";

/**
 * Scheduled work that isn't running, on a PRODUCTION build with no scheduler:
 * the only mode that reports it, since `next dev` never does.
 *
 * Nothing calls the jobs route here, so the site is set up as one that has
 * run for a while without a scheduler: its first start written two hours back
 * (past the new-site hour), no jobs pass recorded, and one release left
 * overdue. A second post is scheduled for tomorrow, which won't go out on
 * time either while nothing runs.
 *
 * Then, as a reader of posts who may read neither releases nor background
 * jobs, that post shows only its own warning, asking for an administrator,
 * with no last-run time, Run now or setup guide. A scheduled release's own
 * page says it won't go out on time. And as a super-admin,
 * Background Jobs says a release was missed and the queue never ran; Run now
 * runs a pass, says so, and the warning clears, on Background Jobs and on the
 * reader's post alike.
 *
 * The database is written because no request makes a release overdue or
 * forgets a site's first start, as `tests/support/release-states.ts` explains
 * for the dev suite; this writes the production suite's own file.
 *
 * @module tests/production/scheduled-work-warnings
 */

/** The production suite's own database, never the dev suite's or a dev server's. */
const PROD_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/playground/data/e2e-prod.db"
);

const HOUR = 60 * 60 * 1000;

const WONT_GO_OUT =
  "Scheduled publishing isn’t running; this won’t go out on time.";

/** Opens the production suite's database, waiting on the server's lock. */
function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(PROD_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/**
 * Leaves the site as one with no scheduler: started two hours ago, no jobs
 * pass ever recorded, and `overdue` an hour past its time.
 */
function leaveWithoutAScheduler(overdue: string): void {
  const db = openDatabase();
  try {
    const started = db
      .prepare("UPDATE nextly_meta SET value = ? WHERE key = ?")
      .run(
        JSON.stringify(new Date(Date.now() - 2 * HOUR).toISOString()),
        "site.firstStartedAt"
      );
    expect(started.changes, "the site's first start was not recorded").toBe(1);
    db.prepare("DELETE FROM nextly_meta WHERE key = ?").run(
      "jobs.lastPassStartedAt"
    );
    const late = db
      .prepare("UPDATE nextly_releases SET scheduled_at = ? WHERE id = ?")
      .run(Math.floor((Date.now() - HOUR) / 1000), overdue);
    expect(late.changes, `release ${overdue} was not written`).toBe(1);
  } finally {
    db.close();
  }
}

/** The read the admin makes, as `who` asks it. */
async function scheduledWork(
  who: APIRequestContext,
  query = ""
): Promise<Record<string, unknown>> {
  return ok(await who.get(`/admin/api/scheduled-work${query}`));
}

const strip = (page: Page) =>
  page.getByTestId("scheduled-work-document-strip").filter({ visible: true });

let admin: Page;
let reader: LimitedUser;
let readerPage: Page;
const toCancel: string[] = [];
let scheduledPost = "";

// Serial: the second test clears the state the first one reads. Each loads
// admin screens cold on a production server, which takes longer than the
// default allows.
test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async ({ browser }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await browser.newPage();
  const api = await signIn(admin);
  const requester: Requester = { request: api };
  const stamp = `sw-${Date.now().toString(36)}`;

  scheduledPost = await post(requester, `${stamp}-tomorrow`);
  toCancel.push(
    await scheduleDocument(requester, scheduledPost, "publish", {
      into: "own",
      title: `Scheduled work e2e ${stamp}`,
      at: new Date(Date.now() + 24 * HOUR).toISOString(),
      timezone: "UTC",
    })
  );
  const missed = await release(
    requester,
    `Missed launch ${stamp}`,
    await post(requester, `${stamp}-missed`)
  );
  await schedule(requester, missed, new Date(Date.now() + HOUR), "UTC");
  toCancel.push(missed);
  leaveWithoutAScheduler(missed);

  // The state the warnings draw from, as the server reads it.
  expect(await scheduledWork(api)).toMatchObject({
    access: "manage",
    level: "not-running",
    lastPassStartedAt: null,
    missedReleases: 1,
  });

  reader = await signInAsLimitedUser(browser, api, baseURL, ["read-posts"]);
  readerPage = await reader.context.newPage();
});

test.afterAll(async () => {
  // A pass, so a failure above leaves no overdue release for later specs,
  // then the releases this file made, which a pass may already have run.
  const api = admin?.request;
  if (api !== undefined) {
    await api.post("/admin/api/jobs/run", {
      headers: { Origin: new URL(admin.url()).origin },
    });
    for (const id of toCancel) {
      await api.post(`/admin/api/releases/${id}/cancel`, { data: {} });
    }
  }
  await readerPage?.close();
  await reader?.context.close();
  await admin?.close();
});

test("a reader of only the document sees its warning, and nothing operational", async () => {
  // The server's answer to that reader: the document, and nothing more.
  const query = `?scopeKind=collection&scopeSlug=posts&entryId=${scheduledPost}`;
  expect(await scheduledWork(reader.context.request, query)).toEqual({
    access: "document",
    document: {
      scopeKind: "collection",
      scopeSlug: "posts",
      entryId: scheduledPost,
    },
    delayed: true,
  });

  await readerPage.goto(`/admin/collections/posts/${scheduledPost}`);
  await expect(strip(readerPage)).toBeVisible({ timeout: 60_000 });
  await expect(strip(readerPage)).toHaveText(
    `${WONT_GO_OUT}Ask an administrator to fix it.`
  );
  await expect(strip(readerPage).getByRole("button")).toHaveCount(0);
  await expect(strip(readerPage).getByRole("link")).toHaveCount(0);
  await expect(
    includingHidden(readerPage).getByText(/Last ran|Never ran/)
  ).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Run now" })).toHaveCount(
    0
  );
});

/** The strip on a release's own page. */
const releaseStrip = (page: Page) =>
  page.getByTestId("scheduled-work-release-strip").filter({ visible: true });

test("a scheduled release's own page says it won't go out on time", async () => {
  // The post's own release, due tomorrow: held up all the same.
  await admin.goto(`/admin/releases/${toCancel[0]}`);
  await expect(releaseStrip(admin)).toBeVisible({ timeout: 60_000 });
  await expect(
    admin.getByRole("status", {
      name: "Scheduled publishing isn’t running; this release won’t go out on time",
    })
  ).toBeVisible();
  await expect(releaseStrip(admin)).toContainText("Never ran.");
  await expect(
    releaseStrip(admin).getByRole("button", { name: "Run now" })
  ).toBeVisible();
});

test("Run now on Background Jobs runs a pass and the warning clears everywhere", async () => {
  await admin.goto("/admin/settings/background-jobs");
  const notice = admin.getByRole("status", {
    name: "Scheduled work isn’t running: a scheduled release was missed",
  });
  await expect(notice).toBeVisible({ timeout: 60_000 });
  await expect(notice).toContainText("Never ran.");
  await expect(
    notice.getByRole("link", { name: /^Setup guide/ })
  ).toHaveAttribute(
    "href",
    "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops"
  );

  const pass = admin.waitForResponse(
    response =>
      new URL(response.url()).pathname === "/admin/api/jobs/run" &&
      response.request().method() === "POST"
  );
  await notice.getByRole("button", { name: "Run now" }).click();
  expect((await pass).ok()).toBe(true);

  await expect(admin.getByText("Scheduled work ran")).toBeVisible({
    timeout: 30_000,
  });
  await expect(admin.getByText(/The warning is gone\./)).toBeVisible();
  await expect(notice).toHaveCount(0);
  // Focus is handed to the page's heading, not lost with the button.
  await expect(
    admin.getByRole("heading", { level: 1, name: "Background Jobs" })
  ).toBeFocused();

  expect(await scheduledWork(admin.request)).toMatchObject({
    level: "none",
  });
  // The release's own page no longer warns either.
  const releaseRead = admin.waitForResponse(
    response =>
      new URL(response.url()).pathname === "/admin/api/scheduled-work",
    { timeout: 60_000 }
  );
  await admin.goto(`/admin/releases/${toCancel[0]}`);
  expect(await (await releaseRead).json()).toMatchObject({ level: "none" });
  await expect(releaseStrip(admin)).toHaveCount(0);
  // The reader's post, drawn again: its own read now says it is on time.
  const read = readerPage.waitForResponse(
    response =>
      new URL(response.url()).pathname === "/admin/api/scheduled-work",
    { timeout: 60_000 }
  );
  await readerPage.reload();
  expect(await (await read).json()).toMatchObject({ delayed: false });
  await expect(strip(readerPage)).toHaveCount(0);
  await expect(
    includingHidden(readerPage).getByText("Scheduled publishing isn’t running")
  ).toHaveCount(0);
});
