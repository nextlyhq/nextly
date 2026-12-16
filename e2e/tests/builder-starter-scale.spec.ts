/**
 * The starter spacing steps and corner sizes, in the browser.
 *
 * - The e2e site starts on an empty database, so it is a new site: Design ›
 *   Spacing lists the eight spacing steps under "Spacing steps" and the four
 *   radius values, Round reading "pill". Renaming M, changing XL and
 *   removing Round are kept over a reload, as for any variable.
 * - A site with no starter values (as an existing site upgraded) is offered
 *   "Add the starter spacing and radius" in its empty Radius group: it says
 *   what it would add first, adds the twelve once that is confirmed, and one
 *   Undo takes them all back.
 *
 * Captures of both in light and dark, each in a fresh browser context in
 * that scheme with the theme left on System, go to the test's output
 * folder, with what each drew in words beside them.
 */
import { writeFileSync } from "node:fs";

import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

// The homepage Single is reseeded here, and the site style is changed and
// restored.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const NODES = [
  {
    id: "starter-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the starter spacing and radius" },
  },
];
const STEPS = ["2XS", "XS", "S", "M", "L", "XL", "2XL", "3XL"];
const CORNERS = ["Small", "Medium", "Large", "Round"];
const STARTER_NAMES = [
  ...["2xs", "xs", "s", "m", "l", "xl", "2xl", "3xl"].map(n => `space.${n}`),
  ...["small", "medium", "large", "round"].map(n => `radius.${n}`),
];
const ADD = "Add the starter spacing and radius";

interface StoredToken {
  name: string;
  label?: string;
  values: { light: string };
}
interface StoredTokens {
  tokens?: StoredToken[];
  order?: string[];
}

async function storedTokens(page: Page): Promise<StoredTokens | null> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return (item.tokens ?? null) as StoredTokens | null;
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  // Dropping a variable is refused until every page is counted.
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

const storedNames = async (page: Page): Promise<string[]> =>
  ((await storedTokens(page))?.tokens ?? []).map(token => token.name);

async function openSpacing(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Spacing/ }).click();
  await openDesignGroups(panel);
  return panel;
}

/** The names one group lists, in order, by what its fold is kept under. */
function names(panel: Locator, fold: string): Promise<string[]> {
  return panel
    .locator(`[data-fold="${fold}"] .nx-vars__row .nx-vars__name`)
    .allTextContents();
}

const row = (panel: Locator, name: string): Locator =>
  panel.getByRole("button", { name: new RegExp(`^${name},`) });

/** Fill a field and press Enter, waiting for the write it makes. */
async function commit(
  page: Page,
  field: Locator,
  value: string
): Promise<void> {
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === SITE_STYLE &&
      response.request().method() !== "GET"
  );
  await field.fill(value);
  await field.press("Enter");
  await saved;
}

test("a new site lists the starter steps and corners, and keeps a rename, a change and a removal", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  // The e2e site started on an empty database: its record holds them.
  expect(before?.tokens?.map(token => token.name)).toEqual(
    expect.arrayContaining(STARTER_NAMES)
  );
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditorWith(page, NODES, "starter-text");
    let panel = await openSpacing(page);
    await expect.poll(() => names(panel, "spacing-steps")).toEqual(STEPS);
    await expect.poll(() => names(panel, "radius")).toEqual(CORNERS);
    await expect(
      panel.locator('[data-variable-key="radius.round"] .nx-vars__chip')
    ).toHaveText("pill");
    await expect(panel.getByRole("button", { name: ADD })).toHaveCount(0);

    const editor = page.getByRole("dialog");
    // Rename M.
    await row(panel, "M").click();
    await commit(
      page,
      editor.getByLabel("Name", { exact: true }),
      "Medium gap"
    );
    await page.keyboard.press("Escape");
    // Change XL.
    await row(panel, "XL").click();
    await commit(page, editor.getByLabel("Light", { exact: true }), "36");
    await page.keyboard.press("Escape");
    // Remove Round, which nothing uses.
    await row(panel, "Round").click();
    await expect(editor.getByText("Not used anywhere")).toBeVisible();
    await editor.getByRole("button", { name: "Remove", exact: true }).click();
    const removed = page.waitForResponse(
      response =>
        new URL(response.url()).pathname === SITE_STYLE &&
        response.request().method() !== "GET"
    );
    await editor
      .getByRole("group", { name: "Remove Round" })
      .getByRole("button", { name: "Remove Round" })
      .click();
    await removed;

    await page.reload();
    panel = await openSpacing(page);
    await expect
      .poll(() => names(panel, "spacing-steps"))
      .toEqual(["2XS", "XS", "S", "Medium gap", "L", "XL", "2XL", "3XL"]);
    await expect
      .poll(() => names(panel, "radius"))
      .toEqual(["Small", "Medium", "Large"]);
    const stored = (await storedTokens(page))?.tokens ?? [];
    // Renamed, not re-coded: the code name stays.
    expect(stored.find(token => token.name === "space.m")?.label).toBe(
      "Medium gap"
    );
    expect(stored.find(token => token.name === "space.xl")?.values.light).toBe(
      "36px"
    );
    expect(stored.map(token => token.name)).not.toContain("radius.round");
  } finally {
    await seed(page, before);
  }
});

