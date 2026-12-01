/**
 * A button style that carries an icon, end to end ("Primary with arrow"):
 *
 * - In Design › Styles › Button, the style's editor sets its Icon in Style ›
 *   Icon, above Size and Gap; the write stores the icon on the style, and the
 *   style's sample and every Button wearing it on the canvas show it.
 * - A Button's own icon goes over the style's, and its Content tab's "No
 *   icon" removes the style's from that button alone.
 * - On the published page, a change of the style's icon shows on the next
 *   view, with no save of the page.
 * - Duplicating the style keeps its icon.
 * - Light and dark captures of the editor, for the review.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { block, openEditorWith } from "./canvas/editor-driver";
import { openDesignGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const HOMEPAGE = "/admin/api/singles/homepage";
const PAGES = "/admin/api/collections/pages/entries";

type Stored = Record<string, unknown>;

async function storedClasses(api: APIRequestContext): Promise<Stored[]> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Stored;
  const item = (body.item ?? body) as Stored;
  return (item.classes as Stored[] | undefined) ?? [];
}

async function storeClasses(
  api: APIRequestContext,
  classes: readonly unknown[]
): Promise<void> {
  const stored = await api.patch(SITE_STYLE, {
    data: { classes, _overwrite: true },
  });
  expect(stored.ok(), `storing the block styles: ${stored.status()}`).toBe(
    true
  );
}

/** The site's "Primary with arrow", with this icon or none. */
function arrowStyle(icon?: string): Stored {
  return {
    id: "e2e-look-arrow",
    slug: "button-primary-with-arrow",
    label: "Primary with arrow",
    orderIndex: 300,
    blockType: "core/button",
    styles: {},
    ...(icon === undefined ? {} : { icon }),
  };
}

/** A Button wearing the style, with its own props. */
function wearing(id: string, label: string, props: Stored = {}): Stored {
  return {
    id,
    type: "core/button",
    version: 1,
    props: { label, type: "button", iconPlace: "after", ...props },
    classes: ["e2e-look-arrow"],
  };
}

const BUTTONS = [
  wearing("bsi-styled", "Styled"),
  wearing("bsi-own", "Own icon", { icon: "lucide:map-pin" }),
  wearing("bsi-bare", "Bare"),
];

/** The SVG a canvas button draws, by its block id. */
async function canvasIcon(page: Page, id: string) {
  return (await block(page, id)).locator("svg");
}

/** Open the style's editor from Design › Styles › Button. */
async function editArrowStyle(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  const restored = await panel
    .waitFor({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!restored) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Styles/ }).click();
  const blockStyles = page.getByRole("region", { name: "Block styles" });
  await expect(blockStyles).toBeVisible();
  await openDesignGroup(blockStyles, "Button");
  await blockStyles
    .getByRole("list", { name: "Button styles" })
    .getByRole("button", { name: /^Primary with arrow(,|$)/ })
    .click();
  await expect(
    page.getByRole("group", { name: "Editing Primary with arrow" })
  ).toBeVisible();
}

/** Open Style › Icon in the editor, and give back its body. */
async function iconSection(page: Page) {
  const header = page
    .getByTestId("inspector")
    .getByRole("button", { name: /^Icon/ })
    .first();
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
  return page.locator(`#${await header.getAttribute("aria-controls")}`);
}

/** The next stored write of the site style. */
function styleWrite(page: Page) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname === SITE_STYLE &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

