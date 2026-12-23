import { describe, expect, it } from "vitest";

import {
  SAVE_FIRST,
  discardSharedChangesDescription,
  fieldLabelIn,
  sharedEditsPendingMessage,
  sharedChangesDiscardedMessage,
  sharedChangesKeptOf,
  sharedDiscardOfferOf,
} from "../shared-changes-copy";

const labelOf = (name: string): string =>
  ({ price: "Price", slug: "Slug", gallery: "Gallery", title: "Title" })[
    name
  ] ?? name;

describe("what the editor's read says about shared changes", () => {
  it("is nothing without the pending signal", () => {
    expect(sharedChangesKeptOf({})).toBeNull();
    expect(sharedChangesKeptOf({ _sharedChangesPending: false })).toBeNull();
    // The kept-whole key alone is no signal.
    expect(sharedChangesKeptOf({ _sharedChangesKeptWhole: true })).toBeNull();
    expect(sharedChangesKeptOf(null)).toBeNull();
  });

  it("tells the two layouts apart", () => {
    expect(
      sharedChangesKeptOf({
        _sharedChangesPending: true,
        _sharedChangesKeptWhole: true,
      })
    ).toBe("whole");
    expect(sharedChangesKeptOf({ _sharedChangesPending: true })).toBe(
      "by-part"
    );
  });
});

describe("what the confirmation promises", () => {
  it("kept whole, resets this language's held shared values only", () => {
    expect(discardSharedChangesDescription("whole", "French")).toBe(
      "Resets the shared fields you can edit in French's pending change back to their live values. Its other changes stay."
    );
  });

  it("kept by part, warns that other languages' shared saves go too", () => {
    expect(discardSharedChangesDescription("by-part", "French")).toContain(
      "Discards the shared changes you can edit, including ones saved from other languages."
    );
  });
});

describe("what the editor is told the discard did", () => {
  it("names the fields put back and each kept field with why", () => {
    expect(
      sharedChangesDiscardedMessage(
        {
          discarded: ["price", "title"],
          kept: [
            { field: "slug", reason: "may-not-write" },
            { field: "gallery", reason: "copy-by-hand" },
          ],
        },
        labelOf
      )
    ).toBe(
      "Put back the live Price and Title. Kept Slug (you can't edit this field) and Gallery (kept per language)."
    );
  });

  it("counts the fields the caller may not view", () => {
    expect(
      sharedChangesDiscardedMessage(
        {
          discarded: ["price"],
          hiddenDiscarded: 2,
          kept: [],
          hiddenKept: 1,
        },
        labelOf
      )
    ).toBe(
      "Put back the live Price and 2 fields you can't view. Kept 1 field you can't view."
    );
  });

  it("says so when there was nothing to discard", () => {
    expect(
      sharedChangesDiscardedMessage({ discarded: [], kept: [] }, labelOf)
    ).toBe("There were no shared changes to discard.");
  });
});

describe("what the editor offers the publish dialog", () => {
  it("offers the discard to an author who may save, with nothing unsaved", () => {
    expect(
      sharedDiscardOfferOf({ pending: true, mayDiscard: true, unsaved: false })
    ).toEqual({ offered: true });
  });

  it("says why it waits while unsaved edits hold it", () => {
    expect(
      sharedDiscardOfferOf({ pending: true, mayDiscard: true, unsaved: true })
    ).toEqual({ offered: false, reason: SAVE_FIRST });
  });

  it("offers nothing to an author who may not save, or with no shared changes", () => {
    expect(
      sharedDiscardOfferOf({ pending: true, mayDiscard: false, unsaved: false })
    ).toBeUndefined();
    expect(
      sharedDiscardOfferOf({ pending: false, mayDiscard: true, unsaved: false })
    ).toBeUndefined();
  });
});

describe("what the publish dialog says of a refusal over shared changes", () => {
  it("names the language and the fields, by label", () => {
    expect(
      sharedEditsPendingMessage({ language: "French", fields: ["Price"] })
    ).toBe(
      "Shared changes from French are waiting to be published: Price. Publish French with Shared fields, or discard the shared changes."
    );
    expect(
      sharedEditsPendingMessage({
        language: "French",
        fields: ["Price", "Slug", "Gallery"],
      })
    ).toContain(": Price, Slug and Gallery.");
  });

  it("says it without the fields or the language where none are known", () => {
    expect(sharedEditsPendingMessage({ fields: [] })).toBe(
      "Shared changes are waiting to be published. Publish with Shared fields, or discard the shared changes."
    );
  });

  it("names a field by its label, and by its name where it has none", () => {
    const labelOf = fieldLabelIn([
      { name: "price", label: "Price" },
      { name: "slug", label: "" },
    ]);
    expect(labelOf("price")).toBe("Price");
    expect(labelOf("slug")).toBe("slug");
    expect(labelOf("gallery")).toBe("gallery");
  });
});
