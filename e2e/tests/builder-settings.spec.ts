/**
 * Settings, in a browser: the top bar's "Page | Details" shows the page's
 * fields in place of the canvas, and the site's breakpoints are edited in
 * the site's Settings, opened from the left bar's gear, on Screen sizes,
 * where a breakpoint added shows as a device at once. The top bar no longer
 * edits breakpoints.
 *
 * Breakpoints are renamed and removed there too. Removing the one being
 * edited moves the editor to the next wider breakpoint, where a style then
 * lands. A fourth breakpoint added there is chosen from the menu beside the
 * device buttons, styled and published. A role that may not manage the site's
 * settings is told so in Settings, and offered nothing to change there.
 *
 * A breakpoint nothing is styled under is removed at Save, after a check that
 * finds nothing. One with styles stored under it is removed only once
 * confirmed: Save checks what uses it, shows what would go, and Back returns
 * to the draft. Remove strips its styles from the site, followed until done,
 * or until it says what it had to leave (a published page's live version
 * under a pending draft). A removal refused because the breakpoints changed
 * meanwhile says so, and Reload starts again from them; one still going when
 * Settings opens holds editing until it is done.
 *
 * @module tests/builder-settings.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { block, clickBlock, pressSave } from "./canvas/editor-driver";
import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import {
  openPageSettings,
  openSiteSettings,
  pageDetails,
  showPage,
  siteSettings,
} from "./support/settings-doors";
import { storeSiteBreakpoints } from "./support/site-breakpoints";
import { test } from "./support/test";

// The site's breakpoints are stored and cleared here.
test.describe.configure({ lock: [LOCK.siteStyle], timeout: 180_000 });

const ENTRIES = "/admin/api/collections/pages/entries";

/** The text block every page here holds, and its text. */
const TEXT_ID = "t1";
const BLUE = "rgb(17, 85, 204)";

async function createPage(
  request: APIRequestContext,
  status: "draft" | "published" = "draft"
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `settings-${stamp}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Settings ${stamp}`,
      slug,
      status,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          { id: "t1", type: "core/text", version: 1, props: { text: "Hello" } },
        ],
      },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

