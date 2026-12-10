/**
 * The forms a spec file makes, deleted once its last test has run.
 *
 * Every spec shares one site, and so one forms list: the Form block's picker
 * draws all of it, and the Forms screen lists it. A form a file leaves behind
 * stays in that list for every file after it, and the suite's files make a
 * score of them, so a picker once short enough to show whole needed scrolling,
 * and a spec choosing its own form from the foot of it met the list's scroll
 * button over the option instead (`form-pick-a-form.spec.ts`). Each file that
 * makes a form hands it here, and its forms go when the file ends.
 *
 * Deleted as the suite's seeded user, whose session outlives each file's own
 * account, and asserted: a refused delete would leave the form for every later
 * file to meet. A form a test already deleted itself is gone, and its 404 is
 * what was meant.
 *
 * @module support/made-forms
 */
import { expect } from "@playwright/test";

import { keepSessionFresh, STORAGE_STATE } from "./session.mjs";
import { test } from "./test";

/** Where a form's entry is, in the admin's API. */
const FORM_ENTRIES = "/admin/api/collections/forms/entries";

/** The forms a file made, which go when it ends. */
export interface MadeForms {
  /** A form the file made, by its id. */
  add(id: string): void;
  /** A form the file made in the admin, by the address of its editor. */
  addFromUrl(url: string): void;
}

/**
 * Deletes the forms this file makes once its last test has run. Called once,
 * at the top of the file, so its `afterAll` is the file's own.
 */
export function deleteFormsAfterThisFile(): MadeForms {
  const ids = new Set<string>();
  test.afterAll(async ({ playwright }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined || ids.size === 0) return;
    await keepSessionFresh(baseURL);
    const api = await playwright.request.newContext({
      baseURL,
      storageState: STORAGE_STATE,
    });
    try {
      for (const id of ids) {
        const removed = await api.delete(
          `${FORM_ENTRIES}/${encodeURIComponent(id)}`
        );
        expect(
          removed.ok() || removed.status() === 404,
          `deleting the form ${id}: ${removed.status()}`
        ).toBe(true);
      }
    } finally {
      await api.dispose();
    }
    ids.clear();
  });
  return {
    add: id => ids.add(id),
    addFromUrl: url => {
      const id = new URL(url).pathname.match(
        /\/collections\/forms\/(?:edit\/)?([^/?#]+)/
      )?.[1];
      if (id === undefined || id === "create") {
        throw new Error(`[e2e] No form's address: ${url}`);
      }
      ids.add(decodeURIComponent(id));
    },
  };
}