test("a site with no starter values is shown all twelve before they are added, and one Undo takes them back", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    // An existing site: its own variables, none of the starter's.
    await seed(page, {
      ...before,
      tokens: (before?.tokens ?? []).filter(
        token => !STARTER_NAMES.includes(token.name)
      ),
      order: (before?.order ?? []).filter(id => !STARTER_NAMES.includes(id)),
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditorWith(page, NODES, "starter-text");
    const panel = await openSpacing(page);
    await expect.poll(() => names(panel, "radius")).toEqual([]);
    const add = panel.getByRole("button", { name: ADD });
    await expect(add).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Add radius" })
    ).toBeVisible();

    await add.click();
    // Named first, with nothing added: the list behind stays as it was.
    const summary = page.getByRole("dialog", { name: ADD });
    await expect(
      summary.getByRole("listitem").filter({ hasText: "Spacing steps" })
    ).toContainText(STEPS.join(", "));
    await expect(
      summary.getByRole("listitem").filter({ hasText: "Radius" })
    ).toContainText(CORNERS.join(", "));
    expect(await names(panel, "radius")).toEqual([]);
    await summary.getByRole("button", { name: "Add 12 values" }).click();
    await expect.poll(() => names(panel, "spacing-steps")).toEqual(STEPS);
    await expect.poll(() => names(panel, "radius")).toEqual(CORNERS);
    await expect(add).toHaveCount(0);
    await expect
      .poll(async () =>
        (await storedNames(page)).filter(name => STARTER_NAMES.includes(name))
      )
      .toEqual(STARTER_NAMES);

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(() => names(panel, "radius"), { timeout: 30_000 })
      .toEqual([]);
    await expect.poll(() => names(panel, "spacing-steps")).toEqual([]);
    await expect(panel.getByRole("button", { name: ADD })).toBeVisible();
    await expect
      .poll(
        async () =>
          (await storedNames(page)).filter(name =>
            STARTER_NAMES.includes(name)
          ),
        { timeout: 30_000 }
      )
      .toEqual([]);
  } finally {
    await seed(page, before);
  }
});

/** A session's state with no theme stored, so the admin follows the device. */
function withoutStoredTheme(
  state: Awaited<ReturnType<BrowserContext["storageState"]>>
): Awaited<ReturnType<BrowserContext["storageState"]>> {
  return {
    ...state,
    origins: state.origins.map(origin => ({
      ...origin,
      localStorage: origin.localStorage.filter(
        entry => entry.name !== "nextly-theme"
      ),
    })),
  };
}

/**
 * The Spacing tab drawn in a fresh context in `scheme`, its theme left on
 * System: a capture, and what it drew in words (names, the Round chip, the
 * button, and the colours computed for each).
 */
async function captureIn(
  page: Page,
  scheme: "light" | "dark",
  name: string
): Promise<Record<string, unknown>> {
  const browser = page.context().browser();
  if (browser === null) throw new Error("No browser for the capture.");
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: withoutStoredTheme(await page.context().storageState()),
    colorScheme: scheme,
    viewport: { width: 1440, height: 900 },
  });
  try {
    const shot = await context.newPage();
    await openEditorWith(shot, NODES, "starter-text");
    // The theme on System, as a person who never chose one has it, so the
    // admin follows the device's scheme. Opening the editor pins a theme
    // before each load; this runs after that, and the editor is reloaded.
    await shot.addInitScript(() =>
      window.localStorage.setItem("nextly-theme", "system")
    );
    await shot.reload();
    const panel = await openSpacing(shot);
    await expect
      .poll(() => names(panel, "radius"))
      .toEqual(name === "new-site" ? CORNERS : []);
    const theme = await shot.evaluate(() =>
      window.localStorage.getItem("nextly-theme")
    );
    await panel.screenshot({
      path: test.info().outputPath(`starter-${name}-${scheme}.png`),
    });
    const described = await panel.evaluate(root => {
      const style = (el: Element | null) =>
        el === null
          ? null
          : {
              color: getComputedStyle(el).color,
              background: getComputedStyle(el).backgroundColor,
            };
      const listed = (fold: string) =>
        [
          ...root.querySelectorAll(
            `[data-fold="${fold}"] .nx-vars__row .nx-vars__name`
          ),
        ].map(el => el.textContent);
      const add = [...root.querySelectorAll("button")].find(
        el => el.textContent === "Add the starter spacing and radius"
      );
      return {
        panel: style(root),
        // The surface the panel draws on, and a row's name on it.
        surface: style(root.closest(".nx-shell__panel") ?? document.body),
        body: getComputedStyle(document.body).backgroundColor,
        rowName: style(root.querySelector(".nx-vars__row .nx-vars__name")),
        adminClass: document.querySelector(".nextly-admin")?.className,
        spacingSteps: listed("spacing-steps"),
        radius: listed("radius"),
        roundChip: root.querySelector(
          '[data-variable-key="radius.round"] .nx-vars__chip'
        )?.textContent,
        emptyLine: root.querySelector('[data-group="radius"] .nx-vars__empty')
          ?.textContent,
        addButton:
          add === undefined ? null : { text: add.textContent, ...style(add) },
      };
    });
    return { scheme, storedTheme: theme, ...described };
  } finally {
    await context.close();
  }
}

test("captures the new site's steps and corners and the empty Radius group's add, in light and dark", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  const report: Record<string, unknown>[] = [];
  try {
    for (const scheme of ["light", "dark"] as const) {
      report.push({
        state: "new-site",
        ...(await captureIn(page, scheme, "new-site")),
      });
    }
    await seed(page, {
      ...before,
      tokens: (before?.tokens ?? []).filter(
        token => !STARTER_NAMES.includes(token.name)
      ),
      order: (before?.order ?? []).filter(id => !STARTER_NAMES.includes(id)),
    });
    for (const scheme of ["light", "dark"] as const) {
      report.push({
        state: "empty-radius",
        ...(await captureIn(page, scheme, "empty-radius")),
      });
    }
  } finally {
    await seed(page, before);
    await test.info().attach("captures.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
    writeFileSync(
      test.info().outputPath("captures.json"),
      JSON.stringify(report, null, 2)
    );
  }
});
