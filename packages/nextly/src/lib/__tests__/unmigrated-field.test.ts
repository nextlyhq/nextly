/**
 * Which field a refused key of a write names, of those the running configuration declares and the
 * collection's registry row does not hold, and that the answer alone follows from it.
 */
import { describe, expect, it } from "vitest";

import {
  refuseUnknownFields,
  unmigratedFieldAmong,
  writableBodyOf,
} from "../immutable-system-fields";

describe("a field the configuration declares and the registry row lacks", () => {
  const text = (name: string) => ({ name, type: "text" });
  const row = [text("note"), text("cover")];
  const among = (keys: string[], declared: unknown) =>
    unmigratedFieldAmong(keys, "collection", declared, row);

  it("is found by its declared name and its column's, a field in a group with no name included", () => {
    const declared = [...row, { type: "group", fields: [text("metaTitle")] }];
    for (const key of ["metaTitle", "meta_title", "META_TITLE"]) {
      expect(among(["nowhere", key], declared), key).toBe("metaTitle");
    }
    expect(among(["nowhere"], declared)).toBeUndefined();
  });

  it("is none where the configuration declares no such collection, or the row holds every field", () => {
    expect(among(["nowhere"], undefined)).toBeUndefined();
    expect(among(["nowhere"], row)).toBeUndefined();
  });

  it("is none declared by a system column's name, in any spelling", () => {
    for (const name of ["title", "slug", "status", "Title", "created_by"]) {
      const keys = [name, name.toUpperCase()];
      expect(among(keys, [...row, text(name)]), name).toBeUndefined();
    }
  });

  it("is none for a column the row's own field is stored in", () => {
    const declared = [text("note"), text("Cover")];
    expect(among(["Cover"], declared)).toBe("Cover");
    expect(among(["COVER"], declared)).toBeUndefined();
  });

  it("changes what a refused write is answered, and refuses no other", () => {
    const answer = new Error("not migrated");
    const answerFor = () => answer;
    expect(() =>
      writableBodyOf({ later: 1 }, "collection", row, "dc_cards", answerFor)
    ).toThrow(answer);
    expect(() =>
      refuseUnknownFields(
        { later: 1 },
        "collection",
        row,
        "dc_cards",
        "refuse",
        answerFor
      )
    ).toThrow(answer);
    expect(
      writableBodyOf({ note: 1 }, "collection", row, "dc_cards", answerFor)
    ).toEqual({ note: 1 });
  });
});
