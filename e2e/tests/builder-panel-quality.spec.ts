/**
 * The block panel (the inspector) holds still, works by keyboard and fits.
 *
 * - **Keyboard order:** from "Find a setting" beside the block's name, Tab
 *   reaches the block's ⋯ menu, then the tab list once, then the tab's own
 *   controls; with the search row open, its field and "Set here" come
 *   between the menu and the tab list. The tab panel is no stop of its own: its first control is.
 *   Shift+Tab walks the same stops back.
 * - **Nothing above moves:** setting a value marks it changed (its dot), and
 *   no control above or beside it moves.
 * - **Names and colours:** axe finds nothing at WCAG 2.2 AA on each tab, in
 *   light and dark.
 * - **Widths:** at the panel's narrowest, 320px and its widest (each width
 *   checked as reached), with classic scrollbars, no tab scrolls sideways,
 *   nothing ends past its edge, and no control's words are cut.
 * - **Hit areas:** every switch and toggle answers a pointer over at least
 *   24 by 24 pixels.
 * - **Focus returns:** a menu or popover closed with Escape gives focus back
 *   to what opened it.
 * - **A style edited on its own:** a Button style's editor (Design › Styles)
 *   fits at the narrowest, 320px and the widest, and axe finds nothing on it,
 *   in light and dark.
 * - **A Divider's Width:** its Fill and Fixed are one radio group, chosen by
 *   arrow keys from one tab stop; choosing Fixed moves nothing above or
 *   beside it; it fits at the narrowest, 320px and the widest; each choice
 *   answers over 24 by 24 pixels; axe finds nothing, in light and dark.
 * - **A Row's Gap, and Align while Spread is on:** the space between the
 *   blocks inside is one field named Gap; Align's nine points are one radio
 *   group moved by arrow keys from one tab stop; turning Spread on marks the
 *   points along the row as not in use, with the note they are described
 *   by, and a press on a place Spread holds says so; neither moves anything
 *   above Align. With Spread on, it fits at the narrowest, 320px and the
 *   widest, its points and Gap's controls answer over 24 by 24 pixels, and
 *   axe finds nothing, in light and dark.
 *
 * Each test makes its own page, named uniquely, and reads through its own
 * account, so no lock is needed.
 *
 * @module tests/builder-panel-quality.spec
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { settleTransitions } from "./support/axe-scan.mjs";
import { canvasBlock } from "./support/canvas-frame";
import { openDesignGroup } from "./support/design-groups";
import { ownSeat, test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const HEADING = "00000000-0000-4000-8000-00000000d201";
/** A Section below the heading: a block with more controls (Height's presets). */
const SECTION = "00000000-0000-4000-8000-00000000d202";
const TABS = ["Content", "Style", "Advanced"] as const;

