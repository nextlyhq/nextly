/**
 * A collection and a Single removed from code are still listed in the admin,
 * marked as removed, and their screens name them, say they are no longer in
 * the configuration and give the next step for where their retirement stands:
 *
 * - their tables kept and no migration dropping them: `nextly migrate:create`,
 *   then `nextly migrate`;
 * - a written drop not yet applied: `nextly migrate`, naming the file;
 * - half-retired (an applied migration dropped the main table, the registry
 *   row remains): an earlier release left it part-retired, and `nextly prune`;
 * - an attempt to apply the drop that stopped part way: `nextly
 *   migrate:resolve`, naming the file;
 * - an applied drop whose retirement is not finished: `nextly migrate`, naming
 *   the file;
 * - the main table lost outside a migration, with no drop written and with one
 *   not applied: `nextly migrate:status`, and no other step.
 *
 * Each state is checked on the navigation, the list screen and the edit
 * screen, for a collection and a Single, and the edit screens offer nothing
 * that would write. Only a browser shows this whole: the mark, the notice and
 * the withheld controls are drawn by different components from the server's
 * answer.
 *
 * The removed entities are staged in the suite's database
 * (`support/removed-from-code.ts`), as a deploy of an edited configuration
 * leaves them.
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./support/test";
import { STORAGE_STATE } from "../global-setup";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  keepsTables,
  REMOVED_STATES,
  stageRemovedEntities,
  stepFor,
  unstageRemovedEntities,
  type StagedRun,
  type StagedState,
} from "./support/removed-from-code";

// Registry rows and migration files are the schema's shared state.
test.describe.configure({ mode: "serial", lock: [LOCK.schema] });

// Unique to this attempt: a retry runs `beforeAll` again.
const RUN = Date.now().toString(36);

let staged: StagedRun | undefined;

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  try {
    staged = await stageRemovedEntities(admin, RUN);
  } finally {
    await admin.dispose();
  }
});

test.afterAll(async () => {
  await unstageRemovedEntities(staged);
});

const NOT_IN_CONFIGURATION = "is no longer in the configuration";

function stateOf(state: StagedState["state"]): StagedState {
  const found = staged?.states.find(s => s.state === state);
  if (found === undefined) throw new Error(`[e2e] ${state} was not staged`);
  return found;
}

/** The notice on the screen, waited for before anything is read from it. */
async function expectNotice(
  page: Page,
  staged: StagedState,
  entity: StagedState["collection"] | StagedState["single"]
): Promise<void> {
  const notice = page.getByTestId("removed-from-code-notice").first();
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText(
    `“${entity.label}” ${NOT_IN_CONFIGURATION}`
  );
  await expect(notice).toContainText(stepFor(staged, entity));
  if (staged.state === "lost" || staged.state === "lostpending") {
    // Applying a written drop would fail on the missing table, so the notice
    // names neither it nor any other step.
    await expect(notice.locator("code")).toHaveText([
      "npx nextly migrate:status",
    ]);
  }
}

/** Nothing on an editor that would write: no leading action, no save. */
async function expectNoWrites(page: Page): Promise<void> {
  await expect(page.locator('[data-primary="true"]')).toHaveCount(0);
  await expect(page.locator('[data-action="save"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^publish/i })).toHaveCount(0);
}

for (const state of REMOVED_STATES) {
  test.describe(`removed from code, ${state}`, () => {
    test("the collection is marked in the navigation, with its step", async ({
      page,
    }) => {
      const { collection } = stateOf(state);
      await gotoAdmin(page, `/collections/${collection.slug}`);
      const link = contentPanel(page).getByRole("link", {
        name: collection.label,
        exact: true,
      });
      await expect(link).toBeVisible({ timeout: 30_000 });
      // The mark itself, not the label: a staged label may hold the word.
      await expect(link.getByTestId("removed-from-code-mark")).toHaveText(
        "Removed"
      );
      await expect(link).toHaveAccessibleDescription(
        new RegExp(escape(stepFor(stateOf(state), collection)))
      );
    });

    test("the collection's list names it and its step, and offers no New", async ({
      page,
    }) => {
      const staged = stateOf(state);
      await gotoAdmin(page, `/collections/${staged.collection.slug}`);
      await expectNotice(page, staged, staged.collection);
      await expect(page.getByRole("button", { name: /^new /i })).toHaveCount(0);
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      if (keepsTables(state)) {
        // Its entry is still listed: reads are served while the table exists.
        // Named exactly: the row's actions cell is named for the row too
        // ("Actions for Removed tag …").
        await expect(
          page.getByRole("cell", { name: `Removed tag ${RUN}`, exact: true })
        ).toBeVisible();
      } else {
        // Nothing to list, so the screen gives the way out.
        await expect(
          page.locator("main").getByRole("link", { name: /back to/i })
        ).toBeVisible();
      }
    });

    test("the collection's edit screen names it and its step, and offers nothing that writes", async ({
      page,
    }) => {
      const staged = stateOf(state);
      await gotoAdmin(
        page,
        `/collections/${staged.collection.slug}/${staged.collection.entryId}`
      );
      await expectNotice(page, staged, staged.collection);
      await expectNoWrites(page);
      if (keepsTables(state)) {
        await expect(
          page.locator("main").getByRole("textbox").first()
        ).not.toBeEditable();
      }
    });

    test("the Single is marked in the navigation, with its step", async ({
      page,
    }) => {
      const staged = stateOf(state);
      await gotoAdmin(page, "/singles");
      const link = contentPanel(page).getByRole("link", {
        name: staged.single.label,
        exact: true,
      });
      await expect(link).toBeVisible({ timeout: 30_000 });
      // The mark itself, not the label: a staged label may hold the word.
      await expect(link.getByTestId("removed-from-code-mark")).toHaveText(
        "Removed"
      );
      await expect(link).toHaveAccessibleDescription(
        new RegExp(escape(stepFor(staged, staged.single)))
      );
      // The Singles list marks it too, but that list is the Schema Builder's,
      // which a production build does not serve: it is checked on the dev
      // server, in removed-from-code-singles-list.spec.ts.
    });

    test("the Single's edit screen names it and its step, and offers nothing that writes", async ({
      page,
    }) => {
      const staged = stateOf(state);
      await gotoAdmin(page, `/singles/${staged.single.slug}`);
      await expectNotice(page, staged, staged.single);
      await expectNoWrites(page);
      if (keepsTables(state)) {
        // The editor itself, read-only: a screen that failed to read the
        // document offers nothing that writes either.
        const field = page.locator("main").getByRole("textbox").first();
        await expect(field).toBeVisible();
        await expect(field).not.toBeEditable();
      }
    });
  });
}

/** The sidebar's Content panel, where the collections and Singles are listed. */
function contentPanel(page: Page) {
  return page
    .getByRole("complementary")
    .filter({ has: page.getByRole("navigation", { name: "Content" }) });
}

/** `text` as a literal in a regular expression. */
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
