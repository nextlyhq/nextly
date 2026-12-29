/**
 * Which fields "Restore…" lists, and how: every field the version holds
 * differently from the editor, chosen; one the person may not read, may not
 * change, or that is no longer in the content type, unchosen and disabled with
 * its reason; one with an unsaved edit, marked as replacing it; and on a
 * translated document, each shared field named as changing every language.
 */
import type { FieldConfig } from "nextly/config";
import { describe, expect, it } from "vitest";

import type { VersionChanges } from "../version-changes";
import {
  removedFieldsOf,
  restorePlan,
  restoresInEditor,
  type RestorePlanInput,
} from "../restore-plan";

const fields = [
  { name: "title", type: "text", label: "Title" },
  { name: "body", type: "text", label: "Body" },
  { name: "views", type: "number", label: "Views" },
  { name: "tags", type: "json", label: "Tags" },
  {
    name: "seo",
    type: "group",
    label: "SEO",
    fields: [
      { name: "metaTitle", type: "text" },
      { name: "keywords", type: "json" },
    ],
  },
  {
    name: "author",
    type: "relationship",
    label: "Author",
    relationTo: "users",
  },
  {
    name: "related",
    type: "relationship",
    label: "Related",
    relationTo: "posts",
    hasMany: true,
  },
] as unknown as FieldConfig[];

function input(overrides: Partial<RestorePlanInput> = {}): RestorePlanInput {
  return {
    fields,
    snapshot: { title: "Old", body: "Same", views: 1, tags: ["a", "b"] },
    current: { title: "New", body: "Same", views: 2, tags: ["a", "b"] },
    dirty: new Set(),
    withheld: [],
    canEdit: () => true,
    ...overrides,
  };
}

const names = (rows: { name: string }[]) => rows.map(row => row.name);

