/**
 * Turning translation off holds each formerly translated field's Required and Unique back for the
 * first push, whatever level the field sits at. The plausible broken derivation reads the
 * top-level fields alone, so a group with no name's child keeps its setting and the push lays its
 * main column out still required before the copy runs.
 */
import { describe, expect, it } from "vitest";

import { translatedSettingsDeferred } from "./collection-schema-apply";

// The group has no name, which the field shapes these read do not describe: a stored schema holds
// it.
const fields = (child: {
  localized: boolean;
  required: boolean;
}): Parameters<typeof translatedSettingsDeferred>[0] =>
  [
    { name: "heading", type: "text" },
    { type: "group", fields: [{ name: "subtitle", type: "text", ...child }] },
  ] as Parameters<typeof translatedSettingsDeferred>[0];

describe("translatedSettingsDeferred", () => {
  it("holds a nameless group's child's settings when translation is turned off", () => {
    const deferred = translatedSettingsDeferred(
      fields({ localized: true, required: true }),
      fields({ localized: false, required: true }),
      true,
      false
    );

    expect(deferred).toEqual([
      { name: "heading", type: "text" },
      {
        type: "group",
        fields: [
          {
            name: "subtitle",
            type: "text",
            localized: false,
            required: false,
            unique: false,
          },
        ],
      },
    ]);
  });

  it("answers undefined when translation is not turned off", () => {
    expect(
      translatedSettingsDeferred(
        fields({ localized: true, required: true }),
        fields({ localized: true, required: true }),
        true,
        true
      )
    ).toBeUndefined();
  });
});
