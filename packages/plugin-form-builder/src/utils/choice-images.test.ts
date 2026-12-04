/**
 * The media items a form's choices name by id, for the media library's
 * record of where each item is used.
 */
import { describe, expect, it } from "vitest";

import { choiceImageReferences } from "./choice-images";

describe("a form's choice images", () => {
  it("names each choice's image, by the keys it sits under in the stored fields", () => {
    expect(
      choiceImageReferences([
        {
          type: "radio",
          name: "colour",
          options: [
            { label: "Red", value: "red", image: "m-red" },
            { label: "Blue", value: "blue" },
          ],
        },
        { type: "text", name: "note" },
        {
          type: "select",
          name: "extras",
          options: [{ label: "Milk", value: "milk", image: "m-milk" }],
        },
      ])
    ).toEqual([
      { path: "options.image", mediaId: "m-red" },
      { path: "options.image", mediaId: "m-milk" },
    ]);
  });

  it("names nothing for a value that isn't a list of fields", () => {
    expect(choiceImageReferences(null)).toEqual([]);
    expect(choiceImageReferences({ options: [{ image: "m" }] })).toEqual([]);
    expect(
      choiceImageReferences([{ name: "a", options: [{ image: "" }, "x"] }])
    ).toEqual([]);
  });
});
