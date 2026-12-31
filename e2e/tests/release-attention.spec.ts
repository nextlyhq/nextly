/**
 * What a stopped or overdue release asks of people, in a real browser: the
 * strip at the top of the Releases page names each one, linked to its page,
 * and leads to the Needs attention tab; and the owner of an overdue release is
 * told in their own bell, where nobody else's notices appear.
 *
 * Releases are left as the release runner would leave them (see
 * `./support/release-states`), and the notices are the runner's own: a pass of
 * it tells each overdue release's owner before it runs anything.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import {
  emptyPostTitle,
  leaveReleasesAsTheRunnerWould,
  type RunnerOutcome,
} from "./support/release-states";
import {
  cancel,
  ok,
  post,
  publishNow,
  readRelease,
  release,
  schedule,
} from "./support/releases-api";
import { test } from "./support/test";

// Publish now runs the release runner, which runs every overdue release it
// finds, and this spec both leaves overdue releases and runs a pass.
test.describe.configure({ lock: [LOCK.releases] });

const DAY = 24 * 60 * 60 * 1000;

/**
 * What an owner of a release needs to make one of posts and to read the
 * notices about it: a release notice is shown only to a reader of releases.
 */
const OWNER = [
  "read-content-releases",
  "create-content-releases",
  "read-posts",
  "update-posts",
  "publish-posts",
  "unpublish-posts",
];

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the Releases page's strip names each stopped and overdue release, linked, and leads to Needs attention", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  const postId = await post(page, stamp);
  const seeded: Array<{ id: string; outcome: RunnerOutcome; title: string }> =
    [];
  for (const outcome of ["overdue", "stopped"] as const) {
    const title = `Strip e2e ${outcome} ${stamp}`;
    const id = await release(page, title, postId);
    await schedule(page, id, new Date(Date.now() + 40 * DAY), "UTC");
    seeded.push({ id, outcome, title });
  }
  await leaveReleasesAsTheRunnerWould(page, seeded);

  try {
    await gotoAdmin(page, "/releases");
    const strip = page.getByRole("region", {
      name: /^\d+ releases? needs? attention$/,
    });
    await expect(strip).toBeVisible();
    for (const { id, outcome, title } of seeded) {
      const named = strip.getByRole("link", { name: title });
      await expect(named).toHaveAttribute(
        "href",
        new RegExp(`/admin/releases/${id}$`)
      );
      // `has` is asked inside each item, so it names the link from the page.
      await expect(
        strip
          .getByRole("listitem")
          .filter({ has: page.getByRole("link", { name: title }) })
      ).toContainText(outcome === "stopped" ? "Stopped" : "Overdue");
    }

    await strip
      .getByRole("link", { name: "View all in Needs attention" })
      .click();
    await expect(page).toHaveURL(/\/admin\/releases\?tab=attention$/);
    await expect(
      page.getByRole("tab", { name: /^Needs attention/ })
    ).toHaveAttribute("aria-selected", "true");
  } finally {
    // Left as they were found: a stopped or overdue release of this spec's
    // would show in every later spec's strip and card.
    for (const { id } of seeded) await cancel(page, id).catch(() => undefined);
  }
});

/**
 * Opens a person's Inbox on their dashboard and answers its Alerts tab, where
 * a release that stopped or missed its time is listed while its problem is
 * open.
 */
async function alertsOf(owner: LimitedUser): Promise<{
  page: Page;
  alerts: ReturnType<Page["getByRole"]>;
}> {
  const page = await owner.context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "");
  await page.getByTestId("inbox-button").click();
  await page.getByRole("tab", { name: /Alerts/ }).click();
  const alerts = page.getByRole("tabpanel", { name: /Alerts/ });
  await expect(alerts).toBeVisible();
  return { page, alerts };
}

