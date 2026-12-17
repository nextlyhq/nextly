/**
 * Copies of one component, named in Layers by their own text, as a real row
 * draws them.
 *
 * jsdom lays nothing out, so the unit tests prove which text a copy is named
 * by and which part of its name is the end, never that the row shows it. This
 * measures the drawn rows instead: in a Layers panel as narrow as the
 * builder's, beside each row's "component" tag, a copy's own text shows from
 * its start, inside the row, and a short name is not cut at all.
 */
import { expect, type Page } from "@playwright/test";

import { block, layerRow, openLayers } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const COMPONENTS = "/admin/api/collections/components/entries";
const INSTANCE_TYPE = "nextly/component-instance";
const LEAD = "00000000-0000-4000-8000-0000000c3001";

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function created(
  page: Page,
  url: string,
  data: Record<string, unknown>
): Promise<string> {
  const answer = await page.request.post(url, { data });
  expect(answer.ok(), `seeding ${url}: ${answer.status()}`).toBe(true);
  return ((await answer.json()) as { item: { id: string } }).item.id;
}

/** A chip component with one text setting, and a page of its copies. */
async function seedCopies(page: Page): Promise<string> {
  const t = stamp();
  const componentId = await created(page, COMPONENTS, {
    title: "Category chip",
    slug: `category-chip-${t}`,
    status: "published",
    content: {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "t",
          type: "core/heading",
          version: 1,
          props: { text: "Category", level: "h3" },
        },
      ],
      exposed: [
        {
          id: "label",
          label: "Label",
          nodeId: "t",
          propPath: "text",
          type: "text",
        },
      ],
    },
  });
  const copy = (id: string, extra: Record<string, unknown>) => ({
    id,
    type: INSTANCE_TYPE,
    version: 1,
    props: { componentId, ...extra },
  });
  return created(page, PAGES, {
    title: `Copy names ${t}`,
    slug: `copy-names-${t}`,
    status: "draft",
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: LEAD,
          type: "core/heading",
          version: 1,
          props: { text: "Browse by category", level: "h2" },
        },
        copy("c1", { overrides: { label: "Excavators" } }),
        copy("c2", { overrides: { label: "Telehandlers" } }),
        copy("c3", {}),
        copy("c4", {
          overrides: {
            label: "Compact track loaders and skid steers for every site",
          },
        }),
        {
          ...copy("c5", { overrides: { label: "Dumpers" } }),
          name: "Featured chip",
        },
      ],
    },
  });
}

/** How one row's name is drawn: its parts' boxes and what each hides. */
async function drawn(page: Page, id: string) {
  return layerRow(page, id)
    .locator(`.nx-layer-row__label[data-nx-layer="${id}"]`)
    .evaluate(label => {
      const box = (element: Element | null) => {
        if (element === null) return null;
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          text: element.textContent ?? "",
          scrollLeft: element.scrollLeft,
          // Wider than drawn: some of its text is cut.
          cut: element.scrollWidth > Math.ceil(rect.width),
        };
      };
      return {
        label: box(label),
        // The name as read: whole, from its own copy where the row draws it
        // in two parts.
        name: (label.querySelector(".nx-sr-only") ?? label).textContent ?? "",
        end: box(label.querySelector(".nx-layer-row__label-end")),
      };
    });
}

test.describe("a component's copies in Layers", () => {
  test.describe.configure({ timeout: 180_000 });

  test("show each copy's own text from its start, inside its row", async ({
    page,
  }) => {
    const id = await seedCopies(page);
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(await block(page, LEAD)).toBeVisible({ timeout: 30_000 });
    await openLayers(page);

    // A copy whose text is short enough for the row: its whole text shows,
    // and the title before it is what gives way.
    for (const [row, text] of [
      ["c1", "Excavators"],
      ["c2", "Telehandlers"],
      ["c3", "Category"],
    ] as const) {
      const { label, end } = await drawn(page, row);
      if (label === null || end === null) {
        throw new Error(`row ${row} lost its name or its end part`);
      }
      expect(end.text).toBe(` · ${text}`);
      expect(end.cut, `${row}'s own text is cut`).toBe(false);
      expect(end.scrollLeft).toBe(0);
      expect(end.left).toBeGreaterThanOrEqual(label.left);
      expect(end.right).toBeLessThanOrEqual(label.right + 0.5);
    }

    // A text longer than the row: cut at its far side, so it still shows its
    // start, and drawn inside the row.
    const long = await drawn(page, "c4");
    if (long.label === null || long.end === null) {
      throw new Error("the long copy lost its name or its end part");
    }
    expect(long.end.text.startsWith(" · Compact track")).toBe(true);
    expect(long.end.scrollLeft).toBe(0);
    expect(long.end.left).toBeGreaterThanOrEqual(long.label.left);
    expect(long.end.right).toBeLessThanOrEqual(long.label.right + 0.5);

    // A short name an author gave is not cut at all.
    const named = await drawn(page, "c5");
    if (named.label === null) throw new Error("the renamed copy has no name");
    expect(named.name).toBe("Featured chip");
    expect(named.end?.cut ?? false).toBe(false);
  });
});
