/**
 * Every Design editor opens beside the row it was opened from and stays
 * there while the author edits.
 *
 * For each kind of row (a colour, a type size, a spacing, a radius, a
 * shadow, the content width, a font, a text style and a Default text row),
 * the editor is opened from the first row of its list and from the last,
 * measured, edited five times and measured again. It must open just outside
 * the panel's outer edge, level with its row (or raised just enough to fit
 * in the window, never over the panel), leave its row uncovered, and not
 * move while it is edited. Each add row is pressed too: the form it opens
 * must open in the same place beside the add row, and add nothing on Escape.
 *
 * All of it runs at 1440×900 and again in a short 1280×720 window, where the
 * last rows' editors have to be raised to fit.
 */
import {
  expect,
  type APIRequestContext,
  type ElementHandle,
  type Locator,
  type Page,
} from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

// The homepage Single is reseeded, and the site's variables and text styles
// are changed and put back.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });
// Each step either happens or fails, naming it, rather than waiting out the
// whole test.
test.use({ actionTimeout: 15_000 });

const SITE_STYLE = "/admin/api/singles/site-style";
/** The gap between the panel's outer edge and an editor beside it. */
const GAP = 8;
/** The distance a popup keeps from the window's edges. */
const EDGE = 8;

const NODES = [
  {
    id: "placement-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the Design panel" },
  },
];

/** Two of each kind a fresh site has none of. */
const EXTRA_TOKENS = [
  { name: "radius.small", kind: "dimension", values: { light: "4px" } },
  { name: "radius.large", kind: "dimension", values: { light: "16px" } },
  {
    name: "shadow.soft",
    kind: "shadow",
    values: { light: "0 1px 2px rgba(0, 0, 0, 0.12)" },
  },
  {
    name: "shadow.lift",
    kind: "shadow",
    values: { light: "0 4px 12px rgba(0, 0, 0, 0.2)" },
  },
];

/** Two text styles, so each has a first and a last. */
const textStyle = (slug: string, label: string, orderIndex: number) => ({
  id: `e2e-placement-${slug}`,
  slug: `placement-${slug}`,
  label,
  orderIndex,
  role: "text",
  styles: { base: { base: { fontSize: "20px", lineHeight: 1.5 } } },
});
const TEXT_STYLES = [
  textStyle("lead", "Lead", 0),
  textStyle("small-print", "Small print", 1),
];

type Box = { x: number; y: number; width: number; height: number };

/**
 * Something on the page that can say where it is: a locator, or a handle to
 * an element held while an open editor hides the rest of the page from role
 * queries (a modal popup marks everything else `aria-hidden`).
 */
type Measured = Locator | ElementHandle;

async function boxOf(target: Measured): Promise<Box> {
  const box =
    "elementHandle" in target
      ? await target.boundingBox({ timeout: 10_000 })
      : await target.boundingBox();
  if (box === null) throw new Error("[e2e] not laid out");
  return box;
}

/** The site style's classes and variables, as stored. */
async function storedSiteStyle(
  api: APIRequestContext
): Promise<{ classes: unknown[]; tokens: { tokens?: unknown[] } | null }> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  return {
    classes: (item.classes as unknown[] | undefined) ?? [],
    tokens: (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      tokens?: unknown[];
    } | null,
  };
}

async function storeSiteStyle(
  api: APIRequestContext,
  data: { classes?: unknown[]; tokens?: unknown }
): Promise<void> {
  const written = await api.patch(SITE_STYLE, {
    data: { ...data, _overwrite: true },
  });
  expect(written.ok(), `writing the site style: ${written.status()}`).toBe(
    true
  );
}

/**
 * Watches the editor's writes of the site style. The editor holds a write
 * until the author pauses, so `quiet` waits until none is on its way and
 * none has started for a while after the last edit, before the test puts
 * the style back.
 */