test("each owner of an overdue release is told in their own bell, and sees no one else's notice", async ({
  page,
  browser,
  baseURL,
}) => {
  // Two people signed in, two releases, a pass of the runner, two bells.
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const owners: LimitedUser[] = [];
  const seeded: Array<{ id: string; title: string; owner: LimitedUser }> = [];
  try {
    for (let n = 1; n <= 2; n += 1) {
      owners.push(
        await signInAsLimitedUser(browser, page.request, baseURL ?? "", OWNER)
      );
    }
    for (const [index, owner] of owners.entries()) {
      const postId = await post(page, `${stamp}-${index + 1}`);
      const title = `Notice e2e ${index + 1} ${stamp}`;
      // Made by its owner, who is the one a notice about it goes to.
      const id = await release(
        { request: owner.context.request },
        title,
        postId
      );
      seeded.push({ id, title, owner });
    }
    // Scheduled by the super-admin, as the owners may not schedule: who
    // schedules a release does not change whose it is.
    for (const { id } of seeded) {
      await schedule(page, id, new Date(Date.now() + 40 * DAY), "UTC");
    }
    await leaveReleasesAsTheRunnerWould(
      page,
      seeded.map(({ id }) => ({ id, outcome: "overdue" as const }))
    );

    // A pass of the runner tells each overdue release's owner before it runs
    // anything, and Publish now runs one.
    const trigger = await release(
      page,
      `Notice e2e pass ${stamp}`,
      await post(page, `${stamp}-pass`)
    );
    await publishNow(page, trigger);

    // The pass then ran both, late: each owner was told it missed its time,
    // and the alert was fixed when the release was published, so it is in
    // their Alerts, fixed, and no longer in the popover.
    for (const [index, mine] of seeded.entries()) {
      const theirs = seeded[1 - index]!;
      const ran = await mine.owner.context.request.get(
        `/admin/api/releases/${mine.id}`
      );
      expect(ran.ok(), await ran.text()).toBe(true);
      expect(((await ran.json()) as { state?: string }).state).toBe(
        "published"
      );
      const listed = await mine.owner.context.request.get(
        "/admin/api/notices?tab=alerts&page=1&limit=100"
      );
      expect(listed.ok(), await listed.text()).toBe(true);
      const { items } = (await listed.json()) as {
        items: Array<{
          kind: string;
          title: string;
          subject: { id: string; link: string | null };
          resolvedAt: string | null;
        }>;
      };
      const told = items.filter(item => item.subject.id === mine.id);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        kind: "releases.overdue",
        title: `“${mine.title}” missed its time`,
      });
      expect(told[0]!.subject.link).toMatch(
        new RegExp(`/admin/releases/${mine.id}$`)
      );
      expect(told[0]!.resolvedAt).not.toBeNull();
      expect(items.some(item => item.subject.id === theirs.id)).toBe(false);

      const { page: ownerPage, alerts } = await alertsOf(mine.owner);
      // The list has loaded, and holds nothing: the owner's only alert is
      // fixed. Only then does its absence below say anything.
      await expect(alerts).toContainText(
        "No alerts. Everything on the site is working."
      );
      await expect(alerts).not.toContainText(mine.title);
      await expect(alerts).not.toContainText(theirs.title);
      await ownerPage.close();
    }
  } finally {
    for (const { id } of seeded) await cancel(page, id).catch(() => undefined);
    for (const owner of owners) await owner.context.close();
  }
});

/**
 * A release stopped by the server itself, and one left overdue, followed
 * into every place that should tell people: the strip at the top of
 * Releases, its Needs attention tab and count, the dashboard's cards, and
 * each release's own page with why it is there.
 *
 * The stop is the server's own: a post in a scheduled release loses its
 * required title (written, as no request can save that; see
 * `emptyPostTitle`), and the next save of the post is the event on which the
 * server stops the release, records it and tells its owner. Overdue still
 * needs the runner held back, so it is left as the runner would leave it.
 */