describe("restorePlan", () => {
  it("names a field as the editor does: its label, else its name made readable", () => {
    const rows = restorePlan(
      input({
        fields: [
          { name: "metaTitle", type: "text" },
          { name: "title", type: "text", label: "Headline" },
        ] as unknown as FieldConfig[],
        snapshot: { metaTitle: "Old meta", title: "Old" },
        current: { metaTitle: "New meta", title: "New" },
      })
    );

    // The raw key ("metaTitle") is what the person never sees in the form.
    expect(rows.map(row => row.label)).toEqual(["Meta Title", "Headline"]);
  });

  it("names the containers a field is laid out in, outermost first", () => {
    const rows = restorePlan(
      input({
        fields: [
          {
            type: "group",
            label: "Search and sharing",
            fields: [
              {
                type: "row",
                label: "Search result",
                fields: [{ name: "metaTitle", type: "text" }],
              },
              // A container nobody named adds no step to the path.
              { type: "row", fields: [{ name: "slug", type: "text" }] },
            ],
          },
        ] as unknown as FieldConfig[],
        snapshot: { metaTitle: "Old", slug: "old" },
        current: { metaTitle: "New", slug: "new" },
      })
    );

    expect(rows.map(row => [row.name, row.place])).toEqual([
      ["metaTitle", ["Search and sharing", "Search result"]],
      ["slug", ["Search and sharing"]],
    ]);
  });

  it("lists every field the version holds differently, chosen, in form order", () => {
    const rows = restorePlan(input());

    expect(names(rows)).toEqual(["title", "views"]);
    expect(rows.every(row => row.chosen && !row.disabled)).toBe(true);
    expect(rows[0]).toMatchObject({ label: "Title", replacesUnsaved: false });
  });

  it("does not list an empty group the version never held", () => {
    const rows = restorePlan(
      input({
        snapshot: { title: "New", views: 2, seo: null },
        current: {
          title: "New",
          views: 2,
          seo: { metaTitle: "", keywords: [] },
        },
      })
    );

    expect(rows).toEqual([]);
  });

  it("compares structured values by content, not by reference", () => {
    const rows = restorePlan(
      input({
        snapshot: { title: "New", tags: ["b", "a"] },
        current: { title: "New", tags: ["a", "b"] },
      })
    );

    expect(names(rows)).toEqual(["tags"]);
  });

  it("tells a JSON field's distinct empty values apart", () => {
    for (const [then, now] of [
      [[], {}],
      ["", []],
      ["", {}],
    ]) {
      const rows = restorePlan(
        input({
          snapshot: { title: "New", tags: then },
          current: { title: "New", tags: now },
        })
      );
      expect(names(rows)).toEqual(["tags"]);
    }
  });

  it("takes a relationship held as its id and as the document it names as the same", () => {
    const rows = restorePlan(
      input({
        snapshot: { title: "New", author: "u1", related: ["p1", "p2"] },
        current: {
          title: "New",
          author: { id: "u1", name: "Ann" },
          related: [
            { id: "p1", title: "One" },
            { id: "p2", title: "Two" },
          ],
        },
      })
    );

    expect(rows).toEqual([]);
  });

  it("lists a relationship that names another document", () => {
    const rows = restorePlan(
      input({
        snapshot: { title: "New", author: "u1", related: ["p1", "p2"] },
        current: {
          title: "New",
          author: { id: "u2", name: "Bo" },
          related: [{ id: "p2" }, { id: "p1" }],
        },
      })
    );

    expect(names(rows)).toEqual(["author", "related"]);
  });

  it("marks a field whose unsaved edit the restore replaces", () => {
    const rows = restorePlan(input({ dirty: new Set(["title"]) }));

    expect(rows.find(row => row.name === "title")).toMatchObject({
      chosen: true,
      replacesUnsaved: true,
    });
    expect(rows.find(row => row.name === "views")?.replacesUnsaved).toBe(false);
  });

  it("disables a field hidden from the person, and never carries its value", () => {
    const rows = restorePlan(input({ withheld: ["title"] }));

    const title = rows.find(row => row.name === "title");
    expect(title).toMatchObject({
      chosen: false,
      disabled: "hidden",
      reason: "Hidden: you can't see this field in this version",
    });
    expect(title).not.toHaveProperty("value");
  });

  it("disables a field the person may read but not change", () => {
    const rows = restorePlan(input({ canEdit: name => name !== "views" }));

    expect(rows.find(row => row.name === "views")).toMatchObject({
      chosen: false,
      disabled: "read-only",
      reason: "You can't edit this field",
      // Carried, so the field can be offered again once it may be changed.
      value: 1,
    });
  });

  it("disables a field the comparison names as no longer in the content type", () => {
    const rows = restorePlan(
      input({
        snapshot: { title: "New", views: 2, subtitle: "Gone" },
        removed: new Set(["subtitle"]),
      })
    );

    expect(rows).toEqual([
      expect.objectContaining({
        name: "subtitle",
        chosen: false,
        disabled: "removed",
        reason: "No longer in this content type",
      }),
    ]);
  });

  it("leaves out a key the comparison does not name as removed, such as a system column", () => {
    const rows = restorePlan(
      input({
        snapshot: {
          title: "New",
          views: 2,
          id: "x",
          createdAt: "then",
          updatedAt: "then",
          status: "published",
          _rev: "3",
          firstPublishedAt: "then",
        },
      })
    );

    expect(rows).toEqual([]);
  });

  it("names each shared field of a translated document as changing every language", () => {
    const rows = restorePlan(input({ translatable: new Set(["title"]) }));

    expect(rows.find(row => row.name === "title")?.shared).toBe(false);
    expect(rows.find(row => row.name === "views")?.shared).toBe(true);
  });

  it("names no field as shared on a document that is not translated", () => {
    const rows = restorePlan(input());

    expect(rows.every(row => row.shared === false)).toBe(true);
  });

  it("carries the version's value for each field it may restore", () => {
    const rows = restorePlan(input());

    expect(rows.find(row => row.name === "views")).toMatchObject({
      value: 1,
    });
  });
});

