/**
 * The block panel's rows hold their shape at every width it can be:
 *
 * - **Labels never crash into controls:** every core block's Style tab, at
 *   the panel's narrowest (308px), 320px and its widest (520px), with each
 *   label measured against its control: never overlapping or touching it,
 *   and never cut short beside it.
 * - **Min and max side by side:** "Min width · Max width" share a line at
 *   360px and still at the narrowest; no row changes type by width.
 * - **A source is read at every width:** a Text wearing a text style with a
 *   long name, at 308px, 320px and 520px, says where each value comes from,
 *   with no label's words wrapped in its Text group and no row taller for it.
 * - **A source under a label holds its row still:** typing over a size and a
 *   color takes the words away without moving the field, and a long style
 *   name ends in an ellipsis, whole in the tooltip and the field's name.
 * - **A note moves only what is below it:** the dark-mode note under a typed
 *   colour pushes the next field down by its own line, and the colour's own
 *   row stays where it was.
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
    test("moves only what is below it, by its own line: the dark-mode note", async ({
      page,
    }) => {
      const heading = idOf(8);
      const id = await createPage(page.request, [nodeOf(BLOCKS[8]!, 8)]);
      const inspector = await openBuilder(page, id);
      await select(page, heading);
      await chooseStyle(inspector);
      await openSections(inspector);
      // The colour's own box and its notes' height, and the row after it in
      // its group: rows are the slots' children, the slots themselves drawing
      // no box. Measured from the group's top.
      const places = () =>
        inspector.evaluate(root => {
          const colour = root.querySelector<HTMLElement>(
            '.nx-style-inspector__property[data-property="color"]'
          );
          const group = colour?.closest<HTMLElement>("[data-section]");
          if (colour === null || !group) return null;
          const top = group.getBoundingClientRect().top;
          const box = colour.querySelector('input[data-slot="input"]');
          const notes = colour.querySelector(
            ".nx-style-inspector__colour-notes"
          );
          if (box === null || notes === null) return null;
          const rows = [
            ...group.querySelectorAll<HTMLElement>(
              ".nx-style-inspector__property"
            ),
          ];
          const next = rows
            .slice(rows.indexOf(colour) + 1)
            .find(row => row.offsetHeight > 0);
          if (next === undefined) return null;
          return {
            box: Math.round(box.getBoundingClientRect().top - top),
            notes: Math.round(notes.getBoundingClientRect().height),
            next: Math.round(next.getBoundingClientRect().top - top),
          };
        });
      // Its Text group, where Color is, opened by its own header.
      const text = inspector.getByRole("button", { name: /^Text(\b|$)/ });
      if ((await text.first().getAttribute("aria-expanded")) !== "true") {
        await text.first().click();
      }
      const before = await places();
      if (before === null) throw new Error("no Color with a row below it");
      // It takes no room while it says nothing.
      expect(before.notes).toBe(0);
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
      const after = await places();
      if (after === null) throw new Error("no Color with a row below it");
      expect(after.notes).toBeGreaterThan(0);
      expect(after.box, "the colour's own box").toBe(before.box);
      expect(after.next, "the row below, by the note's line alone").toBe(
        before.next + after.notes
      );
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
    const SHARED_NAME = "QA shared style for pages with a very long name";
    const SHARED = {
      id: "e2e-qa-shared-long",
      slug: "qa-shared-long",
      label: SHARED_NAME,
      orderIndex: 1,
      styles: { base: { base: { fontSize: "15px", color: "#336699" } } },
    };
    let before: unknown[] | null = null;
    // The page wearing the text style, removed before the classes are put
    // back: a text style still in use can't be.
    const made: string[] = [];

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
        await storeClasses(api, [...before, LONG, SHARED]);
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
        for (const id of made) await api.delete(`${ENTRIES}/${id}`);
        if (before !== null) await storeClasses(api, before);
      } finally {
        await api.dispose();
      }
    });

    test("says where each value of a block wearing a text style comes from, its label's words on one line, at 308, 320 and 520px", async ({
      page,
    }) => {
      const text = idOf(9);
      const id = await createPage(page.request, [
        { ...(nodeOf(BLOCKS[9]!, 9) as object), classes: [LONG.id] },
      ]);
      made.push(id);
      const inspector = await openBuilder(page, id);
      await select(page, text);
      await chooseStyle(inspector);
      await openSections(inspector);
      const group = inspector.locator('[data-section="typography"]');
      for (const width of WIDTHS) {
        expect(
          Math.abs((await setInspectorWidth(page, inspector, width)) - width)
        ).toBeLessThanOrEqual(1);
        // A number with a unit says it with its label, whole: its box has no
        // room for more. A plain number and a list say it in the box, after
        // the value, the label's own then out of sight.
        for (const [property, place] of [
          ["fontSize", "label"],
          ["lineHeight", ".nx-style-inspector__in-field-tag"],
          ["fontWeight", ".nx-style-inspector__in-field-tag"],
        ] as const) {
          const at = `${property} at ${width}px`;
          const tag = group.locator(
            `[data-property="${property}"] ${place} [data-source-tag]`
          );
          await expect(tag, at).toHaveText("from Text style");
          const seen = await tag.evaluate(element => {
            const box = element.getBoundingClientRect();
            const room = element.parentElement?.getBoundingClientRect();
            return {
              whole: element.scrollWidth <= element.clientWidth + 1,
              // What is drawn of it, the room its parent clips it to.
              width: Math.min(box.width, room?.width ?? 0),
              height: box.height,
            };
          });
          expect(seen.height, at).toBeGreaterThan(8);
          expect(seen.width, `${at} is wide enough to read`).toBeGreaterThan(
            36
          );
          if (place === "label") expect(seen.whole, `${at}, whole`).toBe(true);
        }
        const rows = await group.evaluate(section =>
          [
            ...section.querySelectorAll<HTMLElement>(
              '.nx-inspector__field[data-row="beside"]'
            ),
          ].flatMap(row => {
            const label = row.querySelector<HTMLElement>(":scope > label");
            const words = label?.querySelector<HTMLElement>(
              ".nx-style-inspector__field-label-text"
            );
            if (!label || !words) return [];
            const line = parseFloat(getComputedStyle(words).lineHeight) || 16;
            return [
              {
                name: (words.textContent ?? "").trim(),
                wrapped: words.getBoundingClientRect().height > line * 1.6,
                // The label and its source, in the height of one control.
                tall: label.getBoundingClientRect().height > 29,
              },
            ];
          })
        );
        expect(rows.length).toBeGreaterThan(3);
        expect(
          rows.filter(row => row.wrapped || row.tall),
          `rows at ${width}px`
        ).toEqual([]);
      }
    });

    test("under its label holds the row still while a size and a color are typed, a long name ending in an ellipsis", async ({
      page,
    }) => {
      const text = idOf(9);
      const id = await createPage(page.request, [
        { ...(nodeOf(BLOCKS[9]!, 9) as object), classes: [SHARED.id] },
      ]);
      made.push(id);
      const inspector = await openBuilder(page, id);
      await select(page, text);
      await chooseStyle(inspector);
      await openSections(inspector);
      for (const width of WIDTHS) {
        expect(
          Math.abs((await setInspectorWidth(page, inspector, width)) - width)
        ).toBeLessThanOrEqual(1);
        for (const [property, part, whole] of [
          ["fontSize", "2", "22"],
          ["color", "#1d", "#1d2b6b"],
        ] as const) {
          const at = `${property} at ${width}px`;
          const row = inspector.locator(
            `.nx-style-inspector__property[data-property="${property}"] .nx-inspector__field`
          );
          const tag = row.locator("label [data-source-tag]");
          const field = row.locator('input[data-slot="input"]');
          // Where the field is in its row, and how tall the line of the
          // label and the field is; a color's notes read under that line.
          const line = () =>
            row.evaluate(element => {
              const top = element.getBoundingClientRect().top;
              const box = element
                .querySelector('input[data-slot="input"]')!
                .getBoundingClientRect();
              const label = element
                .querySelector(":scope > label")!
                .getBoundingClientRect();
              return {
                field: Math.round((box.top - top) * 10) / 10,
                height:
                  Math.round((Math.max(box.bottom, label.bottom) - top) * 10) /
                  10,
              };
            });
          await expect(tag, at).toBeVisible();
          await expect(tag, at).toContainText(`from ${SHARED_NAME}`);
          // The whole source in the field's accessible name.
          await expect(field, at).toHaveAccessibleName(new RegExp(SHARED_NAME));
          // In either theme: the letters of the small line whole, clear of
          // the label's words over it.
          for (const dark of [false, true]) {
            await page.evaluate(on => {
              for (const root of document.querySelectorAll(".nextly-admin")) {
                root.classList.toggle("dark", on);
              }
            }, dark);
            const drawn = await tag.evaluate(element => {
              const pen = document.createElement("canvas").getContext("2d")!;
              // Where a line's letters reach, from the box they are drawn in.
              const inkOf = (of: Element) => {
                const style = getComputedStyle(of);
                pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                const low = pen.measureText("gypjq");
                const high = pen.measureText("QAdfh");
                const box = of.getBoundingClientRect();
                const ascent = low.fontBoundingBoxAscent;
                const baseline =
                  box.top +
                  (box.height - (ascent + low.fontBoundingBoxDescent)) / 2 +
                  ascent;
                return {
                  top: baseline - high.actualBoundingBoxAscent,
                  bottom: baseline + low.actualBoundingBoxDescent,
                };
              };
              const box = element.getBoundingClientRect();
              const ink = inkOf(element);
              const words = element
                .closest("label")!
                .querySelector(".nx-style-inspector__field-label-text")!;
              return {
                cut: element.scrollWidth > element.clientWidth,
                overflow: getComputedStyle(element).textOverflow,
                below: box.bottom - ink.bottom,
                above: ink.top - box.top,
                apart: ink.top - inkOf(words).bottom,
              };
            });
            const then = `${at}, ${dark ? "dark" : "light"}`;
            expect
              .soft(drawn.cut, `${then}: too long to show whole`)
              .toBe(true);
            expect.soft(drawn.overflow, then).toBe("ellipsis");
            expect
              .soft(drawn.below, `${then}: room under g and y`)
              .toBeGreaterThan(0);
            expect
              .soft(drawn.above, `${then}: room over a capital`)
              .toBeGreaterThan(0);
            expect
              .soft(drawn.apart, `${then}: clear of the label's words`)
              .toBeGreaterThan(0);
          }
          // In view and still before it is pointed at, once: a tooltip
          // closes when what it is on scrolls.
          await page.mouse.move(5, 5);
          await tag.scrollIntoViewIfNeeded();
          let place = "";
          await expect
            .poll(
              async () => {
                const last = place;
                place = JSON.stringify(await tag.boundingBox());
                return place === last;
              },
              { intervals: [150], message: `${at}: the source holds still` }
            )
            .toBe(true);
          await tag.hover();
          await expect
            .soft(
              page.getByRole("tooltip").filter({ hasText: SHARED_NAME }),
              `${at}: the whole source in its tooltip`
            )
            .toHaveCount(1);
          await page.mouse.move(5, 5);

          const sourced = await line();
          await field.click();
          await field.pressSequentially(part);
          await expect.soft(tag, `${at}: typing`).toBeHidden();
          expect.soft(await line(), `${at}: typing`).toEqual(sourced);
          await field.fill(whole);
          await field.press("Enter");
          await expect.soft(tag, `${at}: set`).toHaveCount(0);
          expect.soft(await line(), `${at}: set here`).toEqual(sourced);
          await row.locator('[data-action="reset"]').click();
          await expect(tag, `${at}: reset`).toBeVisible();
          expect.soft(await line(), `${at}: reset`).toEqual(sourced);
        }
      }
    });
  });
});
