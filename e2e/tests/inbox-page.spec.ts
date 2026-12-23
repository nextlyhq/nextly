/**
 * The Inbox page in a real browser.
 *
 * - "Open Inbox" at the popover's foot leads to it, titled "Inbox" in the
 *   bar's breadcrumb; at 390px the Inbox in the menu drawer opens it instead
 *   of a popover; and it still opens by its address when a plugin hides the
 *   Inbox button.
 * - Its three views, choosing items and marking them Done, and moving one back
 *   from Done, against a small server answered in the page: it holds the
 *   person's items and changes them as the notices routes do, so the browser
 *   test is of the page, and the routes' own rules are the integration tests'.
 * - An axe scan in light and dark, a keyboard pass over a row's actions, and
 *   no sideways scroll at 390px.
 *
 * @module tests/inbox-page.spec
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { emptyScanReason, scanAxe } from "./support/axe-scan.mjs";
import { waitForShellAnswers } from "./support/shell-geometry";
import { includingHidden, test } from "./support/test";

interface Item {
  id: string;
  kind: string;
  title: string;
  subject: { type: string; id: string; link: string | null; gone: boolean };
  createdAt: string;
  updatedAt: string;
  readAt: string | null;
  intent: "activity" | "operational";
  critical: boolean;
  resolvedAt: string | null;
  doneAt: string | null;
  group: { key: string; count: number } | null;
}

const HOUR = 60 * 60 * 1000;

function item(
  id: string,
  title: string,
  options: {
    alert?: boolean;
    fixed?: boolean;
    read?: boolean;
    hoursAgo?: number;
  }
): Item {
  const at = new Date(
    Date.now() - (options.hoursAgo ?? 1) * HOUR
  ).toISOString();
  return {
    id,
    kind: options.alert ? "releases.overdue" : "workflows.assigned",
    title,
    subject: { type: "entry", id: `s-${id}`, link: null, gone: false },
    createdAt: at,
    updatedAt: at,
    readAt: options.read ? at : null,
    intent: options.alert ? "operational" : "activity",
    critical: false,
    resolvedAt: options.fixed ? new Date().toISOString() : null,
    doneAt: null,
    group: null,
  };
}

/**
 * The person's items, answered for every notices read and changed by every
 * mark, as the routes do: Alerts lists open alerts first.
 */
async function serveItems(page: Page): Promise<Item[]> {
  const items: Item[] = [
    item("a", "“Spring launch” was assigned to you for review", {
      hoursAgo: 1,
    }),
    item("b", "“About us” was assigned to you for review", { hoursAgo: 2 }),
    item("c", "“Pricing” was assigned to you for review", {
      hoursAgo: 3,
      read: true,
    }),
    item("x", "“Friday” missed its time", { alert: true, hoursAgo: 4 }),
    item("y", "“Monday” missed its time", {
      alert: true,
      fixed: true,
      hoursAgo: 1,
    }),
  ];
  await page.route("**/admin/api/notices**", async (route: Route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      const now = new Date().toISOString();
      if (request.method() === "POST") {
        const ids = ((request.postDataJSON() as { ids?: string[] }).ids ??
          []) as string[];
        const named = items.filter(entry => ids.includes(entry.id));
        const change: Record<string, (entry: Item) => void> = {
          read: entry => (entry.readAt = entry.readAt ?? now),
          unread: entry => (entry.readAt = null),
          done: entry => (entry.doneAt = now),
          undone: entry => (entry.doneAt = null),
        };
        const verb = url.pathname.split("/").pop()!;
        named.forEach(change[verb]!);
        await route.fulfill({ json: { marked: named.length } });
        return;
      }
      if (url.pathname.endsWith("/notices/count")) {
        const live = items.filter(entry => entry.doneAt === null);
        const open = live.filter(
          entry => entry.intent === "operational" && !entry.resolvedAt
        );
        const forYou = live.filter(
          entry => entry.intent === "activity" && entry.readAt === null
        ).length;
        await route.fulfill({
          json: {
            total: forYou + open.filter(entry => !entry.readAt).length,
            forYou,
            alerts: open.length,
            critical: 0,
          },
        });
        return;
      }
      if (url.pathname.endsWith("/notices/kinds")) {
        await route.fulfill({
          json: {
            items: [
              {
                key: "workflows.assigned",
                label: "Assigned to you",
                tab: "for-you",
              },
              {
                key: "releases.overdue",
                label: "Release missed its time",
                tab: "alerts",
              },
            ],
            meta: { total: 2, page: 1, limit: 2, totalPages: 1 },
          },
        });
        return;
      }
      const tab = url.searchParams.get("tab");
      const open = url.searchParams.get("open") === "true";
      const shown = items
        .filter(entry =>
          tab === "done"
            ? entry.doneAt !== null
            : entry.doneAt === null &&
              (tab === null ||
                (tab === "alerts") === (entry.intent === "operational"))
        )
        .filter(entry => !open || !entry.resolvedAt)
        .sort((one, other) =>
          tab === "alerts" && !one.resolvedAt !== !other.resolvedAt
            ? one.resolvedAt
              ? 1
              : -1
            : other.updatedAt.localeCompare(one.updatedAt)
        );
      await route.fulfill({
        json: {
          items: shown,
          meta: {
            total: shown.length,
            page: 1,
            limit: 10,
            totalPages: 1,
            hasNext: false,
          },
        },
      });
    } catch {
      // The page closed while answering.
    }
  });
  return items;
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

/** The views' tab list on the page. */
const views = (page: Page) =>
  page.getByRole("tablist", { name: "Inbox views" });

