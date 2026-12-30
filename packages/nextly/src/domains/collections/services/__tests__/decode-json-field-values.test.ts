// The decode that runs before a read's hooks.
//
// `locale=all` is the only shape where a field's value is a language-keyed map,
// and only a localized field is ever read that way. A driver that parses JSON
// hands back a plain object for a shared field, so the two are told apart by
// the field's own declaration rather than by looking at the value.

import { describe, expect, it } from "vitest";

import { decodeJsonFieldValues } from "../collection-utils";

const jsonField = (name: string, localized = false) => ({
  name,
  type: "json",
  localized,
});

describe("decodeJsonFieldValues", () => {
  it("decodes a storage-encoded value", () => {
    const rows = [{ config: '{"mode":"live"}' }];
    decodeJsonFieldValues(rows, [jsonField("config")]);
    expect(rows[0].config).toEqual({ mode: "live" });
  });

  it("leaves a shared JSON object alone under locale=all", () => {
    // The value is the field's own object. Read as a locale map, its string
    // properties get parsed and the caller receives types the row never held.
    const rows = [{ config: { mode: "true", retries: "3" } }];
    decodeJsonFieldValues(rows, [jsonField("config")], "all");
    expect(rows[0].config).toEqual({ mode: "true", retries: "3" });
  });

  it("decodes each locale of a localized field under locale=all", () => {
    const rows = [{ config: { en: '{"mode":"live"}', fr: '{"mode":"test"}' } }];
    decodeJsonFieldValues(rows, [jsonField("config", true)], "all");
    expect(rows[0].config).toEqual({
      en: { mode: "live" },
      fr: { mode: "test" },
    });
  });

  it("keeps text that is not JSON as the value it is", () => {
    const rows = [{ config: "not json" }];
    decodeJsonFieldValues(rows, [jsonField("config")]);
    expect(rows[0].config).toBe("not json");
  });

  it("decodes a richText locale map that never set localized explicitly", () => {
    // Text-like types localize by default in a localized collection, so the
    // builder never materializes the flag. Reading the raw flag leaves these
    // maps encoded and hands hooks and callers strings where Lexical objects
    // are documented.
    const rows = [{ body: { en: '{"root":{}}', fr: '{"root":{}}' } }];
    decodeJsonFieldValues(rows, [{ name: "body", type: "richText" }], "all");
    expect(rows[0].body).toEqual({ en: { root: {} }, fr: { root: {} } });
  });

  it("leaves a richText field alone when it opts out of localization", () => {
    const rows = [{ body: { en: '{"root":{}}' } }];
    decodeJsonFieldValues(
      rows,
      [{ name: "body", type: "richText", localized: false }],
      "all"
    );
    expect(rows[0].body).toEqual({ en: '{"root":{}}' });
  });

  it("decodes each locale of a translated field inside a group with no name", () => {
    // A group with no name is layout only: its translated field's values live per language like
    // any translated field's, so its locale map decodes the same way. Read as shared, the map
    // would reach the caller encoded.
    const rows = [{ body: { en: '{"root":{}}', fr: '{"root":{}}' } }];
    decodeJsonFieldValues(
      rows,
      [
        { type: "group", fields: [{ name: "body", type: "richText" }] },
      ] as never,
      "all"
    );
    expect(rows[0].body).toEqual({ en: { root: {} }, fr: { root: {} } });
  });

  it("leaves a shared JSON field inside a group with no name alone under locale=all", () => {
    // The shared field stands on the row as the entity's own: its value is its object, not a
    // locale map, whatever the group it is laid out in.
    const rows = [{ config: { mode: "true", retries: "3" } }];
    decodeJsonFieldValues(
      rows,
      [
        {
          type: "group",
          fields: [{ name: "config", type: "json", localized: false }],
        },
      ] as never,
      "all"
    );
    expect(rows[0].config).toEqual({ mode: "true", retries: "3" });
  });
});
