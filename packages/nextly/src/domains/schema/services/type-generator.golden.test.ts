/**
 * The types file `generate:types` writes for records that use every built-in
 * field type, held whole to a file recorded before any change to how fields
 * are mapped. A change meant to leave the generated types alone, such as
 * moving the field mapping where another output can share it, must leave this
 * file exactly as it is.
 */
import { describe, expect, it } from "vitest";

import { VALID_FIELD_TYPES } from "../../../shared/base-validator";

import {
  EVERY_FIELD_TYPE_COLLECTIONS,
  EVERY_FIELD_TYPE_FIELD_GROUPS,
  EVERY_FIELD_TYPE_SINGLES,
} from "./__fixtures__/every-field-type-records";
import { TypeGenerator } from "./type-generator";

/** Every field type the records use, nested fields included. */
function typesUsed(fields: readonly unknown[]): Set<string> {
  const used = new Set<string>();
  for (const field of fields) {
    const { type, fields: nested } = field as {
      type?: unknown;
      fields?: unknown;
    };
    if (typeof type === "string") used.add(type);
    if (Array.isArray(nested)) {
      for (const inner of typesUsed(nested)) used.add(inner);
    }
  }
  return used;
}

describe("the types file for records using every field type", () => {
  it("uses every built-in field type, so none goes unchecked", () => {
    // A field type added to the list fails here until the records use it, so
    // the golden below cannot silently stop covering one.
    const used = typesUsed(
      [
        ...EVERY_FIELD_TYPE_COLLECTIONS,
        ...EVERY_FIELD_TYPE_SINGLES,
        ...EVERY_FIELD_TYPE_FIELD_GROUPS,
      ].flatMap(record => record.fields as unknown[])
    );
    expect([...VALID_FIELD_TYPES].filter(type => !used.has(type))).toEqual([]);
  });

  it("is the file recorded for them", async () => {
    const { code } = new TypeGenerator().generateTypesFile(
      EVERY_FIELD_TYPE_COLLECTIONS,
      EVERY_FIELD_TYPE_SINGLES,
      EVERY_FIELD_TYPE_FIELD_GROUPS
    );
    await expect(code).toMatchFileSnapshot(
      "./__fixtures__/every-field-type.types.golden.txt"
    );
  });
});
