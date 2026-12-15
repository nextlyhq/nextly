/**
 * The block panel's rows hold their shape at every width it can be:
 *
 * - **Labels never crash into controls:** every core block's Style tab, at
 *   the panel's narrowest (308px), 320px and its widest (520px), with each
 *   label measured against its control: never overlapping or touching it,
 *   and never cut short beside it.
 * - **Min and max side by side:** "Min width · Max width" share a line at
 *   360px and still at the narrowest; no row changes type by width.
 * - **A source tag keeps its row one line:** a Text wearing a text style
 *   with a long name, at 320px, has no wrapped label in its Text group.
 * - **A note takes room kept for it:** the field under a colour does not
 *   move when the dark-mode note appears after a typed colour.
 *
 * @module tests/builder-panel-help-and-tags.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { fileAccount, ownSeat, test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SITE_STYLE = "/admin/api/singles/site-style";
const WIDTHS = [308, 320, 520] as const;

/** A block's id on the page made for it, from its place in the list. */
const idOf = (index: number): string =>
  `00000000-0000-4000-8000-${String(0xe000 + index)
    .padStart(12, "0")
    .slice(-12)}`;

interface Block {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly slots?: boolean;
  /** The block it must sit in, where it needs one. */
  readonly parent?: { type: string; props: Record<string, unknown> };
}

/** Every core block, as a page stores it new, without a link to follow. */
const BLOCKS: readonly Block[] = [
  {
    type: "core/section",
    props: { as: "section", contained: true },
    slots: true,
  },
  { type: "core/box", props: { as: "div" }, slots: true },
  { type: "core/columns", props: { as: "div" }, slots: true },
  {
    type: "core/column",
    props: { as: "div" },
    slots: true,
    parent: { type: "core/columns", props: { as: "div" } },
  },
  { type: "core/card", props: { as: "div" }, slots: true },
  { type: "core/accordion", props: { as: "div" }, slots: true },
  {
    type: "core/accordion-item",
    props: { title: "What is included?", open: false },
    slots: true,
    parent: { type: "core/accordion", props: { as: "div" } },
  },
  { type: "core/spacer", props: {} },
  { type: "core/heading", props: { text: "A section title", level: "h2" } },
  { type: "core/text", props: { text: "A paragraph of text." } },
  { type: "core/list", props: { kind: "ordered", items: ["First", "Second"] } },
  { type: "core/table-of-contents", props: {} },
  { type: "core/image", props: { src: "/example.jpg", alt: "An example" } },
  { type: "core/button", props: { label: "Get started", type: "button" } },
  {
    type: "core/form",
    props: {
      method: "post",
      submitText: "Send",
      fields: [{ label: "Name", name: "name", type: "text", required: true }],
    },
  },
  { type: "core/gallery", props: { as: "div" }, slots: true },
  { type: "core/divider", props: {} },
  { type: "core/quote", props: { text: "Less, but better." } },
  {
    type: "core/embed",
    props: { src: "https://example.com/player", title: "A demo" },
  },
  { type: "core/icon", props: {} },
  {
    type: "core/collection-loop",
    props: { collection: "posts", limit: 3 },
    slots: true,
  },
];

/** Padding and a floor, so even an empty block has a surface to click. */
const CLICKABLE = {
  base: {
    base: {
      minHeight: "48px",
      padding: {
        blockStart: "12px",
        blockEnd: "12px",
        inlineStart: "12px",
        inlineEnd: "12px",
      },
    },
  },
};

/** A draft page holding `nodes`, and its id. */
async function createPage(
  request: APIRequestContext,
  nodes: unknown[]
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Panel help ${stamp}`,
      slug: `panel-help-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The node a block is stored as, inside its parent where it needs one. */
function nodeOf(block: Block, index: number): unknown {
  const node = {
    id: idOf(index),
    type: block.type,
    version: 1,
    props: block.props,
    styles: CLICKABLE,
    ...(block.slots === true ? { slots: { children: [] } } : {}),
  };
  return block.parent === undefined
    ? node
    : {
        id: idOf(index + 100),
        type: block.parent.type,
        version: 1,
        props: block.parent.props,
        styles: CLICKABLE,
        slots: { children: [node] },
      };
}

async function openBuilder(page: Page, id: string): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  return page.getByRole("complementary", { name: "Right panel" });
}

/**
 * Select a block through Layers, which reaches one nested in another: its
 * parent's branch is opened from the keyboard first, as an author would.
 */
