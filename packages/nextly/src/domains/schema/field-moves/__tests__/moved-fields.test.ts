/**
 * The fields a save's translations steps judge leave out each moved field, at its place on either
 * side, and nothing else. A plausible broken one removes by name at every level (taking a field of
 * the same name elsewhere), looks only at the top level (leaving a field inside a group or a group
 * with no name), or removes a field whose move keeps its path, which carries nothing.
 */
import { describe, expect, it } from "vitest";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import { withoutMovedFields } from "../check-move";

const text = (name: string): FieldDefinition =>
  ({ name, type: "text" }) as unknown as FieldDefinition;
const group = (name: string, fields: FieldDefinition[]): FieldDefinition =>
  ({ name, type: "group", fields }) as unknown as FieldDefinition;
const unnamed = (fields: FieldDefinition[]): FieldDefinition =>
  ({ type: "group", fields }) as unknown as FieldDefinition;

describe("withoutMovedFields", () => {
  it("leaves out the moved field at its old place and its new one, and keeps a namesake elsewhere", () => {
    const { before, after } = withoutMovedFields(
      {
        before: [text("subtitle"), group("meta", [text("note")])],
        after: [
          group("meta", [text("note"), text("subtitle")]),
          group("seo", [text("subtitle")]),
        ],
      },
      [{ from: ["subtitle"], to: ["meta", "subtitle"] }]
    );
    expect(before).toEqual([group("meta", [text("note")])]);
    expect(after).toEqual([
      group("meta", [text("note")]),
      group("seo", [text("subtitle")]),
    ]);
  });

  it("finds a field inside nested groups, and one through a group with no name", () => {
    const { before, after } = withoutMovedFields(
      {
        before: [
          unnamed([text("subtitle")]),
          group("meta", [group("inner", [])]),
        ],
        after: [
          unnamed([]),
          group("meta", [group("inner", [text("subtitle")])]),
        ],
      },
      [{ from: ["subtitle"], to: ["meta", "inner", "subtitle"] }]
    );
    expect(before).toEqual([unnamed([]), group("meta", [group("inner", [])])]);
    expect(after).toEqual([unnamed([]), group("meta", [group("inner", [])])]);
  });

  it("keeps a field whose move keeps its path, which carries nothing", () => {
    const fields = {
      before: [unnamed([text("subtitle")])],
      after: [text("subtitle")],
    };
    expect(
      withoutMovedFields(fields, [{ from: ["subtitle"], to: ["subtitle"] }])
    ).toEqual(fields);
  });
});
