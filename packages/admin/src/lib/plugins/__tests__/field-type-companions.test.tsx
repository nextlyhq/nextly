/**
 * A component drawn once per document editor for each field type its fields
 * declare, at any depth, whether a field of the type is drawn or not.
 *
 * The plausible broken hosts: one that draws a companion only for a field at
 * the top level, so a field in a collapsed group or a repeater's rows asks
 * nothing; one that draws it once per field, so a question is asked twice;
 * one that draws it for a document with no such field; and one that misses
 * a companion registered once the editor is already on screen.
 */
import { act } from "react";
import type { Control, FieldValues } from "react-hook-form";
import { describe, expect, it } from "vitest";

import { render } from "@admin/__tests__/utils";

import {
  FieldTypeCompanions,
  registerFieldTypeCompanion,
  type FieldTypeCompanionProps,
} from "../field-type-companions";

/** Never read: the companions here draw a mark and nothing else. */
const control = {} as Control<FieldValues>;

/** A companion that marks each time it is drawn, by the name it is given. */
function marking(name: string): (props: FieldTypeCompanionProps) => null {
  return function Companion(): null {
    drawn.push(name);
    return null;
  };
}
let drawn: string[] = [];

function draw(fields: readonly object[]): void {
  drawn = [];
  render(<FieldTypeCompanions fields={fields} control={control} />);
}

describe("a field type's companion in the document editor", () => {
  it("is drawn for a field of its type in a collapsed group alone", () => {
    registerFieldTypeCompanion("doc-g", marking("g"));

    draw([
      { name: "title", type: "text" },
      {
        name: "hero",
        type: "group",
        admin: { initCollapsed: true },
        fields: [{ name: "body", type: "doc-g" }],
      },
    ]);

    expect(drawn).toEqual(["g"]);
  });

  it("is drawn for a field of its type in a repeater's rows alone", () => {
    registerFieldTypeCompanion("doc-r", marking("r"));

    draw([
      { name: "title", type: "text" },
      {
        name: "sections",
        type: "repeater",
        fields: [{ name: "body", type: "doc-r" }],
      },
    ]);

    expect(drawn).toEqual(["r"]);
  });

  it("is drawn once for several fields of its type", () => {
    registerFieldTypeCompanion("doc-a", marking("a"));

    draw([
      { name: "body", type: "doc-a" },
      {
        name: "hero",
        type: "group",
        fields: [{ name: "body", type: "doc-a" }],
      },
      {
        name: "sections",
        type: "repeater",
        fields: [{ name: "body", type: "doc-a" }],
      },
    ]);

    expect(drawn).toEqual(["a"]);
  });

  it("is not drawn for a document with no field of its type", () => {
    registerFieldTypeCompanion("doc-b", marking("b"));

    draw([{ name: "title", type: "text" }]);

    expect(drawn).toEqual([]);
  });

  it("is drawn once when registered twice", () => {
    const companion = marking("c");
    registerFieldTypeCompanion("doc-c", companion);
    registerFieldTypeCompanion("doc-c", companion);

    draw([{ name: "body", type: "doc-c" }]);

    expect(drawn).toEqual(["c"]);
  });

  it("is drawn when registered once the editor is on screen", () => {
    draw([{ name: "body", type: "doc-d" }]);
    expect(drawn).toEqual([]);

    act(() => {
      registerFieldTypeCompanion("doc-d", marking("d"));
    });

    expect(drawn).toEqual(["d"]);
  });
});
