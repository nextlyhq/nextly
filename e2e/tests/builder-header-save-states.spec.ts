/**
 * The header's and footer's own Save and Publish say where the region
 * stands on their buttons, as a page's do: a quiet "✓ Saved" with nothing
 * unsaved, "Save header" once it is edited, "Saving…" while it saves, then
 * "✓ Saved" again; "Published" once the live header matches.
 *
 * Seeded through the admin API: a header and a footer component made the
 * site's default header and footer, and a page of its own per test, so no
 * test's open editor holds another's lock. The site's previous default header
 * and footer are put back afterwards.
 *
 * @module tests/builder-header-save-states.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { replaceWords } from "./support/rich-field";
import {
  component,
  partComponent,
  readSiteParts,
  setSiteParts,
  type SiteParts,
} from "./support/site-parts";
import { test } from "./support/test";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteDefaultLayout],
  timeout: 150_000,
});

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** The site's defaults before this file changed them, put back at the end. */
let previousDefault: SiteParts | undefined;

/** An entry's id from a create, failing loudly on a refusal. */
async function idOf(
  response: {
    ok(): boolean;
    status(): number;
    text(): Promise<string>;
    json(): Promise<unknown>;
  },
  what: string
): Promise<string> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

/** A header and a footer, made the site's defaults once. */
async function seed(page: Page): Promise<void> {
  if (previousDefault !== undefined) return;
  await gotoAdmin(page, "/");
  const api = page.request;
  const before = await readSiteParts(api);
  const part = (area: "header" | "footer", nodes: readonly object[]) =>
    partComponent(api, {
      title: `save-states-${area}`,
      slug: `save-states-${area}-${STAMP}`,
      area,
      nodes,
    });
  const header = await part("header", [heading("brand", `Harbour ${STAMP}`)]);
  const footer = await part("footer", [heading("legal", `Quay ${STAMP}`)]);
  previousDefault = before;
  await setSiteParts(page, {
    header: component(header),
    footer: component(footer),
  });
}

test.afterAll(async ({ browser }) => {
  if (previousDefault === undefined) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await setSiteParts(page, previousDefault);
  } finally {
    await page.close();
  }
});

/** A page of its own, open in the builder. */
async function openPage(page: Page, slug: string): Promise<void> {
  await seed(page);
  const id = await idOf(
    await page.request.post(`${API}/collections/pages/entries`, {
      data: {
        title: `${slug} ${STAMP}`,
        slug: `${slug}-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [heading("intro", "Welcome")],
        },
        status: "published",
      },
    }),
    slug
  );
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
}

/** In through the region's card, "Edit header" or "Edit footer". */
async function editRegion(
  page: Page,
  area: "header" | "footer"
): Promise<void> {
  await (await canvasRoot(page)).locator(`[data-nx-region="${area}"]`).click();
  await page
    .getByRole("complementary")
    .getByRole("region", {
      name: area === "header" ? "Site header" : "Site footer",
    })
    .getByRole("button", { name: `Edit ${area}` })
    .click();
  await expect(page.locator(".nx-region-bar")).toBeVisible();
}

/** The region's Save and Publish in the top bar. */
function pair(
  page: Page,
  area: "header" | "footer"
): { save: Locator; publish: Locator } {
  const group = page.locator(`[data-region-save="${area}"]`);
  return {
    save: group.locator('[data-action="save"]'),
    publish: group.locator('[data-action="publish"]'),
  };
}

/** The region's heading, changed through the inspector. */
async function rename(page: Page, id: string, to: string): Promise<void> {
  await clickBlock(page, id);
  const text = page
    .getByRole("complementary")
    .getByRole("textbox", { name: "Text" });
  await replaceWords(text, to);
  await text.press("Tab");
}

for (const [area, id] of [
  ["header", "brand"],
  ["footer", "legal"],
] as const) {
  test(`the ${area}'s Save reads Saving…, then ✓ Saved, and Save ${area} again after an edit`, async ({
    page,
  }) => {
    await openPage(page, `save-states-${area}`);
    await editRegion(page, area);
    const { save, publish } = pair(page, area);

    // Nothing unsaved yet: a quiet ✓ Saved, still in the Tab order, and
    // Published while the live region matches.
    await expect(save).toHaveText("Saved");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(publish).toHaveText("Published");

    await rename(page, id, `Edited ${area} ${STAMP}`);
    await expect(save).toHaveText(`Save ${area}`);
    await expect(publish).toHaveText(`Publish ${area}`);

    // The store is held on its way, so "Saving…" can be read before it
    // lands; then a quiet ✓ Saved.
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const STORE = "**/admin/api/collections/components/entries/**";
    await page.route(STORE, async route => {
      if (route.request().method() !== "GET") await held;
      await route.continue();
    });
    await save.click();
    await expect(save).toHaveText("Saving…");
    release();
    // Removed once each request it holds has gone on: a removal that left
    // one waiting would hand it on first, and its own continue would fail.
    await page.unrouteAll({ behavior: "wait" });
    await expect(save).toHaveText("Saved", { timeout: 30_000 });
    await expect(
      page
        .locator("[data-sonner-toast]")
        .filter({ hasText: `The ${area} is saved as a draft.` })
    ).toBeVisible();

    await rename(page, id, `Edited again ${area} ${STAMP}`);
    await expect(save).toHaveText(`Save ${area}`);
  });
}
