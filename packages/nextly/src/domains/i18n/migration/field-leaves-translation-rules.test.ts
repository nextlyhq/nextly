/**
 * A field inside a group with no name that leaves translation has its Required and Unique settings
 * cleared in place, inside the group: the group is layout only and its fields are stored on the
 * row, so the first push lays the child out without the settings before the copy runs. The
 * plausible broken walk reads the top-level fields alone, so the child keeps its setting and the
 * first push asks how existing rows fill a required column the copy fills from the default
 * language.
 */
import { describe, expect, it } from "vitest";

import { fieldsWithLeavingSettingsDeferred } from "./archive-preflight";
import type { LeavingFieldLike } from "./field-leaves-translation-rules";

// The group has no name, which the field shapes the rules read do not describe: a stored schema
// holds it.
const oldFields = [
  { name: "headline", type: "text", localized: true },
  {
    type: "group",
    fields: [
      { name: "subtitle", type: "text", localized: true, required: true },
    ],
  },
] as unknown as LeavingFieldLike[];

const newFields = [
  { name: "headline", type: "text", localized: true },
  {
    type: "group",
    fields: [
      { name: "subtitle", type: "text", localized: false, required: true },
    ],
  },
] as unknown as LeavingFieldLike[];

describe("a field inside a group with no name leaving translation", () => {
  it("clears the child's leaving settings in place, and keeps the group", () => {
    const deferred = fieldsWithLeavingSettingsDeferred({
      oldFields,
      newFields,
      wasLocalized: true,
      isLocalized: true,
    });

    // `undefined` is what the walk answers when it changed nothing.
    expect(deferred).toBeDefined();
    const group = deferred?.find(field => "fields" in field);
    expect(group).toBeDefined();
    expect((group as { fields?: LeavingFieldLike[] }).fields).toEqual([
      {
        name: "subtitle",
        type: "text",
        localized: false,
        required: false,
        unique: false,
      },
    ]);
  });
});