function watchWrites(page: Page): { quiet: () => Promise<void> } {
  let pending = 0;
  let last = Date.now();
  const isWrite = (request: { url: () => string; method: () => string }) =>
    request.url().includes(SITE_STYLE) && request.method() === "PATCH";
  page.on("request", request => {
    if (!isWrite(request)) return;
    pending += 1;
    last = Date.now();
  });
  const ended = (request: { url: () => string; method: () => string }) => {
    if (!isWrite(request)) return;
    pending -= 1;
    last = Date.now();
  };
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return {
    quiet: async () => {
      last = Math.max(last, Date.now());
      await expect
        .poll(() => pending === 0 && Date.now() - last > 2_500, {
          message: "the editor's held writes have landed",
          timeout: 30_000,
        })
        .toBe(true);
    },
  };
}

/** Two frames, so anything a change would move has moved. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>(done =>
        requestAnimationFrame(() => requestAnimationFrame(() => done()))
      )
  );
}

async function openDesign(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

async function openTab(panel: Locator, tab: RegExp): Promise<void> {
  const button = panel.getByRole("tab", { name: tab });
  await button.click();
  await expect(button).toHaveAttribute("aria-selected", "true");
  // A first visit opens only a tab's first group.
  await openDesignGroups(panel);
}

/** The open editor: one Design editor is open at a time. */
const openEditor = (page: Page): Locator =>
  page.locator('[data-slot="popover-content"][role="dialog"]');

/** The panel's outer edge: the side panel the Design panel is drawn in. */
async function panelEdge(page: Page): Promise<number> {
  // By its label rather than its role: an open editor hides the panel
  // from role queries.
  const box = await boxOf(page.locator('section[aria-label="Design"]'));
  return box.x + box.width;
}

/**
 * Holds the open editor to its place beside `row`: just outside the
 * panel's outer edge, its top level with the row's or, where that would
 * leave the window, raised just enough to fit and never above the top bar;
 * clear of the row, and inside the window.
 */
async function expectBesideRow(
  page: Page,
  editor: Locator,
  row: Measured,
  what: string
): Promise<Box> {
  const box = await boxOf(editor);
  const at = await boxOf(row);
  const edge = await panelEdge(page);
  const view = page.viewportSize();
  if (view === null) throw new Error("[e2e] no viewport");
  const bar = await boxOf(page.locator(".nx-builder-topbar").first());

  expect(
    Math.abs(box.x - (edge + GAP)),
    `${what}: opens ${GAP}px outside the panel (at ${box.x}, the edge at ${edge})`
  ).toBeLessThanOrEqual(1);
  expect(box.x, `${what}: clear of its row`).toBeGreaterThanOrEqual(
    at.x + at.width
  );
  const level = Math.max(at.y, bar.y + bar.height + EDGE);
  if (level + box.height <= view.height - EDGE + 1) {
    expect(
      Math.abs(box.y - level),
      `${what}: level with its row (at ${box.y}, the row at ${at.y})`
    ).toBeLessThanOrEqual(1);
  } else {
    // Raised just enough to fit, or from the top bar when taller than the room.
    const raised = Math.max(
      view.height - EDGE - box.height,
      bar.y + bar.height + EDGE
    );
    expect(
      Math.abs(box.y - raised),
      `${what}: raised just enough to stay in the window: at ${box.y}, expected ${raised}`
    ).toBeLessThanOrEqual(1);
  }
  expect(box.x + box.width, `${what}: inside the window`).toBeLessThanOrEqual(
    view.width
  );
  expect(box.y + box.height, `${what}: inside the window`).toBeLessThanOrEqual(
    view.height
  );
  return box;
}

/** One kind of row, where its rows are and how its editor is edited. */
interface Kind {
  name: string;
  tab: RegExp;
  rows: (panel: Locator) => Locator;
  /** The `round`th of five edits, each a change the editor writes. */
  edit: (page: Page, editor: Locator, round: number) => Promise<void>;
}

/** A variable group's rows, by the group's region. */
const variableRows =
  (group: RegExp) =>
  (panel: Locator): Locator =>
    panel
      .getByRole("region", { name: group })
      .locator(".nx-vars__line > .nx-vars__row");

/** Types `value` into the field named `label` and keeps it with Enter. */
const typed =
  (label: string, values: readonly string[]) =>
  async (_page: Page, editor: Locator, round: number): Promise<void> => {
    const field = editor.getByRole("textbox", { name: label, exact: true });
    const value = values[round] ?? "";
    await field.fill(value);
    await field.press("Enter");
    await expect(field).toHaveValue(value);
  };