test.describe("a button style that carries an icon", () => {
  test.describe.configure({ timeout: 180_000 });
  let before: Stored[] = [];

  test.beforeEach(async ({ page }) => {
    before = await storedClasses(page.request);
    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle(),
    ]);
  });

  /** The pages a test published, taken away again after it. */
  const published: string[] = [];

  test.afterEach(async ({ page }) => {
    // Nothing may wear the style when it is taken away: the site refuses to
    // remove a style still in use.
    const cleared = await page.request.patch(HOMEPAGE, {
      data: {
        layout: { formatVersion: 1, kind: "page", nodes: [] },
        _overwrite: true,
      },
    });
    expect(cleared.ok(), `clearing the homepage: ${cleared.status()}`).toBe(
      true
    );
    for (const id of published.splice(0)) {
      await page.request.delete(`${PAGES}/${id}`);
    }
    await storeClasses(page.request, before);
  });

  test("its editor sets the icon in Style › Icon; the sample and the buttons wearing it show it", async ({
    page,
  }) => {
    await openEditorWith(page, BUTTONS, "bsi-styled");
    // The control: no icon on the styled button before the style has one.
    await expect(await canvasIcon(page, "bsi-styled")).toHaveCount(0);
    await editArrowStyle(page);
    const section = await iconSection(page);
    await expect(section.getByText("Size", { exact: true })).toBeVisible();
    await expect(section.getByText("Gap", { exact: true })).toBeVisible();

    const stored = styleWrite(page);
    await section.getByRole("button", { name: "Icon: Choose an icon" }).click();
    await page
      .getByRole("combobox", { name: "Search icons" })
      .fill("arrow-right");
    await page
      .getByRole("option", { name: "Arrow right", exact: true })
      .click();
    await stored;
    await expect
      .poll(
        async () =>
          (await storedClasses(page.request)).find(
            entry => entry.id === "e2e-look-arrow"
          )?.icon
      )
      .toBe("lucide:arrow-right");

    // The sample draws it, and the canvas's buttons wearing the style do,
    // but not over a button's own icon.
    await expect(
      page
        .frameLocator(
          'iframe[title="Sample of Primary with arrow in each state"]'
        )
        .locator('[data-sample-state="base"] button svg')
    ).toHaveCount(1);
    await expect(await canvasIcon(page, "bsi-styled")).toHaveCount(1);
    await expect(await canvasIcon(page, "bsi-bare")).toHaveCount(1);
    await expect(await canvasIcon(page, "bsi-own")).toHaveCount(1);
    const own = await (await canvasIcon(page, "bsi-own")).innerHTML();
    const styled = await (await canvasIcon(page, "bsi-styled")).innerHTML();
    expect(own).not.toBe(styled);

    // Place: before the text.
    await section.getByRole("combobox", { name: "Place" }).click();
    await page.getByRole("option", { name: "Before the text" }).click();
    await expect
      .poll(
        async () =>
          (await storedClasses(page.request)).find(
            entry => entry.id === "e2e-look-arrow"
          )?.iconPlace
      )
      .toBe("before");
  });

  test("a button's No icon removes the style's icon from it alone", async ({
    page,
  }) => {
    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle("lucide:arrow-right"),
    ]);
    await openEditorWith(page, BUTTONS, "bsi-bare");
    await expect(await canvasIcon(page, "bsi-bare")).toHaveCount(1);
    await (await block(page, "bsi-bare")).click();
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Content", exact: true }).click();
    const none = inspector.getByRole("switch", { name: "No icon" });
    await expect(none).toHaveAttribute("aria-checked", "false");
    await none.click();
    await expect(none).toHaveAttribute("aria-checked", "true");
    await expect(await canvasIcon(page, "bsi-bare")).toHaveCount(0);
    await expect(await canvasIcon(page, "bsi-styled")).toHaveCount(1);
  });

  test("on the published page, the style's new icon shows on the next view", async ({
    page,
  }) => {
    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle("lucide:arrow-right"),
    ]);
    const slug = `button-style-icon-${Date.now()}`;
    const created = await page.request.post(PAGES, {
      data: {
        title: "Button style icon",
        slug,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            wearing("pub-styled", "Shop now"),
            wearing("pub-bare", "No arrow", { icon: "none" }),
          ],
        },
      },
    });
    expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
    published.push(
      ((await created.json()) as { item: { id: string } }).item.id
    );
    await page.goto(`/${slug}`);
    const shop = page.getByRole("button", { name: "Shop now", exact: true });
    await expect(shop.locator("svg")).toHaveCount(1);
    await expect(shop.locator("svg")).toHaveAttribute("aria-hidden", "true");
    await expect(
      page.getByRole("button", { name: "No arrow", exact: true }).locator("svg")
    ).toHaveCount(0);
    const arrow = await shop.locator("svg").innerHTML();

    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle("lucide:map-pin"),
    ]);
    await page.reload();
    await expect
      .poll(async () => await shop.locator("svg").innerHTML())
      .not.toBe(arrow);
  });

  test("a copy of the style keeps its icon", async ({ page }) => {
    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle("lucide:arrow-right"),
    ]);
    await openEditorWith(page, BUTTONS, "bsi-styled");
    const panel = page.getByRole("region", { name: "Design panel" });
    if (!(await panel.isVisible())) {
      await page
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Design", exact: true })
        .click();
    }
    await panel.getByRole("tab", { name: /^Styles/ }).click();
    const blockStyles = page.getByRole("region", { name: "Block styles" });
    await openDesignGroup(blockStyles, "Button");
    const stored = styleWrite(page);
    await blockStyles
      .getByRole("list", { name: "Button styles" })
      .getByRole("button", { name: "More actions for Primary with arrow" })
      .click();
    await page
      .getByRole("menuitem", { name: "Duplicate", exact: true })
      .click();
    await stored;
    await expect
      .poll(async () =>
        (await storedClasses(page.request))
          .filter(entry => entry.label === "Primary with arrow copy")
          .map(entry => entry.icon)
      )
      .toEqual(["lucide:arrow-right"]);
  });

  test("captures of the editor, light and dark", async ({
    page,
    browser,
  }, testInfo) => {
    await storeClasses(page.request, [
      ...before.filter(entry => entry.id !== "e2e-look-arrow"),
      arrowStyle("lucide:arrow-right"),
    ]);
    /** The editor's Icon section shot, and the colours it is drawn in. */
    async function capture(on: Page, name: string): Promise<void> {
      await openEditorWith(on, BUTTONS, "bsi-styled");
      await editArrowStyle(on);
      await iconSection(on);
      const inspector = on.getByTestId("inspector");
      await inspector.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      await on.screenshot({ path: testInfo.outputPath(`${name}-page.png`) });
      const drawn = await inspector.evaluate(element => {
        const admin = element.closest(".nextly-admin");
        const style = getComputedStyle(element);
        const label = element.querySelector(".nx-look-inspector__name");
        return {
          adminDark: admin?.classList.contains("dark") ?? null,
          rootClass: document.documentElement.className,
          background: style.backgroundColor,
          text: label === null ? null : getComputedStyle(label).color,
          scheme: matchMedia("(prefers-color-scheme: dark)").matches,
        };
      });
      await testInfo.attach(`${name}.json`, {
        body: JSON.stringify(drawn),
        contentType: "application/json",
      });
      console.log(`CAPTURE ${name} ${JSON.stringify(drawn)}`);
    }
    await capture(page, "style-icon-editor-light");
    // Dark: a fresh context in the dark scheme, no stored theme, so the
    // admin follows the system.
    const dark = await browser.newContext({
      colorScheme: "dark",
      storageState: await page.context().storageState(),
      baseURL: testInfo.project.use.baseURL,
    });
    try {
      const darkPage = await dark.newPage();
      await darkPage.addInitScript(() => {
        try {
          window.localStorage.removeItem("nextly-theme");
        } catch {
          // No storage: the system's scheme is used anyway.
        }
      });
      await capture(darkPage, "style-icon-editor-dark");
    } finally {
      await dark.close();
    }
  });
});
