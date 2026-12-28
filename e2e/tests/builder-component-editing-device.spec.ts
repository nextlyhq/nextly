/**
 * The device being styled, in a component's own view: the same device
 * buttons as a page's, and the "More devices" menu among them, so a value
 * a component sets for one device (a phone's, say) is set where the
 * component is edited.
 *
 * @module tests/builder-component-editing-device.spec
 */
import { expect, type Page } from "@playwright/test";

import { clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { storeSiteBreakpoints } from "./support/site-breakpoints";
import { test } from "./support/test";

// The site's breakpoints are stored and cleared here, so the site-style lock
// keeps the specs reading the device buttons off them.
test.describe.configure({ lock: [LOCK.siteStyle] });

const COMPONENTS = "/admin/api/collections/components/entries";

/** The device buttons, by their group's name. */
function devices(page: Page) {
  return page.getByRole("radiogroup", { name: "Device" });
}

/** A published component of one heading; answers its id. */
async function seedComponent(page: Page): Promise<string> {
  const t = `${String(Date.now())}-${String(Math.floor(Math.random() * 1e6))}`;
  const created = await page.request.post(COMPONENTS, {
    data: {
      title: `Device card ${t}`,
      slug: `device-card-${t}`,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "card-heading",
            type: "core/heading",
            version: 1,
            props: { text: "Styled per device", level: "h2" },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating the component: ${created.status()}`).toBe(
    true
  );
  return ((await created.json()) as { item: { id: string } }).item.id;
}

test.describe("the device being styled in a component's view", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a site with four screen sizes styles the narrowest from the More devices menu", async ({
    page,
  }) => {
    await storeSiteBreakpoints(page.request, {
      viewport: [
        { id: "mobile", label: "Mobile", maxWidth: 767 },
        { id: "tablet", label: "Tablet", maxWidth: 1023 },
        { id: "laptop", label: "Laptop", maxWidth: 1279 },
      ],
      container: [],
    });
    try {
      const id = await seedComponent(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoAdmin(
        page,
        `/collections/components/${id}/builder?field=content`
      );
      await expect(devices(page).getByRole("radio")).toHaveCount(3, {
        timeout: 30_000,
      });
      await expect(devices(page).getByRole("radio").first()).toBeEnabled({
        timeout: 30_000,
      });

      const more = page.getByRole("button", { name: /^More devices/ });
      await more.click();
      await page.getByRole("menuitemradio", { name: /^Mobile/ }).click();

      // The menu's button names the device being styled, and no button is
      // checked.
      await expect(more).toHaveAccessibleName(
        /^More devices, styling Mobile · up to 767px/
      );
      await expect(
        devices(page).getByRole("radio", { checked: true })
      ).toHaveCount(0);

      // A block's Style edits go to Mobile, as the bar over them says.
      await clickBlock(page, "card-heading");
      await page.getByRole("tab", { name: "Style" }).click();
      const bar = page.getByRole("region", { name: "What you're editing" });
      await expect(bar.locator("[data-edit-device]")).toHaveText("Mobile");
      await expect(bar.locator(".nx-editing-bar__device")).toContainText(
        "Changes here reach: Mobile."
      );
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });
});
