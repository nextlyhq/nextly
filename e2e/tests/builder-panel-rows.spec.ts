/**
 * The block panel's rows, measured in the browser:
 *
 * - **Each row keeps its type:** at the panel's narrowest width with classic
 *   scrollbars, and at its widest, every visible row on every tab of a Form,
 *   an Embed, a Menu, a Heading, a Button and a Section is drawn the same
 *   way, and no row whose label sits beside its field moves that label above
 *   it.
 * - **Edges line up:** the Content tabs' fields, which can be connected to
 *   data, and Advanced's, which can't, end at one edge; Advanced's HTML tag, Anchor (ID) and
 *   CSS classes end at one edge; the panel's ⋯ menu items' words start at
 *   one edge.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-panel-rows.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const BLOCKS = {
  form: { id: "00000000-0000-4000-8000-00000000e301", type: "core/form" },
  embed: { id: "00000000-0000-4000-8000-00000000e302", type: "core/embed" },
  menu: { id: "00000000-0000-4000-8000-00000000e303", type: "core/menu" },
  heading: { id: "00000000-0000-4000-8000-00000000e304", type: "core/heading" },
  button: { id: "00000000-0000-4000-8000-00000000e305", type: "core/button" },
  section: { id: "00000000-0000-4000-8000-00000000e306", type: "core/section" },
} as const;
type BlockName = keyof typeof BLOCKS;

/** A draft page holding one of each block measured, and its id. */
async function createPage(page: Page): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Panel rows ${stamp}`,
      slug: `panel-rows-${stamp}`,
      status: "draft",
      // Without the site's header and footer, whose regions on the canvas
      // would take the clicks meant for the blocks.
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: BLOCKS.form.id,
            type: "core/form",
            version: 2,
            props: { submitText: "Send" },
          },
          {
            id: BLOCKS.embed.id,
            type: "core/embed",
            version: 1,
            props: { src: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" },
          },
          { id: BLOCKS.menu.id, type: "core/menu", version: 1, props: {} },
          {
            id: BLOCKS.heading.id,
            type: "core/heading",
            version: 1,
            props: { text: "A heading", level: "h2" },
          },
          {
            id: BLOCKS.button.id,
            type: "core/button",
            version: 1,
            props: { label: "Get a quote", href: "/" },
          },
          {
            id: BLOCKS.section.id,
            type: "core/section",
            version: 1,
            props: { as: "section" },
            styles: { base: { base: { minHeight: "120px" } } },
            slots: { children: [] },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** Every scrollbar a classic one, as Windows and a Mac set to "Always" draw them. */
async function forceClassicScrollbars(page: Page): Promise<void> {
  await page.addStyleTag({
    content:
      "::-webkit-scrollbar { width: 15px; height: 15px; } ::-webkit-scrollbar-thumb { background: #888; }",
  });
}

/** Open the builder on a new page; answer the right panel. */
async function openBuilder(page: Page): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createPage(page);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await forceClassicScrollbars(page);
  await expect(canvasBlock(page, BLOCKS.heading.id).first()).toBeVisible({
    timeout: 60_000,
  });
  return page.getByRole("complementary", { name: "Right panel" });
}

async function select(
  page: Page,
  inspector: Locator,
  name: BlockName
): Promise<void> {
  // Near its top corner: an empty Section's middle holds its add prompt,
  // which a click there opens instead of selecting the Section.
  await canvasBlock(page, BLOCKS[name].id)
    .first()
    .click({ position: { x: 6, y: 6 } });
  // That block, not whichever was selected before.
  await expect.poll(() => selection(page)).toEqual([BLOCKS[name].id]);
  await expect(inspector.locator("[data-block-card]")).toBeVisible();
}

/**
 * Set the inspector `width` wide, or as near as its bounds allow, and answer
 * the width it reached: wider by the divider's arrow keys, narrower by a drag
 * over the inspector itself.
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

/** Open every folded section of the tab shown, by its header. */
async function openSections(inspector: Locator): Promise<void> {
  const closed = inspector.locator(
    "[role=tabpanel] [data-slot=accordion-trigger][aria-expanded=false]"
  );
  for (let open = 0; open < 40 && (await closed.count()) > 0; open++) {
    const header = closed.first();
    if (!(await header.isVisible())) break;
    await header.click();
  }
}

/**
 * How each visible row of the tab shown is drawn: "beside" where its label
 * ends before its control starts on the control's line, "above" where the
 * label ends above the control. Keyed by the row's place and label words.
 */
async function drawnRows(inspector: Locator): Promise<Record<string, string>> {
  return inspector.evaluate(root => {
    const drawn: Record<string, string> = {};
    const rows = root.querySelectorAll<HTMLElement>(
      "[role=tabpanel] .nx-inspector__field"
    );
    rows.forEach((row, index) => {
      if (row.getClientRects().length === 0) return;
      const label = row.querySelector<HTMLElement>(
        ":scope > label, :scope > .nx-inspector__field-name"
      );
      const control = [...row.children].find(
        child =>
          child !== label &&
          child.getClientRects().length > 0 &&
          !child.classList.contains("nx-inspector__note")
      );
      if (label === null || control === undefined) return;
      const words = (label.textContent ?? "").trim();
      if (words === "") return;
      const l = label.getBoundingClientRect();
      const c = control.getBoundingClientRect();
      const kind =
        l.bottom <= c.top + 1
          ? "above"
          : l.right <= c.left + 1
            ? "beside"
            : "overlapping";
      drawn[`${index}:${words}:${row.dataset.row ?? ""}`] = kind;
    });
    return drawn;
  });
}

const TABS = ["Content", "Style", "Advanced"] as const;

/**
 * The visible rows' labels with a word drawn across two lines ("Colo / r"):
 * each word of a label is measured on its own, and one drawn in two boxes
 * was broken.
 */
async function brokenWords(inspector: Locator): Promise<string[]> {
  return inspector.evaluate(root => {
    const broken: string[] = [];
    const labels = root.querySelectorAll<HTMLElement>(
      "[role=tabpanel] .nx-inspector__field > :is(label, .nx-inspector__field-name)"
    );
    labels.forEach(label => {
      if (label.getClientRects().length === 0) return;
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        for (const match of text.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const lines = new Set(
            [...range.getClientRects()].map(rect => Math.round(rect.top))
          );
          if (lines.size > 1) broken.push(match[0]);
        }
      }
    });
    return broken;
  });
}

/**
 * The visible rows of the tab shown whose control reaches past its column,
 * into the end slot or out of the row: each by its label words and by how
 * many pixels it reaches over. The column ends the end slot and the gap
 * before it short of the row's end, whatever the row's type, except in a
 * cell of values side by side, whose end slot is on its label's line.
 */
async function overreaching(inspector: Locator): Promise<string[]> {
  return inspector.evaluate(root => {
    const over: string[] = [];
    const rows = root.querySelectorAll<HTMLElement>(
      "[role=tabpanel] .nx-inspector__field:is([data-row=beside], [data-row=above])"
    );
    rows.forEach(row => {
      if (row.getClientRects().length === 0) return;
      const style = getComputedStyle(row);
      const slot = parseFloat(style.getPropertyValue("--nx-field-end-slot"));
      const rem = parseFloat(
        getComputedStyle(document.documentElement).fontSize
      );
      const gap = parseFloat(style.columnGap) || 0;
      // A cell's end slot is on its label's line: its control has the
      // cell's whole width.
      const limit =
        row.getBoundingClientRect().right -
        (row.hasAttribute("data-cell") ? 0 : slot * rem + gap);
      const label = row.querySelector<HTMLElement>(
        ":scope > label, :scope > .nx-inspector__field-name"
      );
      const control = [...row.children].find(
        child =>
          child !== label &&
          child.getClientRects().length > 0 &&
          !child.matches(".nx-inspector__note, .nx-inspector__field-end")
      );
      if (control === undefined) return;
      const right = Math.max(
        ...[control, ...control.querySelectorAll("*")]
          .filter(each => each.getClientRects().length > 0)
          .map(each => each.getBoundingClientRect().right)
      );
      if (right > limit + 1) {
        const words = (label?.textContent ?? "").trim();
        over.push(`${words}: ${Math.round(right - limit)}px`);
      }
    });
    return over;
  });
}

/**
 * Where each visible beside row of the tab shown starts its control,
 * measured from the row's own start, so a row in an indented group reads
 * the same as any: the label column and the gap after it. Keyed by the
 * row's place and label words.
 */
async function controlStarts(
  inspector: Locator
): Promise<Record<string, number>> {
  return inspector.evaluate(root => {
    const starts: Record<string, number> = {};
    const rows = root.querySelectorAll<HTMLElement>(
      '[role=tabpanel] .nx-inspector__field[data-row="beside"]'
    );
    rows.forEach((row, index) => {
      if (row.getClientRects().length === 0) return;
      const label = row.querySelector<HTMLElement>(
        ":scope > label, :scope > .nx-inspector__field-name"
      );
      const control = [...row.children].find(
        child =>
          child !== label &&
          child.getClientRects().length > 0 &&
          !child.classList.contains("nx-inspector__note")
      );
      if (label === null || control === undefined) return;
      const words = (label.textContent ?? "").trim();
      if (words === "") return;
      starts[`${index}:${words}`] = Math.round(
        control.getBoundingClientRect().left - row.getBoundingClientRect().left
      );
    });
    return starts;
  });
}

test.describe("the block panel's rows", () => {
  test.setTimeout(240_000);

  test("keep their type at the panel's narrowest with a classic scrollbar, as at its widest", async ({
    page,
  }) => {
    const inspector = await openBuilder(page);
    for (const name of Object.keys(BLOCKS) as BlockName[]) {
      await select(page, inspector, name);
      for (const tab of TABS) {
        const handle = inspector.getByRole("tab", { name: tab, exact: true });
        if ((await handle.count()) === 0) continue;
        await handle.click();
        await openSections(inspector);
        await setInspectorWidth(page, inspector, 520);
        const wide = await drawnRows(inspector);
        const narrow = await setInspectorWidth(page, inspector, 300);
        // The narrowest the panel goes, not the width asked for.
        expect(narrow).toBeGreaterThan(300);
        const tight = await drawnRows(inspector);
        expect(tight, `${name} › ${tab}`).toEqual(wide);
        const moved = Object.entries(tight).filter(
          ([key, kind]) =>
            kind === "overlapping" ||
            (key.endsWith(":beside") && kind !== "beside")
        );
        expect(moved, `${name} › ${tab}`).toEqual([]);
        // Every row is one of the row types, the Style tab's included.
        const untyped = Object.keys(tight).filter(key => key.endsWith(":"));
        expect(untyped, `${name} › ${tab}`).toEqual([]);
      }
    }
  });

  test("start the Style tab's controls in the other tabs' label column, at the widest", async ({
    page,
  }) => {
    const inspector = await openBuilder(page);
    // Narrower, a label gives way to a control that cannot shrink (an icon
    // strip, a number with its unit), which then stays clear of the end slot
    // (the test below); with room for every control, the column is one.
    for (const width of [520]) {
      for (const name of ["section", "button", "heading"] as const) {
        // Chosen at the default width, where the canvas shows each block's
        // corner clear of its neighbours, then measured at `width`.
        await setInspectorWidth(page, inspector, 320);
        await select(page, inspector, name);
        await setInspectorWidth(page, inspector, width);
        const starts: Record<string, Record<string, number>> = {};
        for (const tab of ["Content", "Advanced", "Style"] as const) {
          const handle = inspector.getByRole("tab", { name: tab, exact: true });
          if ((await handle.count()) === 0) continue;
          await handle.click();
          await openSections(inspector);
          starts[tab] = await controlStarts(inspector);
        }
        const style = Object.values(starts.Style ?? {});
        // The Style tab has beside rows to measure, and the Content and
        // Advanced tabs' one column to measure them against.
        expect(style.length, `${name} at ${width}`).toBeGreaterThan(3);
        const shared = new Set([
          ...Object.values(starts.Content ?? {}),
          ...Object.values(starts.Advanced ?? {}),
        ]);
        expect([...shared], `${name} at ${width}`).toHaveLength(1);
        const column = [...shared][0];
        const elsewhere = Object.entries(starts.Style ?? {}).filter(
          ([, start]) => start !== column
        );
        expect(elsewhere, `${name} at ${width}`).toEqual([]);
      }
    }
  });

  test("keep every Style control in its column, clear of the end slot, and every label's words whole, at the narrowest and default widths", async ({
    page,
  }) => {
    const inspector = await openBuilder(page);
    for (const width of [300, 320]) {
      for (const name of Object.keys(BLOCKS) as BlockName[]) {
        // Chosen at the default width, then measured at `width`.
        await setInspectorWidth(page, inspector, 320);
        await select(page, inspector, name);
        const reached = await setInspectorWidth(page, inspector, width);
        if (width === 300) expect(reached).toBeGreaterThan(300);
        await inspector
          .getByRole("tab", { name: "Style", exact: true })
          .click();
        await openSections(inspector);
        const at = `${name} at ${reached}`;
        expect(await overreaching(inspector), at).toEqual([]);
        expect(await brokenWords(inspector), at).toEqual([]);
      }
    }
  });

  test("end a Button's fields, and Advanced's HTML, at one edge, and start the ⋯ menu's words at one", async ({
    page,
  }) => {
    const inspector = await openBuilder(page);
    await setInspectorWidth(page, inspector, 300);
    // The full-width fields of the Content tab, Heading's, Button's and
    // Menu's: those that can be connected to data (in a binding row, its
    // button beside them) and those that can't. Both kinds must be measured,
    // and all must end at one edge.
    const ends: { connectable: boolean; right: number }[] = [];
    const fieldEnds = () =>
      inspector.evaluate(root =>
        [
          ...root.querySelectorAll<HTMLElement>(
            "[role=tabpanel] .nx-inspector__field > :is(input, textarea, [role=combobox])"
          ),
        ]
          .filter(field => field.getClientRects().length > 0)
          .map(field => ({
            connectable: field.closest(".nx-binding-row") !== null,
            right: Math.round(field.getBoundingClientRect().right),
          }))
      );
    for (const name of ["heading", "button", "menu"] as const) {
      await select(page, inspector, name);
      await inspector
        .getByRole("tab", { name: "Content", exact: true })
        .click();
      await openSections(inspector);
      ends.push(...(await fieldEnds()));
    }
    // Every text field and menu of these Content tabs can now be connected
    // to data, so the plain fields measured beside them are a Section's
    // Advanced ones (HTML tag, Anchor (ID), CSS classes), which can't: they
    // keep the same end slot and must end at the same edge.
    await select(page, inspector, "section");
    await inspector.getByRole("tab", { name: "Advanced", exact: true }).click();
    await openSections(inspector);
    ends.push(...(await fieldEnds()));
    expect(ends.some(end => end.connectable)).toBe(true);
    expect(ends.some(end => !end.connectable)).toBe(true);
    expect(new Set(ends.map(end => end.right)).size).toBe(1);

    const rightEdge = (locator: Locator) =>
      locator.evaluate(element =>
        Math.round(element.getBoundingClientRect().right)
      );
    await select(page, inspector, "section");
    await inspector.getByRole("tab", { name: "Advanced", exact: true }).click();
    await openSections(inspector);
    const html = [
      inspector.getByRole("combobox", { name: "HTML tag" }),
      inspector.getByRole("textbox", { name: "Anchor (ID)" }),
      inspector.getByRole("textbox", { name: "CSS classes" }),
    ];
    const htmlEdges = new Set<number>();
    for (const field of html) htmlEdges.add(await rightEdge(field));
    expect([...htmlEdges]).toHaveLength(1);

    // The block's ⋯ menu: its own items, then the panel's three, every
    // word starting at one edge.
    await inspector.getByRole("button", { name: /^Actions for / }).click();
    const menu = page.getByRole("menu");
    // Each item's words and where they start, so the measure is known to
    // hold the panel's three and not only the block's own items.
    const items = await menu.evaluate(element =>
      [
        ...element.querySelectorAll(
          '[role="menuitem"], [role="menuitemcheckbox"]'
        ),
      ].map(item => {
        const text = [...item.childNodes].find(
          node =>
            node.nodeType === Node.TEXT_NODE &&
            (node.textContent ?? "").trim() !== ""
        );
        if (text === undefined) return { words: "", start: Number.NaN };
        const range = document.createRange();
        range.selectNodeContents(text);
        return {
          words: (text.textContent ?? "").trim(),
          start: Math.round(range.getBoundingClientRect().left),
        };
      })
    );
    const words = items.map(item => item.words);
    for (const panelItem of ["Expand all", "Collapse all", "Show CSS names"]) {
      expect(words, `the menu measures ${panelItem}`).toContain(panelItem);
    }
    const starts = items.map(item => item.start);
    expect(starts.length).toBeGreaterThan(3);
    expect(starts.some(Number.isNaN)).toBe(false);
    expect(new Set(starts).size).toBe(1);
  });
});
