/**
 * The inspector's anatomy, in the real editor.
 *
 * - Selecting a heading shows its card (icon, type, ⓘ with its description, menu), three
 *   tabs, and on Style a bar naming the target, the device and the state; the
 *   bar follows a change of device and of state.
 * - The Style tab orders its sections Layout to Effects and places each
 *   property as the placement table says, for a section, a heading and an
 *   image: the common controls show, and the rest are offered by "+ Add CSS
 *   property" in the last section, "CSS properties".
 * - A block stored with a CSS id and attributes reopens with them on the
 *   Advanced tab, and an edit there survives a save and a reload.
 * - Locking from the card's menu makes every control read-only and says so;
 *   Unlock from the same menu gives them back.
 * - With the inspector open on each tab, axe finds nothing at WCAG 2.2 AA.
 * - A Style section's header opens it from anywhere on it, its label's text
 *   included, and a click on a header while the section above it is still
 *   opening lands on that header, not on the opening section's fields.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { openPanelSection } from "./support/builder-chrome";
import { openPanelMenu } from "./support/inspector-top";
import { LOCK } from "./support/locks";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";
import { canvasFrame } from "./support/canvas-frame";

// Reads the site's devices, which a spec storing breakpoints changes.
test.describe.configure({ lock: [LOCK.siteStyle] });

const ENTRIES = "/admin/api/collections/pages/entries";
const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const HEADING = "00000000-0000-4000-8000-00000000a001";
const IMAGE = "00000000-0000-4000-8000-00000000a002";
const SECTION = "00000000-0000-4000-8000-00000000a003";

const SITE_STYLE = "/admin/api/singles/site-style";

/** The shared style the lock test's heading wears, so it has a chip to hold. */
const CARD = {
  id: "e2e-inspector-card",
  slug: "inspector-card",
  label: "Inspector card",
  orderIndex: 0,
  styles: { base: { base: { color: "#112233" } } },
};

/**
 * The page this spec edits: a heading with an id and attributes, an image, a
 * section. The heading wears the given shared styles, when there are any.
 */
function pageDocument(headingClasses: readonly string[] = []): unknown {
  const pad = "24px";
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: HEADING,
        type: "core/heading",
        version: 1,
        props: { text: "Inspector heading", level: "h2" },
        cssId: "intro",
        attributes: { "data-track": "hero" },
        ...(headingClasses.length === 0 ? {} : { classes: headingClasses }),
      },
      {
        id: IMAGE,
        type: "core/image",
        version: 1,
        props: { src: "/example.jpg", alt: "An example image" },
        // A size of its own: the file is not served, and an image that never
        // loads has no box to click.
        styles: { base: { base: { width: "240px", height: "160px" } } },
      },
      {
        id: SECTION,
        type: "core/section",
        version: 1,
        props: { as: "section", contained: true },
        // Padding, so the section has a surface of its own to click.
        styles: {
          base: {
            base: {
              padding: {
                blockStart: pad,
                blockEnd: pad,
                inlineStart: pad,
                inlineEnd: pad,
              },
            },
          },
        },
        slots: { children: [] },
      },
    ],
  };
}