test("'Open Inbox' at the popover's foot leads to the Inbox page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveItems(page);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page.getByTestId("inbox-button").click();
  await page.getByRole("link", { name: "Open Inbox" }).click();
  await expect(page).toHaveURL(/\/admin\/inbox$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Inbox" })
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" })
  ).toContainText("Inbox");
  await expect(
    page.getByText("Read when you open an item · Kept 90 days")
  ).toBeVisible();
});

test("the three views, and choosing items and marking them Done", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const items = await serveItems(page);
  await gotoAdmin(page, "/inbox");
  const forYou = page.getByRole("list", { name: "For you" });
  await expect(forYou.getByRole("listitem")).toHaveCount(3);

  // Alerts: the open one first, then the fixed one, marked Fixed.
  await views(page)
    .getByRole("tab", { name: /Alerts/ })
    .click();
  const alerts = page.getByRole("list", { name: "Alerts" });
  await expect(alerts.getByRole("listitem")).toHaveCount(2);
  await expect(alerts.getByRole("listitem").first()).toContainText(
    "stays until fixed"
  );
  await expect(alerts.getByRole("listitem").last()).toContainText("Fixed");

  // Two chosen in For you and marked Done: they move to Done.
  await views(page)
    .getByRole("tab", { name: /For you/ })
    .click();
  await forYou
    .getByRole("checkbox", { name: /Select “Spring launch”/ })
    .click();
  await forYou.getByRole("checkbox", { name: /Select “Pricing”/ }).click();
  const bar = page.getByRole("region", { name: "Selected items" });
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(forYou.getByRole("listitem")).toHaveCount(1);
  expect(
    items.filter(entry => entry.doneAt !== null).map(entry => entry.id)
  ).toEqual(["a", "c"]);

  await views(page).getByRole("tab", { name: "Done" }).click();
  const done = page.getByRole("list", { name: "Done" });
  await expect(done.getByRole("listitem")).toHaveCount(2);

  // One moved back, by keyboard through its menu.
  await done
    .getByRole("button", { name: /More actions for “Pricing”/ })
    .focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Move back to Inbox" }).focus();
  await page.keyboard.press("Enter");
  await expect(done.getByRole("listitem")).toHaveCount(1);
  await views(page)
    .getByRole("tab", { name: /For you/ })
    .click();
  await expect(forYou.getByRole("listitem")).toHaveCount(2);
});

test("at 390px the Inbox in the menu drawer opens the page, which fits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveItems(page);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page.getByRole("button", { name: "Open the navigation menu" }).click();
  const drawer = page.getByRole("dialog", {
    name: "Navigation menu",
    exact: true,
  });
  await drawer.getByTestId("inbox-button").click();
  await expect(page).toHaveURL(/\/admin\/inbox$/);
  // A page, not a popover over the drawer.
  // Absent even hidden: no popover was mounted at all. Named exactly, as the
  // popover names its tabs: the page's own "Inbox views" holds the word too.
  await expect(
    includingHidden(page).getByRole("tablist", {
      name: "Inbox",
      exact: true,
      includeHidden: true,
    })
  ).toHaveCount(0);
  // The control: the page's own tabs are the ones drawn.
  await expect(
    page.getByRole("tablist", { name: "Inbox views", exact: true })
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "For you" })).toBeVisible();
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(sideways).toBe(false);
});

test("the page opens by its address while a plugin hides the Inbox button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveItems(page);
  // A plugin that hides the notifications control, added to the admin's
  // workspace answer, inside its startup request and on its own.
  await page.route(
    url =>
      url.pathname.endsWith("/admin-meta/workspace") ||
      (url.pathname.endsWith("/startup") &&
        url.searchParams
          .getAll("path")
          .some(path => path.includes("/admin-meta/workspace"))),
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      let response: Awaited<ReturnType<Route["fetch"]>>;
      try {
        response = await route.fetch();
      } catch {
        await route.abort().catch(() => {});
        return;
      }
      const hide = (workspace: unknown) => {
        const answer = workspace as {
          plugins?: Array<Record<string, unknown>>;
        };
        answer.plugins = [
          ...(answer.plugins ?? []),
          { name: "e2e-quiet", header: { hide: ["notifications"] } },
        ];
      };
      const body = (await response.json()) as {
        parts?: Array<{ path: string; body: unknown }>;
      };
      if (Array.isArray(body.parts)) {
        for (const part of body.parts) {
          if (part.path.includes("/admin-meta/workspace")) hide(part.body);
        }
      } else {
        hide(body);
      }
      await route.fulfill({ response, json: body }).catch(() => {});
    }
  );
  await gotoAdmin(page, "/inbox");
  await waitForShellAnswers(page);
  // Not drawn at all, hidden included: the plugin hides the button itself.
  await expect(includingHidden(page).getByTestId("inbox-button")).toHaveCount(
    0
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Inbox" })
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "For you" })).toBeVisible();
});

for (const theme of ["light", "dark"] as Theme[]) {
  test(`the Inbox page passes axe (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveItems(page);
    await gotoAdmin(page, "/inbox", theme);
    const forYou = page.getByRole("list", { name: "For you" });
    await expect(forYou.getByRole("listitem")).toHaveCount(3);
    await forYou
      .getByRole("checkbox", { name: /Select “Spring launch”/ })
      .click();
    await expect(
      page.getByRole("region", { name: "Selected items" })
    ).toBeVisible();
    await expectNoAxeFindings(page);
    await views(page)
      .getByRole("tab", { name: /Alerts/ })
      .click();
    await expect(page.getByRole("list", { name: "Alerts" })).toBeVisible();
    await expectNoAxeFindings(page);
  });
}
