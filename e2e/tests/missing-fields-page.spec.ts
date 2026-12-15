/**
 * The "Missing fields" page in a real admin: a field removed in the Schema
 * Builder leaves the blocks that showed it listed there, the Page Builder's
 * panel gains the item with their number, Disconnect takes a row off the list
 * and the connection off the stored page, keeping what visitors saw, and
 * "Pick another field" opens the editor with that setting's field picker
 * open, where picking one of the entry's other fields and saving takes the
 * last row off too. Blocks inside a group have no Disconnect on the page, so
 * their row's Open is followed to the editor and the connection removed there.
 *
 * The collection is made at runtime, because a field can be removed only from
 * one the Schema Builder owns. Visitors may not read it, as any collection is
 * until it is opened to them, so its fields are offered as not public.
 *
 * @module tests/missing-fields-page.spec
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  applyFields,
  createEntry,
  createRuntimeCollection,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { storedPageNodes, storedWords } from "./support/stored-page";
import { test } from "./support/test";

// Creating a collection changes the schema and the dashboard's cards, as for
// the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const PLUGIN = "/plugins/nextlyhq-plugin-page-builder";
const REPORT =
  "/admin/api/plugins/@nextlyhq/plugin-page-builder/bindings-to-fix";

const LAYOUT = { name: "layout", type: "blocks", label: "Layout" };
const HEADLINE = { name: "headline", type: "text", label: "Headline" };

/** A heading showing the entry's headline, and `fallback` where it has none. */
const headingReadingHeadline = (id: string, fallback: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: "Its own heading", level: "h2" },
  bindings: { text: { $bind: "headline", fallback } },
});

/** How many missing fields the report lists on one document. */
async function listedOn(
  api: APIRequestContext,
  documentId: string
): Promise<number> {
  const answer = await api.get(REPORT);
  expect(answer.ok(), await answer.text()).toBe(true);
  const { items } = (await answer.json()) as {
    items: { documentId?: string; rows: unknown[] }[];
  };
  return items.find(item => item.documentId === documentId)?.rows.length ?? 0;
}

