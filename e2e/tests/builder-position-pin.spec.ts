/**
 * A badge pinned to a Section's bottom right corner, as an author does it:
 * select the Text, choose Absolute (which makes the Section its frame), and
 * press "Bottom right" in "Pin to". The badge sits in the Section's corner
 * on the canvas and on the published page.
 *
 * The middle points center with both offsets 0, `auto` margins and Fit for a
 * block with no size of its own: self-alignment does not center an
 * absolutely placed block in Firefox 115 or Safari 18. An edge pinned later,
 * on this device or a narrower one, lands on the edge over that centering.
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
          type: "core/text",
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
  // Ready once the canvas has measured which way the badge runs.
  await expect(pin).not.toHaveAttribute("aria-disabled", "true");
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
  // Its frame is the box it is placed against, which is what an absolutely
  // placed element's offsetParent is: it must be the Section, holding it in
  // the Section's bottom right corner.
  const gap = await live.evaluate(badge => {
    const frame = (badge as HTMLElement).offsetParent;
    const a = badge.getBoundingClientRect();
    const b = frame?.getBoundingClientRect();
    return b === undefined
      ? { right: Infinity, bottom: Infinity, height: 0 }
      : {
          right: Math.abs(a.right - b.right),
          bottom: Math.abs(a.bottom - b.bottom),
          height: b.height,
        };
  });
  expect(gap.right).toBeLessThanOrEqual(1);
  expect(gap.bottom).toBeLessThanOrEqual(1);
  // The Section (320px tall), not the page, is the frame.
  expect(gap.height).toBeGreaterThanOrEqual(319);
  expect(gap.height).toBeLessThan(600);
});

test("Center and Top center place a badge with no width of its own truly centered", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Already Absolute in a Relative Section, so the picker is there at once.
  const nodes = [
    {
      ...NODES[0],
      styles: {
        base: { base: { minHeight: "320px", position: { type: "relative" } } },
      },
      slots: {
        children: [
          {
            id: "badge",
            type: "core/text",
            version: 1,
            props: { text: "New" },
            styles: { base: { base: { position: { type: "absolute" } } } },
          },
        ],
      },
    },
  ];
  const { id } = await createPage(page, "draft", nodes);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const badge = await block(page, "badge");
  const section = await block(page, "section");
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
  const pin = page
    .locator('[data-property="position"]')
    .getByRole("radiogroup", { name: "Pin to" });
  // Ready once the canvas has measured which way the badge runs.
  await expect(pin).not.toHaveAttribute("aria-disabled", "true");

  /** Where the badge sits in the Section: its size, and its offsets from the middle. */
  async function placed(): Promise<{
    narrow: boolean;
    dx: number;
    dy: number;
    top: number;
  }> {
    const a = await badge.boundingBox();
    const b = await section.boundingBox();
    expect(a !== null && b !== null, "both are drawn").toBe(true);
    return {
      // Its own size, not stretched across the Section.
      narrow: a!.width < b!.width / 2,
      dx: Math.round(a!.x + a!.width / 2 - (b!.x + b!.width / 2)),
      dy: Math.round(a!.y + a!.height / 2 - (b!.y + b!.height / 2)),
      top: Math.round(a!.y - b!.y),
    };
  }

  await pin.getByRole("radio", { name: "Center", exact: true }).click();
  await expect
    .poll(async () => {
      const at = await placed();
      return at.narrow && Math.abs(at.dx) <= 1 && Math.abs(at.dy) <= 1;
    })
    .toBe(true);

  await pin.getByRole("radio", { name: "Top center", exact: true }).click();
  await expect
    .poll(async () => {
      const at = await placed();
      return at.narrow && Math.abs(at.dx) <= 1 && at.top <= 1;
    })
    .toBe(true);

  // An edge after them lands on the edge: the `auto` margins and Fit they
  // left stay, and the edge's `auto` offsets make those margins 0.
  await pin.getByRole("radio", { name: "Bottom right", exact: true }).click();
  await expect
    .poll(async () => {
      const gap = await cornerGap(badge, section);
      return Math.max(gap.right, gap.bottom);
    })
    .toBeLessThanOrEqual(1);
});

/** What Center leaves on a block with no size: offsets, margins, Fit. */
const CENTERED = {
  position: {
    type: "absolute",
    inset: { blockStart: "0", blockEnd: "0", inlineStart: "0", inlineEnd: "0" },
  },
  margin: {
    blockStart: "auto",
    blockEnd: "auto",
    inlineStart: "auto",
    inlineEnd: "auto",
  },
  width: "fit-content",
  height: "fit-content",
};

test("an edge pinned on a narrower device lands on the edge over Center set for every device", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const nodes = [
    {
      ...NODES[0],
      styles: {
        base: { base: { minHeight: "320px", position: { type: "relative" } } },
      },
      slots: {
        children: [
          {
            id: "badge",
            type: "core/text",
            version: 1,
            props: { text: "New" },
            styles: { base: { base: CENTERED } },
          },
        ],
      },
    },
  ];
  const { id } = await createPage(page, "draft", nodes);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const badge = await block(page, "badge");
  const section = await block(page, "section");

  /** Whether the badge sits at its own size in the Section's middle. */
  async function centered(): Promise<boolean> {
    const a = await badge.boundingBox();
    const b = await section.boundingBox();
    if (a === null || b === null) return false;
    return (
      a.width < b.width / 2 &&
      Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) <= 1 &&
      Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <= 1
    );
  }
  await expect.poll(centered).toBe(true);

  // Styling Tablet, a narrower device, where every device's Center is in
  // force until something is set for Tablet itself.
  const devices = page.getByRole("radiogroup", { name: "Device" });
  await devices.getByRole("radio", { name: /^Tablet/ }).click();
  await expect(page.locator("[data-nx-active-width]")).toHaveText("1024px");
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
  const pin = page
    .locator('[data-property="position"]')
    .getByRole("radiogroup", { name: "Pin to" });
  // Ready once the canvas has measured which way the badge runs.
  await expect(pin).not.toHaveAttribute("aria-disabled", "true");
  await expect(
    pin.getByRole("radio", { name: "Center", exact: true })
  ).toHaveAttribute("aria-checked", "true");

  await pin.getByRole("radio", { name: "Bottom right", exact: true }).click();
  await expect
    .poll(async () => {
      const gap = await cornerGap(badge, section);
      return Math.max(gap.right, gap.bottom);
    })
    .toBeLessThanOrEqual(1);

  // Desktop keeps its Center: the pin was Tablet's alone.
  await devices.getByRole("radio", { name: /^Desktop/ }).click();
  await expect(page.locator("[data-nx-active-width]")).not.toHaveText("1024px");
  await expect.poll(centered).toBe(true);
});
