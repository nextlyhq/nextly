/**
 * A localized component's companion payload is serialized the way the main row is: a field whose
 * storage is JSON is JSON-stringified, and a Date becomes text, whatever list the fields are read
 * from. Matched against the top-level fields alone, a child of a group with no name finds no
 * field, and its value is bound raw — SQLite takes a bare `true` as 1.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { FieldGroupMutationService } from "../field-group-mutation-service";

/** The private method's own shape: it reads its arguments alone, no instance. */
const serialize = (
  FieldGroupMutationService.prototype as unknown as {
    serializeCompanionValues: (
      companion: Record<string, unknown>,
      schema: { localizedFields: readonly { name: string; column: string }[] },
      fields: readonly FieldConfig[]
    ) => Record<string, unknown>;
  }
).serializeCompanionValues;

const schema = { localizedFields: [{ name: "flag", column: "flag" }] };

describe("a component's companion values are serialized as its main row's are", () => {
  // The child as the registry stores it: inside a group with no name, so no field of the top
  // level answers to its name.
  const fields = [
    { type: "group", fields: [{ name: "flag", type: "json" }] },
  ] as unknown as FieldConfig[];

  it("writes a json child of a group with no name as JSON", () => {
    expect(serialize({ flag: true }, schema, fields).flag).toBe("true");
  });

  it("writes a json field at the top level as JSON, as before", () => {
    const top = [{ name: "flag", type: "json" }] as unknown as FieldConfig[];
    expect(serialize({ flag: true }, schema, top).flag).toBe("true");
  });
});
