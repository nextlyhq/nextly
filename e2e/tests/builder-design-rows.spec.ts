/**
 * The Design panel's compact rows in the browser: a variable is renamed in
 * place in its row, by its ⋯ menu's Rename or by F2.
 *
 * - Enter keeps the new name, read back from the stored site style.
 * - Leaving the field keeps it too.
 * - Escape cancels and hands focus back to the row.
 * - The code name stays through every rename, so CSS that uses it keeps
 *   working.
 * - A new colour's code name follows its name on every keystroke; once
 *   saved, renaming it leaves the code name as it was, and says so.
 * - "+ Add colour" at the end of the list, on a site with 30 colours and a
 *   search on, keeps the search and the list where it is, and opens the new
 *   colour beside its row, marked "New", with its name focused.
 * - At the panel's narrowest, 240px, no spacing row and no Site text row
 *   cuts its value, and a name is cut only past two lines with the row's
 *   whole width: a long name wraps, a value goes under it.
 */
import { expect, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { setCssNamesShown } from "./support/css-names";
import { openDesignGroups, openTextTabGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
/** For reads with no timeout of their own, which would otherwise wait out the test. */
const BOUNDED = { timeout: 10_000 };
const NODES = [
  {
    id: "rows-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the Design panel's rows" },
  },
];
const TOKENS = [
  {
    name: "color.brand",
    kind: "color",
    values: { light: "#1d2b6b", dark: "#8fa7ff" },
  },
  { name: "color.text", kind: "color", values: { light: "#3b3f46" } },
];

interface StoredToken {
  name: string;
  label?: string;
  values: { light: string; dark?: string };
}

async function storedTokens(page: Page): Promise<unknown> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return item.tokens ?? null;
}

/** The stored variables' code names and labels, in order. */
async function storedNames(page: Page): Promise<string[]> {
  const tokens = (await storedTokens(page)) as {
    tokens?: StoredToken[];
  } | null;
  return (tokens?.tokens ?? []).map(
    token => `${token.name}=${token.label ?? ""}`
  );
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

async function openDesign(page: Page, tab: string): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
  // The rows these cases work on, in whichever group they are in: a first
  // visit opens only the first.
  await openDesignGroups(panel);
}

/**
 * The site style as the running test found it, put back after it.
 *
 * In an after hook rather than a `finally`: Playwright gives its after hooks a
 * budget of their own, so a test that spends its whole timeout waiting still
 * puts the variables back for the specs after it.
 */
let found: { tokens: unknown } | null = null;

test.afterEach(async ({ page }) => {
  if (found === null) return;
  const { tokens } = found;
  found = null;
  await seed(page, tokens);
});

test("a colour is renamed in place: Enter and leaving the field keep the name, Escape cancels, and the code name stays", async ({
  page,
}) => {
  test.setTimeout(180_000);
  found = { tokens: await storedTokens(page) };
  await seed(page, { tokens: TOKENS });
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "rows-text");
  await openDesign(page, "Colors");
  const panel = page.getByRole("region", { name: "Design panel" });

  // From the ⋯ menu's Rename: the field is in the row, and Enter keeps it.
  // Names no colour the site's code supplies has, which would be refused.
  await panel.getByRole("button", { name: "More actions for Brand" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const brand = panel.getByRole("textbox", { name: "Name of Brand" });
  await expect(brand).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await brand.fill("Harbour");
  await brand.press("Enter");
  await expect(panel.getByRole("button", { name: /^Harbour,/ })).toBeFocused();
  await expect
    .poll(() => storedNames(page))
    .toEqual(["color.brand=Harbour", "color.text="]);

  // F2, then leaving the field: kept.
  await panel.getByRole("button", { name: /^Text,/ }).focus();
  await page.keyboard.press("F2");
  const text = panel.getByRole("textbox", { name: "Name of Text" });
  await expect(text).toBeFocused();
  await text.fill("Paper ink");
  await page.getByRole("tab", { name: /^Colors/ }).click();
  await expect(
    panel.getByRole("button", { name: /^Paper ink,/ })
  ).toBeVisible();
  await expect
    .poll(() => storedNames(page))
    .toEqual(["color.brand=Harbour", "color.text=Paper ink"]);

  // F2, then Escape: cancelled, focus back on the row, nothing stored.
  const harbour = panel.getByRole("button", { name: /^Harbour,/ });
  await harbour.focus();
  await page.keyboard.press("F2");
  const field = panel.getByRole("textbox", { name: "Name of Harbour" });
  await field.fill("Gone");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Harbour,/ })).toBeFocused();
  // The Design panel stays open: Escape closed only the field.
  await expect(panel).toBeVisible();
  expect(await storedNames(page)).toEqual([
    "color.brand=Harbour",
    "color.text=Paper ink",
  ]);
});

