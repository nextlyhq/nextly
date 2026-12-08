/**
 * Adding several documents from inside a release, in a real browser: the
 * picker opens as a sheet from the right with the release beside it (the
 * whole width of a phone), narrows by collection chips, lists documents
 * across collections, adds the selection in one action, and, for documents
 * going live, offers the documents they link to that are not published,
 * before it closes.
 *
 * Each test writes documents and releases of its own, named with a stamp, and
 * cancels the releases it made. The linked-documents tests share one
 * collection, made once for them through the Schema Builder's own call, which
 * a production build refuses, so this runs on the dev server (`DEV_SPECS` in
 * `playwright.config.ts`). The picker and its linked-documents screen are
 * checked with axe, and the picker gives focus back when it closes.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { STORAGE_STATE } from "../global-setup";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { cancel, membersOf, ok, post } from "./support/releases-api";
import { LOCK } from "./support/locks";
import { removeMigrationsOf } from "./support/runtime-collection";
import { test } from "./support/test";

const API = "/admin/api";

/** A stamp of this test's own. */
const stamped = (): string =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** A draft release with nothing in it yet. */
async function emptyRelease(page: Page, title: string): Promise<string> {
  const { item } = await ok<{ item: { id: string } }>(
    await page.request.post(`${API}/releases`, { data: { title } })
  );
  return item.id;
}

/** An author, created as a draft: never published. */
async function author(page: Page, title: string): Promise<string> {
  const { item } = await ok<{ item: { id: string } }>(
    await page.request.post(`${API}/collections/authors/entries`, {
      data: { title },
    })
  );
  return item.id;
}

/**
 * A collection with a Draft/Published lifecycle and a link to an author, made
 * at runtime as the Schema Builder makes one.
 */
async function piecesLinkingAuthors(
  api: APIRequestContext,
  slug: string
): Promise<void> {
  await ok(
    await api.post(`${API}/collections`, {
      data: {
        name: slug,
        labels: { singular: "Piece", plural: "Pieces" },
        status: true,
        fields: [
          {
            name: "writer",
            type: "relationship",
            options: { relationType: "manyToOne", target: "authors" },
          },
        ],
      },
    })
  );
}

/** An entry of the pieces collection `slug`, linking `authorId`. */
async function pieceLinking(
  page: Page,
  slug: string,
  title: string,
  authorId: string
): Promise<string> {
  const { item } = await ok<{ item: { id: string } }>(
    await page.request.post(`${API}/collections/${slug}/entries`, {
      data: { title, writer: authorId },
    })
  );
  return item.id;
}

/** Opens Add documents on a release's page, narrowed to this test's stamp. */
async function openPicker(page: Page, releaseId: string, stamp: string) {
  await gotoAdmin(page, `/releases/${releaseId}`);
  // The Documents header's button: an empty release offers a second one in
  // its empty state, below it.
  await page.getByRole("button", { name: "Add documents" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Find a document").fill(stamp);
  return dialog;
}

test.beforeEach(async ({ page }) => {
  // Each test writes documents and releases of its own, and the first reads of the dev server
  // compile on demand: more than the default allows.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("holds focus while open, gives it back on Escape, and passes axe", async ({
  page,
}) => {
  const stamp = stamped();
  await post(page, `${stamp}-a`);
  const releaseId = await emptyRelease(page, `Picker a11y ${stamp}`);
  try {
    await gotoAdmin(page, `/releases/${releaseId}`);
    // The Documents header's button: this release is empty, so its empty
    // state offers a second Add documents below it.
    const opener = page.getByRole("button", { name: "Add documents" }).first();
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Find a document")).toBeVisible();
    // Focus is inside the picker, not left on the page behind it.
    await expect
      .poll(() =>
        dialog.evaluate(element => element.contains(document.activeElement))
      )
      .toBe(true);
    await dialog.getByLabel("Find a document").fill(stamp);
    await expect(
      dialog.getByRole("checkbox", { name: `Release e2e ${stamp}-a` })
    ).toBeVisible();
    await expectNoAxeViolations(page, { include: '[role="dialog"]' });

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally {
    await cancel(page, releaseId).catch(() => undefined);
  }
});

/** The picker's box on the page, once it has finished sliding in. */
async function settledBox(dialog: Locator) {
  // The sheet slides in from the right, so its box is read once it stops.
  let last = "";
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      const now = JSON.stringify(box);
      const settled = box !== null && now === last;
      last = now;
      return settled;
    })
    .toBe(true);
  const box = await dialog.boundingBox();
  if (box === null) throw new Error("The picker has no box on the page.");
  return box;
}