async function openEditor(
  page: Page,
  id: string,
  theme: Theme = "light"
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(
    page,
    `/collections/pages/${id}/builder?field=content`,
    theme
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** The page's Details, which the top bar's "Page | Details" shows. */
function pageSettings(page: Page): Locator {
  return pageDetails(page);
}

/** Open the page's Details from the top bar, in the editor on screen. */
async function showSettings(page: Page): Promise<Locator> {
  return openPageSettings(page);
}

/** The site's Settings on Screen sizes, from the left bar's gear. */
async function showSiteSettings(page: Page): Promise<Locator> {
  await closeSettings(page);
  return openSiteSettings(page, "Screen sizes");
}

/** Close the site's Settings where it is open, then Page settings. */
async function closeSettings(page: Page): Promise<void> {
  const site = siteSettings(page);
  if (await site.isVisible()) {
    await site.getByRole("button", { name: "Close", exact: true }).click();
    await expect(site).toBeHidden();
  }
  // The page's Details steps aside for the canvas, whose left bar holds the
  // gear.
  if (await pageSettings(page).isVisible()) await showPage(page);
}

async function openSettings(page: Page, id: string): Promise<void> {
  await openEditor(page, id);
  await showSettings(page);
}

/** Settings on Screen sizes, with its breakpoints open for editing. */
async function editBreakpoints(page: Page): Promise<Locator> {
  const dialog = await showSiteSettings(page);
  await dialog.getByRole("button", { name: "Edit screen sizes" }).click();
  return dialog;
}

/** Whether a request to the breakpoints route stores the set: not a dry run. */
function storesSet(request: { postData: () => string | null }): boolean {
  const body = JSON.parse(request.postData() ?? "{}") as { dryRun?: boolean };
  return body.dryRun !== true;
}

/** Save the breakpoints being edited, and wait for the route to store them. */
async function saveBreakpoints(page: Page, dialog: Locator): Promise<void> {
  // The set's own write: a save that drops a breakpoint asks the dry run first.
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith("/site/breakpoints") &&
      storesSet(response.request()) &&
      response.ok()
  );
  await dialog.getByRole("button", { name: "Save screen sizes" }).click();
  await saved;
  await expect(
    dialog.getByRole("status").filter({ hasText: "Saved" })
  ).toBeVisible();
}

/** The device buttons, by their group's name. */
function devices(page: Page): Locator {
  return page.getByRole("radiogroup", { name: "Device" });
}

/** Colour the text block blue, at the device being edited. */
async function paintText(page: Page): Promise<void> {
  await expect(await block(page, TEXT_ID)).toBeVisible({ timeout: 30_000 });
  await clickBlock(page, TEXT_ID);
  await page.getByRole("tab", { name: "Style" }).click();
  // Colour sits in Text, which starts closed for a text block.
  const section = page.getByTestId("inspector").getByRole("button", {
    name: /^Text(\s?has changes)?$/,
  });
  if ((await section.getAttribute("aria-expanded")) !== "true") {
    await section.click();
  }
  const color = page
    .getByRole("region", { name: /^Text(\s?has changes)?$/ })
    .getByRole("textbox", { name: "Color", exact: true });
  await color.fill("#1155cc");
  await color.press("Enter");
  await expect(await block(page, TEXT_ID)).toHaveCSS("color", BLUE);
}

/** The write of one entry, and not the other requests under its path. */
function entryWrite(page: Page, id: string) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith(`/entries/${id}`) &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

/** The text block's stored styles, read back through the entries API. */
async function storedTextStyles(
  request: APIRequestContext,
  id: string
): Promise<Record<string, Record<string, unknown> | undefined>> {
  const response = await request.get(`${ENTRIES}/${id}?status=all`);
  expect(response.ok(), `reading the page: ${response.status()}`).toBe(true);
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as {
    content?: string | { nodes?: Record<string, unknown>[] };
  };
  const content =
    typeof item.content === "string"
      ? (JSON.parse(item.content) as { nodes?: Record<string, unknown>[] })
      : item.content;
  const node = content?.nodes?.find(entry => entry.id === TEXT_ID);
  const styles = node?.styles as
    | { base?: Record<string, Record<string, unknown> | undefined> }
    | undefined;
  return styles?.base ?? {};
}

test.describe("Settings", () => {
  test("opens the page's fields in Details, in place of the canvas, with no dialog", async ({
    page,
  }) => {
    const { id } = await createPage(page.request);
    await openSettings(page, id);
    const details = pageSettings(page);

    // The top bar's breakpoint editor is gone: breakpoints live in Settings.
    await expect(
      page.getByRole("button", { name: /^Breakpoints:/ })
    ).toHaveCount(0);
    // The page's fields, the form's own, and no Page settings dialog.
    await expect(
      details.getByRole("textbox", { name: "Title", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The canvas's tools step aside; the bar's own controls stay.
    await expect(
      page.getByRole("button", { name: /^Canvas zoom/ })
    ).toBeHidden();
    await expect(
      page.getByRole("group", { name: "View" }).getByRole("button", {
        name: "Details",
        pressed: true,
      })
    ).toBeVisible();
  });

  test("adds a breakpoint in Settings, and it shows as a device at once", async ({
    page,
  }) => {
    const { id } = await createPage(page.request);
    try {
      await openEditor(page, id);
      const dialog = await showSiteSettings(page);
      await expect(
        dialog.getByText(
          "Settings for the whole site. Changes apply to the live site when you save them."
        )
      ).toBeVisible();

      await dialog.getByRole("button", { name: "Edit screen sizes" }).click();
      await dialog
        .getByRole("button", { name: "Add screen size" })
        .first()
        .click();
      await dialog
        .getByLabel("Name", { exact: true })
        .last()
        .fill("Wide phone");
      await dialog.getByLabel("up to", { exact: true }).last().fill("700");
      const saved = page.waitForResponse(
        response =>
          new URL(response.url()).pathname.endsWith("/site/breakpoints") &&
          response.ok()
      );
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await saved;
      await expect(
        dialog.getByRole("status").filter({ hasText: "Saved" })
      ).toBeVisible();
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Wide phone" })
      ).toContainText("Wide phone · up to 700px");

      await closeSettings(page);
      // The new device is offered for styling: as a button when it is one of
      // the widest, otherwise in the menu beside them.
      const button = page
        .getByRole("radiogroup", { name: "Device" })
        .getByRole("radio", { name: /Wide phone/ });
      if ((await button.count()) > 0) {
        await expect(button).toBeVisible();
      } else {
        await page.getByRole("button", { name: /^More devices/ }).click();
        await expect(
          page.getByRole("menuitemradio", { name: /Wide phone/ })
        ).toBeVisible();
      }
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });
  test("renames and removes a breakpoint in Settings", async ({ page }) => {
    // A breakpoint of its own, so nothing anywhere is styled under it.
    await storeSiteBreakpoints(page.request, {
      viewport: [
        { id: "tablet", label: "Tablet", maxWidth: 1024 },
        { id: "wide-phone", label: "Wide phone", maxWidth: 800 },
        { id: "mobile", label: "Mobile", maxWidth: 640 },
      ],
      container: [],
    });
    try {
      const { id } = await createPage(page.request);
      await openEditor(page, id);
      await expect(
        devices(page).getByRole("radio", { name: /^Wide phone/ })
      ).toBeVisible();

      let dialog = await editBreakpoints(page);
      await dialog
        .getByLabel("Name", { exact: true })
        .and(page.locator('[value="Wide phone"]'))
        .fill("Large phone");
      await saveBreakpoints(page, dialog);
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Large phone" })
      ).toContainText("Large phone · up to 800px");
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Wide phone" })
      ).toHaveCount(0);
      await closeSettings(page);
      await expect(
        devices(page).getByRole("radio", { name: /^Large phone/ })
      ).toBeVisible();
      await expect(
        devices(page).getByRole("radio", { name: /^Wide phone/ })
      ).toHaveCount(0);

      dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Large phone" }).click();
      await saveBreakpoints(page, dialog);
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Large phone" })
      ).toHaveCount(0);
      // The others are kept.
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Tablet" })
      ).toContainText("Tablet · up to 1024px");
      await closeSettings(page);
      await expect(
        devices(page).getByRole("radio", { name: /^Large phone/ })
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^More devices/ })
      ).toHaveCount(0);
      await expect(devices(page).getByRole("radio")).toHaveCount(3);
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("removing the breakpoint being edited moves to the next wider one, where a style then lands", async ({
    page,
  }) => {
    // Wide phone sits between Mobile and Tablet, so the next wider one,
    // Tablet, is neither the base nor the narrower neighbour.
    await storeSiteBreakpoints(page.request, {
      viewport: [
        { id: "tablet", label: "Tablet", maxWidth: 1024 },
        { id: "wide-phone", label: "Wide phone", maxWidth: 800 },
        { id: "mobile", label: "Mobile", maxWidth: 640 },
      ],
      container: [],
    });
    try {
      const { id } = await createPage(page.request);
      await openEditor(page, id);
      await devices(page)
        .getByRole("radio", { name: /^Wide phone/ })
        .click();
      await expect(
        devices(page).getByRole("radio", { checked: true })
      ).toHaveAccessibleName(/^Wide phone/);

      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Wide phone" }).click();
      await saveBreakpoints(page, dialog);
      await closeSettings(page);

      // The device chosen is now Tablet, shown as the active button.
      const chosen = devices(page).getByRole("radio", { checked: true });
      await expect(chosen).toHaveAccessibleName(
        "Tablet · up to 1024px · previewed at 820px"
      );
      await expect(page.locator("[data-nx-active-width]")).toHaveText("820px");

      await paintText(page);
      const saved = entryWrite(page, id);
      await pressSave(page);
      await saved;

      const styles = await storedTextStyles(page.request, id);
      expect(JSON.stringify(styles.tablet ?? {}).toLowerCase()).toContain(
        "1155cc"
      );
      expect(styles.base).toBeUndefined();
      expect(styles["wide-phone"]).toBeUndefined();
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("a fourth breakpoint added in Site is chosen from the menu, styled and published", async ({
    page,
  }) => {
    const { id, slug } = await createPage(page.request, "published");
    try {
      await openEditor(page, id);
      // The site's own three: Desktop, Tablet and Mobile, and no menu.
      await expect(devices(page).getByRole("radio")).toHaveCount(3);
      // The chosen device is named with its width once the canvas has
      // measured it; read the buttons after that, not while it is drawing.
      await expect(
        devices(page).getByRole("radio", { checked: true })
      ).toHaveAccessibleName(
        /^Desktop · \d+px and wider · previewed at \d+px$/
      );
      const labels = await devices(page)
        .getByRole("radio")
        .evaluateAll(radios =>
          radios.map(radio => radio.getAttribute("aria-label"))
        );

      const dialog = await editBreakpoints(page);
      await dialog
        .getByRole("button", { name: "Add screen size" })
        .first()
        .click();
      await dialog
        .getByLabel("Name", { exact: true })
        .last()
        .fill("Small phone");
      await dialog.getByLabel("up to", { exact: true }).last().fill("400");
      await saveBreakpoints(page, dialog);
      await closeSettings(page);

      // The narrowest goes in the menu; the three buttons are unchanged, but
      // for Mobile's preview width, which moves up inside the widths it now
      // styles (401 to 640): at 390 it would show the Small phone layout.
      await expect(devices(page).getByRole("radio")).toHaveCount(3);
      await expect
        .poll(() =>
          devices(page)
            .getByRole("radio")
            .evaluateAll(radios =>
              radios.map(radio => radio.getAttribute("aria-label"))
            )
        )
        .toEqual(
          labels.map(label =>
            label?.startsWith("Mobile ·")
              ? label.replace(/previewed at \d+px$/, "previewed at 401px")
              : label
          )
        );
      const more = page.getByRole("button", { name: /^More devices/ });
      await more.click();
      await page.getByRole("menuitemradio", { name: /^Small phone/ }).click();
      await expect(more).toHaveAccessibleName(
        "More devices, styling Small phone · up to 400px · previewed at 390px"
      );

      await paintText(page);
      const saved = entryWrite(page, id);
      await pressSave(page);
      await saved;
      const published = entryWrite(page, id);
      await page
        .getByRole("button", { name: "Publish changes", exact: true })
        .click();
      await published;

      // The published page: blue at that width, and not at a desktop one.
      const visitor = await page.context().newPage();
      try {
        await visitor.setViewportSize({ width: 400, height: 800 });
        const response = await visitor.goto(`/${slug}`);
        expect(response?.status()).toBe(200);
        const text = visitor.getByText("Hello");
        await expect(text).toBeVisible({ timeout: 60_000 });
        await expect(text).toHaveCSS("color", BLUE);
        await visitor.setViewportSize({ width: 1440, height: 900 });
        await expect(text).not.toHaveCSS("color", BLUE);
      } finally {
        await visitor.close();
      }
    } finally {
      // The page holds the only styles under the new breakpoint, so it goes
      // before the breakpoint does.
      const removed = await page.request.delete(`${ENTRIES}/${id}`);
      expect(removed.ok(), `deleting the page: ${removed.status()}`).toBe(true);
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("tells a role that may not manage the site's settings so, and offers nothing to change", async ({
    browser,
    page,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
    const { id } = await createPage(page.request);
    const author = await signInAsLimitedUser(browser, page.request, baseURL, [
      "read-pages",
      "update-pages",
      ...PAGE_EDITOR_PERMISSIONS,
    ]);
    try {
      const authorPage = await author.context.newPage();
      await openSettings(authorPage, id);
      const details = pageSettings(authorPage);
      await expect(
        details.getByRole("textbox", { name: "Title", exact: true })
      ).toBeVisible();
      await expect(
        details.getByRole("button", { name: "Edit screen sizes" })
      ).toHaveCount(0);
      await closeSettings(authorPage);
      // The gear's Settings says why, and offers no tab to change.
      const site = await openSiteSettings(authorPage);
      await expect(
        site.getByText(
          "Only people who manage the site can change its settings."
        )
      ).toBeVisible();
      await expect(site.getByRole("tab")).toHaveCount(0);
      await expect(
        site.getByRole("button", { name: "Edit screen sizes" })
      ).toHaveCount(0);
      // Nor does the top bar offer a way round it.
      await expect(
        authorPage.getByRole("button", { name: "Edit screen sizes" })
      ).toHaveCount(0);
      // And the route that stores them refuses this role's write.
      const csrf = await author.context.request.get("/admin/api/auth/csrf");
      const { token } = (await csrf.json()) as { token: string };
      const refused = await author.context.request.post(
        "/admin/api/plugins/@nextlyhq/plugin-page-builder/site/breakpoints",
        {
          data: { breakpoints: null },
          headers: {
            "x-csrf-token": token,
            origin: new URL(csrf.url()).origin,
          },
        }
      );
      expect(refused.status()).toBe(403);
    } finally {
      await author.context.close();
    }
  });
});

const BREAKPOINTS_ROUTE =
  "/admin/api/plugins/@nextlyhq/plugin-page-builder/site/breakpoints";

/** A page whose text is coloured blue at breakpoint `id` alone. */
async function createStyledPage(
  request: APIRequestContext,
  id: string,
  status: "draft" | "published" = "draft"
): Promise<{ id: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Styled ${stamp}`,
      slug: `styled-${stamp}`,
      status,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: TEXT_ID,
            type: "core/text",
            version: 1,
            props: { text: "Hello" },
            styles: { base: { [id]: { color: "#1155cc" } } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return { id: ((await created.json()) as { item: { id: string } }).item.id };
}

/** Tablet, and `small` under it: the set every removal here starts from. */
function setWith(small: string) {
  return {
    viewport: [
      { id: "tablet", label: "Tablet", maxWidth: 1024 },
      { id: small, label: "Small", maxWidth: 480 },
    ],
    container: [],
  };
}

/**
 * Hold the first request to `path` that `when` picks until released, so a
 * step that lasts only while it is out can be seen. Every other request goes
 * on to the handlers registered before this one.
 */
async function hold(
  page: Page,
  path: string,
  when: (body: Record<string, unknown>) => boolean = () => true
): Promise<{ seen: Promise<void>; release: () => void }> {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => (release = resolve));
  let saw: () => void = () => {};
  const seen = new Promise<void>(resolve => (saw = resolve));
  let held = false;
  await page.route(`**${path}`, async route => {
    try {
      const body = (route.request().postDataJSON() ?? {}) as Record<
        string,
        unknown
      >;
      if (!held && when(body)) {
        held = true;
        saw();
        await gate;
      }
      await route.fallback();
    } catch {
      // The page went away while it was held: nothing is left to answer.
    }
  });
  return { seen, release };
}

/** The removal step on screen, by its state. */
function step(dialog: Locator, state: string): Locator {
  return dialog.locator(`[data-breakpoint-removal="${state}"]`);
}

/** The count a confirmation lists for one place. */
function placeCount(dialog: Locator, place: string): Locator {
  return step(dialog, "confirm")
    .getByRole("term")
    .filter({ hasText: place })
    .locator("xpath=following-sibling::dd[1]");
}

test.describe("Removing a breakpoint in Settings", () => {
  test("keeps two people's changes apart: a size the other renamed isn't removed, and a question out of date is asked again", async ({
    browser,
    page,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
    const small = "small-two";
    await storeSiteBreakpoints(page.request, setWith(small));
    const other = await signInAsLimitedUser(browser, page.request, baseURL, [
      "read-pages",
      "update-pages",
      ...PAGE_EDITOR_PERMISSIONS,
      "manage-page-builder-site",
    ]);
    try {
      const { id } = await createStyledPage(page.request, small);
      await openEditor(page, id);
      const mine = await editBreakpoints(page);

      // The other person, in a page of their own, from the same list, names
      // Small "Phone".
      const otherPage = await other.context.newPage();
      await openEditor(otherPage, (await createPage(page.request)).id);
      const theirs = await editBreakpoints(otherPage);
      await theirs.getByLabel("Name", { exact: true }).last().fill("Phone");
      await saveBreakpoints(otherPage, theirs);

      // Removing it from the older list is refused, naming it.
      await mine.getByRole("button", { name: "Remove Small" }).click();
      await mine.getByRole("button", { name: "Save screen sizes" }).click();
      await expect(
        step(mine, "refused").getByText(
          'Someone else changed "Phone" while you were editing, so nothing was saved. Reload to see their change, then make yours again.'
        )
      ).toBeVisible();
      expect((await storedTextStyles(page.request, id))[small]).toBeDefined();

      // Reloaded, it is there under its new name, and can be removed.
      await mine.getByRole("button", { name: "Reload screen sizes" }).click();
      await mine.getByRole("button", { name: "Edit screen sizes" }).click();
      await mine.getByRole("button", { name: "Remove Phone" }).click();
      await mine.getByRole("button", { name: "Save screen sizes" }).click();
      const remove = mine.getByRole("button", {
        name: "Remove Phone and its styles",
      });
      await expect(remove).toBeVisible();

      // The other person changes Tablet while the question is on screen.
      await theirs.getByRole("button", { name: "Edit screen sizes" }).click();
      await theirs.getByLabel("up to", { exact: true }).first().fill("900");
      await saveBreakpoints(otherPage, theirs);
      await remove.click();
      await expect(
        step(mine, "refused").getByText(
          "The site's screen sizes changed after you checked what removing them drops. Check again before removing them."
        )
      ).toBeVisible();
      expect((await storedTextStyles(page.request, id))[small]).toBeDefined();

      // Back in the same draft, saving asks again, and then removes it alone.
      await step(mine, "refused")
        .getByRole("button", { name: "Cancel" })
        .click();
      await mine.getByRole("button", { name: "Save screen sizes" }).click();
      await remove.click();
      await expect(mine.getByText("Phone was removed")).toBeVisible({
        timeout: 60_000,
      });
      await expect(
        mine.getByRole("listitem").filter({ hasText: "Tablet" })
      ).toContainText("up to 900px");
      expect((await storedTextStyles(page.request, id))[small]).toBeUndefined();

      // The other person adds Large while a draft without it is open, and the
      // connection coming back has Settings read it under that draft.
      await mine.getByRole("button", { name: "Edit screen sizes" }).click();
      await theirs
        .getByRole("button", { name: "Reload screen sizes" })
        .or(theirs.getByRole("button", { name: "Edit screen sizes" }))
        .first()
        .click();
      await theirs
        .getByRole("button", { name: "Add screen size" })
        .first()
        .click();
      await theirs.getByLabel("Name", { exact: true }).last().fill("Large");
      await theirs.getByLabel("up to", { exact: true }).last().fill("1400");
      await saveBreakpoints(otherPage, theirs);
      const readAgain = page.waitForResponse(
        response =>
          new URL(response.url()).pathname.endsWith("/site/settings") &&
          response.ok()
      );
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await readAgain;

      // Saved unchanged, the draft keeps theirs, and Settings lists it.
      await saveBreakpoints(page, mine);
      const listed = mine.getByRole("listitem").filter({ hasText: "Large" });
      await expect(listed).toContainText("up to 1400px");
      await mine.getByRole("button", { name: "Edit screen sizes" }).click();
      await expect(
        mine.getByRole("button", { name: "Remove Large" })
      ).toBeVisible();
    } finally {
      await other.context.close();
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("asks before removing a styled breakpoint, goes back to the draft, then follows the removal to done", async ({
    page,
  }) => {
    const small = "small-confirm";
    await storeSiteBreakpoints(page.request, setWith(small));
    try {
      const { id } = await createStyledPage(page.request, small);
      await openEditor(page, id);
      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Small" }).click();

      // Checking: held while the dry run is out.
      const checked = await hold(
        page,
        BREAKPOINTS_ROUTE,
        body => body.dryRun === true
      );
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await checked.seen;
      await expect(
        step(dialog, "checking").getByText(
          "Checking what uses Small before saving…"
        )
      ).toBeVisible();
      await expect(
        step(dialog, "checking").getByRole("button", {
          name: "Save screen sizes",
        })
      ).toBeDisabled();
      checked.release();

      // Confirm: what the dry run counted, and nothing changed yet.
      await expect(
        dialog.getByRole("heading", {
          name: "Remove Small and the styles set for it?",
        })
      ).toBeVisible();
      await expect(placeCount(dialog, "Pages")).toHaveText("1");
      await expect(
        dialog.getByText("You can undo this from Settings for 30 days.")
      ).toBeVisible();
      await expect(
        dialog.getByRole("region", { name: "Site default header & footer" })
      ).toHaveCount(0);
      expect((await storedTextStyles(page.request, id))[small]).toBeDefined();

      // Back: the draft as it was, Small still removed from it.
      await dialog.getByRole("button", { name: "Back" }).click();
      await expect(
        dialog.getByRole("button", { name: "Save screen sizes" })
      ).toBeEnabled();
      await expect(
        dialog.getByRole("button", { name: "Remove Small" })
      ).toHaveCount(0);
      expect((await storedTextStyles(page.request, id))[small]).toBeDefined();

      // The save answers as one that did not finish in its request, so the
      // tab follows it through the removal route, which is real.
      await page.route(`**${BREAKPOINTS_ROUTE}`, async route => {
        try {
          const body = (route.request().postDataJSON() ?? {}) as Record<
            string,
            unknown
          >;
          if (body.confirmRemoval !== true) {
            await route.fallback();
            return;
          }
          const response = await route.fetch();
          const json = (await response.json()) as {
            item: { removal?: { finished: boolean } };
          };
          if (json.item.removal !== undefined) {
            json.item.removal.finished = false;
          }
          await route.fulfill({ response, json });
        } catch {
          // The page went away mid-answer.
        }
      });
      const carried = await hold(page, `${BREAKPOINTS_ROUTE}/removal`);
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await dialog
        .getByRole("button", { name: "Remove Small and its styles" })
        .click();

      // Removing: followed while the carry-on call is out.
      await carried.seen;
      await expect(
        dialog.getByRole("heading", { name: "Removing Small's styles" })
      ).toBeVisible();
      await expect(dialog.getByRole("progressbar")).toBeVisible();
      carried.release();

      // Done, with what the dry run counted, and the page stripped.
      await expect(dialog.getByText("Small was removed")).toBeVisible();
      await expect(
        dialog.getByText("Its styles are gone from 1 page.")
      ).toBeVisible();
      // The list is back, under the finished removal.
      await expect(
        dialog.getByRole("button", { name: "Edit screen sizes" })
      ).toBeVisible();
      await expect
        .poll(async () => (await storedTextStyles(page.request, id))[small])
        .toBeUndefined();
      await closeSettings(page);
      await expect(
        devices(page).getByRole("radio", { name: /^Small/ })
      ).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("removes a styled breakpoint, then undoes it from Settings: the breakpoint and its styles come back", async ({
    page,
  }) => {
    const small = "small-undo";
    await storeSiteBreakpoints(page.request, setWith(small));
    try {
      const { id } = await createStyledPage(page.request, small);
      await openEditor(page, id);
      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Small" }).click();
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await dialog
        .getByRole("button", { name: "Remove Small and its styles" })
        .click();

      // Removed, and offered to undo, with until when.
      await expect(dialog.getByText("Small was removed")).toBeVisible();
      await expect(dialog.getByText(/You can undo this until /)).toBeVisible();
      await expect
        .poll(async () => (await storedTextStyles(page.request, id))[small])
        .toBeUndefined();

      // Undo asks first, and Back changes nothing.
      await dialog.getByRole("button", { name: "Undo" }).click();
      await expect(
        dialog.getByRole("heading", { name: "Put Small back?" })
      ).toBeVisible();
      // Exact: "Put Small back" is the step's other button.
      await dialog.getByRole("button", { name: "Back", exact: true }).click();
      expect((await storedTextStyles(page.request, id))[small]).toBeUndefined();

      // Put back: the breakpoint is defined again and the page's styles return.
      await dialog.getByRole("button", { name: "Undo" }).click();
      await dialog.getByRole("button", { name: "Put Small back" }).click();
      await expect(
        dialog.getByText("Small is back, with its styles")
      ).toBeVisible();
      // Exact: the sentence above says "put back" too.
      await expect(dialog.getByText("put back", { exact: true })).toBeVisible();
      await expect
        .poll(async () => (await storedTextStyles(page.request, id))[small])
        .toBeDefined();
      // Undone once: nothing is offered to undo any more.
      await expect(dialog.getByRole("button", { name: "Undo" })).toHaveCount(0);
      await closeSettings(page);
      await expect(
        devices(page).getByRole("radio", { name: /^Small/ })
      ).toHaveCount(1);
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("refuses a removal the breakpoints changed under, and Reload starts again from them", async ({
    page,
  }) => {
    const small = "small-refused";
    await storeSiteBreakpoints(page.request, setWith(small));
    try {
      const { id } = await createStyledPage(page.request, small);
      await openEditor(page, id);
      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Small" }).click();
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await expect(
        dialog.getByRole("button", { name: "Remove Small and its styles" })
      ).toBeVisible();

      // Someone else adds a breakpoint while this confirmation is open.
      await storeSiteBreakpoints(page.request, {
        ...setWith(small),
        viewport: [
          ...setWith(small).viewport,
          { id: "tiny", label: "Tiny", maxWidth: 360 },
        ],
      });
      await dialog
        .getByRole("button", { name: "Remove Small and its styles" })
        .click();

      const refused = step(dialog, "refused");
      await expect(refused.getByText("Nothing was removed")).toBeVisible();
      await expect(refused).toContainText(
        "The site's screen sizes changed after you checked what removing them drops. Check again before removing them."
      );
      expect((await storedTextStyles(page.request, id))[small]).toBeDefined();

      await refused
        .getByRole("button", { name: "Reload screen sizes" })
        .click();
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Tiny" })
      ).toContainText("Tiny · up to 360px");
      await expect(
        dialog.getByRole("listitem").filter({ hasText: "Small" })
      ).toContainText("Small · up to 480px");
      await expect(
        dialog.getByRole("button", { name: "Edit screen sizes" })
      ).toBeEnabled();
      await expect(
        dialog.getByRole("button", { name: "Save screen sizes" })
      ).toHaveCount(0);
    } finally {
      await storeSiteBreakpoints(page.request, null);
    }
  });

  test("says a removal it finds still going, holds editing, and follows it to done", async ({
    page,
  }) => {
    const small = "small-resumed";
    await storeSiteBreakpoints(page.request, setWith(small));
    try {
      const { id } = await createPage(page.request);
      await openEditor(page, id);
      // Nothing is styled under it: removed at Save, after a check, as a
      // run of its own, whose id the save answers with.
      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Small" }).click();
      const stored = page.waitForResponse(
        response =>
          new URL(response.url()).pathname.endsWith("/site/breakpoints") &&
          storesSet(response.request())
      );
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      const answer = (await (await stored).json()) as {
        item: { removal?: { runId: string } };
      };
      const runId = answer.item.removal?.runId;
      expect(runId, "the save's removal").toBeDefined();
      await expect(dialog.getByText("Small was removed")).toBeVisible();
      await expect(
        dialog.getByText("Nothing was styled for it.")
      ).toBeVisible();
      await closeSettings(page);

      // Opened again, the tab's read reports that run still open, as it
      // would while the removal job carries a large one on: every read until
      // the run finishes, as the tab may read more than once.
      let stillOpen = true;
      await page.route("**/plugin-page-builder/site/settings", async route => {
        try {
          if (!stillOpen) {
            await route.fallback();
            return;
          }
          const response = await route.fetch();
          const json = (await response.json()) as Record<string, unknown>;
          await route.fulfill({
            response,
            json: {
              ...json,
              removals: [
                {
                  runId,
                  labels: ["Small"],
                  open: true,
                  left: 0,
                  waitingOnDrafts: false,
                },
              ],
            },
          });
        } catch {
          // The page went away mid-answer.
        }
      });
      const carried = await hold(page, `${BREAKPOINTS_ROUTE}/removal`);
      const again = await showSiteSettings(page);
      await carried.seen;
      await expect(
        step(again, "resumed").getByText(
          "Small's styles are still being removed"
        )
      ).toBeVisible();
      const edit = again.getByRole("button", { name: "Edit screen sizes" });
      await expect(edit).toBeDisabled();
      await expect(edit).toHaveAttribute(
        "title",
        "Screen sizes can be changed again once it has finished."
      );
      stillOpen = false;
      carried.release();
      await expect(step(again, "done")).toContainText("Small was removed");
      await expect(step(again, "done")).toContainText(
        "Its styles are gone from the site."
      );
      await expect(edit).toBeEnabled();
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await storeSiteBreakpoints(page.request, null);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`draws the confirmation to WCAG AA in the ${theme} theme`, async ({
      page,
    }) => {
      const small = `small-axe-${theme}`;
      await storeSiteBreakpoints(page.request, setWith(small));
      try {
        const { id } = await createStyledPage(page.request, small);
        await openEditor(page, id, theme);
        const dialog = await editBreakpoints(page);
        await dialog.getByRole("button", { name: "Remove Small" }).click();
        await dialog.getByRole("button", { name: "Save screen sizes" }).click();
        await expect(
          dialog.getByRole("button", { name: "Remove Small and its styles" })
        ).toBeVisible();
        // The destructive button's label on its fill among the rest.
        await expectNoAxeViolations(page, {
          include: '[data-breakpoint-removal="confirm"]',
        });
        await dialog.getByRole("button", { name: "Back" }).click();
      } finally {
        await storeSiteBreakpoints(page.request, null);
      }
    });
  }

  // Last: its removal keeps holding the page it left until the draft is
  // resolved, which the finally starts by publishing it.
  test("says what a removal left: a published page's live version under a pending draft", async ({
    page,
  }) => {
    const small = "small-left";
    await storeSiteBreakpoints(page.request, setWith(small));
    const { id } = await createStyledPage(page.request, small, "published");
    try {
      // An edit saved without publishing: a pending draft over the live row.
      const edited = await page.request.patch(`${ENTRIES}/${id}`, {
        data: { title: "Styled, edited", _overwrite: true },
      });
      expect(edited.ok(), `saving a draft: ${edited.status()}`).toBe(true);
      await openEditor(page, id);
      const dialog = await editBreakpoints(page);
      await dialog.getByRole("button", { name: "Remove Small" }).click();
      await dialog.getByRole("button", { name: "Save screen sizes" }).click();
      await expect(
        dialog.getByText("1 page has a draft waiting to be published.")
      ).toBeVisible();
      await dialog
        .getByRole("button", { name: "Remove Small and its styles" })
        .click();
      await expect(step(dialog, "left")).toContainText(
        "Small was removed, except from 1 live version"
      );
      await expect(step(dialog, "left")).toContainText(
        "It has a draft waiting to be published"
      );
      // Said again when Settings opens, until the draft is resolved.
      await closeSettings(page);
      const again = await showSiteSettings(page);
      await expect(step(again, "left")).toContainText(
        "except from 1 live version"
      );
    } finally {
      await page.request.patch(`${ENTRIES}/${id}`, {
        data: { status: "published", _overwrite: true },
      });
      await storeSiteBreakpoints(page.request, null);
    }
  });
});
