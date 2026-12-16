/**
 * The Schema changes page under Builders in a real admin: a super admin
 * finds a collection they created and a field they added, each in plain
 * words; an admin who is not a super admin finds neither the panel's link
 * nor the page.
 *
 * The collection is made at runtime, under a name of its own for each run,
 * because the playground's own collections are code-first.
 */
import { expect } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import {
  expectOk,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

// Creating a collection changes the schema and the dashboard's cards, as for
// the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

test.use({ viewport: { width: 1440, height: 900 } });

const PAGE = "/admin/builder/schema-changes";

test.describe("the Schema changes page", () => {
  let slug = "";
  let label = "";

  test.beforeEach(() => {
    const tag = uniqueTag();
    slug = `changes_probe_${tag.replace(/\W/g, "_")}`;
    label = `Changes probe ${tag}`;
  });

  test.afterEach(async ({ page }) => {
    await removeRuntimeCollection(page.request, slug);
  });

  test("lists a created collection and an added field, newest first, in plain words", async ({
    page,
  }) => {
    // Its migrations are owed to the run's teardown before the first is
    // written, so the playground keeps no file of this collection after the run.
    await removeMigrationsOf(slug);
    // Made as the Schema Builder makes it: created, then a field added.
    await expectOk(
      await page.request.post("/admin/api/collections", {
        data: {
          name: slug,
          labels: { singular: label, plural: label },
          fields: [],
        },
      }),
      "creating the collection"
    );
    const schema = await page.request.get(
      `/admin/api/collections/schema/${slug}`
    );
    await expectOk(schema, "reading its schema");
    const { schemaVersion } = (await schema.json()) as {
      schemaVersion: number;
    };
    await expectOk(
      await page.request.post(`/admin/api/collections/schema/${slug}/apply`, {
        data: {
          fields: [
            {
              name: "headline",
              type: "text",
              label: "Headline",
              required: false,
              unique: false,
              index: false,
            },
          ],
          confirmed: true,
          schemaVersion,
        },
      }),
      "adding a field"
    );

    await gotoAdmin(page, "/builder/collections");
    const panel = page.getByRole("navigation", { name: "Builders" });
    await panel.getByRole("link", { name: "Schema changes" }).click();
    await expect(page).toHaveURL(new RegExp(`${PAGE}$`));

    const trail = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(trail).toContainText("Builders");
    await expect(trail).toContainText("Schema changes");

    const list = page.getByRole("list", { name: "Schema changes" });
    const rows = list.getByRole("listitem").filter({
      hasText: `${label} collection changed`,
    });
    // One for the create and one for the field, each made in the Builder.
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("in the Schema Builder");
    await expect(rows.last()).toContainText("in the Schema Builder");
    // Newest first: the field, added after the create, starts later, so the
    // two rows drawn the other way round fail this.
    const started = await rows
      .locator("time")
      .evaluateAll(times =>
        times.map(time => Date.parse(time.getAttribute("datetime") ?? ""))
      );
    expect(started).toHaveLength(2);
    expect(started.every(Number.isFinite), JSON.stringify(started)).toBe(true);
    expect(started[0], JSON.stringify(started)).toBeGreaterThan(started[1]);
    await expect(list).not.toContainText("Schema apply");
    await expect(list).not.toContainText("Global");
  });
});

test("is not offered to an admin who is not a super admin, nor opened by its address", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  // What opens the Builders panel's User fields for someone below a super admin.
  const builder = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-settings",
    "read-users",
  ]).finally(() => admin.dispose());
  try {
    const page = await builder.context.newPage();
    await gotoAdmin(page, "/builder/user-fields");
    const panel = page.getByRole("navigation", { name: "Builders" });
    // The control: the panel is drawn for them, with what they may open.
    await expect(
      panel.getByRole("link", { name: "User fields" })
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Schema changes" })
    ).toHaveCount(0);

    await page.goto(PAGE);
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Schema changes" })
    ).toHaveCount(0);
  } finally {
    await builder.context.close();
  }
});