describe("restorePlan, values a version cleared", () => {
  it("restores a value the version stored as null as an explicit empty value", () => {
    const rows = restorePlan(
      input({ snapshot: { title: "New", views: null, tags: ["a", "b"] } })
    );

    const views = rows.find(row => row.name === "views");
    // Present and null, so the save sends the cleared value rather than
    // dropping an undefined one.
    expect(views && Object.hasOwn(views, "value")).toBe(true);
    expect(views?.value).toBeNull();
  });

  it("restores a value the version stored as an empty string as that string", () => {
    const rows = restorePlan(
      input({ snapshot: { title: "", views: 2, tags: ["a", "b"] } })
    );

    expect(rows.find(row => row.name === "title")?.value).toBe("");
  });
});

describe("restorePlan, a version that holds no language on a translated document", () => {
  it("restores its shared fields only, never its translated ones", () => {
    const rows = restorePlan(
      input({ translatable: new Set(["title"]), versionLocale: null })
    );

    // The translated field is listed, unchosen, and its value never reaches
    // the editor of whichever language happens to be open.
    expect(rows.find(row => row.name === "title")).toMatchObject({
      chosen: false,
      disabled: "no-language",
    });
    expect(rows.find(row => row.name === "title")?.value).toBeUndefined();
    expect(rows.find(row => row.name === "views")).toMatchObject({
      chosen: true,
      value: 1,
    });
  });

  it("restores a language's own version in full", () => {
    const rows = restorePlan(
      input({ translatable: new Set(["title"]), versionLocale: "en" })
    );

    expect(rows.every(row => row.chosen)).toBe(true);
  });
});

