/**
 * The shared axe helper, held to what it is for: it measures the colours a reader actually sees.
 *
 * It waits for running colour transitions before scanning, so a scan never measures text halfway
 * between two themes. These pin both halves of that: a real low-contrast element still fails, a
 * transition that ends on low contrast still fails, and one that ends readable passes.
 *
 * @module tests/axe-helper.spec
 */
import { expect } from "@playwright/test";

import { expectNoAxeViolations } from "./support/axe";
import { test } from "./support/test";

/** Scoped to the content, as a page's own region would be: the scan must measure its contrast. */
const MAIN = { include: "main" };

/** A page whose paragraph eases its colour to `to` over 400ms, on a dark background. */
async function easingTo(page: import("@playwright/test").Page, to: string) {
  await page.setContent(`
    <style>
      body { background: #111111; }
      h1 { color: #eeeeee; }
      p { color: #111111; transition: color 400ms linear; }
      p.settled { color: ${to}; }
    </style>
    <main><h1>Settings</h1><p>Some text to read</p></main>
  `);
  await page.evaluate(() => {
    const paragraph = document.querySelector("p");
    // Laid out first, so the class change starts a transition rather than landing at once.
    void paragraph?.getBoundingClientRect();
    paragraph?.classList.add("settled");
  });
}

/** A list's actions, above rows that push them out of sight. */
const ACTIONS = { include: '[aria-label="Bulk actions"]' };

/**
 * A page framed as the admin is, a scrolling area in a shell that cuts off
 * what sticks out, scrolled past the actions above its rows: ticking a row far
 * down a list does that. The actions' text is `colour`, on white.
 */
async function scrolledPast(
  page: import("@playwright/test").Page,
  colour: string
) {
  await page.setContent(`
    <div style="height: 100vh; overflow: hidden; background: #ffffff">
      <main style="height: 100%; overflow-y: auto">
        <div role="region" aria-label="Bulk actions">
          <span style="color: ${colour}">2 notes selected</span>
        </div>
        <div style="height: 3000px">Rows</div>
        <label><input type="checkbox" /> The last row</label>
      </main>
    </div>
  `);
  await page.getByRole("checkbox").check();
  // The control: out of sight, though Playwright calls it visible.
  await expect(page.getByRole("region")).toBeVisible();
  await expect(page.getByRole("region")).not.toBeInViewport();
}

test.describe("the axe helper", () => {
  test("still fails on low-contrast text a reader would see", async ({
    page,
  }) => {
    await page.setContent(`
      <main>
        <h1>Settings</h1>
        <p style="color: #bbbbbb; background: #ffffff">Hard to read</p>
      </main>
    `);
    await expect(expectNoAxeViolations(page, MAIN)).rejects.toThrow(
      /color-contrast/
    );
  });

  test("measures a colour transition once it has finished", async ({
    page,
  }) => {
    // 🔴 Scanned mid-way, the paragraph is near-black on near-black.
    await easingTo(page, "#eeeeee");
    await expectNoAxeViolations(page, MAIN);
  });

  test("still fails when a transition finishes on a colour too faint to read", async ({
    page,
  }) => {
    await easingTo(page, "#333333");
    await expect(expectNoAxeViolations(page, MAIN)).rejects.toThrow(
      /color-contrast/
    );
  });

  test("measures a part that is scrolled out of sight", async ({ page }) => {
    // 🔴 axe judges no text the frame cuts off, so a scan here measured nothing.
    await scrolledPast(page, "#111111");
    await expectNoAxeViolations(page, ACTIONS);
  });

  test("still fails on faint text in a part that was scrolled out of sight", async ({
    page,
  }) => {
    await scrolledPast(page, "#bbbbbb");
    await expect(expectNoAxeViolations(page, ACTIONS)).rejects.toThrow(
      /color-contrast/
    );
  });
});
