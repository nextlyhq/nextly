/**
 * A Row's Wrap and Spread as the browser draws them in the real editor.
 *
 * - "Wrap onto new lines" looks exactly like "Reverse order", off and on:
 *   its hint no longer takes the switch's drawn state.
 * - Spread reads "Spread" in full, with its four icons on one line, at the
 *   panel's default width and at its narrowest.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-row-spread.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { clearSelection, clickBlock, selection } from "./canvas/editor-driver";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const ROW = "00000000-0000-4000-8000-00000000c260";

/** A page holding a Row of three Buttons in a padded Box. */
async function createPage(request: APIRequestContext): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const button = (n: number) => ({
    id: `00000000-0000-4000-8000-00000000c26${String(n)}`,
    type: "core/button",
    version: 1,
    props: { label: `Go ${String(n)}`, href: "/" },
  });
  const created = await request.post(ENTRIES, {
    data: {
      title: `Spread ${stamp}`,
      slug: `spread-${stamp}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: ROW,
            type: "core/box",
            version: 1,
            props: { as: "div" },
            styles: {
              base: {
                base: {
                  display: "flex",
                  padding: {
                    blockStart: "24px",
                    blockEnd: "24px",
                    inlineStart: "24px",
                    inlineEnd: "24px",
                  },
                },
              },
            },
            slots: { children: [button(1), button(2), button(3)] },
          },
        ],
      },
    },
  });
  if (!created.ok()) {
    throw new Error(
      `creating a page failed: ${created.status()} ${await created.text()}`
    );
  }
  const id = ((await created.json()) as { item?: { id?: string } }).item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  return id;
}

/** The editor on the page, the Row selected and its Layout open. */
async function openRow(page: Page, id: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await clearSelection(page);
  await clickBlock(page, ROW);
  await expect.poll(() => selection(page)).toEqual([ROW]);
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: /^Style/ })
    .click();
  const header = page
    .getByTestId("inspector")
    .locator('[data-section="layout"] [data-slot="accordion-trigger"]');
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
}

function arrange(page: Page) {
  return page.getByTestId("inspector").locator('[data-control="arrange"]');
}

/** What a switch looks like: its fill, its border, and its thumb's place. */
async function switchLook(page: Page, name: string) {
  return arrange(page)
    .getByRole("switch", { name, exact: true })
    .evaluate(node => {
      const own = getComputedStyle(node);
      const thumb = node.firstElementChild;
      return {
        fill: own.backgroundColor,
        border: own.borderColor,
        thumb: thumb === null ? "" : getComputedStyle(thumb).transform,
      };
    });
}

/**
 * Whether Spread's label reads in full and its four icons sit on one line:
 * the label's text fits its box, and every icon has the same top.
 */
async function spreadReads(page: Page) {
  const field = arrange(page)
    .getByRole("radiogroup", { name: "Spread", exact: true })
    .locator("xpath=ancestor::*[contains(@class,'nx-inspector__field')][1]");
  return field.evaluate(node => {
    const label = node.querySelector<HTMLElement>(".nx-inspector__field-name");
    const tops = [...node.querySelectorAll('[role="radio"]')].map(radio =>
      Math.round(radio.getBoundingClientRect().top)
    );
    return {
      label: label?.textContent ?? "",
      cut: label === null || label.scrollWidth > label.clientWidth,
      choices: tops.length,
      lines: new Set(tops).size,
    };
  });
}

test.describe("a Row's Wrap and Spread", () => {
  test.describe.configure({ timeout: 180_000 });

  test("Wrap looks like Reverse order, off and on", async ({ page }) => {
    const id = await createPage(page.request);
    await openRow(page, id);
    const off = await switchLook(page, "Reverse order");
    expect(await switchLook(page, "Wrap onto new lines")).toEqual(off);
    await arrange(page)
      .getByRole("switch", { name: "Wrap onto new lines", exact: true })
      .click();
    await arrange(page)
      .getByRole("switch", { name: "Reverse order", exact: true })
      .click();
    // On is drawn: unlike off, and like Reverse order's on.
    await expect
      .poll(async () => {
        const wrap = await switchLook(page, "Wrap onto new lines");
        const reverse = await switchLook(page, "Reverse order");
        return (
          JSON.stringify(wrap) === JSON.stringify(reverse) &&
          JSON.stringify(wrap) !== JSON.stringify(off)
        );
      })
      .toBe(true);
    await expect(
      arrange(page).getByRole("switch", { name: "Wrap onto new lines" })
    ).toHaveAttribute("data-state", "checked");
  });

  test("Spread reads in full, on one line, at the default and narrowest panel widths", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openRow(page, id);
    const whole = { label: "Spread", cut: false, choices: 4, lines: 1 };
    expect(await spreadReads(page)).toEqual(whole);

    // The panel at its narrowest: the separator moved right until it stops.
    const separator = page.getByRole("separator", {
      name: "Canvas and right panel",
    });
    await separator.focus();
    const inspector = page.getByTestId("inspector");
    const widthOf = async () => (await inspector.boundingBox())?.width ?? 0;
    const initial = await widthOf();
    let width = initial;
    for (let step = 0; step < 80; step += 1) {
      await separator.press("ArrowRight");
      const now = await widthOf();
      if (now >= width) break;
      width = now;
    }
    // The panel did narrow, and stopped at its own minimum (a few pixels
    // below its starting width): one more step leaves it as it is.
    expect(width).toBeLessThan(initial);
    await separator.press("ArrowRight");
    expect(await widthOf()).toBeCloseTo(width, 0);
    expect(await spreadReads(page)).toEqual(whole);
  });
});