test("lists a removed field's blocks, disconnects one and connects another to a field that is there", async ({
  page,
}) => {
  test.setTimeout(300_000);
  // A collection name is lowercase letters, digits and underscores.
  const slug = `missing_fields_${Date.now()}`;
  const title = `Launch ${Date.now().toString(36)}`;
  const api = page.request;
  // Signs the first session in, which every call below is made with.
  await gotoAdmin(page, "/");
  try {
    await createRuntimeCollection(api, slug, [HEADLINE, LAYOUT]);
    const id = await createEntry(api, slug, {
      title,
      headline: "Now open",
      layout: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          headingReadingHeadline("first", "First words"),
          headingReadingHeadline("second", "Second words"),
        ],
      },
    });
    // The control: while the field is there, nothing on the page is missing.
    expect(await listedOn(api, id)).toBe(0);

    await applyFields(api, slug, [LAYOUT], [HEADLINE.name]);
    // A read starts the check of every page at most once a minute.
    await expect
      .poll(() => listedOn(api, id), {
        timeout: 120_000,
        intervals: [1_000, 2_000, 5_000],
      })
      .toBe(2);

    // The panel's item, with how many are missing, opens the page.
    await gotoAdmin(page, `${PLUGIN}/overview`);
    const item = page
      .getByTestId("sub-sidebar")
      .getByRole("link", { name: /^Missing fields\b/ });
    // How many it says are missing: this page's two, and any another test left.
    await expect(item).toHaveAccessibleName(/^Missing fields: [1-9]\d*/);
    const counted = Number(
      /\d+/.exec((await item.getAttribute("aria-label")) ?? "")?.[0]
    );
    expect(counted).toBeGreaterThanOrEqual(2);
    await item.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Missing fields" })
    ).toBeVisible();
    const rows = page
      .getByRole("table", { name: "Missing fields" })
      .getByRole("row")
      .filter({ hasText: title });
    await expect(rows).toHaveCount(2);
    const first = rows.filter({ hasText: "First words" });
    const second = rows.filter({ hasText: "Second words" });
    await expect(first).toContainText("has no field “headline”");

    // Disconnecting one leaves the other, with focus on its first action.
    await first
      .getByRole("button", { name: `Disconnect Heading · Text on ${title}` })
      .click();
    await expect(rows).toHaveCount(1);
    await expect(
      page.getByRole("status").filter({ hasText: "Disconnected." })
    ).toBeVisible();
    await expect(
      second.getByRole("link", {
        name: `Open Heading · Text on ${title} in the editor`,
      })
    ).toBeFocused();
    // The panel's number follows once the page is judged again, with nothing
    // else pressed or focused.
    await expect(item).toHaveAccessibleName(
      new RegExp(`^Missing fields: ${String(counted - 1)}\\b`),
      { timeout: 60_000 }
    );
    // Stored: what visitors saw in the one's place, the other untouched.
    const [one, other] = (await storedPageNodes(
      api,
      `/admin/api/collections/${slug}/entries`,
      id,
      "layout"
    )) as {
      props: { text: unknown };
      bindings?: { text?: unknown };
    }[];
    expect(one?.bindings?.text).toBeUndefined();
    expect(one?.props.text).toBe("First words");
    expect(other?.bindings?.text).toMatchObject({ $bind: "headline" });

    // The other's "Pick another field" opens the editor on that heading,
    // with the fields to choose from already showing.
    await second
      .getByRole("link", {
        name: `Pick another field for Heading · Text on ${title}`,
      })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/${slug}/${id}/builder\\?`)
    );
    const picker = page.getByRole("listbox", { name: "Fields for Text" });
    await expect(picker).toBeVisible({ timeout: 90_000 });
    await expect(
      page.getByRole("combobox", { name: "Find a field" })
    ).toBeFocused();

    // The entry's own fields are there to choose, though visitors can't read
    // them: picking its title and saving connects the heading to it.
    await picker
      .getByRole("group", { name: "This runtime page" })
      .getByRole("option", { name: /^Title\b.*Not public$/ })
      .click();
    await expect(
      page.getByRole("button", { name: /^Text: connected to Title of this / })
    ).toBeVisible();
    await pressSave(page);
    await expect
      .poll(
        async () => {
          const nodes = (await storedPageNodes(
            api,
            `/admin/api/collections/${slug}/entries`,
            id,
            "layout"
          )) as { bindings?: { text?: { $bind?: unknown } } }[];
          return nodes[1]?.bindings?.text?.$bind;
        },
        { timeout: 30_000 }
      )
      .toBe("title");

    // Nothing on the page is missing now, so its last row is gone, and the
    // panel's item with it.
    await expect
      .poll(() => listedOn(api, id), {
        timeout: 60_000,
        intervals: [1_000, 2_000, 5_000],
      })
      .toBe(0);
    await gotoAdmin(page, `${PLUGIN}/bindings-to-fix`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Missing fields" })
    ).toBeVisible();
    await expect(rows).toHaveCount(0);
    if (counted === 2) {
      await expect(item).toHaveCount(0, { timeout: 60_000 });
    } else {
      await expect(item).toHaveAccessibleName(
        new RegExp(`^Missing fields: ${String(counted - 2)}\\b`),
        { timeout: 60_000 }
      );
    }
  } finally {
    await removeRuntimeCollection(api, slug);
  }
});

/** The heading stored in the group's own blocks field. */
async function storedGroupHeading(
  api: APIRequestContext,
  slug: string,
  id: string
): Promise<{ text: string; connected: boolean } | undefined> {
  const answer = await api.get(
    `/admin/api/collections/${slug}/entries/${id}?status=all&draft=true`
  );
  expect(answer.ok(), await answer.text()).toBe(true);
  const { hero } = (await answer.json()) as {
    hero?: {
      body?: {
        nodes?: { props: { text: unknown }; bindings?: { text?: unknown } }[];
      };
    };
  };
  const node = hero?.body?.nodes?.[0];
  return node === undefined
    ? undefined
    : {
        text: storedWords(node.props.text),
        connected: node.bindings?.text !== undefined,
      };
}

test("sends a block inside a group to the editor, where its connection is removed", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const slug = `missing_grouped_${Date.now()}`;
  const title = `Grouped ${Date.now().toString(36)}`;
  const hero = {
    name: "hero",
    type: "group",
    label: "Hero",
    fields: [{ name: "body", type: "blocks", label: "Hero body" }],
  };
  const api = page.request;
  await gotoAdmin(page, "/");
  try {
    await createRuntimeCollection(api, slug, [HEADLINE, hero]);
    const id = await createEntry(api, slug, {
      title,
      headline: "Now open",
      hero: {
        body: {
          formatVersion: 1,
          kind: "page",
          nodes: [headingReadingHeadline("grouped", "Grouped words")],
        },
      },
    });
    await applyFields(api, slug, [hero], [HEADLINE.name]);
    await expect
      .poll(() => listedOn(api, id), {
        timeout: 120_000,
        intervals: [1_000, 2_000, 5_000],
      })
      .toBe(1);

    await gotoAdmin(page, `${PLUGIN}/bindings-to-fix`);
    const row = page
      .getByRole("table", { name: "Missing fields" })
      .getByRole("row")
      .filter({ hasText: title });
    const open = row.getByRole("link", {
      name: `Open Heading · Text on ${title} in the editor`,
    });
    await expect(open).toBeVisible();
    await expect(row.getByRole("button", { name: /^Disconnect/ })).toHaveCount(
      0
    );
    await open.click();
    await expect(page).toHaveURL(/\/builder\?field=hero\.body\b/);

    const chip = page.getByRole("button", { name: /^Text: connected to / });
    await chip.click({ timeout: 90_000 });
    await page
      .getByRole("menuitem", { name: "Disconnect, keep the text" })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Disconnected." })
    ).toBeVisible({ timeout: 30_000 });
    await pressSave(page);
    // Stored at the group's own path: what visitors saw, and no connection.
    await expect
      .poll(() => storedGroupHeading(api, slug, id), { timeout: 30_000 })
      .toEqual({ text: "Grouped words", connected: false });
    await expect
      .poll(() => listedOn(api, id), {
        timeout: 60_000,
        intervals: [1_000, 2_000, 5_000],
      })
      .toBe(0);
  } finally {
    await removeRuntimeCollection(api, slug);
  }
});
