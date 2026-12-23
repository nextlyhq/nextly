/**
 * Every icon the AI plugin names for the admin is one the admin draws: its
 * Settings pages' among them. A name the admin lacks is drawn as a generic
 * stand-in, which no other test would notice.
 */
import { iconsTheAdminCannotDraw } from "@nextlyhq/plugin-sdk/testing/admin";
import { describe, expect, it } from "vitest";

import { ai } from "../index";

describe("the AI plugin's icons", () => {
  it("are all ones the admin draws", () => {
    expect(iconsTheAdminCannotDraw(ai())).toEqual([]);
  });
});