test("opens as a sheet from the right with the release beside it, narrows by chip, and adds two", async ({
  page,
}) => {
  const stamp = stamped();
  const first = await post(page, `${stamp}-a`);
  // Published, then edited without a status, which stores a working draft
  // over the live post: it has changes not live yet, so it reads Changed.
  const { item: published } = await ok<{ item: { id: string } }>(
    await page.request.post(`${API}/collections/posts/entries`, {
      data: {
        title: `Release e2e ${stamp}-b`,
        slug: `release-e2e-${stamp}-b`,
        status: "published",
      },
    })
  );
  const second = published.id;
  // An update says which version it changes, or is refused as unversioned.
  const stored = await ok<{ _rev?: unknown; item?: { _rev?: unknown } }>(
    await page.request.get(
      `${API}/collections/posts/entries/${second}?status=all`
    )
  );
  await ok(
    await page.request.patch(`${API}/collections/posts/entries/${second}`, {
      data: {
        excerpt: `Edited ${stamp}`,
        _rev: stored.item?._rev ?? stored._rev,
      },
    })
  );
  await author(page, `Release e2e author ${stamp}`);
  const title = `Sheet ${stamp}`;
  const releaseId = await emptyRelease(page, title);
  try {
    const dialog = await openPicker(page, releaseId, stamp);
    // About 560 px wide, against the window's right edge, with the release's
    // own heading still on screen to its left.
    const box = await settledBox(dialog);
    expect(box.width).toBeGreaterThan(540);
    expect(box.width).toBeLessThan(580);
    expect(Math.round(box.x + box.width)).toBe(1440);
    const heading = page.locator("h1", { hasText: title });
    await expect(heading).toBeVisible();
    const headingBox = await heading.boundingBox();
    expect(headingBox).not.toBeNull();
    expect(headingBox!.x + Math.min(headingBox!.width, 100)).toBeLessThan(
      box.x
    );

    // The Posts chip leaves only posts, each with its state in words.
    const chips = dialog.getByRole("group", { name: "Collection" });
    await expect(
      chips.getByRole("button", { name: "All collections" })
    ).toHaveAttribute("aria-pressed", "true");
    await chips.getByRole("button", { name: "Posts", exact: true }).click();
    await expect(
      chips.getByRole("button", { name: "Posts", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      dialog.getByRole("checkbox", { name: `Release e2e author ${stamp}` })
    ).toHaveCount(0);
    const rows = dialog.getByRole("list", { name: "Documents" });
    await expect(rows.getByRole("listitem")).toHaveCount(2);
    const stateOf = (name: string) =>
      rows
        .getByRole("listitem")
        .filter({ has: page.getByRole("checkbox", { name }) })
        // The badge itself, "badge" or "badge.<status>", not the dot inside
        // a status badge ("badge-dot").
        .locator('[data-slot="badge"], [data-slot^="badge."]');
    await expect(stateOf(`Release e2e ${stamp}-a`)).toHaveText("Draft");
    await expect(stateOf(`Release e2e ${stamp}-b`)).toHaveText("Changed");
    await expectNoAxeViolations(page, { include: '[role="dialog"]' });

    await dialog
      .getByRole("checkbox", { name: `Release e2e ${stamp}-a` })
      .click();
    await dialog
      .getByRole("checkbox", { name: `Release e2e ${stamp}-b` })
      .click();
    await dialog.getByRole("button", { name: "Add 2 documents" }).click();
    await expect(dialog).toHaveCount(0);

    const members = await membersOf(page, releaseId);
    expect(members.map(member => member.entryId).sort()).toEqual(
      [first, second].sort()
    );
  } finally {
    await cancel(page, releaseId).catch(() => undefined);
  }
});

test("fills a phone's width", async ({ page }) => {
  const stamp = stamped();
  await post(page, `${stamp}-a`);
  const releaseId = await emptyRelease(page, `Phone ${stamp}`);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    const dialog = await openPicker(page, releaseId, stamp);
    const box = await settledBox(dialog);
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(390);
    await expect(
      dialog.getByRole("checkbox", { name: `Release e2e ${stamp}-a` })
    ).toBeVisible();
    await expectNoAxeViolations(page, { include: '[role="dialog"]' });
  } finally {
    await cancel(page, releaseId).catch(() => undefined);
  }
});

test("adds three documents from two collections in one action", async ({
  page,
}) => {
  const stamp = stamped();
  const first = await post(page, `${stamp}-a`);
  const second = await post(page, `${stamp}-b`);
  const writer = await author(page, `Release e2e author ${stamp}`);
  const releaseId = await emptyRelease(page, `Batch ${stamp}`);
  try {
    const dialog = await openPicker(page, releaseId, stamp);
    await dialog
      .getByRole("checkbox", { name: `Release e2e ${stamp}-a` })
      .click();
    await dialog
      .getByRole("checkbox", { name: `Release e2e ${stamp}-b` })
      .click();
    await dialog
      .getByRole("checkbox", { name: `Release e2e author ${stamp}` })
      .click();

    const answered = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith(
        `/releases/${releaseId}/members/batch`
      )
    );
    await dialog.getByRole("button", { name: "Add 3 documents" }).click();
    const response = await answered;
    expect(response.ok(), await response.text()).toBe(true);
    await expect(dialog).toHaveCount(0);

    const members = await membersOf(page, releaseId);
    expect(members.map(member => member.entryId).sort()).toEqual(
      [first, second, writer].sort()
    );
    expect(members.every(member => member.action === "publish")).toBe(true);
  } finally {
    await cancel(page, releaseId).catch(() => undefined);
  }
});

