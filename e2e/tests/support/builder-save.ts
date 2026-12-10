/**
 * When a Schema Builder save has landed, for a spec that reads what it stored.
 *
 * A save is a preview, then an apply or a settings write, and the editor marks
 * its changes saved only once the last of them has answered. Reading the
 * stored schema before that races the save: on the dev server late in a run,
 * with every earlier spec's migrations in the folder, a save takes several
 * seconds, and a read polled from the click for the assertion's default five
 * seconds gave up while the save was still on its way. So a spec waits for the
 * editor to say the draft is saved, and reads after.
 *
 * @module tests/support/builder-save
 */
import { expect, type Page } from "@playwright/test";

/**
 * How long a save may take to land. Bounded by the test's own timeout, it is
 * the limit of the wait, not its length: the wait ends as the editor marks
 * the draft saved.
 */
export const SAVE_LANDS_MS = 20_000;

/**
 * Waits until the editor marks every change saved. A save that applies a
 * schema change marks its fields saved once the apply answers, and its
 * collection's settings write follows: a spec that goes on to change the
 * collection waits for that write's response too (`saveConfirming` in the
 * moves spec).
 */
export async function saveLanded(page: Page): Promise<void> {
  await expect(
    page.getByText("No unsaved changes", { exact: true })
  ).toBeVisible({ timeout: SAVE_LANDS_MS });
}
