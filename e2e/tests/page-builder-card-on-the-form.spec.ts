/**
 * The Page Builder card on an entry's form, in a real browser.
 *
 * - It stays inside the form's column on a laptop screen, with the admin's
 *   sidebar and the document panel open or folded, and its "Open in builder"
 *   is on screen without scrolling sideways.
 * - Its picture of the page draws the page's images, the header's logo among
 *   them, as the builder's canvas draws them.
 * - Its list of sections is folded under "Sections (N)", and opens a section
 *   in the builder from the keyboard alone.
 * - On an entry never saved it offers "Save draft and open builder", which
 *   saves the draft under the form's own rules and then opens the builder. A
 *   draft may wait for its title: one saved without it is called "Untitled"
 *   and keeps its title empty, and publishing it is refused, naming the title.
 *
 * Every entry is made here, through the admin API, with its own stamp, so the
 * spec shares no document with any other.
 *
 * @module tests/page-builder-card-on-the-form
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { uploadImage } from "./support/media-upload";
import { partComponent } from "./support/site-parts";
import { test } from "./support/test";

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** Where the admin keeps the document panel folded ("1") or shown ("0"). */
const DOCUMENT_PANEL_KEY = "nextly:admin:entry-rail-collapsed";
/** Where the admin keeps the pages screens' sidebar open ("1"). */
const SIDEBAR_KEY = "nextly:panel-open:collections/pages";

const SECTION_TITLES = ["Welcome", "Our work", "Pricing", "Contact"];

interface Seeded {
  pageId: string;
  /** The ids of the page's sections, in order. */
  sections: string[];
}

let seeded: Seeded | undefined;

async function idOf(
  response: Awaited<ReturnType<APIRequestContext["post"]>>,
  what: string
): Promise<string> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

function image(id: string, mediaId: string, alt: string) {
  return {
    id,
    type: "core/image",
    version: 1,
    props: { mediaId, alt, loading: "eager" },
  };
}

/** A section with a heading, and an image where one is given. */
function section(id: string, title: string, mediaId?: string) {
  return {
    id,
    type: "core/section",
    version: 1,
    props: {},
    slots: {
      children: [
        {
          id: `${id}-h`,
          type: "core/heading",
          version: 1,
          props: { text: title, level: "h2" },
        },
        ...(mediaId === undefined
          ? []
          : [image(`${id}-img`, mediaId, `${title} picture`)]),
      ],
    },
  };
}

/**
 * A page drawn under its own published header, which shows a logo, and no
 * footer, with an image block in its second section.
 */
