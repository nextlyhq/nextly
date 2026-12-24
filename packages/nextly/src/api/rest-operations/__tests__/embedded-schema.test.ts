/**
 * A plugin's JSON Schema embedded in the REST API's document: each reference local to it rebased
 * onto where it sits, and nothing else changed.
 *
 * What separates a correct rebase from a plausible broken one: rewriting a reference inside a part
 * with an `$id` of its own, which resolves against that id wherever it sits; rewriting a value
 * that is data, not a schema (`const`, `enum`, `default`, `examples`); and reading a property
 * named as a keyword (`const`) as that keyword.
 */
import { describe, expect, it } from "vitest";

import { embeddedSchema, pointerTo } from "../embedded-schema";

const AT = "#/paths/~1x/post/requestBody/content/application~1json/schema";

describe("a plugin's schema embedded in the document", () => {
  it("rebases each reference local to it, at any depth, and keeps every other reference", () => {
    expect(
      embeddedSchema(
        {
          $defs: { A: { type: "string" } },
          allOf: [{ $ref: "#/$defs/A" }, { items: { $ref: "#" } }],
          properties: { remote: { $ref: "https://example.com/a.json#/b" } },
        },
        AT
      )
    ).toEqual({
      $defs: { A: { type: "string" } },
      allOf: [{ $ref: `${AT}/$defs/A` }, { items: { $ref: AT } }],
      properties: { remote: { $ref: "https://example.com/a.json#/b" } },
    });
  });

  it("keeps a part with an id of its own as it is", () => {
    const own = {
      $id: "urn:acme:item",
      properties: { a: { $ref: "#/$defs/A" } },
    };
    expect(embeddedSchema({ properties: { own } }, AT)).toEqual({
      properties: { own },
    });
  });

  it("keeps data as written, and reads a property named as a keyword as a name", () => {
    const data = { $ref: "#/not/a/schema" };
    expect(
      embeddedSchema(
        {
          const: data,
          enum: [data],
          default: data,
          examples: [data],
          properties: { const: { $ref: "#/$defs/A" } },
        },
        AT
      )
    ).toEqual({
      const: data,
      enum: [data],
      default: data,
      examples: [data],
      properties: { const: { $ref: `${AT}/$defs/A` } },
    });
  });

  it("names a place by a pointer escaped as a pointer's, and then as a fragment's", () => {
    expect(pointerTo(["paths", "/items/{id}", "get", "a~b"])).toBe(
      "#/paths/~1items~1%7Bid%7D/get/a~0b"
    );
  });
});