test.describe("the linked documents offered next", () => {
  // The describe makes a collection at runtime, which writes migration files and the schema.
  test.describe.configure({ lock: [LOCK.authorsLanguages, LOCK.schema] });

  // One collection for the describe, not one per test: making one, and
  // removing its migrations after, each write files the dev server reloads
  // on, and a page opened during those reloads waits on them. Each test then
  // writes only entries of its own.
  const slug = `pieces-${stamped().replace(/[^a-z0-9]/g, "")}`;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: STORAGE_STATE,
    });
    try {
      await piecesLinkingAuthors(api, slug);
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async () => {
    await removeMigrationsOf(slug);
  });

  test("offers an unpublished author of a piece going live, and adds it", async ({
    page,
  }) => {
    const stamp = stamped();
    const writer = await author(page, `Linked author ${stamp}`);
    const piece = await pieceLinking(page, slug, `Piece ${stamp}`, writer);
    const releaseId = await emptyRelease(page, `Linked ${stamp}`);
    try {
      const dialog = await openPicker(page, releaseId, `Piece ${stamp}`);
      await dialog.getByRole("checkbox", { name: `Piece ${stamp}` }).click();
      await dialog.getByRole("button", { name: "Add 1 document" }).click();

      await expect(
        dialog.getByRole("heading", {
          name: "Linked documents that won’t be live",
        })
      ).toBeVisible();
      await expect(dialog).toContainText(`Linked author ${stamp}`);
      await expectNoAxeViolations(page, { include: '[role="dialog"]' });
      await dialog.getByRole("button", { name: "Add 1 document" }).click();
      await expect(dialog).toHaveCount(0);

      const members = await membersOf(page, releaseId);
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ entryId: piece, action: "publish" }),
          expect.objectContaining({ entryId: writer, action: "publish" }),
        ])
      );
      expect(members).toHaveLength(2);
    } finally {
      await cancel(page, releaseId).catch(() => undefined);
    }
  });

  test("adds nothing more on Not now", async ({ page }) => {
    const stamp = stamped();
    const writer = await author(page, `Linked author ${stamp}`);
    const piece = await pieceLinking(page, slug, `Piece ${stamp}`, writer);
    const releaseId = await emptyRelease(page, `Not now ${stamp}`);
    try {
      const dialog = await openPicker(page, releaseId, `Piece ${stamp}`);
      await dialog.getByRole("checkbox", { name: `Piece ${stamp}` }).click();
      await dialog.getByRole("button", { name: "Add 1 document" }).click();
      await dialog.getByRole("button", { name: "Not now" }).click();
      await expect(dialog).toHaveCount(0);

      expect(await membersOf(page, releaseId)).toEqual([
        expect.objectContaining({ entryId: piece, action: "publish" }),
      ]);
    } finally {
      await cancel(page, releaseId).catch(() => undefined);
    }
  });

  test("offers nothing for a piece added to come down", async ({ page }) => {
    const stamp = stamped();
    const writer = await author(page, `Linked author ${stamp}`);
    const piece = await pieceLinking(page, slug, `Piece ${stamp}`, writer);
    const releaseId = await emptyRelease(page, `Down ${stamp}`);
    try {
      const dialog = await openPicker(page, releaseId, `Piece ${stamp}`);
      await dialog.getByRole("radio", { name: "Comes down" }).click();
      await dialog.getByRole("checkbox", { name: `Piece ${stamp}` }).click();
      await dialog.getByRole("button", { name: "Add 1 document" }).click();
      await expect(dialog).toHaveCount(0);

      expect(await membersOf(page, releaseId)).toEqual([
        expect.objectContaining({ entryId: piece, action: "unpublish" }),
      ]);
    } finally {
      await cancel(page, releaseId).catch(() => undefined);
    }
  });
});