/** A draft page of its own, holding the document above, and its id. */
async function createPage(
  request: APIRequestContext,
  headingClasses: readonly string[] = []
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Inspector ${stamp}`,
      slug: `inspector-${stamp}`,
      status: "draft",
      content: pageDocument(headingClasses),
    },
  });
  if (!created.ok()) {
    throw new Error(
      `creating a page failed: ${created.status()} ${await created.text()}`
    );
  }
  const body = (await created.json()) as { item?: { id?: string } };
  const id = body.item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  return id;
}

/** The page's stored nodes, read back through the API. */
async function storedNodes(
  request: APIRequestContext,
  id: string
): Promise<Record<string, unknown>[]> {
  return await storedPageNodes(request, ENTRIES, id);
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/**
 * Select one block by clicking it on the canvas: at its centre, or near its
 * top-left corner for a container, whose centre holds its empty slot.
 */
async function select(
  page: Page,
  id: string,
  at: "centre" | "corner" = "centre"
): Promise<void> {
  // Cleared first: the selected block's toolbar is drawn over the canvas, and
  // over the block below it, so a click aimed there would land on the toolbar.
  await page.keyboard.press("Escape");
  await canvasFrame(page)
    .locator(`.nx-canvas [data-nx-node="${id}"]`)
    .first()
    .click(at === "corner" ? { position: { x: 4, y: 4 } } : {});
  await expect(page.locator("[data-block-card]")).toBeVisible();
}

async function saveDraft(page: Page): Promise<void> {
  const saved = page.waitForResponse(
    response =>
      response.url().includes("/collections/pages/entries") &&
      ["PATCH", "PUT", "POST"].includes(response.request().method()) &&
      response.ok()
  );
  await pressSave(page);
  await saved;
}

/** The Style tab's section labels, in order, without what they hold. */
async function sectionLabels(page: Page): Promise<string[]> {
  // How many values are set and the dot sit inside the label, beside the
  // name, the dot with words of its own for a screen reader; the name is the
  // label without them.
  return page
    .locator(
      ".nx-style-inspector [data-section] .nx-style-inspector__section-label"
    )
    .evaluateAll(labels =>
      labels.map(label => {
        const name = label.cloneNode(true) as HTMLElement;
        name.querySelector(".nx-style-inspector__section-count")?.remove();
        name.querySelector(".nx-style-inspector__section-dot")?.remove();
        return name.textContent ?? "";
      })
    );
}

/** The properties a section draws at once, by catalog key. */
async function shownProperties(page: Page, section: string): Promise<string[]> {
  const item = page.locator(`.nx-style-inspector [data-section="${section}"]`);
  if ((await item.getAttribute("data-state")) !== "open") {
    await item.locator("button").first().click();
  }
  return item
    .locator("[data-property]")
    .evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-property") ?? "")
    );
}

/** The CSS names "+ Add CSS property" lists, with the section each is in. */
async function addableProperties(page: Page): Promise<string[]> {
  const item = page.locator(
    '.nx-style-inspector [data-section="css-properties"]'
  );
  if ((await item.getAttribute("data-state")) !== "open") {
    await item.locator("button").first().click();
  }
  await page.getByRole("button", { name: "+ Add CSS property" }).click();
  // Read once the list is drawn: reading at once can find none yet.
  const options = page.getByRole("option");
  await expect(options.first()).toBeVisible();
  const items = await options.evaluateAll(nodes =>
    nodes.map(
      node =>
        `${node.querySelector(".nx-css-picker__css")?.textContent ?? ""} in ${
          node.querySelector(".nx-css-picker__section")?.textContent ?? ""
        }`
    )
  );
  await page.keyboard.press("Escape");
  return items;
}

/** The switch that keeps a container's text out of search snippets. */
const OUT_OF_SNIPPETS = "Leave this text out of Google's search snippets";

/** The reason a locked block is held, as the inspector says it. */
const LOCKED_REASON = /^Locked: it can't be moved, deleted or edited/;

/**
 * Lock the selected heading from its card's menu, check that it reads as
 * locked with every control read-only, and unlock it again.
 */
async function lockAndUnlock(page: Page): Promise<void> {
  // The heading's words are typed in a formatted text box, which a lock makes
  // read-only: it is no form control, so it is never disabled.
  const words = page
    .getByRole("tabpanel", { name: "Content" })
    .getByRole("textbox", { name: "Text", exact: true });
  await expect(words).toHaveAttribute("aria-readonly", "false");
  await page.getByRole("tab", { name: "Style" }).click();
  const style = page.locator(".nx-style-inspector");
  // A field of Text, enabled before the lock, so its being disabled after
  // is the lock's doing. Opened by name: the tab's first section, Inside its
  // parent, draws choices, and Spacing draws buttons, rather than a field.
  const text = style.locator('[data-section="typography"]');
  if ((await text.getAttribute("data-state")) !== "open") {
    await text.locator("button").first().click();
  }
  const field = text.getByRole("textbox").first();
  await expect(field).toBeEnabled();
  await page.getByRole("tab", { name: "Content" }).click();

  await page.getByRole("button", { name: "Actions for Heading" }).click();
  await page.getByRole("menuitem", { name: "Lock", exact: true }).click();

  // The reason is said once, on the card; the Style tab does not repeat it.
  const lock = page.locator('[data-lock="layers"]');
  await expect(lock).toContainText("Locked");
  await expect(words).toHaveAttribute("aria-readonly", "true");
  await page.getByRole("tab", { name: "Style" }).click();
  await expect(field).toBeDisabled();
  await expect(page.getByText(LOCKED_REASON)).toHaveCount(1);
  // The shared style is held in the target menu, and says why under its name.
  await page.getByRole("button", { name: "Editing: This block" }).click();
  const worn = page.getByRole("menuitemradio", {
    name: new RegExp(CARD.label),
  });
  await expect(worn).toHaveAttribute("aria-disabled", "true");
  // Under its name, after the separator a reader hears.
  await expect(worn).toContainText(
    new RegExp(LOCKED_REASON.source.replace(/^\^/, ""))
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.getByRole("button", { name: "Actions for Heading" }).click();
  await page.getByRole("menuitem", { name: "Unlock", exact: true }).click();
  await expect(lock).toHaveCount(0);
  await expect(field).toBeEnabled();
  await page.getByRole("tab", { name: "Content" }).click();
  await expect(words).toHaveAttribute("aria-readonly", "false");
}

/** A Style section's header, by catalog key. */
function sectionHeader(page: Page, section: string) {
  return page.locator(
    `.nx-style-inspector [data-section="${section}"] .nx-style-inspector__section-trigger`
  );
}

/** The Style sections open now, by catalog key. */
async function openSections(page: Page): Promise<string[]> {
  return page
    .locator('.nx-style-inspector [data-section][data-state="open"]')
    .evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-section") ?? "")
    );
}

/**
 * The Style tab on the section block, settled, with every section collapsed
 * from the block's ⋯ menu, since the tab's first section can start
 * open: the headers then sit together in view, where a click can be aimed at
 * one.
 */
async function sectionStyleTab(page: Page): Promise<void> {
  const id = await createPage(page.request);
  await openBuilder(page, id);
  await select(page, SECTION, "corner");
  await page.getByRole("tab", { name: "Style" }).click();
  await openPanelMenu(page);
  await page.getByRole("menuitem", { name: "Collapse all" }).click();
  await expect.poll(async () => (await openSections(page)).length).toBe(0);
  // The tab's own opening motion done, so the first click starts the only one.
  await page.waitForFunction(
    () =>
      document
        .querySelector(".nx-style-inspector")
        ?.getAnimations({ subtree: true }).length === 0
  );
}

async function axe(page: Page): Promise<unknown[]> {
  const results = await new AxeBuilder({ page })
    .include(".nx-inspector")
    .withTags(AA_TAGS)
    .analyze();
  // A scan that reached nothing passes exactly as a clean one does.
  expect(results.passes.length).toBeGreaterThan(5);
  return results.violations.map(violation => ({
    id: violation.id,
    help: violation.help,
    targets: violation.nodes.flatMap(node => node.target.map(String)),
    // axe's own account of each node, so a contrast finding names its colours.
    detail: violation.nodes.map(node => node.failureSummary ?? ""),
  }));
}

test.describe("the inspector", () => {
  test.describe.configure({ timeout: 180_000 });

  test("shows the card, three tabs, and a bar that follows the state and device", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);

    const card = page.locator("[data-block-card]");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Heading");
    // The description sits behind the card's ⓘ, not on a line of its own.
    await expect(card).not.toContainText("A title for a page or section.");
    await card.getByRole("button", { name: "About this block" }).click();
    const about = page.getByRole("dialog", { name: "About this block" });
    await expect(about).toHaveText("A title for a page or section.");
    await page.keyboard.press("Escape");
    await expect(about).toHaveCount(0);
    await expect(card.locator(".nx-block-icon")).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Actions for Heading" })
    ).toBeVisible();

    const tabs = page.locator(".nx-inspector").getByRole("tab");
    await expect(tabs).toHaveText(["Content", "Style", "Advanced"]);

    await page.getByRole("tab", { name: "Style" }).click();
    const bar = page.getByRole("region", { name: "What you're editing" });
    await expect(bar.locator("[data-edit-target]")).toHaveAccessibleName(
      "Editing: This block"
    );
    await expect(bar.locator("[data-edit-state]")).toHaveText("Normal");
    // The device is the canvas's own, named as the top bar names it, with
    // the devices an edit there reaches. Moving the canvas moves the bar.
    const device = bar.locator(".nx-editing-bar__device");
    await expect(bar.locator("[data-edit-device]")).toHaveText("Desktop");
    await expect(device).toContainText("Changes here reach: All devices.");
    const widths = page.getByRole("radiogroup", { name: "Device" });
    for (const [name, reach] of [
      ["Mobile", "Mobile"],
      ["Tablet", "Tablet and smaller"],
    ]) {
      await widths.getByRole("radio", { name: new RegExp(`^${name}`) }).click();
      await expect(bar.locator("[data-edit-device]")).toHaveText(name);
      await expect(device).toContainText(`Changes here reach: ${reach}.`);
    }

    // The state is the State menu, drawn as the bar's last chip.
    await bar.getByRole("button", { name: /^State: / }).click();
    await page.getByRole("menuitemradio", { name: /^Hover/ }).click();
    await expect(bar.locator("[data-edit-state]")).toHaveText("Hover");
  });

  test("places sections and properties as the catalogue states", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);

    // A heading: no Layout, Text's common controls first. Every block in
    // the page's flow has Inside its parent, first after Layout.
    await select(page, HEADING);
    await page.getByRole("tab", { name: "Style" }).click();
    await expect
      .poll(() => sectionLabels(page))
      .toEqual([
        "Inside its parent",
        "Spacing",
        "Size",
        "Position",
        "Text",
        "Background",
        "Border",
        "Effects",
        "CSS properties",
      ]);
    expect(await shownProperties(page, "typography")).toEqual([
      "fontFamily",
      "fontWeight",
      "fontSize",
      "lineHeight",
      "color",
      "textAlign",
      // Letter spacing and Letter case are up front, as in a text style's
      // own editor; word spacing is still added from CSS properties.
      "letterSpacing",
      "textTransform",
    ]);
    expect(await addableProperties(page)).toContain("word-spacing in Text");

    // An image: the media fit controls show at once in Size, and Text styles
    // its caption.
    await select(page, IMAGE);
    await expect
      .poll(() => sectionLabels(page))
      .toEqual([
        "Inside its parent",
        "Spacing",
        "Size",
        "Position",
        "Text",
        "Border",
        "Effects",
        "CSS properties",
      ]);
    const size = await shownProperties(page, "size");
    expect(size).toEqual(expect.arrayContaining(["aspectRatio", "objectFit"]));

    // A section: Layout first, and Text for the type its blocks take; the
    // container query and box sizing are added from "CSS properties", each
    // said to be of its own section.
    await select(page, SECTION, "corner");
    await expect
      .poll(() => sectionLabels(page))
      .toEqual([
        "Layout",
        "Inside its parent",
        "Spacing",
        "Size",
        "Position",
        "Text",
        "Background",
        "Border",
        "Effects",
        "CSS properties",
      ]);
    // Arrange draws the display in plain words, and its Gap is the
    // one CSS row Layout shows.
    expect(await shownProperties(page, "layout")).toEqual(["gap"]);
    await expect(
      page
        .locator('.nx-style-inspector [data-section="layout"]')
        .getByRole("radiogroup", { name: "Arrange" })
    ).toBeVisible();
    const addable = await addableProperties(page);
    expect(addable).toContain("container-type in Layout");
    expect(addable).toContain("box-sizing in Size");
    // And no style section is called Advanced.
    expect(await sectionLabels(page)).not.toContain("Advanced");
  });

  test("keeps a stored anchor, CSS classes and attributes on the Advanced tab, through a save and reload", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);

    await page.getByRole("tab", { name: "Advanced" }).click();
    await openPanelSection(page, "Advanced", "HTML");
    const cssId = page.getByRole("textbox", { name: "Anchor (ID)" });
    await expect(cssId).toHaveValue("intro");
    await expect(
      page.getByRole("textbox", { name: "Name of attribute 1" })
    ).toHaveValue("data-track");
    const value = page.getByRole("textbox", { name: "Value of attribute 1" });
    await expect(value).toHaveValue("hero");

    await cssId.fill("intro-two");
    await cssId.press("Enter");
    // The valid name is kept; each other one is refused under the field.
    const classes = page.getByRole("textbox", { name: "CSS classes" });
    await classes.fill("promo 2col nx-box");
    await classes.press("Enter");
    const refused = page.getByRole("list", { name: "Names not added" });
    await expect(refused.getByRole("listitem")).toHaveText([
      '"2col" starts with a digit, which a class name can\'t.',
      '"nx-box" starts with "nx-", which Nextly keeps for its own classes.',
    ]);
    await expect(
      canvasFrame(page)
        .locator(`.nx-canvas [data-nx-node="${HEADING}"].promo`)
        .first()
    ).toBeAttached();
    await value.fill("hero-two");
    await value.press("Tab");

    await saveDraft(page);
    await expect
      .poll(async () => {
        const heading = (await storedNodes(page.request, id)).find(
          node => node.id === HEADING
        );
        return [heading?.cssId, heading?.cssClasses, heading?.attributes];
      })
      .toEqual(["intro-two", "promo", { "data-track": "hero-two" }]);

    await page.reload();
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await select(page, HEADING);
    await page.getByRole("tab", { name: "Advanced" }).click();
    await openPanelSection(page, "Advanced", "HTML");
    await expect(
      page.getByRole("textbox", { name: "Anchor (ID)" })
    ).toHaveValue("intro-two");
    await expect(
      page.getByRole("textbox", { name: "CSS classes" })
    ).toHaveValue("promo");
    await expect(
      page.getByRole("textbox", { name: "Value of attribute 1" })
    ).toHaveValue("hero-two");
  });

  test("keeps a section out of search previews after Show when, through a save and reload", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);

    // Offered on a container, not on a heading.
    await select(page, HEADING);
    await page.getByRole("tab", { name: "Advanced" }).click();
    // Opened once, it stays open for the section selected next.
    await openPanelSection(page, "Advanced", "HTML");
    // The control: the Advanced tab is on screen, so the switch's absence
    // is the heading's, not a hidden tab's.
    await expect(
      page.getByRole("textbox", { name: "Anchor (ID)" })
    ).toBeVisible();
    await expect(
      page.getByRole("switch", { name: OUT_OF_SNIPPETS })
    ).toHaveCount(0);

    // The tab stays Advanced as the selection moves to the section, chosen
    // at its corner: its centre holds the empty slot's Add a block.
    await select(page, SECTION, "corner");
    const never = page.getByRole("switch", { name: OUT_OF_SNIPPETS });
    await expect(never).toHaveAttribute("aria-checked", "false");
    // After Hide on and Show when, before the anchor: each is measured,
    // so the switch drawn above Show when, or Show when missing, fails here.
    const order = await page
      .getByRole("tabpanel", { name: "Advanced" })
      .locator(
        "[data-hide-on], .nx-show-when, [data-never-quote], #nx-block-css-id:visible"
      )
      .evaluateAll(elements =>
        elements.map(element =>
          element.hasAttribute("data-hide-on")
            ? "hide-on"
            : element.classList.contains("nx-show-when")
              ? "show-when"
              : element.hasAttribute("data-never-quote")
                ? "never-quote"
                : "css-id"
        )
      );
    expect(order).toEqual(["hide-on", "show-when", "never-quote", "css-id"]);

    await never.click();
    await expect(page.getByText("On: marked")).toBeVisible();
    // The canvas draws through the page's own renderer, so the section's
    // element carries the mark as the published page will.
    await expect(
      canvasFrame(page)
        .locator(`.nx-canvas [data-nx-node="${SECTION}"][data-nosnippet]`)
        .first()
    ).toBeAttached();

    await saveDraft(page);
    await expect
      .poll(async () => {
        const section = (await storedNodes(page.request, id)).find(
          node => node.id === SECTION
        );
        return section?.nosnippet;
      })
      .toBe(true);

    await page.reload();
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await select(page, SECTION, "corner");
    await page.getByRole("tab", { name: "Advanced" }).click();
    await expect(
      page.getByRole("switch", { name: OUT_OF_SNIPPETS })
    ).toHaveAttribute("aria-checked", "true");
  });

  test("locks from the card's menu, reads as locked with every control read-only, and unlocks", async ({
    page,
  }) => {
    // The site's shared styles, restored after: the heading wears one, so the
    // Style tab has a chip for the lock to hold.
    const before = await page.request.get(SITE_STYLE);
    expect(before.ok(), `reading the site style: ${before.status()}`).toBe(
      true
    );
    const site = (await before.json()) as Record<string, unknown>;
    const classes =
      ((site.item ?? site) as Record<string, unknown>).classes ?? [];
    const storeClasses = async (value: unknown): Promise<void> => {
      const stored = await page.request.patch(SITE_STYLE, {
        data: { classes: value, _overwrite: true },
      });
      expect(stored.ok(), `storing shared styles: ${stored.status()}`).toBe(
        true
      );
    };
    await storeClasses([CARD]);
    let id: string | undefined;
    try {
      id = await createPage(page.request, [CARD.id]);
      await openBuilder(page, id);
      await select(page, HEADING);
      await lockAndUnlock(page);
    } finally {
      // The page goes first: a shared style still in use cannot be removed.
      if (id !== undefined) await page.request.delete(`${ENTRIES}/${id}`);
      await storeClasses(classes);
    }
  });

  test("renames from a double-click on the title, shown in the card", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);

    await page
      .locator("[data-block-card]")
      .getByRole("heading", { level: 2 })
      .dblclick();
    const label = page.getByRole("textbox", { name: "Label" });
    await expect(label).toBeFocused();
    await label.fill("Hero title");
    await label.press("Enter");

    await expect(
      page.locator("[data-block-card]").getByRole("heading", { level: 2 })
    ).toHaveText("Hero title · Heading");
  });

  test("opens a Style section from its label's text", async ({ page }) => {
    await sectionStyleTab(page);
    await page
      .locator(
        '.nx-style-inspector [data-section="spacing"] .nx-style-inspector__section-label'
      )
      .click();
    await expect
      .poll(async () => (await openSections(page)).includes("spacing"))
      .toBe(true);
  });

  test("lands a click on the header it is aimed at while the section above it opens", async ({
    page,
  }) => {
    await sectionStyleTab(page);
    const spacing = await sectionHeader(page, "spacing").boundingBox();
    if (spacing === null) throw new Error("the Spacing header has no box");
    // A mouse click, not a locator's: a locator waits for the motion to end,
    // and the motion is what this is about. Spacing opens, pushing Size down.
    await page.mouse.click(spacing.x + 20, spacing.y + spacing.height / 2);
    // Mid-motion: the 150ms opening and closing have started, not ended.
    await page.waitForTimeout(40);
    const moving = await page.evaluate(
      () =>
        document
          .querySelector(".nx-style-inspector")
          ?.getAnimations({ subtree: true }).length ?? 0
    );
    expect(moving, "a section is still moving").toBeGreaterThan(0);

    // The header below the opening section, where it is drawn now. An
    // opening section's fields left unclipped while it grows are drawn over
    // it, and take the click.
    //
    // Measured and hit-tested in ONE evaluation, so in one frame: the header
    // moves throughout the motion, and two round trips — its box, then the
    // element at that point — let it move between them, which under a loaded
    // machine sent the probe to where the header had been.
    //
    // And pressed in that same frame, by the element found at that point, so
    // the press happens while the section above is still opening and cannot
    // lag behind the header it was aimed at.
    const hit = await page.evaluate(() => {
      const header = document.querySelector(
        '.nx-style-inspector [data-section="size"] .nx-style-inspector__section-trigger'
      );
      if (header === null) throw new Error("the Size header is not drawn");
      const box = header.getBoundingClientRect();
      const under = document.elementFromPoint(
        box.x + 20,
        box.y + box.height / 2
      );
      const trigger = under?.closest(".nx-style-inspector__section-trigger");
      const section =
        trigger?.closest("[data-section]")?.getAttribute("data-section") ??
        null;
      // Read BEFORE the press: the press starts Size's own animation, which
      // would otherwise answer "still moving" for a section above that had
      // already come to rest.
      const stillMoving =
        (document
          .querySelector(".nx-style-inspector")
          ?.getAnimations({ subtree: true }).length ?? 0) > 0;
      if (trigger instanceof HTMLElement) trigger.click();
      return { section, stillMoving };
    });
    expect(hit.section).toBe("size");
    expect(hit.stillMoving, "pressed while the section above opens").toBe(true);
    await expect
      .poll(async () => (await openSections(page)).includes("size"))
      .toBe(true);
  });

  test("has no WCAG 2.2 AA violations with the inspector open on each tab", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);

    expect(await axe(page), "Content").toEqual([]);
    await page.getByRole("tab", { name: "Style" }).click();
    expect(await axe(page), "Style").toEqual([]);
    await page.getByRole("tab", { name: "Advanced" }).click();
    expect(await axe(page), "Advanced").toEqual([]);
  });
});