async function select(
  page: Page,
  id: string,
  parentId?: string
): Promise<void> {
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  if ((await layers.getAttribute("aria-pressed")) !== "true") {
    await layers.click();
  }
  const tree = page.getByRole("tree", { name: "Layers" });
  await expect(tree).toBeVisible();
  const row = tree.locator(`[data-nx-layer="${id}"]`);
  if (parentId !== undefined && !(await row.isVisible())) {
    await tree.locator(`[data-nx-layer="${parentId}"]`).click();
    await page.keyboard.press("ArrowRight");
  }
  await row.click();
  await expect(page.locator("[data-block-card]")).toBeVisible();
}

async function chooseStyle(inspector: Locator): Promise<void> {
  const tab = inspector.getByRole("tab", { name: "Style", exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Open every section of the tab shown, by its header alone. */
async function openSections(inspector: Locator): Promise<void> {
  const closed = inspector.locator(
    '[role=tabpanel][data-state=active] [data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  );
  for (let open = 0; open < 30 && (await closed.count()) > 0; open++) {
    await closed.first().click();
  }
  await expect(closed).toHaveCount(0);
}

/**
 * Set the inspector as near `width` as its bounds allow, and answer the
 * width reached: wider by the divider's arrow keys, narrower by a drag over
 * the inspector itself, as the panel quality spec does.
 */
async function setInspectorWidth(
  page: Page,
  inspector: Locator,
  width: number
): Promise<number> {
  const handle = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  const now = async () =>
    Math.round((await inspector.boundingBox())?.width ?? 0);
  for (let press = 0; press < 60 && (await now()) < width; press++) {
    const before = await now();
    await handle.press("ArrowLeft");
    if ((await now()) === before) break;
  }
  for (let attempt = 0; attempt < 3 && (await now()) > width; attempt++) {
    const grip = await handle.boundingBox();
    if (grip === null) throw new Error("the divider has no box");
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + ((await now()) - width), y, { steps: 6 });
    await page.mouse.up();
  }
  return now();
}

/**
 * Each field row whose label sits beside its control, and does so badly:
 * the two overlapping or touching (under 2px apart), or the label's words
 * cut short where the control took their room. A label above its control,
 * and a spacing-box side, whose position names it, are not beside one.
 */
async function crashedLabels(
  inspector: Locator
): Promise<{ crashes: string[]; measured: number }> {
  return inspector.evaluate(root => {
    const panel = root.querySelector("[role=tabpanel][data-state=active]");
    if (panel === null) return { crashes: ["no tab shown"], measured: 0 };
    const found: string[] = [];
    let measured = 0;
    for (const field of panel.querySelectorAll<HTMLElement>(
      ".nx-inspector__field"
    )) {
      const label = field.querySelector<HTMLElement>(
        ":scope > label, :scope > .nx-inspector__field-name"
      );
      if (label === null || label.hasAttribute("data-named-above")) continue;
      const words =
        label.querySelector<HTMLElement>(
          ".nx-style-inspector__field-label-text"
        ) ?? label;
      const said = words.getBoundingClientRect();
      if (said.width === 0) continue;
      const control = [...field.children].find(
        (child): child is HTMLElement =>
          child !== label &&
          child instanceof HTMLElement &&
          !child.matches(
            "[data-action], p, .nx-style-inspector__colour-notes"
          ) &&
          child.getBoundingClientRect().width > 0
      );
      if (control === undefined) continue;
      const box = control.getBoundingClientRect();
      const beside = box.top < said.bottom - 1 && box.bottom > said.top + 1;
      if (!beside) continue;
      measured += 1;
      const gap = box.left - said.right;
      const cut = words.scrollWidth > words.clientWidth + 1;
      if (gap < 2 || cut) {
        found.push(
          `"${(words.textContent ?? "").trim()}" gap ${Math.round(gap)}${cut ? ", cut" : ""}`
        );
      }
    }
    return { crashes: found, measured };
  });
}

test.describe("the block panel's rows", () => {
  test.describe.configure({ timeout: 600_000 });

  test.describe("labels and controls", () => {
    ownSeat(1);
    test("no label touches its control on any core block's Style tab, at 308, 320 and 520px", async ({
      page,
    }) => {
      const id = await createPage(
        page.request,
        BLOCKS.map((block, index) => nodeOf(block, index))
      );
      const inspector = await openBuilder(page, id);
      const crashes: string[] = [];
      // How many rows were measured beside their control: a run that opened
      // no group would find no crash and prove nothing.
      let measured = 0;
      for (const [index, block] of BLOCKS.entries()) {
        await select(
          page,
          idOf(index),
          block.parent === undefined ? undefined : idOf(index + 100)
        );
        await chooseStyle(inspector);
        await openSections(inspector);
        for (const width of WIDTHS) {
          const reached = await setInspectorWidth(page, inspector, width);
          expect(
            Math.abs(reached - width),
            `${block.type}: the panel at ${width}px`
          ).toBeLessThanOrEqual(1);
          const found = await crashedLabels(inspector);
          measured += found.measured;
          for (const crash of found.crashes) {
            crashes.push(`${block.type} at ${width}px: ${crash}`);
          }
        }
      }
      expect(measured).toBeGreaterThan(BLOCKS.length * WIDTHS.length * 5);
      expect(crashes).toEqual([]);
    });
  });

  test.describe("min and max", () => {
    ownSeat(2);
    // Side by side at every width: a row never changes type as the panel
    // narrows, and min and max are related values drawn as one side-by-side
    // row (the block panel's three row types, nextlyhq/nextly#5921).
    test("sit side by side at 360px and still at the narrowest", async ({
      page,
    }) => {
      const section = idOf(0);
      const id = await createPage(page.request, [nodeOf(BLOCKS[0]!, 0)]);
      const inspector = await openBuilder(page, id);
      await select(page, section);
      await chooseStyle(inspector);
      await openSections(inspector);
      // Each row's top, from the section's top: rows above the fold read
      // as negative from the window's.
      const rows = () =>
        inspector.evaluate(root => {
          const size = root.querySelector('[data-section="size"]');
          size?.scrollIntoView({ block: "start" });
          const from = size?.getBoundingClientRect().top ?? 0;
          return ["minWidth", "maxWidth", "minHeight", "maxHeight"].map(
            property => {
              const row = root.querySelector(`[data-property="${property}"]`);
              return row === null
                ? -1
                : Math.round(row.getBoundingClientRect().top - from);
            }
          );
        });
      expect(
        Math.abs((await setInspectorWidth(page, inspector, 360)) - 360)
      ).toBeLessThanOrEqual(1);
      const [minW, maxW, minH, maxH] = await rows();
      expect(minW).toBeGreaterThan(0);
      expect(maxW, "Max width beside Min width").toBe(minW);
      expect(maxH, "Max height beside Min height").toBe(minH);
      expect(
        Math.abs((await setInspectorWidth(page, inspector, 308)) - 308)
      ).toBeLessThanOrEqual(1);
      const [minW2, maxW2, minH2, maxH2] = await rows();
      expect(minW2).toBeGreaterThan(0);
      expect(maxW2, "Max width beside Min width at 308px").toBe(minW2);
      expect(maxH2, "Max height beside Min height at 308px").toBe(minH2);
    });
  });

  test.describe("a note after a change", () => {
    ownSeat(3);
    test("moves nothing below it: the dark-mode note takes room kept for it", async ({
      page,
    }) => {
      const heading = idOf(8);
      const id = await createPage(page.request, [nodeOf(BLOCKS[8]!, 8)]);
      const inspector = await openBuilder(page, id);
      await select(page, heading);
      await chooseStyle(inspector);
      await openSections(inspector);
      // The row after Color in its group: rows are the slots' children, the
      // slots themselves drawing no box.
      // The row after Color in its group: rows are the slots' children, the
      // slots themselves drawing no box. Measured from the group's top.
      const below = () =>
        inspector.evaluate(root => {
          const colour = root.querySelector<HTMLElement>(
            '.nx-style-inspector__property[data-property="color"]'
          );
          const group = colour?.closest<HTMLElement>("[data-section]");
          if (colour === null || colour === undefined || !group) return -1;
          const rows = [
            ...group.querySelectorAll<HTMLElement>(
              ".nx-style-inspector__property"
            ),
          ];
          const next = rows
            .slice(rows.indexOf(colour) + 1)
            .find(row => row.offsetHeight > 0);
          return next === undefined
            ? -1
            : Math.round(
                next.getBoundingClientRect().top -
                  group.getBoundingClientRect().top
              );
        });
      // Its Text group, where Color is, opened by its own header.
      const text = inspector.getByRole("button", { name: /^Text(\b|$)/ });
      if ((await text.first().getAttribute("aria-expanded")) !== "true") {
        await text.first().click();
      }
      const before = await below();
      expect(before).toBeGreaterThan(0);
      // The text's own Color, by the property its row holds: Background and
      // Border name their colour rows "Color" too.
      const field = inspector.locator(
        '.nx-style-inspector__property[data-property="color"] input[data-slot="input"]'
      );
      await field.fill("#1d2b6b");
      await field.press("Enter");
      await expect(
        inspector.getByText("Not adapted to dark mode.")
      ).toBeVisible();
      expect(await below()).toBe(before);
    });
  });

  test.describe("a source tag", () => {
    // The site's classes are changed here and put back.
    test.describe.configure({ lock: [LOCK.siteStyle] });
    ownSeat(4);

    const LONG = {
      id: "e2e-qa-overline",
      slug: "qa-overline",
      label: "QA / Overline",
      orderIndex: 0,
      role: "text",
      styles: {
        base: {
          base: { fontSize: "12px", lineHeight: 1.4, fontWeight: 600 },
        },
      },
    };
    let before: unknown[] | null = null;
    // The page wearing the text style, removed before the classes are put
    // back: a text style still in use can't be.
    let made: string | null = null;

    async function classesIn(api: APIRequestContext): Promise<unknown[]> {
      const response = await api.get(SITE_STYLE);
      expect(response.ok()).toBe(true);
      const body = (await response.json()) as Record<string, unknown>;
      const item = (body.item ?? body) as Record<string, unknown>;
      return (item.classes as unknown[] | undefined) ?? [];
    }

    async function storeClasses(
      api: APIRequestContext,
      classes: unknown[]
    ): Promise<void> {
      const written = await api.patch(SITE_STYLE, {
        data: { classes, _overwrite: true },
      });
      expect(written.ok(), await written.text()).toBe(true);
    }

    test.beforeAll(async ({ playwright }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL ?? "";
      const api = await playwright.request.newContext({
        baseURL,
        storageState: await fileAccount(baseURL, testInfo),
      });
      try {
        before = await classesIn(api);
        await storeClasses(api, [...before, LONG]);
      } finally {
        await api.dispose();
      }
    });

    test.afterAll(async ({ playwright }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL ?? "";
      const api = await playwright.request.newContext({
        baseURL,
        storageState: await fileAccount(baseURL, testInfo),
      });
      try {
        if (made !== null) await api.delete(`${ENTRIES}/${made}`);
        if (before !== null) await storeClasses(api, before);
      } finally {
        await api.dispose();
      }
    });

    test("keeps the Text group of a block wearing a text style on one line a row, at 320px", async ({
      page,
    }) => {
      const text = idOf(9);
      const id = await createPage(page.request, [
        { ...(nodeOf(BLOCKS[9]!, 9) as object), classes: [LONG.id] },
      ]);
      made = id;
      const inspector = await openBuilder(page, id);
      await select(page, text);
      await chooseStyle(inspector);
      await openSections(inspector);
      expect(
        Math.abs((await setInspectorWidth(page, inspector, 320)) - 320)
      ).toBeLessThanOrEqual(1);
      const group = inspector.locator('[data-section="typography"]');
      // Where each value comes from, seen in the field's own box: a number
      // with a unit, one without, and a list. The label's own tag is out of
      // sight then, so a tag hidden here would be seen nowhere.
      for (const property of ["fontSize", "lineHeight", "fontWeight"]) {
        const tag = group.locator(
          `[data-property="${property}"] .nx-style-inspector__in-field-tag [data-source-tag]`
        );
        await expect(tag, property).toHaveText("from Text style");
        await expect(tag, property).toBeVisible();
        expect(
          (await tag.boundingBox())?.width ?? 0,
          `${property}'s source is wide enough to read`
        ).toBeGreaterThan(30);
      }
      const wrapped = await group.evaluate(section =>
        [
          ...section.querySelectorAll<HTMLElement>(
            ".nx-inspector__field > label"
          ),
        ]
          .filter(label => {
            const box = label.getBoundingClientRect();
            const line = parseFloat(getComputedStyle(label).lineHeight) || 16;
            return box.height > line * 1.6;
          })
          .map(label => (label.textContent ?? "").trim())
      );
      expect(wrapped).toEqual([]);
    });
  });
});
