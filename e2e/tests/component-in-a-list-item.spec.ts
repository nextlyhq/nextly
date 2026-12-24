/**
 * A component placed in a list's item is drawn on the published page, for
 * every entry, whatever holds it in the item and whatever the list reads.
 *
 * A Badge component (a box holding a heading, its Text setting, and a line
 * its Extra setting shows or hides) is placed in the item of a list of this
 * run's posts:
 *
 * - right in the item;
 * - inside a Box;
 * - inside a Box shown only on a condition the entries meet;
 * - inside a Box, with its Extra setting off and its Text bound to the
 *   entry's title;
 * - the same, in a list that runs a developer's named query.
 *
 * Each published page draws the badge once per entry, its text the bound
 * title where it is bound, and never a hidden placeholder for the placement.
 *
 * @module tests/component-in-a-list-item.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const POSTS = "/admin/api/collections/bound-entries/entries";
const COMPONENTS = "/admin/api/collections/components/entries";

const LIST = "00000000-0000-4000-8000-000000303001";
const BOX = "00000000-0000-4000-8000-000000303002";
const PLACEMENT = "00000000-0000-4000-8000-000000303003";

async function created(
  api: APIRequestContext,
  endpoint: string,
  data: Record<string, unknown>
): Promise<string> {
  const response = await api.post(endpoint, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

/** This run's two posts, priced over 10, and the Badge component. */
async function seed(
  api: APIRequestContext,
  mark: string
): Promise<{ posts: string[]; badge: string }> {
  const posts = ["Alder", "Birch"].map(name => `${mark} post ${name}`);
  for (const title of posts) {
    await created(api, POSTS, { title, price: 20, status: "published" });
  }
  const badge = await created(api, COMPONENTS, {
    title: `${mark} badge`,
    slug: `list-badge-${mark.toLowerCase()}`,
    status: "published",
    content: {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "badge-box",
          type: "core/box",
          version: 1,
          props: {},
          slots: {
            children: [
              {
                id: "badge-heading",
                type: "core/heading",
                version: 1,
                props: { text: "Plain badge", level: "h3" },
              },
              {
                id: "badge-extra",
                type: "core/text",
                version: 1,
                props: { text: "Extra line" },
              },
            ],
          },
        },
      ],
      exposed: [
        {
          id: "text",
          label: "Text",
          nodeId: "badge-heading",
          propPath: "text",
          type: "text",
        },
        {
          id: "show-extra",
          label: "Extra shown",
          nodeId: "badge-extra",
          propPath: "visibility",
          type: "visibility",
        },
      ],
    },
  });
  return { posts, badge };
}

interface Variant {
  name: string;
  /** What the list reads: this run's posts, by a filter or a named query. */
  named?: boolean;
  /** What holds the placement in the item. */
  inBox?: boolean;
  boxCondition?: boolean;
  /** The placement's Extra off and its Text bound to the entry's title. */
  bound?: boolean;
}

const VARIANTS: Variant[] = [
  { name: "right in the item" },
  { name: "inside a Box", inBox: true },
  {
    name: "inside a Box shown on a condition",
    inBox: true,
    boxCondition: true,
  },
  { name: "inside a Box, bound to the entry", inBox: true, bound: true },
  {
    name: "inside a Box, bound, in a named query's list",
    named: true,
    inBox: true,
    boxCondition: true,
    bound: true,
  },
];

/** A published page of `variant`, and its address. */
async function page(
  api: APIRequestContext,
  mark: string,
  badge: string,
  variant: Variant,
  index: number
): Promise<string> {
  const placement = {
    id: PLACEMENT,
    type: "nextly/component-instance",
    version: 1,
    props: {
      componentId: badge,
      ...(variant.bound ? { overrides: { "show-extra": false } } : {}),
    },
    ...(variant.bound
      ? {
          bindings: {
            "overrides.text": { $bind: "title", source: "item", list: LIST },
          },
        }
      : {}),
  };
  const item = variant.inBox
    ? [
        {
          id: BOX,
          type: "core/box",
          version: 1,
          props: {},
          ...(variant.boxCondition
            ? {
                visibility: {
                  conditions: [
                    [{ field: "price", op: "greater_than", value: 10 }],
                  ],
                },
              }
            : {}),
          slots: { children: [placement] },
        },
      ]
    : [placement];
  const slug = `component-in-item-${mark.toLowerCase()}-${index}`;
  await created(api, PAGES, {
    title: `${mark} ${variant.name}`,
    slug,
    status: "published",
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: LIST,
          type: "core/collection-loop",
          version: 1,
          props: variant.named
            ? {
                namedQuery: { name: "e2e.blog-posts", params: { match: mark } },
                limit: 10,
              }
            : {
                collection: "bound-entries",
                limit: 10,
                sort: "title",
                filters: [{ field: "title", op: "contains", value: mark }],
              },
          slots: { children: item },
        },
      ],
    },
  });
  return `/${slug}`;
}

/** The badges a page draws, and the placeholders it hides. */
async function drawn(view: Page, path: string) {
  await view.goto(path);
  // The page's own content and the header and footer around it are each a
  // page of blocks: waited for as one.
  await expect(view.locator(".nx-pb-page").first()).toBeVisible({
    timeout: 60_000,
  });
  return {
    headings: await view.locator(".nx-pb-page h3").allTextContents(),
    extras: await view.getByText("Extra line", { exact: true }).count(),
    placeholders: await view
      .locator('[data-nx-block-type="nextly/component-instance"]')
      .count(),
  };
}

test.describe("a component in a list's item, on the published page", () => {
  test.describe.configure({ timeout: 240_000 });

  test("is drawn for every entry, whatever holds it and whatever the list reads", async ({
    page: view,
  }) => {
    await gotoAdmin(view, "/");
    const api = view.request;
    const mark = `C${Date.now().toString(36)}`;
    const { posts, badge } = await seed(api, mark);
    for (const [index, variant] of VARIANTS.entries()) {
      const path = await page(api, mark, badge, variant, index);
      const shown = await drawn(view, path);
      console.log(`[h303] ${variant.name}: ${JSON.stringify(shown)}`);
      expect.soft(shown.placeholders, `${variant.name}: placeholders`).toBe(0);
      // Sorted: a named query orders its rows its own way.
      expect
        .soft(
          [...shown.headings].sort(),
          `${variant.name}: one badge per entry`
        )
        .toEqual(
          variant.bound ? [...posts].sort() : posts.map(() => "Plain badge")
        );
      if (variant.bound) {
        expect.soft(shown.extras, `${variant.name}: extra hidden`).toBe(0);
      }
    }
  });
});