/**
 * Types a type size: one that grows with the screen, as a new site's first
 * headings do, in its "On large screens" field, and any other in its one Size.
 */
const typeSizeTyped = async (
  page: Page,
  editor: Locator,
  round: number
): Promise<void> => {
  const fluid = editor.getByRole("textbox", { name: "On large screens" });
  const fixed = editor.getByRole("textbox", { name: "Size, light" });
  await expect(fluid.or(fixed).first()).toBeVisible();
  const edit = (await fluid.isVisible())
    ? typed("On large screens", ["40", "42", "44", "46", "50"])
    : typed("Size, light", ["1", "1.25", "1.5", "1.75", "2"]);
  await edit(page, editor, round);
};

/**
 * Renames the variable, a name no other variable has: two variables may not
 * share a name, and both the first and the last row are renamed.
 */
const renamed = (prefix: string) => {
  let count = 0;
  return async (_page: Page, editor: Locator): Promise<void> => {
    count += 1;
    const field = editor.getByRole("textbox", { name: "Name", exact: true });
    await field.fill(`${prefix} ${count}`);
    await field.press("Enter");
    await expect(field).toHaveValue(`${prefix} ${count}`);
  };
};

const SIZES = ["13", "14", "15", "16", "17"] as const;

const KINDS: readonly Kind[] = [
  {
    name: "a colour",
    tab: /^Colou?rs$/,
    rows: panel =>
      panel.locator('[role="tabpanel"] .nx-vars__line > .nx-vars__row'),
    edit: typed("Light", [
      "#123456",
      "#234567",
      "#345678",
      "#456789",
      "#56789a",
    ]),
  },
  {
    name: "a type size",
    tab: /^(Type|Text)$/,
    rows: variableRows(/^Type scale, \d+$/),
    edit: typeSizeTyped,
  },
  {
    name: "a font",
    tab: /^(Type|Text)$/,
    rows: panel =>
      variableRows(/^Fonts and weights, \d+$/)(panel).and(
        panel.locator('[data-kind="fontFamily"]')
      ),
    // A font is chosen from a list: renaming it is its typed edit.
    edit: renamed("Font"),
  },
  {
    name: "a Default text row",
    tab: /^(Type|Text)$/,
    rows: panel =>
      panel
        .getByRole("region", { name: "Default text" })
        .getByRole("button", { name: /^Default text: / }),
    edit: async (_page, editor) => {
      // Held by its own name: "the first unchecked radio" is another one
      // once this one is checked.
      const label = await editor
        .getByRole("radio", { checked: false })
        .first()
        .evaluate(input => input.closest("label")?.textContent?.trim() ?? "");
      expect(label, "an unchecked size").toBeTruthy();
      const radio = editor.getByRole("radio", { name: label, exact: true });
      await radio.check();
      await expect(radio).toBeChecked();
    },
  },
  {
    name: "a text style",
    tab: /^(Type|Text)$/,
    rows: panel =>
      panel
        .getByRole("region", { name: "Text styles" })
        .getByRole("button", { name: /^Text styles: / }),
    // A text style is saved as each value is kept, not held: each save is
    // waited for, so the next value is not typed under its answer.
    edit: async (page, editor, round) => {
      const field = editor.getByRole("textbox", {
        name: "Size on Desktop",
        exact: true,
      });
      const value = SIZES[round] ?? "";
      await field.fill(value);
      const saved = page.waitForResponse(
        response =>
          response.url().includes(SITE_STYLE) &&
          response.request().method() === "PATCH",
        { timeout: 15_000 }
      );
      await field.press("Enter");
      await saved;
      await expect(field).toHaveValue(value);
    },
  },
  {
    name: "a spacing",
    tab: /^Spacing$/,
    rows: variableRows(/^Spacing, \d+$/),
    // A site's starter spacing steps are fluid, with no one Light value to
    // type: renaming is the typed edit every spacing's editor has.
    edit: renamed("Spacing"),
  },
  {
    name: "a radius",
    tab: /^Spacing$/,
    rows: variableRows(/^Radius, \d+$/),
    edit: typed("Light", SIZES),
  },
  {
    name: "a shadow",
    tab: /^Spacing$/,
    rows: variableRows(/^Shadows, \d+$/),
    edit: async (_page, editor, round) => {
      const blur = editor
        .getByRole("group", { name: "Light", exact: true })
        .getByRole("group", { name: "Layer 1" })
        .getByLabel("Blur", { exact: true });
      const value = SIZES[round] ?? "";
      await blur.fill(value);
      await blur.press("Enter");
      await expect(blur).toHaveValue(value);
    },
  },
  {
    name: "the content width",
    tab: /^Spacing$/,
    rows: variableRows(/^Widths, \d+$/),
    edit: typed("Light", ["60", "62", "64", "66", "68"]),
  },
];