async function seed(api: APIRequestContext): Promise<Seeded> {
  if (seeded !== undefined) return seeded;
  const logo = await uploadImage(api, `card-logo-${STAMP}`);
  const picture = await uploadImage(api, `card-picture-${STAMP}`);
  const header = await partComponent(api, {
    title: `Card header ${STAMP}`,
    slug: `card-header-${STAMP}`,
    area: "header",
    nodes: [image("logo", logo.id, "Site logo")],
  });
  const sections = SECTION_TITLES.map((_, i) => `s${i + 1}`);
  const pageId = await idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Card page ${STAMP}`,
        slug: `card-page-${STAMP}`,
        header,
        noFooter: true,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: SECTION_TITLES.map((title, i) =>
            section(sections[i]!, title, i === 1 ? picture.id : undefined)
          ),
        },
      },
    }),
    "creating the page"
  );
  seeded = { pageId, sections };
  return seeded;
}

/** The card, by the field's label region the admin draws around it. */
function card(page: Page): Locator {
  return page.locator('[data-slot="page-builder-card"]');
}

function openInBuilder(page: Page): Locator {
  return card(page).getByRole("link", { name: "Open in builder", exact: true });
}

/** Open the page's form with the sidebar shown and the panel as asked. */
async function openForm(
  page: Page,
  pageId: string,
  panel: "open" | "folded"
): Promise<void> {
  await page.addInitScript(
    ([panelKey, folded, sidebarKey]) => {
      window.localStorage.setItem(panelKey, folded);
      window.localStorage.setItem(sidebarKey, "1");
    },
    [DOCUMENT_PANEL_KEY, panel === "folded" ? "1" : "0", SIDEBAR_KEY] as const
  );
  await gotoAdmin(page, `/collections/pages/${pageId}`);
  await expect(openInBuilder(page)).toBeAttached({ timeout: 30_000 });
  const documentPanel = page.getByRole("complementary", {
    name: "Document panel",
  });
  if (panel === "folded") {
    await expect(documentPanel).toHaveCount(0);
    return;
  }
  // Below the width it docks at, the panel waits to be asked for.
  if (!(await documentPanel.isVisible())) {
    await page.getByRole("button", { name: "Show document panel" }).click();
  }
  await expect(documentPanel).toBeVisible();
}

/** A box's right edge, rounded so sub-pixel layout never reads as overflow. */
async function rightOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, "the element has no box").not.toBeNull();
  return Math.round(box!.x + box!.width);
}

for (const width of [1280, 1440]) {
  for (const panel of ["open", "folded"] as const) {
    test(`the card fits its column at ${width}px with the document panel ${panel}`, async ({
      page,
    }) => {
      const { pageId } = await seed(page.request);
      await page.setViewportSize({ width, height: 900 });
      await openForm(page, pageId, panel);

      // The column the form gives its fields: the form the card sits in,
      // which the shell lays out beside the panel whatever the card holds.
      const column = await card(page)
        .locator("xpath=ancestor::form[1]")
        .evaluate(element => element.getBoundingClientRect().right);

      // Folded, as it opens, and with the sections shown, whose long rows
      // are the widest thing the card can hold.
      for (const shown of ["folded", "open"] as const) {
        if (shown === "open") {
          await card(page)
            .getByRole("button", { name: /^Sections \(\d+\)$/ })
            .click();
        }
        expect(
          await rightOf(card(page)),
          `the card, its sections ${shown}`
        ).toBeLessThanOrEqual(Math.round(column) + 1);
        // Nothing inside the card runs past it, and the page does not scroll
        // sideways.
        const spill = await card(page).evaluate(
          element => element.scrollWidth - element.clientWidth
        );
        expect(
          spill,
          `inside the card, its sections ${shown}`
        ).toBeLessThanOrEqual(0);
        const pageSpill = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(pageSpill).toBeLessThanOrEqual(0);
      }

      // "Open in builder" is wholly on screen once scrolled to vertically:
      // to the window's middle, so a sub-pixel position at its edge is not
      // read as cut off. Scrolled to again until it is: the picture above it
      // grows to the page's own height as the page's images and fonts arrive,
      // which can move the button after a scroll made while they loaded.
      const button = openInBuilder(page);
      await expect(async () => {
        await button.evaluate(element =>
          element.scrollIntoView({ block: "center" })
        );
        await expect(button).toBeInViewport({ ratio: 1, timeout: 1_000 });
      }).toPass({ timeout: 15_000 });
      expect(await rightOf(button)).toBeLessThanOrEqual(Math.round(column) + 1);
      // Where the panel stands beside the fields, nothing of the card runs
      // under it; where it floats over them it is the panel's to cover.
      const documentPanel = page.getByRole("complementary", {
        name: "Document panel",
      });
      if (
        panel === "open" &&
        (await documentPanel.getAttribute("data-document-panel")) === "docked"
      ) {
        const beside = await documentPanel.boundingBox();
        expect(await rightOf(card(page))).toBeLessThanOrEqual(
          Math.round(beside!.x) + 1
        );
      }
    });
  }
}

/** How many images in `scope` have loaded a picture. */
async function drawnImages(scope: Locator): Promise<number> {
  return scope
    .locator("img")
    .evaluateAll(
      images =>
        images.filter(
          img =>
            (img as HTMLImageElement).complete &&
            (img as HTMLImageElement).naturalWidth > 0
        ).length
    );
}

test("the card's picture draws the page's images, the header's logo too, as the canvas does", async ({
  page,
}) => {
  const { pageId } = await seed(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openForm(page, pageId, "open");

  const picture = card(page).locator('[data-slot="page-miniature"]');
  await picture.scrollIntoViewIfNeeded();
  // The logo and the section's picture.
  await expect.poll(() => drawnImages(picture), { timeout: 30_000 }).toBe(2);

  await openInBuilder(page).click();
  await expect(page).toHaveURL(/\/builder\?field=content$/);
  const canvas = canvasFrame(page).locator(".nx-canvas");
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => drawnImages(canvas), { timeout: 30_000 }).toBe(2);
});

test("the sections are folded under their count, and the keyboard opens the third", async ({
  page,
}) => {
  const { pageId, sections } = await seed(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openForm(page, pageId, "open");

  const toggle = card(page).getByRole("button", {
    name: `Sections (${SECTION_TITLES.length})`,
  });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    card(page).getByRole("link", { name: /^Edit section 3,/ })
  ).toHaveCount(0);

  // From the Title field, by Tab alone, to the fold.
  await page
    .locator("main")
    .getByRole("textbox", { name: "Title", exact: true })
    .focus();
  for (let presses = 0; presses < 80; presses += 1) {
    if (await toggle.evaluate(element => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  // On to the third section's row, and in.
  const third = card(page).getByRole("link", { name: /^Edit section 3,/ });
  for (let presses = 0; presses < 10; presses += 1) {
    if (await third.evaluate(element => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(third).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(
    new RegExp(
      `/admin/collections/pages/${pageId}/builder\\?field=content&section=${sections[2]}$`
    )
  );
});

/** A new post, its body set to the Page Builder so the card shows. */
async function newPostWithTheCard(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/collections/posts/create");
  await page.getByRole("combobox", { name: "Editor" }).click();
  await page.getByRole("option", { name: "Page Builder" }).click();
  const action = card(page).getByRole("button", {
    name: "Save draft and open builder",
    exact: true,
  });
  await expect(action).toBeEnabled({ timeout: 30_000 });
  return action;
}

test("a new post saves its draft and opens the builder", async ({ page }) => {
  const action = await newPostWithTheCard(page);
  const name = `Card post ${STAMP}`;
  await page
    .locator("main")
    .getByRole("textbox", { name: "Title", exact: true })
    .fill(name);
  await action.click();

  await expect(page).toHaveURL(
    /\/admin\/collections\/posts\/(?!create)[^/?#]+\/builder\?field=sections$/,
    { timeout: 30_000 }
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });

  // Saved as a draft, under the title typed, as the entry the builder opened.
  const id = /\/posts\/([^/?#]+)\/builder/.exec(page.url())?.[1];
  // Drafts included: this post has never been published.
  const read = await page.request.get(
    `${API}/collections/posts/entries/${id}?status=all`
  );
  expect(read.ok(), `reading the post: ${read.status()}`).toBe(true);
  const body = (await read.json()) as {
    title?: string;
    status?: string;
    item?: { title?: string; status?: string };
  };
  const stored = body.item ?? body;
  expect([stored.title, stored.status]).toEqual([name, "draft"]);
});

test("a new post saved with no title stays untitled with no address, Publish refuses it, and its first title makes its address", async ({
  page,
}) => {
  const action = await newPostWithTheCard(page);
  // The title is required to publish, and a draft may wait for it: left
  // empty, the draft saves and the builder opens.
  await action.click();
  await expect(page).toHaveURL(
    /\/admin\/collections\/posts\/(?!create)[^/?#]+\/builder\?field=sections$/,
    { timeout: 30_000 }
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  // The builder calls it "Untitled", never by its generated address.
  await expect(
    page.getByRole("button", { name: "Untitled: switch page" })
  ).toBeVisible();

  // Stored with its title empty, and with no address until a title makes one.
  const id = /\/posts\/([^/?#]+)\/builder/.exec(page.url())?.[1];
  const read = await page.request.get(
    `${API}/collections/posts/entries/${id}?status=all`
  );
  expect(read.ok(), `reading the post: ${read.status()}`).toBe(true);
  const body = (await read.json()) as {
    item?: { title?: string | null; slug?: string | null; status?: string };
  } & { title?: string | null; slug?: string | null; status?: string };
  const stored = body.item ?? body;
  expect([stored.title ?? "", stored.status]).toEqual(["", "draft"]);
  expect(stored.slug ?? null).toBeNull();

  // The list calls it "Untitled" too.
  await gotoAdmin(page, "/collections/posts");
  const row = page
    .getByRole("row")
    .filter({ has: page.locator(`a[href*="/collections/posts/${id}"]`) });
  // Its title cell says "Untitled"; the address shows only in its own column.
  await expect(
    row.first().getByRole("cell", { name: "Untitled", exact: true })
  ).toBeVisible({ timeout: 30_000 });

  // Publishing it is refused, naming the title, and it stays a draft.
  const publish = await page.request.patch(
    `${API}/collections/posts/entries/${id}`,
    { data: { status: "published", _overwrite: true } }
  );
  expect(publish.status(), "publishing an untitled post").toBe(400);
  // The refusal names the title, and only the title: the address is made
  // from it.
  const refusal = JSON.stringify(await publish.json());
  expect(refusal).toMatch(
    /"path":"title","code":"REQUIRED"|"code":"REQUIRED"[^}]*"path":"title"/
  );
  expect(refusal).not.toMatch(/"path":"slug"/);
  const after = await page.request.get(
    `${API}/collections/posts/entries/${id}?status=all`
  );
  const kept = (await after.json()) as {
    item?: { status?: string };
  } & { status?: string };
  expect((kept.item ?? kept).status).toBe("draft");

  // Titled on its form, its address follows the title, and the save stores
  // the address that title makes.
  await gotoAdmin(page, `/collections/posts/${id}`);
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill(`Titled ${STAMP}`);
  const address = `titled-${STAMP.toLowerCase()}`;
  // The address beside the title shows the one the title makes.
  await expect(page.getByRole("main")).toContainText(address, {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "More ways to publish" }).click();
  await page.getByRole("menuitem", { name: "Save draft" }).click();
  await expect
    .poll(
      async () => {
        const saved = await page.request.get(
          `${API}/collections/posts/entries/${id}?status=all`
        );
        const body = (await saved.json()) as {
          item?: { slug?: string | null };
        } & { slug?: string | null };
        return (body.item ?? body).slug ?? null;
      },
      { timeout: 30_000 }
    )
    .toBe(address);
});
