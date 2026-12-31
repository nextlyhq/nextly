/**
 * A document a release published names the release in its history, in a real
 * browser: for Publish now and for a scheduled run, the newest row is the
 * release's ("Release “…”") with who started it under it, and the "Currently
 * published" pin reads "By release “…”" rather than "Publisher not recorded".
 * The History panel is checked with axe.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import {
  post,
  publishNow,
  readRelease,
  release,
  schedule,
} from "./support/releases-api";
import { test } from "./support/test";

// A release's run, and the jobs pass that runs it, take every overdue release.
test.describe.configure({ lock: [LOCK.releases] });

const API = "/admin/api";

async function openHistory(page: Page, postId: string): Promise<void> {
  await gotoAdmin(page, `/collections/posts/${postId}?history=1`);
  await expect(
    page.getByRole("list", { name: "History, newest first" })
  ).toBeVisible({ timeout: 30_000 });
}

/** The release's row in the history, and the pin, once the run has happened. */
async function expectPublishedByRelease(
  page: Page,
  title: string,
  startedBy: RegExp
): Promise<void> {
  const list = page.getByRole("list", { name: "History, newest first" });
  const row = list.getByRole("button", { name: new RegExp(title) }).first();
  await expect(row).toContainText(`Release “${title}”`);
  await expect(row).toContainText("Published");
  // Who started it sits under the row's button, with the release's link, so
  // it is read from the list rather than from the button.
  await expect(list).toContainText(startedBy);
  const pin = page.getByRole("button", { name: /Currently published/ });
  await expect(pin).toContainText(`By release “${title}”`);
  await expect(pin).not.toContainText("Publisher not recorded");
  await expectNoAxeViolations(page, { include: "[data-history-panel]" });
}

test("a document Publish now published names the release in its history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now().toString(36);
  const title = `Spring launch ${stamp}`;
  const postId = await post(page, stamp);
  const releaseId = await release(page, title, postId);

  await publishNow(page, releaseId);
  await expect
    .poll(async () => (await readRelease(page, releaseId)).state)
    .toBe("published");

  await openHistory(page, postId);
  await expectPublishedByRelease(page, title, /Published now by /);
});

test("a document a scheduled run published names the release in its history", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now().toString(36);
  const title = `Autumn launch ${stamp}`;
  const postId = await post(page, stamp);
  const releaseId = await release(page, title, postId);
  const at = new Date(Date.now() + 5_000);
  await schedule(page, releaseId, at, "UTC");

  // Once its moment has passed, a jobs pass runs it: one a manager may
  // start, from the admin's origin. A pass runs the releases' sweep only
  // where that job is due among the pass's work, so the first pass after the
  // moment need not reach it: passes are run until one has.
  await expect
    .poll(() => Date.now(), { timeout: 15_000 })
    .toBeGreaterThan(at.getTime());
  await expect
    .poll(
      async () => {
        const pass = await page.request.post(`${API}/jobs/run`, {
          headers: { Origin: baseURL ?? "" },
        });
        expect(pass.ok(), await pass.text()).toBe(true);
        return (await readRelease(page, releaseId)).state;
      },
      { timeout: 30_000 }
    )
    .toBe("published");

  await openHistory(page, postId);
  await expectPublishedByRelease(page, title, /Scheduled by /);
});