/**
 * Types into a field and leaves it, as Tab does: Enter in an add form's field
 * adds, which would close it.
 */
const filled =
  (field: (form: Locator) => Locator, value: (round: number) => string) =>
  async (_page: Page, form: Locator, round: number): Promise<void> => {
    const into = field(form);
    await into.fill(value(round));
    await into.press("Tab");
    await expect(into).toHaveValue(value(round));
  };

/** The size typed on each round. */
const sizeOf = (round: number): string => SIZES[round] ?? "";

const textbox =
  (name: string) =>
  (form: Locator): Locator =>
    form.getByRole("textbox", { name, exact: true });

/**
 * Each add row, the tab it is in, and how the form it opens is edited. The
 * Add color form has a spec of its own (builder-colour-add.spec.ts).
 */
const ADDS: readonly { add: string; tab: RegExp; edit: Kind["edit"] }[] = [
  {
    add: "Add type size",
    tab: /^(Type|Text)$/,
    edit: filled(textbox("Size"), sizeOf),
  },
  {
    add: "Add font",
    tab: /^(Type|Text)$/,
    // It has one field, the font to pick: pressing "Add font" without one
    // says so, which makes the form taller.
    edit: async (_page, form) => {
      await form.getByRole("button", { name: "Add font", exact: true }).click();
      await expect(form.getByText("Choose a font first.")).toBeVisible();
    },
  },
  {
    add: "Add font weight",
    tab: /^(Type|Text)$/,
    edit: filled(textbox("Name"), round => `Weight ${round}`),
  },
  {
    add: "Add spacing",
    tab: /^Spacing$/,
    edit: filled(textbox("Value"), sizeOf),
  },
  {
    add: "Add radius",
    tab: /^Spacing$/,
    edit: filled(textbox("Value"), sizeOf),
  },
  {
    add: "Add shadow",
    tab: /^Spacing$/,
    edit: filled(
      form =>
        form
          .getByRole("group", { name: "Layer 1" })
          .getByLabel("Blur", { exact: true }),
      sizeOf
    ),
  },
];

/**
 * Opens the editor of `row`, holds it beside the row, makes five edits and
 * holds it to the same place, then closes it.
 */
async function opensBesideAndHolds(
  page: Page,
  row: Locator,
  edit: Kind["edit"],
  what: string
): Promise<void> {
  await row.scrollIntoViewIfNeeded();
  // Held before the editor opens and hides the panel from role queries.
  const held = await row.elementHandle({ timeout: 10_000 });
  if (held === null) throw new Error(`[e2e] ${what}: no row`);
  await row.click();
  const editor = openEditor(page);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("data-nx-popup", "held");
  await settled(page);
  const before = await expectBesideRow(page, editor, held, what);
  for (let round = 0; round < 5; round += 1) {
    await edit(page, editor, round);
    await settled(page);
    const after = await boxOf(editor);
    expect(
      Math.abs(after.x - before.x) + Math.abs(after.y - before.y),
      `${what}: still where it opened after edit ${round + 1}`
    ).toBeLessThanOrEqual(1);
  }
  // Its row is still in the window, beside it.
  const at = await boxOf(held);
  const view = page.viewportSize();
  expect(at.y, `${what}: its row stays in view`).toBeGreaterThanOrEqual(0);
  expect(
    at.y + at.height,
    `${what}: its row stays in view`
  ).toBeLessThanOrEqual(view?.height ?? 0);
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await held.dispose();
}

