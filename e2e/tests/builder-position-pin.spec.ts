/**
 * A badge pinned to a Section's bottom right corner, as an author does it:
 * select the Text, choose Absolute (which makes the Section its frame), and
 * press "Bottom right" in "Pin to". The badge sits in the Section's corner
 * on the canvas and on the published page.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-position-pin.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { block, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** A Section holding a Text, as a page of its own; answers its id. */
async function createPage(page: Page, status: string, nodes: unknown[]) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `position-pin-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Position pin ${stamp}`,
      slug,
      status,
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

const NODES = [
  {
    id: "section",
    type: "core/section",
    version: 1,
    props: {},
    styles: { base: { base: { minHeight: "320px" } } },
    slots: {
      children: [
        {
          id: "badge",
          type: "core/paragraph",
          version: 1,
          props: { text: "New" },
        },
      ],
    },
  },
];

/** Where two boxes' bottom right corners are apart, in pixels. */
async function cornerGap(
  inner: Locator,
  outer: Locator
): Promise<{ right: number; bottom: number }> {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  expect(a !== null && b !== null, "both are drawn").toBe(true);
  return {
    right: Math.abs(a!.x + a!.width - (b!.x + b!.width)),
    bottom: Math.abs(a!.y + a!.height - (b!.y + b!.height)),
  };
}

test.describe.configure({ timeout: 180_000 });

test("a badge is pinned to a Section's bottom right in two clicks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { id } = await createPage(page, "draft", NODES);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const badge = await block(page, "badge");
  await badge.click();
  await page.getByRole("tab", { name: "Style" }).click();
  const heading = page
    .locator('[role="tabpanel"]:not([hidden]) button[aria-expanded]', {
      hasText: /^Position/,
    })
    .first();
  if ((await heading.getAttribute("aria-expanded")) !== "true") {
    await heading.click();
  }
  const group = page.locator('[data-property="position"]');

  // The standard names, each with its line.
  await group.getByRole("combobox", { name: "Type" }).click();
  for (const name of ["Default", "Relative", "Absolute", "Fixed", "Sticky"]) {
    await expect(page.getByRole("option", { name })).toBeVisible();
  }
  await page.getByRole("option", { name: "Absolute" }).click();
  await expect(group).toContainText(
    "Placed on top of its parent, out of the flow."
  );
  // The Section becomes the badge's frame, and the panel says so.
  await expect(group).toContainText(
    "Its parent Section is now its frame. Undo puts it back."
  );

  // Two clicks: Absolute, then Bottom right.
  const pin = group.getByRole("radiogroup", { name: "Pin to" });
  await pin.getByRole("radio", { name: "Bottom right" }).click();
  await expect(
    pin.getByRole("radio", { name: "Bottom right" })
  ).toHaveAttribute("aria-checked", "true");

  // On the canvas, the badge sits in the Section's corner, not the page's.
  const section = await block(page, "section");
  await expect
    .poll(
      async () => {
        const gap = await cornerGap(badge, section);
        return Math.max(gap.right, gap.bottom);
      },
      { timeout: 15_000 }
    )
    .toBeLessThanOrEqual(1);

  // What was stored, published as a page of its own and drawn for a visitor.
  await pressSave(page);
  await expect
    .poll(async () => {
      const nodes = await storedPageNodes(page.request, ENTRIES, id);
      return JSON.stringify(nodes).includes('"absolute"');
    })
    .toBe(true);
  const stored = await storedPageNodes(page.request, ENTRIES, id);
  const published = await createPage(page, "published", stored);
  await page.goto(`/${published.slug}`);
  const live = page.getByText("New", { exact: true });
  await expect(live).toBeVisible();
  // The Section draws as a <section>, the nearest one around the badge.
  const frame = live.locator("xpath=ancestor::section[1]");
  const gap = await cornerGap(live, frame);
  expect(gap.right).toBeLessThanOrEqual(1);
  expect(gap.bottom).toBeLessThanOrEqual(1);
});
