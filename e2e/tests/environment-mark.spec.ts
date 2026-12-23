/**
 * The environment mark in the running admin: on every page, named in words,
 * and clear to axe in light and dark.
 *
 * The admin asks for the mark's answer inside its startup request, the same
 * part the held banner reads. The suite's one server is in one environment,
 * so each environment's answer is given in that part in place of the
 * server's, as a site in that environment would answer (the held banner's
 * spec does the same for a held site). For each:
 *
 * - local and staging draw a strip, production a Live label in the top bar,
 *   and a held site a red strip with HELD; each on the dashboard and on a
 *   content page;
 * - the mark is a button named by the words it shows, and opens its details;
 * - axe finds no contrast or naming fault in the mark or its details.
 *
 * Reads only; it shares nothing with other specs.
 *
 * @module tests/environment-mark.spec
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

/** The held route's path within the admin API, as the startup request names it. */
const HELD_PATH = "/environment/held";

/** The site's facts, as the held route answers them. */
const site = (environment: string, label: string | null) => ({
  environment,
  source: "config",
  hostSetting: null,
  databaseOnThisMachine: null,
  runMode: "next start",
  label,
  stamp: { environment, stampedAt: "2026-11-14T10:02:00.000Z" },
  defaults: { email: "log", webhooks: "off", search: "noindex" },
  changedDefaults: [],
});

/** Each state the mark is drawn in, its answer, and its name in words. */
const STATES = [
  {
    state: "local",
    answer: { held: false, site: site("local", "Dev") },
    name: "Environment: Local · Dev. Open details",
    strip: true,
  },
  {
    state: "staging",
    answer: { held: false, site: site("staging", "QA box") },
    name: "Environment: Staging · QA box. Open details",
    strip: true,
  },
  {
    state: "production",
    answer: { held: false, site: site("production", "Main") },
    name: "Environment: Live Main. Open details",
    strip: false,
  },
  {
    state: "held staging",
    answer: {
      held: true,
      environment: "staging",
      source: "config",
      reason: {
        kind: "differs-from-stamp",
        stamped: "production",
        environment: "staging",
      },
      sameDatabase: false,
      waiting: [{ kind: "email", count: 3 }],
      adopt: { may: false, ask: ["Sara Malik"] },
      site: site("staging", null),
    },
    name: "Environment: Staging HELD. Open details",
    strip: true,
  },
] as const;

/** One part of the startup request's answer. */
interface StartupPart {
  path: string;
  status: number;
  body: unknown;
}

/** Whether `url` is the admin's startup request, naming the held route. */
const startupNamingHeld = (url: URL) =>
  url.pathname.endsWith("/api/startup") &&
  url.searchParams.getAll("path").includes(HELD_PATH);

/** Answer `answer` in the startup request's part for the held route. */
async function answerAtStartup(page: Page, answer: unknown): Promise<void> {
  await page.route(startupNamingHeld, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // Aborted rather than thrown when the read is given up: a throw out of
    // the handler prints the request, session cookie included.
    let response: Awaited<ReturnType<Route["fetch"]>>;
    try {
      response = await route.fetch();
    } catch {
      await route.abort().catch(() => {});
      return;
    }
    const body = (await response.json()) as { parts?: StartupPart[] };
    for (const part of body.parts ?? []) {
      if (part.path === HELD_PATH) {
        part.status = 200;
        part.body = answer;
      }
    }
    await route.fulfill({ response, json: body }).catch(() => {});
  });
}

/** axe's contrast and naming rules over `selector`, with its population checked. */
async function axeFindings(page: Page, selector: string): Promise<string[]> {
  const results = await new AxeBuilder({ page })
    .include(selector)
    .withRules([
      "color-contrast",
      "button-name",
      "label-content-name-mismatch",
      "aria-dialog-name",
      "nested-interactive",
    ])
    .analyze();
  expect(
    results.passes.length + results.incomplete.length,
    `axe found nothing to check in ${selector}`
  ).toBeGreaterThan(0);
  return results.violations.flatMap(violation =>
    violation.nodes.map(node => `${violation.id}: ${node.target.join(" ")}`)
  );
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`the environment mark, ${theme}`, () => {
    for (const { state, answer, name, strip } of STATES) {
      test(`${state}: named in words on every page, and clear to axe`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await answerAtStartup(page, answer);
        for (const path of ["/", "/collections/posts"]) {
          await gotoAdmin(page, path, theme);
          const mark = page.getByRole("button", { name, exact: true }).first();
          await expect(mark).toBeVisible();
          await expect(page.locator("[data-environment-strip]")).toHaveCount(
            strip ? 1 : 0
          );
        }
        const where = strip
          ? "[data-environment-strip]"
          : "[data-environment-label]";
        expect(await axeFindings(page, where)).toEqual([]);

        await page.getByRole("button", { name, exact: true }).first().click();
        const details = page.getByRole("dialog", {
          name: "This site's environment",
        });
        await expect(details).toBeVisible();
        expect(
          await axeFindings(page, "[data-testid=environment-details]")
        ).toEqual([]);
      });
    }
  });
}