/** A stored entry's own name or id, to tell the seeded ones apart. */
const keyOf = (entry: unknown): string => {
  const record = (entry ?? {}) as { id?: unknown; name?: unknown };
  return String(record.id ?? record.name ?? "");
};
const SEEDED = new Set([...EXTRA_TOKENS, ...TEXT_STYLES].map(keyOf));
const unseeded = (entries: readonly unknown[]): unknown[] =>
  entries.filter(entry => !SEEDED.has(keyOf(entry)));

/**
 * Runs `work` with the extra variables and text styles seeded, and puts the
 * site's classes and variables back as they were stored, whatever it changed:
 * once the editor's held writes have landed, and with every page counted,
 * since a variable is not removed while a page may still use it.
 */
async function withSeededSiteStyle(
  page: Page,
  work: () => Promise<void>
): Promise<void> {
  const api = page.request;
  const writes = watchWrites(page);
  const stored = await storedSiteStyle(api);
  // Left by an earlier run that stopped part-way: not kept, and not doubled.
  const kept = {
    classes: unseeded(stored.classes),
    tokens: {
      ...(stored.tokens ?? {}),
      tokens: unseeded(stored.tokens?.tokens ?? []),
    },
  };
  try {
    await countEveryPage(api);
    await storeSiteStyle(api, {
      classes: [...kept.classes, ...TEXT_STYLES],
      tokens: {
        ...kept.tokens,
        tokens: [...kept.tokens.tokens, ...EXTRA_TOKENS],
      },
    });
    await work();
  } finally {
    await writes.quiet();
    await countEveryPage(api);
    await storeSiteStyle(api, kept);
  }
}

for (const window of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  const size = `${window.width}×${window.height}`;

  test(`every Design editor opens beside its first and last row and holds there, at ${size}`, async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.setViewportSize(window);
    await withSeededSiteStyle(page, async () => {
      await openEditorWith(page, NODES, "placement-text");
      const panel = await openDesign(page);
      for (const kind of KINDS) {
        await openTab(panel, kind.tab);
        const rows = kind.rows(panel);
        const count = await rows.count();
        expect(count, `${kind.name}: rows to open`).toBeGreaterThan(0);
        await opensBesideAndHolds(
          page,
          rows.first(),
          kind.edit,
          `${kind.name}, first row`
        );
        // The content width is the site's one: its first row is its last.
        if (count > 1) {
          await opensBesideAndHolds(
            page,
            rows.last(),
            kind.edit,
            `${kind.name}, last row`
          );
        }
      }
    });
  });

  test(`each add row opens its form beside it and holds there, at ${size}`, async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(window);
    await withSeededSiteStyle(page, async () => {
      await openEditorWith(page, NODES, "placement-text");
      const panel = await openDesign(page);
      for (const { add, tab, edit } of ADDS) {
        await openTab(panel, tab);
        const button = panel.getByRole("button", { name: add, exact: true });
        await button.scrollIntoViewIfNeeded();
        // The line the add row is on, held before its form opens and hides
        // the panel from role queries: the form is level with it.
        const row = await button.locator("xpath=..").elementHandle();
        if (row === null) throw new Error(`[e2e] ${add}: no row`);
        const listed = await panel.locator(".nx-vars__row").count();
        await button.click();
        const editor = openEditor(page);
        await expect(editor).toBeVisible();
        await expect(editor).toHaveAttribute("data-nx-popup", "held");
        await settled(page);
        const before = await expectBesideRow(page, editor, row, add);
        for (let round = 0; round < 5; round += 1) {
          await edit(page, editor, round);
          await settled(page);
          const after = await boxOf(editor);
          expect(
            Math.abs(after.x - before.x) + Math.abs(after.y - before.y),
            `${add}: still where it opened after edit ${round + 1}`
          ).toBeLessThanOrEqual(1);
        }
        await page.keyboard.press("Escape");
        await expect(editor).toHaveCount(0);
        await expect(button).toBeFocused();
        await expect(panel.locator(".nx-vars__row")).toHaveCount(listed);
        await row.dispose();
      }
    });
  });
}
