/**
 * Each device is previewed at a typical screen of its kind, a sample inside
 * the widths it styles, and never at the edge of its range: with the site's
 * sizes (Tablet up to 1024px, Mobile up to 640px), Mobile at 390px and Tablet
 * at 820px. The sizes still decide where the layout switches, so a Mobile
 * preview at 390px shows the site's phone layout: a block hidden on Mobile is
 * drawn as hidden, and a Mobile-only style applies.
 *
 * Read inside the canvas frame, from the page's own CSS: the colour is the
 * site sheet's `@media` answer at the frame's width, and the hidden mark is
 * drawn where that sheet would hide the block.
 *
 * @module tests/canvas/frame-typical-preview-width.spec
 */
import { expect, type Page } from "@playwright/test";

import { LOCK } from "../support/locks";
import { storeSiteBreakpoints } from "../support/site-breakpoints";
import { test } from "../support/test";

import { block, openEditorWith } from "./editor-driver";

// The homepage is reseeded here, and the site's sizes are read as the app
// states them, so no other spec may store its own meanwhile.
test.describe.configure({
  lock: [LOCK.homepage, LOCK.siteStyle],
  timeout: 180_000,
});

const TINTED = "typical-width-tinted";
const PHONE_HIDDEN = "typical-width-phone-hidden";

const RED = "rgb(255, 0, 0)";
const GREEN = "rgb(0, 128, 0)";

const NODES = [
  {
    id: TINTED,
    type: "core/text",
    version: 1,
    props: { text: "Red, and green on phones" },
    styles: {
      base: { base: { color: "#ff0000" }, mobile: { color: "#008000" } },
    },
  },
  {
    id: PHONE_HIDDEN,
    type: "core/text",
    version: 1,
    props: { text: "Hidden on phones" },
    visibility: { devices: { mobile: false } },
  },
];

const HIDDEN_ON_MOBILE = "Hidden on Mobile · still here in the builder";

function devices(page: Page) {
  return page.getByRole("radiogroup", { name: "Device" });
}

/** The width the page is laid out at: its frame's own, before the zoom. */
function layoutWidth(page: Page): Promise<number> {
  return page
    .locator(".nx-canvas-frame__page")
    .evaluate(frame => (frame as HTMLElement).offsetWidth);
}

/** The tinted block's colour, as the frame's own CSS computes it. */
async function tint(page: Page): Promise<string> {
  return (await block(page, TINTED)).evaluate(
    element => getComputedStyle(element).color
  );
}

test.beforeEach(async ({ page }) => {
  // The sizes the app states: Tablet up to 1024px, Mobile up to 640px.
  await storeSiteBreakpoints(page.request, null);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Mobile previews at 390px in the site's phone layout, and Tablet at 820px", async ({
  page,
}) => {
  await openEditorWith(page, NODES, TINTED);
  const width = page.locator("[data-nx-active-width]");

  await devices(page)
    .getByRole("radio", { name: /^Mobile/ })
    .click();
  await expect(
    devices(page).getByRole("radio", { checked: true })
  ).toHaveAccessibleName("Mobile · up to 640px · previewed at 390px");
  await expect(width).toHaveText("390px");
  await expect.poll(() => layoutWidth(page)).toBe(390);
  // The phone layout: the Mobile-only colour, and the block hidden on Mobile
  // drawn as hidden.
  await expect.poll(() => tint(page)).toBe(GREEN);
  await expect(await block(page, PHONE_HIDDEN)).toHaveAttribute(
    "data-nx-device-hidden",
    HIDDEN_ON_MOBILE
  );

  // Tablet: a typical tablet, in the tablet layout. The control: neither the
  // colour nor the hiding is Mobile's there.
  await devices(page)
    .getByRole("radio", { name: /^Tablet/ })
    .click();
  await expect(width).toHaveText("820px");
  await expect.poll(() => layoutWidth(page)).toBe(820);
  await expect.poll(() => tint(page)).toBe(RED);
  await expect(await block(page, PHONE_HIDDEN)).not.toHaveAttribute(
    "data-nx-device-hidden"
  );
});

test("a typed width previews inside the phone layout, and Reset goes back to 390px", async ({
  page,
}) => {
  await openEditorWith(page, NODES, TINTED);
  await devices(page)
    .getByRole("radio", { name: /^Mobile/ })
    .click();
  const width = page.locator("[data-nx-active-width]");
  await expect(width).toHaveText("390px");

  await page.getByRole("button", { name: /^Preview width/ }).click();
  const field = page.getByRole("spinbutton", { name: "Preview width" });
  await field.fill("600");
  await field.press("Enter");
  await expect.poll(() => layoutWidth(page)).toBe(600);
  // Still the phone layout: 600 is inside Mobile's widths.
  await expect.poll(() => tint(page)).toBe(GREEN);
  await expect(await block(page, PHONE_HIDDEN)).toHaveAttribute(
    "data-nx-device-hidden",
    HIDDEN_ON_MOBILE
  );

  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(width).toHaveText("390px");
  await expect.poll(() => layoutWidth(page)).toBe(390);
  await expect(
    page.getByRole("button", { name: "Reset", exact: true })
  ).toHaveCount(0);
});