describe("restorePlan, another language's version in this editor", () => {
  it("restores its shared fields only, its translated ones staying with its language", () => {
    const rows = restorePlan(
      input({
        translatable: new Set(["title"]),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    // The Spanish title is never put into the English editor's title.
    expect(rows.find(row => row.name === "title")).toMatchObject({
      chosen: false,
      disabled: "other-language",
      reason: "Restored on its language's translation page",
    });
    expect(rows.find(row => row.name === "title")?.value).toBeUndefined();
    expect(rows.find(row => row.name === "views")).toMatchObject({
      chosen: true,
      shared: true,
      value: 1,
    });
  });

  /** A repeater of slides, each a caption (translated) and a position (shared). */
  const slides = {
    name: "slides",
    type: "repeater",
    label: "Slides",
    fields: [
      { name: "caption", type: "text" },
      { name: "position", type: "number" },
    ],
  };
  /** A component whose only field is translated. */
  const banner = {
    name: "banner",
    type: "component",
    label: "Banner",
    componentFields: [{ name: "heading", type: "text" }],
  };
  /** A group holding only shared values. */
  const dimensions = {
    name: "dimensions",
    type: "group",
    label: "Dimensions",
    fields: [{ name: "width", type: "number" }],
  };

  function crossLanguage() {
    return restorePlan(
      input({
        fields: [slides, banner, dimensions] as unknown as FieldConfig[],
        snapshot: {
          slides: [{ id: "a", caption: "Uno", position: 1 }],
          banner: { heading: "Hola" },
          dimensions: { width: 3 },
        },
        current: {
          slides: [{ id: "a", caption: "One", position: 2 }],
          banner: { heading: "Hello" },
          dimensions: { width: 4 },
        },
        // The containers themselves are shared: only what they hold is
        // translated.
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );
  }

  it("holds back a container whose fields inside are translated, so another language's text never reaches this editor", () => {
    const rows = crossLanguage();

    for (const name of ["slides", "banner"]) {
      const row = rows.find(each => each.name === name);
      expect(row).toMatchObject({
        chosen: false,
        disabled: "other-language",
        reason: "Restored on its language's translation page",
      });
      expect(row?.value).toBeUndefined();
    }
  });

  it("restores a container that holds only shared values", () => {
    expect(
      crossLanguage().find(row => row.name === "dimensions")
    ).toMatchObject({ chosen: true, value: { width: 3 } });
  });

  it("restores a container whose text is translated from a version of the editor's own language", () => {
    const rows = restorePlan(
      input({
        fields: [slides] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Old", position: 1 }] },
        current: { slides: [{ id: "a", caption: "New", position: 1 }] },
        translatable: new Set(),
        versionLocale: "en",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: true,
    });
  });

  /** A repeater whose only text-like child is the row key storage files text under. */
  const keyedSteps = {
    name: "steps",
    type: "repeater",
    label: "Steps",
    fields: [
      { name: "id", type: "text" },
      { name: "position", type: "number" },
    ],
  };
  /** The same repeater, with an ordinary text beside the row key. */
  const wordySteps = {
    name: "steps",
    type: "repeater",
    label: "Steps",
    fields: [
      { name: "id", type: "text" },
      { name: "label", type: "text" },
    ],
  };

  it("does not hold back a repeater whose only text is the row key, as storage files it", () => {
    const rows = restorePlan(
      input({
        fields: [keyedSteps] as unknown as FieldConfig[],
        snapshot: { steps: [{ id: "a", position: 1 }] },
        current: { steps: [{ id: "a", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "steps")).toMatchObject({
      chosen: true,
    });
  });

  it("still holds back a repeater with an ordinary text beside the row key", () => {
    const rows = restorePlan(
      input({
        fields: [wordySteps] as unknown as FieldConfig[],
        snapshot: { steps: [{ id: "a", label: "Uno" }] },
        current: { steps: [{ id: "a", label: "One" }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "steps")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("still holds back an ordinary translated field named id, outside a repeater", () => {
    const keyed = {
      name: "keyed",
      type: "group",
      label: "Keyed",
      fields: [{ name: "id", type: "text" }],
    };
    const rows = restorePlan(
      input({
        fields: [keyed] as unknown as FieldConfig[],
        snapshot: { keyed: { id: "Uno" } },
        current: { keyed: { id: "One" } },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "keyed")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("lets a layout group that says it is not translated keep its repeater shared", () => {
    const laidOut = {
      type: "group",
      label: "Layout",
      localized: false,
      fields: [slides],
    };
    const rows = restorePlan(
      input({
        fields: [laidOut] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Uno", position: 1 }] },
        current: { slides: [{ id: "a", caption: "One", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: true,
    });
  });

  it("holds back a repeater under a layout group that does not say so", () => {
    const laidOut = { type: "group", label: "Layout", fields: [slides] };
    const rows = restorePlan(
      input({
        fields: [laidOut] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Uno", position: 1 }] },
        current: { slides: [{ id: "a", caption: "One", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("holds back a translated repeater under an unnamed row wrapper", () => {
    // A layout row is a wrapper, not a value level: the walker must see
    // through it, or the repeater's text beneath is never examined and the
    // restore would put the other language's captions into this editor.
    const laidOut = {
      type: "group",
      label: "Layout",
      fields: [{ type: "row", fields: [slides] }],
    };
    const rows = restorePlan(
      input({
        fields: [laidOut] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Uno", position: 1 }] },
        current: { slides: [{ id: "a", caption: "One", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("holds back a repeater's translated text laid out inside an unnamed row", () => {
    // A row directly inside a repeater only lays its fields out, like one
    // anywhere else: the walker must read through it, or the caption beneath
    // is never examined and the restore would put the other language's
    // text into this editor.
    const laidOutSlides = {
      name: "slides",
      type: "repeater",
      label: "Slides",
      fields: [{ type: "row", fields: [{ name: "caption", type: "text" }] }],
    };
    const rows = restorePlan(
      input({
        fields: [laidOutSlides] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Uno" }] },
        current: { slides: [{ id: "a", caption: "One" }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("restores a repeater's unnamed row that holds only a shared value", () => {
    const laidOutSpecs = {
      name: "specs",
      type: "repeater",
      label: "Specs",
      fields: [{ type: "row", fields: [{ name: "position", type: "number" }] }],
    };
    const rows = restorePlan(
      input({
        fields: [laidOutSpecs] as unknown as FieldConfig[],
        snapshot: { specs: [{ id: "a", position: 1 }] },
        current: { specs: [{ id: "a", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "specs")).toMatchObject({
      chosen: true,
    });
  });

  it("does not hold back a repeater whose row key sits inside a layout row", () => {
    // The row key is the key storage files each row's translations under,
    // wherever the type lays it out: inside a row it is the same key, not
    // text, so the repeater's shared values stay restorable.
    const laidOutSteps = {
      name: "steps",
      type: "repeater",
      label: "Steps",
      fields: [
        {
          type: "row",
          fields: [
            { name: "id", type: "text" },
            { name: "position", type: "number" },
          ],
        },
      ],
    };
    const rows = restorePlan(
      input({
        fields: [laidOutSteps] as unknown as FieldConfig[],
        snapshot: { steps: [{ id: "a", position: 1 }] },
        current: { steps: [{ id: "a", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "steps")).toMatchObject({
      chosen: true,
    });
  });

  it("does not hold back a repeater whose row key sits inside an unnamed layout group", () => {
    // The same key under a group that only lays fields out: offered for
    // restore, as when the repeater declares it directly.
    const groupedSteps = {
      name: "steps",
      type: "repeater",
      label: "Steps",
      fields: [
        {
          type: "group",
          fields: [
            { name: "id", type: "text" },
            { name: "position", type: "number" },
          ],
        },
      ],
    };
    const rows = restorePlan(
      input({
        fields: [groupedSteps] as unknown as FieldConfig[],
        snapshot: { steps: [{ id: "a", position: 1 }] },
        current: { steps: [{ id: "a", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "steps")).toMatchObject({
      chosen: true,
    });
  });

  it("holds back a component whose translated text sits inside a layout row", () => {
    // A row inside a component's fields only lays them out, as anywhere
    // else: the walker must read through it, or the component's heading
    // beneath is never examined and the restore would put the other
    // language's text into this editor.
    const laidOutBanner = {
      name: "banner",
      type: "component",
      label: "Banner",
      componentFields: [
        { type: "row", fields: [{ name: "heading", type: "text" }] },
      ],
    };
    const rows = restorePlan(
      input({
        fields: [laidOutBanner] as unknown as FieldConfig[],
        snapshot: { banner: { heading: "Hola" } },
        current: { banner: { heading: "Hello" } },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "banner")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("holds back a dynamic zone's component whose text sits inside a layout row", () => {
    const laidOutZone = {
      name: "zone",
      type: "component",
      label: "Zone",
      componentSchemas: {
        hero: {
          fields: [
            { type: "row", fields: [{ name: "heading", type: "text" }] },
          ],
        },
      },
    };
    const rows = restorePlan(
      input({
        fields: [laidOutZone] as unknown as FieldConfig[],
        snapshot: { zone: { __type: "hero", heading: "Hola" } },
        current: { zone: { __type: "hero", heading: "Hello" } },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "zone")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("holds back a repeater whose translated text sits under a row named with an empty string", () => {
    // An empty name is no name, as the form's own walk reads it: the row
    // only lays its fields out, and the caption beneath is examined.
    const emptyRowSlides = {
      name: "slides",
      type: "repeater",
      label: "Slides",
      fields: [
        { type: "row", name: "", fields: [{ name: "caption", type: "text" }] },
      ],
    };
    const rows = restorePlan(
      input({
        fields: [emptyRowSlides] as unknown as FieldConfig[],
        snapshot: { slides: [{ id: "a", caption: "Uno" }] },
        current: { slides: [{ id: "a", caption: "One" }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "slides")).toMatchObject({
      chosen: false,
      disabled: "other-language",
    });
  });

  it("offers a repeater whose row key sits in a group named with an empty string", () => {
    const emptyGroupSteps = {
      name: "steps",
      type: "repeater",
      label: "Steps",
      fields: [
        {
          type: "group",
          name: "",
          fields: [
            { name: "id", type: "text" },
            { name: "position", type: "number" },
          ],
        },
      ],
    };
    const rows = restorePlan(
      input({
        fields: [emptyGroupSteps] as unknown as FieldConfig[],
        snapshot: { steps: [{ id: "a", position: 1 }] },
        current: { steps: [{ id: "a", position: 2 }] },
        translatable: new Set(),
        versionLocale: "es",
        editorLocale: "en",
      })
    );

    expect(rows.find(row => row.name === "steps")).toMatchObject({
      chosen: true,
    });
  });

  it("restores a version of the editor's own language in full", () => {
    const rows = restorePlan(
      input({
        translatable: new Set(["title"]),
        versionLocale: "en",
        editorLocale: "en",
      })
    );

    // Both changed fields are offered, the translated title among them:
    // an `every` over fewer rows would say nothing.
    expect(names(rows)).toEqual(["title", "views"]);
    expect(rows.every(row => row.chosen)).toBe(true);
  });
});

describe("restoresInEditor", () => {
  it("restores a version of the language being edited", () => {
    expect(restoresInEditor("es", "es")).toBe(true);
  });

  it("does not restore another language's version into this editor", () => {
    expect(restoresInEditor("es", "en")).toBe(false);
  });

  it("restores a version that holds no language, or into an untranslated editor", () => {
    expect(restoresInEditor(null, "en")).toBe(true);
    expect(restoresInEditor("es", undefined)).toBe(true);
  });
});

describe("removedFieldsOf", () => {
  it("names the fields the comparison marks as no longer in the content type", () => {
    const changes = {
      byField: new Map([
        ["subtitle", { kind: "unknown", reason: "removed", name: "subtitle" }],
        ["firstPublishedAt", { kind: "unknown", reason: "system", name: "x" }],
        ["title", { kind: "text", name: "title" }],
      ]),
    } as unknown as VersionChanges;

    expect([...removedFieldsOf(changes)]).toEqual(["subtitle"]);
    expect(removedFieldsOf(null).size).toBe(0);
  });
});

// A version holds the one instance of a field offering several field groups in
// a list, at every depth. Put into the editor so, its input shows none of its
// fields and the next save stores it empty: the restore would lose the text it
// was asked to bring back.
describe("restorePlan — a field group inside another", () => {
  const hero = { id: "i1", _componentType: "hero", heading: "Hello" };
  const lead = {
    name: "lead",
    type: "component",
    components: ["hero"],
    componentSchemas: {
      hero: { fields: [{ name: "heading", type: "text" }] },
    },
  };
  const panel = {
    name: "panel",
    type: "component",
    component: "card",
    componentFields: [{ name: "note", type: "text" }, lead],
  };
  const of = (current: unknown) =>
    restorePlan(
      input({
        fields: [panel] as unknown as FieldConfig[],
        snapshot: { panel: { id: "c1", note: "Note", lead: [hero] } },
        current: { panel: current },
      })
    );

  it("puts the instance itself back", () => {
    expect(of({ id: "c1", note: "Note", lead: null })).toMatchObject([
      { name: "panel", value: { id: "c1", note: "Note", lead: hero } },
    ]);
  });

  it("offers nothing where the editor holds the same instance", () => {
    expect(of({ id: "c1", note: "Note", lead: hero })).toEqual([]);
  });
});
