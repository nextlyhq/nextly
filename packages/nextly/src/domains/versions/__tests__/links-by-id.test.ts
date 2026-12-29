import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  fieldGroup,
  group,
  json,
  relationship,
  repeater,
  richText,
  text,
  upload,
} from "../../../config";
import { withLinksById } from "../links-by-id";

const LINKS = [
  text({ name: "label" }),
  relationship({ name: "several", relationTo: ["posts", "docs"] }),
  relationship({ name: "one", relationTo: "posts" }),
  relationship({ name: "many", relationTo: "posts", hasMany: true }),
  upload({ name: "photo", relationTo: "media" }),
] as FieldConfig[];
const GROUPS: Record<string, FieldConfig[]> = {
  link: LINKS,
  holder: [fieldGroup({ name: "nested", component: "link" })] as FieldConfig[],
  other: [json({ name: "one" })] as FieldConfig[],
};
const byId = (document: Record<string, unknown>, fields: unknown[]) =>
  withLinksById(document, fields as FieldConfig[], slug => GROUPS[slug]);

/** An entry with fields of its own named like the two parts of a link. */
const post = { id: "p1", title: "A post", value: "v", relationTo: "docs" };
const followed = {
  label: "To it",
  several: { relationTo: "posts", value: post },
  one: post,
  many: [post, "p2"],
  photo: { id: "m1", url: "/a.png" },
};
const stored = {
  label: "To it",
  several: { relationTo: "posts", value: "p1" },
  one: "p1",
  many: ["p1", "p2"],
  photo: "m1",
};

describe("withLinksById", () => {
  const at = (options: object) =>
    fieldGroup({ name: "at", ...options } as never);
  const PLACES: [string, unknown, (link: object) => unknown][] = [
    ["a field group", at({ component: "link" }), link => link],
    [
      "a list of field groups",
      at({ component: "link", repeatable: true }),
      link => [link, null],
    ],
    [
      "a list of several types",
      at({ components: ["link", "other"], repeatable: true }),
      link => [{ _componentType: "link", ...link }],
    ],
    [
      "a field group in a field group",
      at({ component: "holder" }),
      link => ({ nested: link }),
    ],
    ["a group", group({ name: "at", fields: LINKS }), link => link],
    ["a list", repeater({ name: "at", fields: LINKS }), link => [link]],
    [
      "a group kept as text",
      group({ name: "at", fields: LINKS }),
      link => JSON.stringify(link),
    ],
  ];

  it.each(PLACES)("names the links in %s by id", (_, field, place) => {
    const document = { title: "Kept", at: place(followed) };
    const before = structuredClone(document);

    expect(byId(document, [field])).toEqual({
      title: "Kept",
      at: place(stored),
    });
    expect(document).toEqual(before);
  });

  it.each([
    [
      "a group",
      group({ name: "at", fields: [at({ component: "link" })] }),
      { at: followed },
    ],
    [
      "a list",
      repeater({ name: "at", fields: [at({ component: "link" })] }),
      [{ id: "r1", at: followed }],
    ],
  ])("leaves a field group held in %s as it is", (_, field, held) => {
    const document = { at: held };
    expect(byId(document, [field])).toBe(document);
  });

  it("reads the fields of a group with no name, and a target set in the builder", () => {
    const fields = [
      { type: "group", fields: LINKS },
      { type: "relationship", name: "built", options: { target: ["posts"] } },
    ];
    expect(
      byId(
        {
          ...followed,
          built: {
            relationTo: "posts",
            value: "p1",
            ...{ id: "p1", title: "A" },
          },
        },
        fields
      )
    ).toEqual({ ...stored, built: { relationTo: "posts", value: "p1" } });
  });

  it("hands back a document that names every link by id", () => {
    const document = { at: stored };
    expect(byId(document, [at({ component: "link" })])).toBe(document);
  });

  it.each([
    ["one without an id", { title: "A post" }],
    ["one whose id is no text", { id: 7 }],
    ["an empty one", {}],
  ])("leaves a link as it is: %s", (_, nameless) => {
    const document = {
      at: {
        several: { relationTo: "posts", value: nameless },
        one: nameless,
        many: [nameless, "p2"],
        photo: nameless,
      },
    };
    expect(byId(document, [at({ component: "link" })])).toBe(document);
  });

  it("leaves every other field as it is, whatever its value looks like", () => {
    const link = { relationTo: "posts", value: post };
    const document = {
      data: link,
      words: { root: { children: [{ type: "link", fields: { doc: link } }] } },
      layout: [{ blockType: "card", one: post, several: link }],
      value: "v",
      relationTo: "posts",
      at: { _componentType: "other", one: post },
      unknown: { one: post },
      undeclared: post,
    };
    const fields = [
      json({ name: "data" }),
      richText({ name: "words" }),
      { type: "blocks", name: "layout", fields: LINKS },
      text({ name: "value" }),
      text({ name: "relationTo" }),
      at({ components: ["link", "other"] }),
      fieldGroup({ name: "unknown", component: "gone" }),
    ];
    expect(byId(document, fields)).toBe(document);
  });
});
