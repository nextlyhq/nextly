import { describe, expect, it } from "vitest";

import {
  configWithLeavingFieldsTranslated,
  configWithLeavingSettingsHeld,
  type FieldsLeavingOnReload,
  translationStaysOn,
} from "./fields-leaving-on-reload";

// A reload that stops after its apply publishes nothing, so the runtime keeps the fields it had
// until it is reloaded: the message says how.
describe("translationStaysOn", () => {
  it("names the entities and says to restart the dev server or save again", () => {
    const message = translationStaysOn(["posts", "pages"]);
    expect(message).toContain("Translation stays on for posts, pages");
    expect(message).toContain(
      "Restart the dev server (or save the collection again) to reload its fields"
    );
    expect(message).toContain("the content is intact where it is");
  });
});

// `nextly db:sync` pushes from the config itself, so it holds the settings there: the leaving
// field's column is added nullable and not unique, and the push after the copy applies them.
describe("configWithLeavingSettingsHeld", () => {
  const body = { name: "body", type: "text", required: true, unique: true };
  const title = { name: "title", type: "text", required: true };
  const entry = (
    kind: FieldsLeavingOnReload["kind"],
    slug: string
  ): FieldsLeavingOnReload => ({
    kind,
    slug,
    tableName: `t_${slug}`,
    status: false,
    perLanguageStatus: false,
    newFields: [body, title],
    oldFields: [body, title],
    leaving: new Set(["body"]),
    uniqueIndexes: [["body", "title"]],
    uniqueIndexed: new Set(),
  });
  const config = {
    collections: [
      {
        slug: "posts",
        fields: [body, title],
        indexes: [
          { fields: ["body", "title"], unique: true },
          { fields: ["title"], unique: true },
          { fields: ["body"] },
        ],
      },
      { slug: "pages", fields: [body, title] },
    ],
    singles: [{ slug: "posts", fields: [body, title] }],
  };

  it("holds only the leaving field of the entity it leaves, and its unique indexes", () => {
    const held = configWithLeavingSettingsHeld(config, [
      entry("collection", "posts"),
    ]);
    const [posts, pages] = held.collections as typeof config.collections;
    expect(posts.fields).toEqual([
      { ...body, required: false, unique: false },
      title,
    ]);
    expect(posts.indexes).toEqual([
      { fields: ["title"], unique: true },
      { fields: ["body"] },
    ]);
    // Another collection, and a Single of the same slug, keep their settings.
    expect(pages.fields).toEqual([body, title]);
    expect(held.singles).toEqual(config.singles);
  });

  it("returns the config itself when no field leaves", () => {
    expect(configWithLeavingSettingsHeld(config, [])).toBe(config);
  });
});

// A run whose move stops writes the registry back from this, so the field is still recorded
// translated, as it was before the run, and the retry finds it leaving again.
describe("configWithLeavingFieldsTranslated", () => {
  it("puts back each leaving field as recorded, and leaves the rest", () => {
    const recordedBody = {
      name: "body",
      type: "text",
      localized: true,
      maxLength: 80,
    };
    const config = {
      collections: [
        {
          slug: "posts",
          fields: [
            { name: "body", type: "text", localized: false, required: true },
            { name: "title", type: "text" },
          ],
        },
      ],
      singles: [{ slug: "posts", fields: [{ name: "body", type: "text" }] }],
    };
    const entry: FieldsLeavingOnReload = {
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      status: false,
      perLanguageStatus: false,
      newFields: config.collections[0].fields,
      oldFields: [recordedBody, { name: "title", type: "text" }],
      leaving: new Set(["body"]),
      uniqueIndexes: [],
      uniqueIndexed: new Set(),
    };

    const put = configWithLeavingFieldsTranslated(config, [entry]);

    expect(put.collections?.[0]).toEqual({
      slug: "posts",
      fields: [recordedBody, { name: "title", type: "text" }],
    });
    expect(put.singles).toEqual(config.singles);
  });

  // A leaving child of a group with no name is restored in place, inside the group: mapped at
  // the top level alone, the written-back config keeps the child shared and the retry no longer
  // sees it leaving, so a copy that failed leaves the values stranded in the translations table.
  it("puts a leaving child of a group with no name back inside the group", () => {
    const recordedSubtitle = {
      name: "subtitle",
      type: "text",
      localized: true,
    };
    const sharedSubtitle = { ...recordedSubtitle, localized: false };
    const config = {
      collections: [
        {
          slug: "posts",
          fields: [
            { name: "heading", type: "text" },
            { type: "group", fields: [sharedSubtitle] },
          ],
        },
      ],
    };
    const entry: FieldsLeavingOnReload = {
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      status: false,
      perLanguageStatus: false,
      newFields: config.collections[0]
        .fields as FieldsLeavingOnReload["newFields"],
      oldFields: [
        { name: "heading", type: "text" },
        { type: "group", fields: [recordedSubtitle] },
      ] as FieldsLeavingOnReload["oldFields"],
      leaving: new Set(["subtitle"]),
      uniqueIndexes: [],
      uniqueIndexed: new Set(),
    };

    const put = configWithLeavingFieldsTranslated(config, [entry]);

    expect(put.collections?.[0].fields).toEqual([
      { name: "heading", type: "text" },
      { type: "group", fields: [recordedSubtitle] },
    ]);
  });

  // At any depth, as the leaving fields are found (`fieldsStoredOnRow`): a group with no name
  // inside another holds its child on the row too, and the retry has to find it leaving again.
  it("puts a leaving child two groups with no name deep back where it sits", () => {
    const recordedSubtitle = {
      name: "subtitle",
      type: "text",
      localized: true,
    };
    const sharedSubtitle = { ...recordedSubtitle, localized: false };
    const nested = (subtitle: object) => [
      { name: "heading", type: "text" },
      {
        type: "group",
        fields: [
          { name: "kicker", type: "text" },
          { type: "group", fields: [subtitle] },
        ],
      },
    ];
    const config = {
      collections: [{ slug: "posts", fields: nested(sharedSubtitle) }],
    };
    const entry: FieldsLeavingOnReload = {
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      status: false,
      perLanguageStatus: false,
      newFields: config.collections[0]
        .fields as FieldsLeavingOnReload["newFields"],
      oldFields: nested(recordedSubtitle) as FieldsLeavingOnReload["oldFields"],
      leaving: new Set(["subtitle"]),
      uniqueIndexes: [],
      uniqueIndexed: new Set(),
    };

    const put = configWithLeavingFieldsTranslated(config, [entry]);

    expect(put.collections?.[0].fields).toEqual(nested(recordedSubtitle));
  });
});
