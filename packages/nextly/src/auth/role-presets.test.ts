/**
 * Emptying the trash removes entries for good, and restoring brings back what
 * a delete took away, so a preset holds the two exactly where it holds
 * `delete`: a role that may not delete an entry may not do either.
 */
import { describe, expect, it } from "vitest";

import { TRASH_ACTIONS } from "../domains/trash/trash-actions";

import { presetGrantsContentAction, PRESET_ROLE_SLUGS } from "./role-presets";

describe("the trash's permissions in the preset roles", () => {
  it("are held where delete is, and nowhere else", () => {
    const holders = (action: string) =>
      PRESET_ROLE_SLUGS.filter(slug => presetGrantsContentAction(slug, action));

    // The control: some presets may delete and some may not.
    expect(holders("delete")).toEqual(["admin", "editor"]);
    expect([...TRASH_ACTIONS].sort()).toEqual(["empty", "restore"]);
    for (const action of TRASH_ACTIONS) {
      expect(holders(action), action).toEqual(holders("delete"));
    }
  });
});