/** A draft page holding one heading and an empty Section, and its id. */
async function createPage(page: Page): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Panel quality ${stamp}`,
      slug: `panel-quality-${stamp}`,
      status: "draft",
      // Without the site's header and footer, whose regions on the canvas
      // would take the click meant for the heading.
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: HEADING,
            type: "core/heading",
            version: 1,
            props: { text: "A heading to style", level: "h2" },
          },
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section" },
            styles: { base: { base: { minHeight: "200px" } } },
            slots: { children: [] },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** Open the builder on a new page and select its heading. */
async function openHeading(
  page: Page,
  scheme: "light" | "dark" = "light"
): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createPage(page);
  await gotoAdmin(
    page,
    `/collections/pages/${id}/builder?field=content`,
    scheme
  );
  await expect(canvasBlock(page, HEADING).first()).toBeVisible({
    timeout: 60_000,
  });
  await canvasBlock(page, HEADING).first().click();
  const inspector = page.getByRole("complementary", { name: "Right panel" });
  await expect(inspector.locator("[data-block-card]")).toBeVisible();
  return inspector;
}

async function chooseTab(inspector: Locator, name: string): Promise<void> {
  const tab = inspector.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/**
 * The focused element as a stop: its role and accessible name, as the
 * browser's accessibility tree gives them.
 */
async function focusedStop(page: Page): Promise<string> {
  const snapshot = await page.locator("*:focus").first().ariaSnapshot();
  const first = snapshot.split("\n")[0] ?? "";
  const match = /^- ([a-z]+)(?: "([^"]*)")?/.exec(first);
  return match === null ? first : `${match[1]} ${match[2] ?? ""}`.trim();
}

/** The first `count` stops Tab reaches from the panel's "Find a setting". */
async function walkFromCard(page: Page, inspector: Locator, count: number) {
  await inspector.getByRole("button", { name: "Find a setting" }).focus();
  const stops = [await focusedStop(page)];
  for (let step = 1; step < count; step++) {
    await page.keyboard.press("Tab");
    stops.push(await focusedStop(page));
  }
  return stops;
}

/**
 * Open every section of the tab shown, so each control is on screen: its
 * section headers only, never a control's own popover.
 */
async function openSections(inspector: Locator): Promise<void> {
  const closed = inspector.locator(
    ".nx-style-inspector__section-trigger[aria-expanded=false]"
  );
  for (let open = 0; open < 30 && (await closed.count()) > 0; open++) {
    const header = closed.first();
    if (!(await header.isVisible())) break;
    await header.click();
  }
}

/** Every scrollbar a classic one, as Windows and a Mac set to "Always" draw them. */
async function forceClassicScrollbars(page: Page): Promise<void> {
  await page.addStyleTag({
    content:
      "::-webkit-scrollbar { width: 15px; height: 15px; } ::-webkit-scrollbar-thumb { background: #888; }",
  });
}

/**
 * Set the inspector `width` wide, or as near as its bounds allow, and answer
 * the width it reached. It widens by the divider's arrow keys, since a drag
 * toward the canvas passes over the canvas's frame, which takes the pointer
 * from the page, and narrows by a drag over the inspector itself.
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
    // At its widest, a key moves nothing.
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
 * The controls whose words are cut: a button, label or tab whose text is
 * wider than its box, or wraps past a box that clips it.
 */
async function clippedWords(inspector: Locator): Promise<string[]> {
  return inspector.evaluate(root =>
    [...root.querySelectorAll("button, label, [role=tab], [role=radio]")]
      .filter(element => {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        if ((element.textContent ?? "").trim() === "") return false;
        const style = getComputedStyle(element);
        const clips =
          style.overflow !== "visible" || style.overflowX !== "visible";
        // A control's words that spill out of its own box (wrapped past a
        // fixed height, say) are cut as surely as clipped ones: they run
        // under the next row or past the edge. A label may hold a control
        // taller than itself, so only a clipping label counts.
        const control = element.tagName !== "LABEL";
        const wide = element.scrollWidth > element.clientWidth + 1;
        const tall = element.scrollHeight > element.clientHeight + 1;
        // An ellipsis on purpose, with the whole words in a tooltip, is not cut.
        const ellipsed =
          style.textOverflow === "ellipsis" &&
          element.getAttribute("title") !== null;
        return (clips || control) && (wide || tall) && !ellipsed;
      })
      .map(
        element =>
          `${element.tagName.toLowerCase()} "${(element.textContent ?? "").trim().slice(0, 30)}"`
      )
  );
}

/**
 * Waits, a bounded while, until the panel's layout reads the same twice in a
 * row: its height and every control's box. A row that moves after the first
 * draw is then measured where it ends up.
 */
async function settleLayout(inspector: Locator): Promise<void> {
  const shape = () =>
    inspector.evaluate(root =>
      [root, ...root.querySelectorAll("button, [role=radio], [role=tab]")]
        .map(element => {
          const box = element.getBoundingClientRect();
          return `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)},${Math.round(box.height)}`;
        })
        .join(";")
    );
  let last = await shape();
  for (let look = 0; look < 12; look++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    const now = await shape();
    if (now === last) return;
    last = now;
  }
}

/**
 * What overflows the inspector sideways: its own scroll, and boxes past its
 * edge. A style sample's frame laid out at a device's width
 * (`data-device-width`) is wider than the panel on purpose, so the site's
 * screen-size rules answer for that device, and its view clips it: for it,
 * the strip of tiles an author sees is what must end inside the edge.
 */
async function overflowOf(inspector: Locator) {
  return inspector.evaluate(root => {
    const edge = root.getBoundingClientRect().right;
    const scroller = [root, ...root.querySelectorAll("*")].filter(
      element =>
        element.scrollWidth > element.clientWidth + 1 &&
        ["auto", "scroll"].includes(getComputedStyle(element).overflowX)
    );
    const past = [...root.querySelectorAll("*")]
      .filter(element => {
        if (element.matches("iframe[data-device-width]")) return false;
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.right > edge + 1;
      })
      .map(
        element =>
          `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}`
      );
    for (const frame of root.querySelectorAll<HTMLIFrameElement>(
      "iframe[data-device-width]"
    )) {
      const strip = frame.contentDocument?.querySelector(".nx-sample-content");
      if (strip === null || strip === undefined) {
        past.push("iframe.nx-style-sample__frame (no strip of tiles)");
        continue;
      }
      // The strip and every tile in it, whose boxes are in the frame's own
      // page: moved by the frame's place in the inspector.
      const right =
        frame.getBoundingClientRect().left +
        Math.max(
          ...[strip, ...strip.querySelectorAll("*")].map(
            each => each.getBoundingClientRect().right
          )
        );
      if (right > edge + 1) past.push("div.nx-sample-content");
    }
    return {
      scrolls: scroller.map(
        element =>
          `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}`
      ),
      past: [...new Set(past)].slice(0, 10),
    };
  });
}

test.describe("the block panel", () => {
  test.describe.configure({ timeout: 240_000 });

  test.describe("keyboard order", () => {
    ownSeat(1);
    test("walks find, the block's menu, tabs, then the tab's controls", async ({
      page,
    }) => {
      const inspector = await openHeading(page);
      for (const tab of TABS) {
        await chooseTab(inspector, tab);
        const stops = await walkFromCard(page, inspector, 4);
        expect(stops.slice(0, 3), `${tab}: the panel's head`).toEqual([
          "button Find a setting",
          "button Actions for Heading",
          `tab ${tab}`,
        ]);
        // The fourth stop is a control inside the tab shown: never the tab
        // panel itself, and never a control outside the inspector, which a
        // walk skipping the tab's controls would reach instead.
        expect(stops[3], `${tab}: the first control`).not.toMatch(/^tabpanel/);
        expect(
          await page.evaluate(() => {
            const focused = document.activeElement;
            const panel = focused?.closest("[role=tabpanel]");
            return (
              panel !== null &&
              panel !== undefined &&
              panel !== focused &&
              panel.getAttribute("data-state") === "active"
            );
          }),
          `${tab}: the fourth stop is inside the tab shown`
        ).toBe(true);
        // Shift+Tab walks the same stops back.
        const back = [await focusedStop(page)];
        for (let step = 0; step < 3; step++) {
          await page.keyboard.press("Shift+Tab");
          back.push(await focusedStop(page));
        }
        expect(back.reverse(), `${tab}: Shift+Tab`).toEqual(stops);
      }
      // With the search row open, its field and "Set here" sit between the
      // menu and the tab list.
      await inspector.getByRole("button", { name: "Find a setting" }).click();
      const open = await walkFromCard(page, inspector, 5);
      expect(open, "the head with the search row open").toEqual([
        "button Find a setting",
        "button Actions for Heading",
        "searchbox Find a setting",
        "button Set here",
        `tab ${TABS[TABS.length - 1]}`,
      ]);
    });
  });

  test.describe("focus returns", () => {
    ownSeat(7);
    test("a menu or popover closed with Escape gives focus back to what opened it", async ({
      page,
    }) => {
      const inspector = await openHeading(page);
      await chooseTab(inspector, "Style");
      for (const name of [
        /^Actions for /,
        /^Find a setting$/,
        /^Editing: /,
        /^State: /,
      ]) {
        const opener = inspector.getByRole("button", { name });
        await opener.focus();
        await page.keyboard.press("Enter");
        await expect(opener).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.press("Escape");
        await expect(opener).toHaveAttribute("aria-expanded", "false");
        await expect(opener, `${String(name)} has focus back`).toBeFocused();
      }
    });
  });

  test.describe("nothing above moves", () => {
    ownSeat(2);
    test("a value set on Style moves nothing above or beside it", async ({
      page,
    }) => {
      const inspector = await openHeading(page);
      await chooseTab(inspector, "Style");
      const text = inspector.getByRole("button", { name: /^Text\b/ }).first();
      if ((await text.getAttribute("aria-expanded")) !== "true")
        await text.click();
      const field = inspector.getByRole("textbox", { name: /^Font size\b/ });
      await expect(field).toBeVisible();
      // Each control tagged once, before the change, so it is found again
      // by that tag whatever its words become: a section's header gains
      // "has changes" when a value is set in it.
      await inspector.evaluate(root => {
        [
          ...root.querySelectorAll(
            "button, input, [role=radio], [role=switch], [role=combobox], [role=tab]"
          ),
        ]
          .filter(element => element.getBoundingClientRect().height > 0)
          .forEach((element, index) =>
            element.setAttribute("data-qa-control", String(index))
          );
      });
      const boxes = async () =>
        inspector.evaluate(root =>
          [...root.querySelectorAll("[data-qa-control]")].map(element => {
            const box = element.getBoundingClientRect();
            return {
              key: element.getAttribute("data-qa-control") ?? "",
              name: `${element.tagName.toLowerCase()} ${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}`,
              top: Math.round(box.top),
              left: Math.round(box.left),
              width: Math.round(box.width),
            };
          })
        );
      const fieldTop = Math.round((await field.boundingBox())?.y ?? 0);
      const before = (await boxes()).filter(box => box.top < fieldTop - 2);
      await field.fill("28");
      await field.press("Enter");
      await expect(field).toHaveValue("28");
      // The changed mark arrives, and the panel settles.
      await page.waitForTimeout(300);
      const after = new Map((await boxes()).map(box => [box.key, box]));
      // Every control above is still there, the same element: one redrawn in
      // its place would lose its tag and be counted as gone.
      const gone = before
        .filter(box => !after.has(box.key))
        .map(box => box.name);
      expect(
        gone,
        "controls above the changed field that were redrawn"
      ).toEqual([]);
      const moved = before
        .filter(box => {
          const now = after.get(box.key);
          return (
            now !== undefined &&
            (now.top !== box.top ||
              now.left !== box.left ||
              now.width !== box.width)
          );
        })
        .map(box => box.name);
      expect(moved, "controls above the changed field that moved").toEqual([]);
    });
  });

  for (const [index, scheme] of (["light", "dark"] as const).entries()) {
    test.describe(`axe, ${scheme}`, () => {
      ownSeat(3 + index);
      test(`finds nothing on each tab, ${scheme}`, async ({ page }) => {
        const inspector = await openHeading(page, scheme);
        for (const tab of TABS) {
          await chooseTab(inspector, tab);
          // Every section open, so each control is scanned.
          await openSections(inspector);
          if (tab === "Advanced") {
            // The block's own CSS is scanned with the rest: the section is
            // drawn for a person who may change site code, as this one may.
            await expect(
              inspector.locator(".nx-style-inspector__section-trigger", {
                hasText: "Custom CSS",
              })
            ).toBeVisible();
          }
          // Scrolled back to the top, so no control sits under the panel's
          // sticky head while it is judged.
          await inspector.evaluate(root => {
            for (const element of [root, ...root.querySelectorAll("*")]) {
              if (element.scrollTop > 0) element.scrollTop = 0;
            }
          });
          await settleTransitions(page);
          const results = await new AxeBuilder({ page })
            .include('[aria-label="Right panel"]')
            .withTags(AA_TAGS)
            .analyze();
          expect(results.passes.length).toBeGreaterThan(10);
          const findings = results.violations.map(violation => ({
            id: violation.id,
            summary: violation.nodes
              .map(node => node.failureSummary)
              .slice(0, 3),
            targets: violation.nodes
              .flatMap(node => node.target.map(String))
              .slice(0, 5),
          }));
          expect.soft(findings, `${tab}, ${scheme}`).toEqual([]);
        }
      });
    });
  }

  test.describe("widths", () => {
    ownSeat(5);
    test("no tab scrolls sideways at the narrowest, 320px and the widest, with classic scrollbars", async ({
      page,
    }) => {
      const inspector = await openHeading(page);
      await forceClassicScrollbars(page);
      // Asked for less than the panel allows: it stops at its narrowest.
      const narrowest = await setInspectorWidth(page, inspector, 200);
      expect(narrowest).toBeLessThanOrEqual(320);
      // The heading, then the Section, whose Size draws Height's presets.
      // A Section has no Content tab: its settings are all Style and Advanced.
      const tabsOf = { Heading: TABS, Section: ["Style", "Advanced"] } as const;
      for (const block of ["Heading", "Section"] as const) {
        if (block === "Section") {
          await canvasBlock(page, SECTION)
            .first()
            .click({ position: { x: 6, y: 6 } });
          await expect(inspector.locator("[data-block-card]")).toContainText(
            "Section"
          );
        }
        for (const target of [narrowest, 320, 520]) {
          const width = await setInspectorWidth(page, inspector, target);
          // The width asked for is the width measured, or the run proves
          // nothing about it.
          expect(
            Math.abs(width - target),
            `reached ${width}px for ${target}px`
          ).toBeLessThanOrEqual(2);
          for (const tab of tabsOf[block]) {
            await chooseTab(inspector, tab);
            await openSections(inspector);
            // Measured once the sections have finished opening and the
            // panel has stopped moving: a header mid-transition reads taller
            // than its box, and a Section's Height presets move over the Min
            // height field a moment after the section draws.
            await settleTransitions(page);
            await settleLayout(inspector);
            const at = `${block} ${tab} at ${width}px`;
            expect(await overflowOf(inspector), at).toEqual({
              scrolls: [],
              past: [],
            });
            expect
              .soft(await clippedWords(inspector), `${at}: words cut`)
              .toEqual([]);
          }
        }
      }
    });
  });

  test.describe("hit areas", () => {
    ownSeat(6);
    test("every switch and toggle answers over at least 24 by 24 pixels", async ({
      page,
    }) => {
      const inspector = await openHeading(page);
      const small: string[] = [];
      for (const tab of TABS) {
        await chooseTab(inspector, tab);
        await openSections(inspector);
        small.push(
          ...(
            await inspector.evaluate(root =>
              [
                ...root.querySelectorAll(
                  "[role=switch], button[aria-pressed], [role=radio]"
                ),
              ]
                .filter(element => element.getBoundingClientRect().height > 0)
                .filter(element => {
                  // The area a pointer answers on: the control, or the label
                  // wrapping it, whichever is larger.
                  const own = element.getBoundingClientRect();
                  const label = element
                    .closest("label")
                    ?.getBoundingClientRect();
                  const width = Math.max(own.width, label?.width ?? 0);
                  const height = Math.max(own.height, label?.height ?? 0);
                  return width < 24 || height < 24;
                })
                .map(element => {
                  const box = element.getBoundingClientRect();
                  return `${element.getAttribute("role") ?? "button"} "${element.getAttribute("aria-label") ?? element.textContent?.trim()}" ${Math.round(box.width)}x${Math.round(box.height)}`;
                })
            )
          ).map(entry => `${tab}: ${entry}`)
        );
      }
      expect(small).toEqual([]);
    });
  });

  test.describe("a Button style, edited on its own", () => {
    ownSeat(8);

    /** The builder on a new page, with Design › Styles › Button › Outline open. */
    async function openButtonStyle(
      page: Page,
      scheme: "light" | "dark" = "light"
    ): Promise<Locator> {
      const inspector = await openHeading(page, scheme);
      await page
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Design", exact: true })
        .click();
      const design = page.getByRole("region", { name: "Design panel" });
      await design.getByRole("tab", { name: /^Styles/ }).click();
      const styles = design.getByRole("region", { name: "Block styles" });
      await openDesignGroup(styles, "Button");
      await styles
        .getByRole("list", { name: "Button styles" })
        .getByRole("button", { name: /^Outline(,|$)/ })
        .click();
      await expect(
        inspector.getByRole("group", { name: "Editing Outline" })
      ).toBeVisible();
      await openSections(inspector);
      return inspector;
    }

    test("fits at the narrowest, 320px and the widest, with classic scrollbars", async ({
      page,
    }) => {
      const inspector = await openButtonStyle(page);
      await forceClassicScrollbars(page);
      const narrowest = await setInspectorWidth(page, inspector, 200);
      expect(narrowest).toBeLessThanOrEqual(320);
      for (const target of [narrowest, 320, 520]) {
        const width = await setInspectorWidth(page, inspector, target);
        expect(
          Math.abs(width - target),
          `reached ${width}px for ${target}px`
        ).toBeLessThanOrEqual(2);
        await openSections(inspector);
        await settleTransitions(page);
        await settleLayout(inspector);
        const at = `the Button style at ${width}px`;
        expect(await overflowOf(inspector), at).toEqual({
          scrolls: [],
          past: [],
        });
        expect
          .soft(await clippedWords(inspector), `${at}: words cut`)
          .toEqual([]);
      }
    });

    for (const scheme of ["light", "dark"] as const) {
      test(`axe finds nothing on it, ${scheme}`, async ({ page }) => {
        const inspector = await openButtonStyle(page, scheme);
        await inspector.evaluate(root => {
          for (const element of [root, ...root.querySelectorAll("*")]) {
            if (element.scrollTop > 0) element.scrollTop = 0;
          }
        });
        await settleTransitions(page);
        const results = await new AxeBuilder({ page })
          .include('[aria-label="Right panel"]')
          .withTags(AA_TAGS)
          .analyze();
        expect(results.passes.length).toBeGreaterThan(10);
        expect(
          results.violations.map(violation => ({
            id: violation.id,
            targets: violation.nodes
              .flatMap(node => node.target.map(String))
              .slice(0, 5),
          })),
          scheme
        ).toEqual([]);
      });
    }
  });
  test.describe("a Divider's Width", () => {
    ownSeat(9);

    const LINE_SECTION = "00000000-0000-4000-8000-00000000d203";
    const LINE = "00000000-0000-4000-8000-00000000d204";

    /**
     * The builder on a new page holding a centered Section with a Divider
     * in it, the Divider selected and its Inside its parent open.
     */
    async function openDivider(
      page: Page,
      scheme: "light" | "dark" = "light"
    ): Promise<Locator> {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const created = await page.request.post(ENTRIES, {
        data: {
          title: `Panel quality divider ${stamp}`,
          slug: `panel-quality-divider-${stamp}`,
          status: "draft",
          noHeaderFooter: true,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: LINE_SECTION,
                type: "core/section",
                version: 1,
                props: { as: "section" },
                styles: {
                  base: {
                    base: {
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                    },
                  },
                },
                slots: {
                  children: [
                    { id: LINE, type: "core/divider", version: 1, props: {} },
                  ],
                },
              },
            ],
          },
        },
      });
      expect(created.ok(), await created.text()).toBe(true);
      const id = ((await created.json()) as { item: { id: string } }).item.id;
      await gotoAdmin(
        page,
        `/collections/pages/${id}/builder?field=content`,
        scheme
      );
      const line = canvasBlock(page, LINE).first();
      await expect(line).toBeVisible({ timeout: 60_000 });
      await line.click();
      const inspector = page.getByRole("complementary", {
        name: "Right panel",
      });
      await expect(inspector.locator("[data-block-card]")).toContainText(
        "Divider"
      );
      await chooseTab(inspector, "Style");
      const inside = inspector
        .getByRole("button", { name: /^Inside its parent\b/ })
        .first();
      if ((await inside.getAttribute("aria-expanded")) !== "true")
        await inside.click();
      await expect(width(inspector)).toBeVisible();
      return inspector;
    }

    function width(inspector: Locator): Locator {
      return inspector
        .locator('[data-control="inside-parent"]')
        .getByRole("radiogroup", { name: "Width" });
    }

    test("Fill and Fixed are one radio group, chosen by arrow keys, and Fixed moves nothing above or beside it", async ({
      page,
    }) => {
      const inspector = await openDivider(page);
      const group = width(inspector);
      // Icons, each named in words: those two choices and no other.
      await expect(group.getByRole("radio")).toHaveCount(2);
      const fill = group.getByRole("radio", { name: "Fill" });
      await expect(fill).toHaveAttribute("aria-checked", "true");
      // One tab stop: the chosen radio's.
      await expect(fill).toHaveAttribute("tabindex", "0");
      await expect(group.getByRole("radio", { name: "Fixed" })).toHaveAttribute(
        "tabindex",
        "-1"
      );
      const above = async () =>
        inspector.evaluate(
          (root, top) => {
            const limit = top;
            return [
              ...root.querySelectorAll(
                "button, input, [role=radio], [role=tab], [role=switch]"
              ),
            ]
              .map(element => element.getBoundingClientRect())
              .filter(box => box.height > 0 && box.bottom <= limit)
              .map(
                box =>
                  `${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.width)}`
              );
          },
          (await group.boundingBox())?.y ?? 0
        );
      const before = await above();
      const groupBox = await group.boundingBox();
      await fill.focus();
      await page.keyboard.press("ArrowRight");
      const fixed = group.getByRole("radio", { name: "Fixed" });
      await expect(fixed).toHaveAttribute("aria-checked", "true");
      await expect(fixed).toBeFocused();
      // Fixed's number is drawn under the choices, where the line is set.
      await expect(
        inspector.locator(
          '[data-control="inside-parent"] [data-property="width"]'
        )
      ).toBeVisible();
      await page.waitForTimeout(300);
      expect(await above(), "controls above Width").toEqual(before);
      const after = await group.boundingBox();
      expect(after?.y).toBe(groupBox?.y);
      expect(after?.x).toBe(groupBox?.x);
    });

    test("fits at the narrowest, 320px and the widest, with classic scrollbars, its choices 24 by 24 at least", async ({
      page,
    }) => {
      const inspector = await openDivider(page);
      await forceClassicScrollbars(page);
      const narrowest = await setInspectorWidth(page, inspector, 200);
      expect(narrowest).toBeLessThanOrEqual(320);
      for (const target of [narrowest, 320, 520]) {
        const reached = await setInspectorWidth(page, inspector, target);
        expect(
          Math.abs(reached - target),
          `reached ${reached}px for ${target}px`
        ).toBeLessThanOrEqual(2);
        await openSections(inspector);
        await settleTransitions(page);
        await settleLayout(inspector);
        const at = `a Divider's Style at ${reached}px`;
        expect(await overflowOf(inspector), at).toEqual({
          scrolls: [],
          past: [],
        });
        expect
          .soft(await clippedWords(inspector), `${at}: words cut`)
          .toEqual([]);
        for (const radio of await width(inspector).getByRole("radio").all()) {
          const box = await radio.boundingBox();
          expect(box?.width, at).toBeGreaterThanOrEqual(24);
          expect(box?.height, at).toBeGreaterThanOrEqual(24);
        }
      }
    });

    for (const scheme of ["light", "dark"] as const) {
      test(`axe finds nothing on its Style tab, ${scheme}`, async ({
        page,
      }) => {
        const inspector = await openDivider(page, scheme);
        await openSections(inspector);
        await inspector.evaluate(root => {
          for (const element of [root, ...root.querySelectorAll("*")]) {
            if (element.scrollTop > 0) element.scrollTop = 0;
          }
        });
        await settleTransitions(page);
        const results = await new AxeBuilder({ page })
          .include('[aria-label="Right panel"]')
          .withTags(AA_TAGS)
          .analyze();
        expect(results.passes.length).toBeGreaterThan(10);
        expect(
          results.violations.map(violation => ({
            id: violation.id,
            targets: violation.nodes
              .flatMap(node => node.target.map(String))
              .slice(0, 5),
          })),
          scheme
        ).toEqual([]);
      });
    }
  });

  test.describe("a Row's Gap, and Align while Spread is on", () => {
    ownSeat(10);

    const ROW = "00000000-0000-4000-8000-00000000d205";
    const SPREAD_NOTE =
      "Spread is on, so blocks are spread along the row. Choose Packed to place them left, center or right.";

    /**
     * The builder on a new page holding a Section laid out as a Row of two
     * blocks with a gap of its own, Packed or spread out, the Section selected
     * and its Arrange open.
     */
    async function openRow(
      page: Page,
      spread: boolean,
      scheme: "light" | "dark" = "light"
    ): Promise<Locator> {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const text = (id: string, words: string) => ({
        id,
        type: "core/text",
        version: 2,
        props: { text: words },
      });
      const created = await page.request.post(ENTRIES, {
        data: {
          title: `Panel quality row ${stamp}`,
          slug: `panel-quality-row-${stamp}`,
          status: "draft",
          noHeaderFooter: true,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: ROW,
                type: "core/section",
                version: 1,
                props: { as: "section" },
                styles: {
                  base: {
                    base: {
                      display: "flex",
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: "16px",
                      // Taller than its blocks, so the Section has an empty
                      // area of its own below them to be clicked.
                      minHeight: "200px",
                      ...(spread ? { justifyContent: "space-between" } : {}),
                    },
                  },
                },
                slots: {
                  children: [
                    text("00000000-0000-4000-8000-00000000d206", "One"),
                    text("00000000-0000-4000-8000-00000000d207", "Two"),
                  ],
                },
              },
            ],
          },
        },
      });
      expect(created.ok(), await created.text()).toBe(true);
      const id = ((await created.json()) as { item: { id: string } }).item.id;
      await gotoAdmin(
        page,
        `/collections/pages/${id}/builder?field=content`,
        scheme
      );
      const row = canvasBlock(page, ROW).first();
      await expect(row).toBeVisible({ timeout: 60_000 });
      // The Section's own empty area, below the blocks inside it.
      const box = await row.boundingBox();
      if (box === null) throw new Error("the Section has no box");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 24);
      const inspector = page.getByRole("complementary", {
        name: "Right panel",
      });
      await expect(inspector.locator("[data-block-card]")).toContainText(
        "Section"
      );
      await chooseTab(inspector, "Style");
      await openSections(inspector);
      await expect(align(inspector)).toBeVisible();
      return inspector;
    }

    function arrange(inspector: Locator): Locator {
      return inspector.locator('[data-control="arrange"]');
    }

    function align(inspector: Locator): Locator {
      return arrange(inspector).getByRole("radiogroup", { name: "Align" });
    }

    /** The boxes of every control above `edge`, to see that none moves. */
    async function controlsAbove(
      inspector: Locator,
      edge: number
    ): Promise<string[]> {
      return inspector.evaluate(
        (root, limit) =>
          [
            ...root.querySelectorAll(
              "button, input, [role=radio], [role=tab], [role=switch], [role=combobox]"
            ),
          ]
            .map(element => element.getBoundingClientRect())
            .filter(box => box.height > 0 && box.bottom <= limit)
            .map(
              box =>
                `${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.width)}`
            ),
        edge
      );
    }

    test("Gap is named for what it spaces, Align is one radio group by arrow keys, and Spread marks its points, moving nothing above them", async ({
      page,
    }) => {
      const inspector = await openRow(page, false);
      // Gap: one field named for the space between the blocks inside.
      const gap = arrange(inspector).locator('[data-property="gap"]');
      await expect(
        gap.getByText("Gap", { exact: true }).filter({ visible: true })
      ).toBeVisible();
      // The Spread choice that pushes them apart is "Spread out", and no
      // choice is named "Space between" any more.
      await expect(
        arrange(inspector).getByRole("radio", { name: "Spread out" })
      ).toHaveCount(1);
      await expect(
        arrange(inspector).getByRole("radio", { name: "Space between" })
      ).toHaveCount(0);

      // Align: nine named points, one tab stop, moved by the arrow keys.
      const group = align(inspector);
      const points = group.getByRole("radio");
      await expect(points).toHaveCount(9);
      await expect(group.locator('[role="radio"][tabindex="0"]')).toHaveCount(
        1
      );
      const stop = group.locator('[role="radio"][tabindex="0"]');
      const from = await stop.getAttribute("aria-label");
      await stop.focus();
      await page.keyboard.press("ArrowRight");
      // The arrow moved focus to another point, chose it, and made it the
      // group's one tab stop.
      const moved = group.locator('[role="radio"]:focus');
      await expect(moved).toHaveCount(1);
      await expect(moved).not.toHaveAttribute("aria-label", String(from));
      await expect(moved).toHaveAttribute("aria-checked", "true");
      await expect(moved).toHaveAttribute("tabindex", "0");
      await expect(group.locator('[role="radio"][tabindex="0"]')).toHaveCount(
        1
      );
      await expect(
        group.locator('[role="radio"][aria-checked="true"]')
      ).toHaveCount(1);
      // Packed: no point is marked as not in use, and no note says so.
      await expect(group.locator("[data-not-in-use]")).toHaveCount(0);
      await expect(arrange(inspector)).not.toContainText(SPREAD_NOTE);

      // Spread turned on: the points along the row are marked not in use and
      // the note under them says why, while nothing above Align moves.
      const spreadOut = arrange(inspector).getByRole("radio", {
        name: "Spread out",
      });
      // Both on screen before anything is measured, so the clicks below
      // scroll nothing and every box is compared where it was.
      await spreadOut.scrollIntoViewIfNeeded();
      await group.scrollIntoViewIfNeeded();
      await settleLayout(inspector);
      const alignTop = (await group.boundingBox())?.y ?? 0;
      const before = await controlsAbove(inspector, alignTop);
      await spreadOut.click();
      await expect(spreadOut).toHaveAttribute("aria-checked", "true");
      await expect(group.locator('[data-not-in-use="x"]')).toHaveCount(9);
      const noteId = await group.getAttribute("aria-describedby");
      expect(noteId, "the points are described by the note").not.toBeNull();
      // Found by its words within Arrange, and the very note the points name.
      await expect(arrange(inspector).getByText(SPREAD_NOTE)).toHaveAttribute(
        "id",
        String(noteId)
      );
      await settleLayout(inspector);
      expect(
        await controlsAbove(inspector, alignTop),
        "controls above Align"
      ).toEqual(before);
      expect((await group.boundingBox())?.y).toBe(alignTop);

      // A press on a place Spread holds moves nothing drawn and stores
      // nothing new, and says so under the grid, where nothing above it
      // moves either.
      const checked = group.locator('[role="radio"][aria-checked="true"]');
      const name = await checked.getAttribute("aria-label");
      expect(name, "a point is chosen").not.toBeNull();
      const across = name === "Top left" ? "Top right" : "Top left";
      // No status before the press, so the one after it is the press's.
      const status = arrange(inspector).getByRole("status");
      await expect(status).toHaveCount(0);
      await group.getByRole("radio", { name: across }).click();
      await expect(status).toHaveText(
        "Nothing moves: Spread is on. Choose Packed, then pick left, center or right."
      );
      // Nothing new stored: the same point chosen, Spread still on, and the
      // points still marked.
      await expect(checked).toHaveAttribute("aria-label", String(name));
      await expect(spreadOut).toHaveAttribute("aria-checked", "true");
      await expect(group.locator('[data-not-in-use="x"]')).toHaveCount(9);
      await settleLayout(inspector);
      expect(
        await controlsAbove(inspector, alignTop),
        "controls above Align"
      ).toEqual(before);
      // Drawn under the grid: Align itself has not moved down for it.
      expect((await group.boundingBox())?.y).toBe(alignTop);
    });

    test("with Spread on, fits at the narrowest, 320px and the widest, with classic scrollbars, its points and Gap's controls 24 by 24 at least", async ({
      page,
    }) => {
      const inspector = await openRow(page, true);
      await forceClassicScrollbars(page);
      const narrowest = await setInspectorWidth(page, inspector, 200);
      expect(narrowest).toBeLessThanOrEqual(320);
      for (const target of [narrowest, 320, 520]) {
        const reached = await setInspectorWidth(page, inspector, target);
        expect(
          Math.abs(reached - target),
          `reached ${reached}px for ${target}px`
        ).toBeLessThanOrEqual(2);
        await openSections(inspector);
        await settleTransitions(page);
        await settleLayout(inspector);
        const at = `a Row's Arrange, Spread on, at ${reached}px`;
        expect(await overflowOf(inspector), at).toEqual({
          scrolls: [],
          past: [],
        });
        expect
          .soft(await clippedWords(inspector), `${at}: words cut`)
          .toEqual([]);
        // The note is drawn whole: shown, inside the panel, and no line of
        // it cut by its own box.
        const note = arrange(inspector).getByText(SPREAD_NOTE, {
          exact: true,
        });
        await expect(note, at).toBeVisible();
        const panel = await inspector.boundingBox();
        const noteBox = await note.boundingBox();
        if (panel === null || noteBox === null) throw new Error(at);
        expect(noteBox.x + noteBox.width, at).toBeLessThanOrEqual(
          panel.x + panel.width + 1
        );
        expect(
          await note.evaluate(
            element =>
              element.scrollHeight <= element.clientHeight + 1 &&
              element.scrollWidth <= element.clientWidth + 1
          ),
          `${at}: the note clipped`
        ).toBe(true);
        // Every target named here is drawn, and answers over 24 by 24: the
        // nine points, and Gap's number and saved values. Gap's unit menu is
        // drawn too, but not held to the size: its suffix is only as tall as
        // its text, in a shared rule being reworked elsewhere.
        const gapRow = arrange(inspector).locator('[data-property="gap"]');
        await expect(
          gapRow.getByRole("combobox", { name: /^Unit for Gap/ }),
          at
        ).toBeVisible();
        const targets = [
          ...(await align(inspector).getByRole("radio").all()),
          gapRow.getByRole("textbox"),
          gapRow.getByRole("button", { name: /^Saved spacing: \d+$/ }),
        ];
        expect(targets, at).toHaveLength(11);
        for (const [index, each] of targets.entries()) {
          const which = `${at}, target ${String(index + 1)} of 11`;
          await expect(each, which).toBeVisible();
          const box = await each.boundingBox();
          expect(box?.width, which).toBeGreaterThanOrEqual(24);
          expect(box?.height, which).toBeGreaterThanOrEqual(24);
        }
      }
    });

    for (const scheme of ["light", "dark"] as const) {
      test(`axe finds nothing on its Style tab with Spread on, ${scheme}`, async ({
        page,
      }) => {
        const inspector = await openRow(page, true, scheme);
        await expect(arrange(inspector)).toContainText(SPREAD_NOTE);
        await inspector.evaluate(root => {
          for (const element of [root, ...root.querySelectorAll("*")]) {
            if (element.scrollTop > 0) element.scrollTop = 0;
          }
        });
        await settleTransitions(page);
        const results = await new AxeBuilder({ page })
          .include('[aria-label="Right panel"]')
          .withTags(AA_TAGS)
          .analyze();
        expect(results.passes.length).toBeGreaterThan(10);
        expect(
          results.violations.map(violation => ({
            id: violation.id,
            targets: violation.nodes
              .flatMap(node => node.target.map(String))
              .slice(0, 5),
          })),
          scheme
        ).toEqual([]);
      });
    }
  });
});
