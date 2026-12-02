/**
 * A Button's icon, end to end: on a published page it sits on one line with
 * the label, centered on it, at the size and gap Style › Icon sets, before or
 * after the text, and takes the button's Hover color; an icon-only button is
 * named by its Screen reader label. In the builder, Style › Icon offers Size
 * and Gap only once the Button has an icon.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

/** One Button, with its props and its own style values. */
function button(
  id: string,
  props: Record<string, unknown>,
  styles?: Record<string, unknown>
) {
  return {
    id,
    type: "core/button",
    version: 1,
    props: { type: "button", ...props },
    ...(styles === undefined ? {} : { styles }),
  };
}

/** The buttons the page is checked with. */
const BUTTONS = [
  button(
    "small",
    { label: "Small", icon: "lucide:arrow-right" },
    {
      base: { base: { iconSize: "12px" } },
    }
  ),
  button(
    "browse",
    { label: "Start Browsing", icon: "lucide:arrow-right" },
    {
      base: { base: { iconSize: "18px", iconGap: "10px" } },
      hover: { base: { color: "#ff0000" } },
    }
  ),
  button(
    "large",
    { label: "Large", icon: "lucide:arrow-right" },
    {
      base: { base: { iconSize: "32px", fontSize: "24px" } },
    }
  ),
  button("dealer", {
    label: "Find Dealer",
    icon: "lucide:map-pin",
    iconPlace: "before",
  }),
  button("only", {
    label: "",
    icon: "lucide:arrow-right",
    ariaLabel: "Next page",
  }),
  button("plain", { label: "Plain" }),
];

async function seed(
  page: Page,
  status: "draft" | "published"
): Promise<{ id: string; slug: string }> {
  const run = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const slug = `button-icons-${run}`;
  const created = await page.request.post(PAGES, {
    data: {
      title: "Button icons",
      slug,
      status,
      content: { formatVersion: 1, kind: "page", nodes: BUTTONS },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

/** Where the label's text and the icon are drawn inside a button. */
async function layoutOf(control: Locator) {
  return control.evaluate(element => {
    const svg = element.querySelector("svg");
    const text = [...element.childNodes].find(
      child => child.nodeType === Node.TEXT_NODE
    );
    const range = document.createRange();
    if (text !== undefined) range.selectNodeContents(text);
    const words = text === undefined ? null : range.getBoundingClientRect();
    const icon = svg?.getBoundingClientRect() ?? null;
    return {
      icon:
        icon === null
          ? null
          : {
              left: icon.left,
              right: icon.right,
              width: icon.width,
              height: icon.height,
              middle: icon.top + icon.height / 2,
            },
      words:
        words === null
          ? null
          : {
              left: words.left,
              right: words.right,
              middle: words.top + words.height / 2,
            },
    };
  });
}

test.describe("a Button's icon", () => {
  test.describe.configure({ timeout: 180_000 });

  test("sits on one line with its label, centered on it, at three sizes", async ({
    page,
  }) => {
    const { slug } = await seed(page, "published");
    await page.goto(`/${slug}`);
    for (const [name, size] of [
      ["Small", 12],
      ["Start Browsing", 18],
      ["Large", 32],
    ] as const) {
      const control = page.getByRole("button", { name, exact: true });
      const { icon, words } = await layoutOf(control);
      expect(icon, `${name}: an icon`).not.toBeNull();
      expect(words, `${name}: its words`).not.toBeNull();
      if (icon === null || words === null) continue;
      expect(icon.width, `${name}: the icon's size`).toBeCloseTo(size, 0);
      expect(icon.height, `${name}: square`).toBeCloseTo(size, 0);
      // After the text, on the same line, centered on it.
      expect(icon.left).toBeGreaterThanOrEqual(words.right);
      expect(Math.abs(icon.middle - words.middle)).toBeLessThanOrEqual(1.5);
    }
  });

  test("keeps the gap Style › Icon sets between the label and the icon", async ({
    page,
  }) => {
    const { slug } = await seed(page, "published");
    await page.goto(`/${slug}`);
    const { icon, words } = await layoutOf(
      page.getByRole("button", { name: "Start Browsing" })
    );
    expect((icon?.left ?? 0) - (words?.right ?? 0)).toBeCloseTo(10, 0);
  });

  test("draws the icon before the label when placed before", async ({
    page,
  }) => {
    const { slug } = await seed(page, "published");
    await page.goto(`/${slug}`);
    const { icon, words } = await layoutOf(
      page.getByRole("button", { name: "Find Dealer" })
    );
    expect(icon?.right ?? Infinity).toBeLessThanOrEqual(words?.left ?? 0);
  });

  test("takes the button's Hover color", async ({ page }) => {
    const { slug } = await seed(page, "published");
    await page.goto(`/${slug}`);
    const control = page.getByRole("button", { name: "Start Browsing" });
    const stroke = () =>
      control.locator("svg").evaluate(svg => getComputedStyle(svg).stroke);
    // The control: before the pointer arrives, it isn't red yet.
    expect(await stroke()).not.toBe("rgb(255, 0, 0)");
    await control.hover();
    await expect.poll(stroke).toBe("rgb(255, 0, 0)");
  });

  test("names an icon-only button by its Screen reader label, and hides every icon", async ({
    page,
  }) => {
    const { slug } = await seed(page, "published");
    await page.goto(`/${slug}`);
    await expect(
      page.getByRole("button", { name: "Next page", exact: true })
    ).toBeVisible();
    // Each icon is hidden from screen readers: the label names its button.
    // Counted in the page's own content: the site's header and footer (a
    // starter header's menu) draw icons of their own.
    const icons = page.locator("button svg:not(header *):not(footer *)");
    await expect(icons).toHaveCount(5);
    for (const svg of await icons.all()) {
      await expect(svg).toHaveAttribute("aria-hidden", "true");
    }
    // A Button with no icon draws none.
    await expect(
      page.getByRole("button", { name: "Plain" }).locator("svg")
    ).toHaveCount(0);
  });

  test("offers Style › Icon's Size and Gap only once a Button has an icon", async ({
    page,
  }) => {
    const { id } = await seed(page, "draft");
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const iconHeading = await styleOf(page, "browse");
    await expect(iconHeading).toBeVisible();
    if ((await iconHeading.getAttribute("aria-expanded")) !== "true") {
      await iconHeading.click();
    }
    // Read from inside the Icon group, so the Size group's own heading
    // isn't mistaken for the row.
    const group = page
      .locator('[role="tabpanel"]:not([hidden])')
      .getByRole("region", { name: /^Icon/ });
    await expect(group.getByRole("textbox", { name: /^Size/ })).toBeVisible();
    await expect(group.getByRole("textbox", { name: /^Gap/ })).toBeVisible();

    // The control: a Button with no icon shows no Icon group at all.
    await expect(await styleOf(page, "plain")).toHaveCount(0);
  });
});

/**
 * Select a block through Layers, show its Style tab, and give back the Icon
 * group's heading there.
 */
async function styleOf(page: Page, nodeId: string): Promise<Locator> {
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  if ((await layers.getAttribute("aria-pressed")) !== "true") {
    await layers.click();
  }
  const tree = page.getByRole("tree", { name: "Layers" });
  await expect(tree).toBeVisible();
  await tree.locator(`[data-nx-layer="${nodeId}"]`).click();
  await expect(page.locator("[data-block-card]")).toBeVisible();
  await page.getByRole("tab", { name: "Style" }).click();
  return page
    .locator('[role="tabpanel"]:not([hidden])')
    .locator("button[aria-expanded]", { hasText: /^Icon/ });
}