/** `count` colours, named so they sort in order. */
function colours(count: number) {
  return {
    tokens: Array.from({ length: count }, (_, at) => ({
      name: `color.many-${String(at).padStart(2, "0")}`,
      kind: "color",
      values: { light: `#${(0x203040 + at * 0x050505).toString(16)}` },
    })),
  };
}

test("+ Add color keeps the search and the list's place, and opens the new colour beside its row with its name focused", async ({
  page,
}) => {
  // Thirty colours seeded and read back, then restored: slow on a busy
  // machine, so more room than the other tests here.
  test.setTimeout(300_000);
  found = { tokens: await storedTokens(page) };
  await seed(page, colours(30));
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "rows-text");
  await openDesign(page, "Colors");
  // By its element rather than its role: the open editor hides the rest from
  // the tree, and a role query for the panel would then wait out the test.
  const panel = page.locator('section[aria-label="Design panel"]');
  const search = panel.getByRole("searchbox", { name: "Search Design" });
  // Matches every colour, enough rows to scroll, and not the new one.
  await search.fill("many");
  await expect(panel.locator(".nx-vars__row")).toHaveCount(30);
  const body = panel.locator(".nx-vars__body").first();
  // Part way down, where the add row is in view.
  const add = panel.getByRole("button", { name: /^Add color to / }).last();
  await add.scrollIntoViewIfNeeded();
  const scrolled = await body.evaluate(
    element => element.scrollTop,
    undefined,
    BOUNDED
  );
  await add.click();

  const editor = page.getByRole("dialog", { name: "Edit New colour" });
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("Name", { exact: true })).toBeFocused();
  // The search is kept, and the list did not jump back to its top. Read
  // by its field: the open editor hides the rest from the tree.
  await expect(page.locator('input[aria-label="Search Design"]')).toHaveValue(
    "many"
  );
  expect(
    Math.abs(
      (await body.evaluate(element => element.scrollTop, undefined, BOUNDED)) -
        scrolled
    )
  ).toBeLessThan(80);
  // The new row is the group's last, marked New, in view, and the editor
  // opens beside it.
  const added = panel.locator(".nx-vars__item").last();
  await expect(added.locator(".nx-vars__name")).toContainText("New colour");
  await expect(added.locator(".nx-vars__new")).toHaveText("New");
  await expect(added).toBeInViewport();
  const rowBox = await added.boundingBox(BOUNDED);
  const box = await editor.boundingBox(BOUNDED);
  const view = page.viewportSize();
  if (rowBox === null || box === null || view === null) {
    throw new Error("[e2e] no box");
  }
  expect(box.x).toBeGreaterThanOrEqual(rowBox.x + rowBox.width - 1);
  expect(box.y).toBeLessThanOrEqual(rowBox.y + rowBox.height);
  expect(box.y + box.height).toBeGreaterThanOrEqual(rowBox.y);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  // Closed, so the new colour is saved and the panel is at rest before
  // the variables are put back.
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
});

test("a new colour's code name follows each keystroke of its name, and a saved one keeps its code name on rename", async ({
  page,
}) => {
  test.setTimeout(180_000);
  found = { tokens: await storedTokens(page) };
  await seed(page, { tokens: TOKENS });
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "rows-text");
  // The code name line shows while "Show CSS names" is on.
  await setCssNamesShown(page, "rows-text", true);
  try {
    await openDesign(page, "Colors");
    const panel = page.getByRole("region", { name: "Design panel" });

    await panel
      .getByRole("button", { name: /^Add color to / })
      .last()
      .click();
    const editor = page.getByRole("dialog", { name: "Edit New colour" });
    await expect(editor).toBeVisible();
    const code = page.locator(".nx-vars-editor .nx-vars-editor__code code");
    await expect(code).toHaveText("--site-color-new-colour");
    const name = page.locator(".nx-vars-editor").getByLabel("Name", {
      exact: true,
    });
    await expect(name).toBeFocused();
    // Each key, read back before the next: the code name follows.
    for (const [typed, expected] of [
      ["T", "--site-color-t"],
      ["i", "--site-color-ti"],
      ["d", "--site-color-tid"],
      ["e", "--site-color-tide"],
    ] as const) {
      await page.keyboard.type(typed);
      await expect(code).toHaveText(expected);
    }
    await expect(
      page
        .locator(".nx-vars-editor")
        .getByText(/^Stays the same when you rename/)
    ).toHaveCount(0);
    // Closed, it is saved under that code name.
    await page.keyboard.press("Escape");
    await expect(page.locator(".nx-vars-editor")).toHaveCount(0);
    await expect.poll(() => storedNames(page)).toContain("color.tide=Tide");

    // Renamed once saved: the code name stays, and the editor says why.
    await panel.getByRole("button", { name: /^Tide,/ }).click();
    const saved = page.locator(".nx-vars-editor");
    await expect(code).toHaveText("--site-color-tide");
    await expect(
      saved.getByText(
        "Stays the same when you rename, so CSS that uses it keeps working"
      )
    ).toBeVisible();
    const renamed = saved.getByLabel("Name", { exact: true });
    await renamed.fill("Lagoon");
    await renamed.press("Enter");
    await expect(code).toHaveText("--site-color-tide");
    await page.keyboard.press("Escape");
    await expect.poll(() => storedNames(page)).toContain("color.tide=Lagoon");
  } finally {
    await page.keyboard.press("Escape");
    await setCssNamesShown(page, "rows-text", false);
  }
});