test.describe("a stopped and an overdue release, followed everywhere", () => {
  /** Save a change to a post's draft, as the editor's Save draft does. */
  async function saveDraft(page: Page, postId: string): Promise<void> {
    await ok(
      await page.request.patch(
        `/admin/api/collections/posts/entries/${postId}`,
        { data: { excerpt: "Edited after scheduling", _overwrite: true } }
      )
    );
  }

  test("the server stops a release whose post lost a required value, and both releases show where they should, with their reasons", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const stamp = Date.now().toString(36);
    const stoppedTitle = `Halted by its post ${stamp}`;
    const overdueTitle = `Left overdue ${stamp}`;
    const brokenPost = await post(page, `stopped-${stamp}`);
    const stopped = await release(page, stoppedTitle, brokenPost);
    const overdue = await release(
      page,
      overdueTitle,
      await post(page, `overdue-${stamp}`)
    );
    let restoreTitle = (): void => undefined;
    try {
      for (const id of [stopped, overdue]) {
        await schedule(page, id, new Date(Date.now() + 40 * DAY), "UTC");
      }
      // The post loses its title after the release was scheduled, and a
      // save of it is the event the server stops the release on.
      restoreTitle = await emptyPostTitle(page, brokenPost);
      expect((await readRelease(page, stopped)).state).toBe("scheduled");
      await saveDraft(page, brokenPost);
      await expect
        .poll(async () => (await readRelease(page, stopped)).state)
        .toBe("blocked");
      await leaveReleasesAsTheRunnerWould(page, [
        { id: overdue, outcome: "overdue" },
      ]);

      // The strip names both, each with when it was due and why it is
      // there, and its count is the tab's.
      await gotoAdmin(page, "/releases");
      const strip = page.getByRole("region", {
        name: /^\d+ releases? needs? attention$/,
      });
      const lineOf = (title: string) =>
        strip
          .getByRole("listitem")
          .filter({ has: page.getByRole("link", { name: title }) });
      // The state by its badge's own word, which no title here contains.
      await expect(
        lineOf(stoppedTitle).getByText("Stopped", { exact: true })
      ).toBeVisible();
      // Stopped by the server before its time, which is still to come.
      await expect(lineOf(stoppedTitle)).toContainText("Due ");
      await expect(lineOf(stoppedTitle)).not.toContainText("Was due");
      await expect(lineOf(overdueTitle)).toContainText("Was due");
      await expect(lineOf(stoppedTitle)).toContainText(
        "1 document needs a fix"
      );
      await expect(
        lineOf(overdueTitle).getByText("Overdue", { exact: true })
      ).toBeVisible();
      await expect(lineOf(overdueTitle)).toContainText("Missed its time");
      // Scanned as drawn here: the strip, with its times and reasons.
      await expectNoAxeViolations(page, {
        include: '[aria-labelledby="release-attention-strip"]',
      });
      const counted = Number(
        /^(\d+)/.exec(
          (await strip.getByRole("heading").innerText()).trim()
        )?.[1]
      );
      const tab = page.getByRole("tab", { name: /^Needs attention/ });
      // The whole count, so a tab saying 12 is not taken for the strip's 2.
      await expect(tab).toHaveText(
        new RegExp(`^Needs attention\\s*${counted}$`)
      );
      await tab.click();
      const rows = page.getByRole("table");
      await expect(rows).toContainText(stoppedTitle);
      await expect(rows).toContainText(overdueTitle);
      // The whole tab as a reader meets it: the strip, the tabs and the list.
      await expectNoAxeViolations(page, { include: "main" });

      // The dashboard names each under its reason, and its releases card
      // counts them, each part leading to its own list.
      await gotoAdmin(page, "");
      await expect(
        page
          .getByRole("list", { name: "Stopped releases" })
          .getByRole("link", { name: stoppedTitle })
      ).toHaveAttribute("href", new RegExp(`/admin/releases/${stopped}$`));
      await expect(
        page
          .getByRole("list", { name: "Overdue releases" })
          .getByRole("link", { name: overdueTitle })
      ).toHaveAttribute("href", new RegExp(`/admin/releases/${overdue}$`));
      const card = page.getByTestId("release-attention");
      await expect(
        card.getByRole("link", { name: /stopped$/ })
      ).toHaveAttribute("href", /tab=attention&reason=stopped$/);
      await expect(
        card.getByRole("link", { name: /overdue$/ })
      ).toHaveAttribute("href", /tab=attention&reason=overdue$/);

      // The stopped release's page says it stopped, why, and that the
      // server stopped it; and holds Reschedule back until the post is fixed.
      await gotoAdmin(page, `/releases/${stopped}`);
      const main = page.getByRole("main");
      await expect(
        main.getByText("This release stopped and won't run on its own.")
      ).toBeVisible();
      await expect(
        main.getByText("1 needs a fix. Once fixed, schedule it again.")
      ).toBeVisible();
      await expect(
        main
          .getByRole("group", { name: /^Posts/ })
          .getByText("Missing a required field: title")
      ).toBeVisible();
      await expect(
        main.getByText("Stopped: a document had a problem that would stop it")
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /^Reschedule/ })
      ).toBeDisabled();
      await expectNoAxeViolations(page, { include: "main" });

      // The overdue release's page says it is overdue and when it was due.
      await gotoAdmin(page, `/releases/${overdue}`);
      const header = main.locator("header").first();
      await expect(header.getByText("Overdue", { exact: true })).toBeVisible();
      await expect(header.getByText(/^Was due/)).toBeVisible();
      await expect(
        main.getByText("This release missed its time and hasn't gone live.")
      ).toBeVisible();
      await expect(
        main.getByText("Publish it now, or reschedule it.")
      ).toBeVisible();
      await expectNoAxeViolations(page, { include: "main" });
    } finally {
      for (const id of [stopped, overdue]) {
        await cancel(page, id).catch(() => undefined);
      }
      // Left as it was found: a post with no title would trip later specs.
      restoreTitle();
    }
  });

  test("Schedule and Publish now are refused for a release whose post misses a required field, which is named", async ({
    page,
  }) => {
    const stamp = Date.now().toString(36);
    const brokenPost = await post(page, `missing-${stamp}`);
    const id = await release(page, `Missing a title ${stamp}`, brokenPost);
    let restoreTitle = (): void => undefined;
    try {
      restoreTitle = await emptyPostTitle(page, brokenPost);

      await gotoAdmin(page, `/releases/${id}`);
      const main = page.getByRole("main");
      await expect(
        main
          .getByRole("group", { name: /^Posts/ })
          .getByText("Missing a required field: title")
      ).toBeVisible();
      for (const name of [/^Schedule/, /^Publish now/]) {
        const button = page.getByRole("button", { name });
        await expect(button).toBeDisabled();
        // The reason is the button's description, so it is heard with it.
        await expect(button).toHaveAccessibleDescription(
          "Fix the document marked below first."
        );
      }
      await expectNoAxeViolations(page, { include: "main" });

      // The server refuses both as well, naming the problem; the field it
      // is about is the checks' to say, as the page above says it.
      for (const [path, data] of [
        [
          "schedule",
          {
            at: new Date(Date.now() + 40 * DAY).toISOString(),
            timezone: "UTC",
          },
        ],
        ["publish", {}],
      ] as const) {
        const refused = await page.request.post(
          `/admin/api/releases/${id}/${path}`,
          { data }
        );
        expect(refused.status(), path).toBe(409);
        const body = await refused.text();
        expect(body, path).toContain("REQUIRED_FIELD_MISSING");
      }
      expect((await readRelease(page, id)).state).toBe("draft");
    } finally {
      await cancel(page, id).catch(() => undefined);
      restoreTitle();
    }
  });
});