/**
 * Each element matching `selector` in `scope` whose text is cut: wider than
 * its box, or taller than it, as a clamped or ellipsed text is.
 */
async function cutTexts(
  scope: ReturnType<Page["locator"]>,
  selector: string
): Promise<string[]> {
  return scope
    .locator(selector)
    .evaluateAll(elements =>
      elements
        .filter(
          element =>
            element.scrollWidth > element.clientWidth + 1 ||
            element.scrollHeight > element.clientHeight + 1
        )
        .map(element => element.textContent ?? "")
    );
}

test("at the panel's narrowest, no spacing row or Site text row cuts its name or its value", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "rows-text");
  await openDesign(page, "Spacing");
  const divider = page.getByRole("separator", { name: "Panel and canvas" });
  await divider.focus();
  await page.keyboard.press("Home");
  const panel = page.locator('section[aria-label="Design panel"]');
  await expect
    .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(240);
  await openDesignGroups(panel);
  // The built-in spacing list, every row in view of the check.
  const spacing = panel.locator('[data-group="spacing"]');
  await expect(spacing.locator(".nx-vars__row").first()).toBeVisible();
  // What is measured: every row's name and value, the built-in list's long
  // names among them.
  const rows = await spacing.locator(".nx-vars__row").count();
  expect(rows).toBeGreaterThan(5);
  await expect(spacing.locator(".nx-vars__name")).toHaveCount(rows);
  await expect(spacing.locator(".nx-vars__chip")).toHaveCount(rows);
  await expect(
    spacing.locator(".nx-vars__name", {
      hasText: "Section padding, compact (top and bottom)",
    })
  ).toHaveCount(1);
  // A name is cut only past two lines, and only where it already has the
  // row's whole width: never because its value sits beside it.
  const squeezed = await spacing
    .locator(".nx-vars__words")
    .evaluateAll(blocks =>
      blocks.flatMap(block => {
        const name = block.querySelector(".nx-vars__name");
        const tail = block.lastElementChild;
        if (name === null || tail === null || tail === name) return [];
        const cut =
          name.scrollHeight > name.clientHeight + 1 ||
          name.scrollWidth > name.clientWidth + 1;
        const beside =
          tail.getBoundingClientRect().top <
          name.getBoundingClientRect().bottom - 1;
        // Cut before its second line is never right.
        const line = Number.parseFloat(getComputedStyle(name).lineHeight);
        const short = name.clientHeight < line * 2 - 1;
        return cut && (beside || short) ? [name.textContent ?? ""] : [];
      })
    );
  expect(squeezed).toEqual([]);
  expect(await cutTexts(spacing, ".nx-vars__chip")).toEqual([]);
  // A value too long for the name's line sits under it, not beside it cut.
  const wrapped = await spacing.locator(".nx-vars__words").evaluateAll(
    blocks =>
      blocks.filter(block => {
        const name = block.querySelector(".nx-vars__name");
        const tail = block.lastElementChild;
        if (name === null || tail === null || tail === name) return false;
        return (
          tail.getBoundingClientRect().top >=
          name.getBoundingClientRect().bottom - 1
        );
      }).length
  );
  expect(wrapped, "some rows put their value under the name").toBeGreaterThan(
    0
  );

  // The Site text rows, on the Type tab.
  await panel.getByRole("tab", { name: /^Text/ }).click();
  // A first visit opens only the tab's first section: open Site text.
  await openTextTabGroup(panel, "Default text");
  const siteText = panel.locator(".nx-site-text");
  await expect(siteText.locator(".nx-site-text__row").first()).toBeVisible();
  const textRows = await siteText.locator(".nx-site-text__row").count();
  expect(textRows).toBeGreaterThan(5);
  for (const part of [
    ".nx-vars__name",
    ".nx-vars__chip",
    ".nx-site-text__preview",
  ]) {
    // Each row's part is measured, not an empty selection.
    await expect(siteText.locator(part), part).toHaveCount(textRows);
    expect(await cutTexts(siteText, part), part).toEqual([]);
  }
});
