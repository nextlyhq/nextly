/**
 * A save's moves, planned whole: each checked against the definitions before and after, refused
 * before anything is written where it cannot keep the values, and otherwise turned into the
 * statements its migration file carries, in the places of the file that keep every value.
 */
import { describe, expect, it } from "vitest";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import { planEntityMoves } from "../plan-moves";

const text = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, label: name, type: "text", ...extra }) as FieldDefinition;
const group = (
  name: string,
  fields: FieldDefinition[],
  extra: Record<string, unknown> = {}
) =>
  ({ name, label: name, type: "group", fields, ...extra }) as FieldDefinition;

const base = {
  table: "dc_posts",
  dialect: "sqlite" as const,
  localized: false,
  kind: "collection" as "collection" | "single" | "fieldGroup",
};

describe("planEntityMoves", () => {
  it("copies a field into an existing group before the file drops its column, and back on the way down", () => {
    // A name no system column holds: the table takes `title` back for itself once it is free.
    const planned = planEntityMoves({
      ...base,
      before: [text("subtitle"), group("meta", [])],
      after: [group("meta", [text("subtitle")])],
      moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
    });
    // An empty column carried as JSON null (over any stale key), then the copy.
    expect(planned.up.first).toHaveLength(2);
    expect(planned.up.first[0]).toContain(`json('null')`);
    expect(planned.up.first[1]).toContain(
      `UPDATE "dc_posts" SET "meta" = json_set`
    );
    expect(planned.up.last).toEqual([]);
    // Down: the file re-adds the column first; the value comes back after it, and the key goes.
    expect(planned.down.stops).toEqual([]);
    expect(planned.down.first).toEqual([]);
    expect(planned.down.last.join("\n")).toContain(
      `SET "subtitle" = json_extract`
    );
    expect(planned.down.last.join("\n")).toContain(`json_remove`);
    expect(planned.movedColumns).toEqual([
      { table: "dc_posts", column: "subtitle", into: "meta" },
    ]);
  });

  it("stops the way back first where the column it restores is required and an entry holds no value", () => {
    const planned = planEntityMoves({
      ...base,
      before: [text("subtitle", { required: true }), group("meta", [])],
      after: [group("meta", [text("subtitle", { required: true })])],
      moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
    });
    expect(planned.down.stops.join("\n")).toContain(
      `"nextly_unfilled_subtitle" ("needs_a_value_subtitle" INTEGER NOT NULL)`
    );
    // An optional field asks for no such stop.
    const optional = planEntityMoves({
      ...base,
      before: [text("subtitle"), group("meta", [])],
      after: [group("meta", [text("subtitle")])],
      moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
    });
    expect(optional.down.stops).toEqual([]);
    expect(optional.down.first).toEqual([]);
  });

  it("leaves a group the way back restores as required with its empty object, not NULL", () => {
    // Required before the save and optional after: the way back makes it required again first.
    const planned = planEntityMoves({
      ...base,
      before: [text("subtitle"), group("meta", [], { required: true })],
      after: [group("meta", [text("subtitle")])],
      moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
    });
    expect(planned.down.last.join("\n")).not.toContain(`SET "meta" = NULL`);
    const optional = planEntityMoves({
      ...base,
      before: [text("subtitle"), group("meta", [])],
      after: [group("meta", [text("subtitle")], { required: true })],
      moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
    });
    expect(optional.down.last.join("\n")).toContain(`SET "meta" = NULL`);
  });

  it("copies a field out of a group after the file adds its column, then clears the key", () => {
    const planned = planEntityMoves({
      ...base,
      // A name no system column holds: the table's own `title` is refused as a destination.
      before: [group("meta", [text("subtitle")])],
      after: [text("subtitle"), group("meta", [])],
      moves: [{ from: ["meta", "subtitle"], to: ["subtitle"] }],
    });
    expect(planned.up.stops).toEqual([]);
    expect(planned.up.first).toEqual([]);
    expect(planned.up.last.join("\n")).toContain(
      `SET "subtitle" = json_extract`
    );
    expect(planned.up.last.join("\n")).toContain(`json_remove`);
    // Down: before the file's down drops the column again, its value goes back into the group.
    expect(planned.down.first.join("\n")).toContain(`SET "meta" = json_set`);
    expect(planned.movedColumns).toEqual([]);
  });

  it("refuses a move into a group the same save creates, before anything is written", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title")],
        after: [group("meta", [text("title")])],
        moves: [{ from: ["title"], to: ["meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "Save the new group first, then move the field into it."
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move out of a group the same save deletes, before anything is written", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("meta", [text("title")])],
        after: [text("title")],
        moves: [{ from: ["meta", "title"], to: ["title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining(
                "Move the field out first, then delete the group."
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move the rule refuses, with the rule's own message", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("slug", { unique: true }), group("meta", [])],
        after: [group("meta", [text("slug", { unique: true })])],
        moves: [{ from: ["slug"], to: ["meta", "slug"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("cannot be kept unique"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move naming a field other than the one that moved, before it copies over that field", () => {
    // `title` moved to `meta.title`, but the move names `meta.other`, a field the group had.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), group("meta", [text("other")])],
        after: [group("meta", [text("other"), text("title")])],
        moves: [{ from: ["title"], to: ["meta", "other"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("a field of another name"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a group moved beside a field inside it, which the group's clearing would strand", () => {
    const details = (fields: FieldDefinition[]) => group("details", fields);
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("a", [details([text("title")])]), group("b", [])],
        after: [text("title"), group("a", []), group("b", [details([])])],
        moves: [
          { from: ["a", "details"], to: ["b", "details"] },
          { from: ["a", "details", "title"], to: ["title"] },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining("Save each move on its own."),
            }),
          ],
        },
      })
    );
  });

  it("plans nothing for a field keeping its path, into or out of a group with no name", () => {
    const nameless = (fields: FieldDefinition[]) =>
      ({ label: "Box", type: "group", fields }) as FieldDefinition;
    expect(
      planEntityMoves({
        ...base,
        before: [text("title")],
        after: [nameless([text("title")])],
        moves: [{ from: ["title"], to: ["title"] }],
      }).up
    ).toEqual({ stops: [], first: [], last: [] });
  });

  it("refuses a move into a group that replaces a virtual group of its name, which made no column", () => {
    const virtualMeta = {
      ...group("meta", []),
      virtual: true,
    } as FieldDefinition;
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), virtualMeta],
        after: [group("meta", [text("title")])],
        moves: [{ from: ["title"], to: ["meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining("Save the new group first"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move out onto a column a deleted field of another name still holds", () => {
    // `fooBar` and `foo_bar` share the column `foo_bar`: deleted beside the move, its values
    // would stay on every entry the move has nothing to carry for.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("fooBar"), group("meta", [text("foo_bar")])],
        after: [text("foo_bar"), group("meta", [])],
        moves: [{ from: ["meta", "foo_bar"], to: ["foo_bar"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "still holds another field before this save"
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move into a group whose old column another field takes in the same save", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("foo_bar"), group("meta", [])],
        after: [text("fooBar"), group("meta", [text("foo_bar")])],
        moves: [{ from: ["foo_bar"], to: ["meta", "foo_bar"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "is taken by another field in this save"
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a field moved into a group of its own name in its place, whose making would overwrite it first", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("g", [text("a")])],
        after: [group("g", [group("a", [text("a")])])],
        moves: [{ from: ["g", "a"], to: ["g", "a", "a"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringMatching(
                /^a cannot be moved .*inside its own place.*Move a somewhere else first, then into its new place in a later save\.$/
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a field moved up into the place of the group that held it", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("g", [group("a", [text("a")])])],
        after: [group("g", [text("a")])],
        moves: [{ from: ["g", "a", "a"], to: ["g", "a"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringMatching(
                /^a cannot be moved .*inside its own place.*Move a somewhere else first, then into its new place in a later save\.$/
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses two fields whose moves swap their places, each move keeping its field's own name", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), text("subtitle"), group("meta", [])],
        after: [group("meta", [text("title"), text("subtitle")])],
        moves: [
          { from: ["title"], to: ["meta", "subtitle"] },
          { from: ["subtitle"], to: ["meta", "title"] },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("keeps its name"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move into a group that was another kind of field before this save", () => {
    const json = (name: string) =>
      ({ name, label: name, type: "json" }) as FieldDefinition;
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), json("meta")],
        after: [group("meta", [text("title")])],
        moves: [{ from: ["title"], to: ["meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "was not a group before this save"
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move whose field the same save also renames", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), group("meta", [])],
        after: [text("subtitle"), group("meta", [text("title")])],
        moves: [{ from: ["title"], to: ["meta", "title"] }],
        renames: [{ from: "title", to: "subtitle" }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("also renamed"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move whose values are kept for each language, which these saves do not carry yet", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        localized: true,
        before: [
          text("tagline", { localized: true }),
          group("meta", [], { localized: true }),
        ],
        after: [
          group("meta", [text("tagline", { localized: true })], {
            localized: true,
          }),
        ],
        moves: [{ from: ["tagline"], to: ["meta", "tagline"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("kept for each language"),
            }),
          ],
        },
      })
    );
  });

  describe("a move of text kept for each language", () => {
    const translations = { slug: "posts", defaultLocale: "en", status: false };
    const locales = '"dc_posts_locales"';

    // The records a field's path names go with it, each way: the media library's uses and the
    // source text its translations were made from. Broken, they stay at the old path, where the
    // source text is swept as a removed field's; or a field group's, kept under each entity using
    // it, move by a path that is not theirs.
    it("moves the media uses and the source text kept by the field's path, both ways", () => {
      const fields = {
        before: [text("subtitle"), group("meta", [text("tag")])],
        after: [group("meta", [text("tag"), text("subtitle")])],
        moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
      };
      const planned = planEntityMoves({
        ...base,
        ...fields,
        localized: true,
        translations,
        mediaUses: { kind: "collection", slug: "posts" },
      });
      const naming = (statements: string[], table: string, path: string) =>
        statements.filter(
          s =>
            s.startsWith(`UPDATE "${table}" SET "field_path" = `) &&
            s.includes(`'${path}'`)
        ).length;
      expect(
        naming(planned.up.first, "nextly_media_usage", "meta.subtitle")
      ).toBe(1);
      expect(
        planned.up.first.filter(s =>
          s.startsWith(
            `UPDATE "nextly_translation_sources" SET "field_path" = 'meta#.subtitle' WHERE "scope_kind" = 'collection' AND "scope_slug" = 'posts' AND "field_path" = 'subtitle'`
          )
        )
      ).toHaveLength(1);
      expect(
        planned.down.first.filter(s =>
          s.startsWith(
            `UPDATE "nextly_translation_sources" SET "field_path" = 'subtitle' WHERE "scope_kind" = 'collection' AND "scope_slug" = 'posts' AND "field_path" = 'meta#.subtitle'`
          )
        )
      ).toHaveLength(1);
      // A field group's are kept under each entity that uses it.
      const fieldGroup = planEntityMoves({
        ...base,
        ...fields,
        localized: true,
        translations,
      });
      expect(
        fieldGroup.up.first.filter(s =>
          s.includes("nextly_translation_sources")
        )
      ).toEqual([]);
    });

    // The group already keeps text in each language, so its translations column is there: the
    // file copies each language's text into it, then drops the column the field left. Broken, the
    // text moves on the entity's own table, where it never was.
    it("moves the text into a group's translations column, then drops the column it left", () => {
      const planned = planEntityMoves({
        ...base,
        localized: true,
        translations,
        before: [text("subtitle"), group("meta", [text("tag")])],
        after: [group("meta", [text("tag"), text("subtitle")])],
        moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
      });
      expect(planned.translationColumns).toEqual({
        added: [],
        dropped: ["subtitle"],
        sources: ["subtitle"],
      });
      expect(
        planned.up.first.some(statement =>
          statement.startsWith(`UPDATE ${locales} SET "meta"`)
        )
      ).toBe(true);
      expect(planned.up.first.at(-1)).toBe(
        `ALTER TABLE ${locales} DROP COLUMN "subtitle";`
      );
      // And back: the column added again before the text returns to it.
      expect(planned.down.first[0]).toMatch(
        new RegExp(`^ALTER TABLE ${locales} ADD COLUMN "subtitle" `)
      );
      // Nothing of it on the entity's own table's columns.
      expect(planned.movedColumns).toEqual([]);
    });

    it("adds the translations column of a group that keeps no text before the move", () => {
      const number = (name: string) =>
        ({ name, label: name, type: "number" }) as FieldDefinition;
      const planned = planEntityMoves({
        ...base,
        localized: true,
        translations,
        before: [text("subtitle"), group("meta", [number("rank")])],
        after: [group("meta", [number("rank"), text("subtitle")])],
        moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
      });
      expect(planned.translationColumns).toEqual({
        added: ["meta"],
        dropped: ["subtitle"],
        sources: ["subtitle"],
      });
      expect(planned.up.first[0]).toMatch(
        new RegExp(`^ALTER TABLE ${locales} ADD COLUMN "meta" `)
      );
    });

    it("refuses it where the road passes no translations to run it in", () => {
      expect(() =>
        planEntityMoves({
          ...base,
          localized: true,
          before: [text("subtitle"), group("meta", [text("tag")])],
          after: [group("meta", [text("tag"), text("subtitle")])],
          moves: [{ from: ["subtitle"], to: ["meta", "subtitle"] }],
        })
      ).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "FIELD_MOVE_REFUSED",
                message: expect.stringContaining("kept for each language"),
              }),
            ],
          },
        })
      );
    });
  });

  it("refuses two moved fields of one name, whose places a swap could exchange", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [
          group("a", [text("title")]),
          group("b", [text("title")]),
          group("c", []),
          group("d", []),
        ],
        after: [
          group("a", []),
          group("b", []),
          group("c", [text("title")]),
          group("d", [text("title")]),
        ],
        moves: [
          { from: ["a", "title"], to: ["d", "title"] },
          { from: ["b", "title"], to: ["c", "title"] },
        ],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("Two fields named title"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move whose name another field also leaves its place with, which no move pairs", () => {
    // Which `title` went where is not known from the definitions; one hint leaves the other
    // field's values at a place nothing reads.
    const before = [
      group("a", [text("title")]),
      group("b", [text("title")]),
      group("c", []),
      group("d", []),
    ];
    const after = [
      group("a", []),
      group("b", []),
      group("c", [text("title")]),
      group("d", [text("title")]),
    ];
    expect(() =>
      planEntityMoves({
        ...base,
        before,
        after,
        moves: [{ from: ["a", "title"], to: ["d", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "Another field named title (b.title) also leaves its place"
              ),
            }),
          ],
        },
      })
    );
    // A field of that name leaving with a field at its own path still there is no rival.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("a", [text("title")]), group("d", []), text("title")],
        after: [group("a", []), group("d", [text("title")]), text("title")],
        moves: [{ from: ["a", "title"], to: ["d", "title"] }],
      })
    ).not.toThrow();
  });

  it("refuses moving into a group a top-level field the entity's admin settings name", () => {
    // The definition file holds the admin settings beside the fields, and is read again only
    // where they name a top-level field: one moved into a group would leave it unreadable.
    const moveHeadline = (admin: {
      useAsTitle?: string;
      defaultColumns?: string[];
    }) =>
      planEntityMoves({
        ...base,
        before: [text("headline"), group("meta", [])],
        after: [group("meta", [text("headline")])],
        moves: [{ from: ["headline"], to: ["meta", "headline"] }],
        admin,
      });
    for (const admin of [
      { useAsTitle: "headline" },
      { defaultColumns: ["slug", "headline"] },
    ]) {
      expect(() => moveHeadline(admin)).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "FIELD_MOVE_REFUSED",
                message: expect.stringContaining(
                  "headline is named in the admin settings"
                ),
              }),
            ],
          },
        })
      );
    }
    expect(() =>
      moveHeadline({ useAsTitle: "slug", defaultColumns: ["slug"] })
    ).not.toThrow();
  });

  it("refuses moving into a group a top-level field an enabled stored hook names", () => {
    // The executor hands a hook its stored config, whose settings name top-level fields.
    const moveSummary = (
      hooks: {
        hookId: string;
        enabled: boolean;
        config: Record<string, unknown>;
      }[]
    ) =>
      planEntityMoves({
        ...base,
        before: [text("summary"), group("meta", [])],
        after: [group("meta", [text("summary")])],
        moves: [{ from: ["summary"], to: ["meta", "summary"] }],
        hooks,
      });
    expect(() =>
      moveSummary([
        {
          hookId: "auto-slug",
          enabled: true,
          config: { sourceField: "summary", targetField: "slug" },
        },
      ])
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message:
                "summary is named by the Auto-generate Slug hook (sourceField), which reads and writes only top-level fields. Update the hook first, then move summary.",
            }),
          ],
        },
      })
    );
    // A disabled hook, one the executor does not know, and one naming another field run nothing.
    expect(() =>
      moveSummary([
        {
          hookId: "auto-slug",
          enabled: false,
          config: { sourceField: "summary" },
        },
        { hookId: "not-a-hook", enabled: true, config: { field: "summary" } },
        {
          hookId: "unique-validation",
          enabled: true,
          config: { field: "slug" },
        },
      ])
    ).not.toThrow();
  });

  it("refuses a move into a group off the title or slug column the table then keeps for itself", () => {
    for (const name of ["title", "slug"]) {
      expect(
        () =>
          planEntityMoves({
            ...base,
            before: [text(name), group("meta", [])],
            after: [group("meta", [text(name)])],
            moves: [{ from: [name], to: ["meta", name] }],
          }),
        name
      ).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "FIELD_MOVE_REFUSED",
                message: `${name} leaves the ${name} column, which every entry keeps for its own ${name} once no field is named ${name}. Rename ${name} first, then move it into the group.`,
              }),
            ],
          },
        })
      );
    }
  });

  it("leaves a same-path hint out of the checks of the moves together", () => {
    // A hint whose path stays the same moves nothing; beside a real move of a field of the same
    // name in other groups, it must not read as a second move of that name.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), group("a", [text("title")]), group("b", [])],
        after: [text("title"), group("a", []), group("b", [text("title")])],
        moves: [
          { from: ["title"], to: ["title"] },
          { from: ["a", "title"], to: ["b", "title"] },
        ],
      })
    ).not.toThrow();
  });

  it("asks a field group's table nothing of title or slug, whichever generator made it", () => {
    // A field group's table keeps its own columns (`_parent_id`, `_order`...), none named so,
    // whether the Builder made it or the code-first pipeline did.
    const outOnto =
      (
        kind: "fieldGroup" | "collection",
        builtBy: "fieldGroup" | "codeFirst" | "collection"
      ) =>
      () =>
        planEntityMoves({
          ...base,
          kind,
          builtBy,
          before: [group("meta", [text("title")])],
          after: [text("title"), group("meta", [])],
          moves: [{ from: ["meta", "title"], to: ["title"] }],
        });
    expect(outOnto("fieldGroup", "fieldGroup")).not.toThrow();
    expect(outOnto("fieldGroup", "codeFirst")).not.toThrow();
    // A collection's table keeps its own title while no field takes it, whoever made it.
    for (const builtBy of ["collection", "codeFirst"] as const) {
      expect(outOnto("collection", builtBy), builtBy).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                message: expect.stringContaining(
                  "Every entry already keeps its own title"
                ),
              }),
            ],
          },
        })
      );
    }
  });

  it("asks a Single's table nothing of created_by, a column only a collection's table keeps", () => {
    const outOnto = (kind: "single" | "collection") => () =>
      planEntityMoves({
        ...base,
        kind,
        before: [group("meta", [text("createdBy")])],
        after: [text("createdBy"), group("meta", [])],
        moves: [{ from: ["meta", "createdBy"], to: ["createdBy"] }],
      });
    expect(outOnto("single")).not.toThrow();
    expect(outOnto("collection")).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining("created_by"),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move out of a group onto the title or slug every entry keeps while no field takes it", () => {
    // With no top-level field of the name, the table keeps its own `title` and `slug` columns.
    for (const name of ["title", "slug"]) {
      const moveOut = (before: FieldDefinition[]) =>
        planEntityMoves({
          ...base,
          before,
          after: [text(name), group("meta", [])],
          moves: [{ from: ["meta", name], to: [name] }],
        });
      expect(() => moveOut([group("meta", [text(name)])]), name).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "FIELD_MOVE_REFUSED",
                message: `Every entry already keeps its own ${name} while no field is named ${name}, and moving ${name} there would write over it. Rename ${name} inside the group first, then move it out.`,
              }),
            ],
          },
        })
      );
    }
    // A column no system column holds moves as before.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("meta", [text("summary")])],
        after: [text("summary"), group("meta", [])],
        moves: [{ from: ["meta", "summary"], to: ["summary"] }],
      })
    ).not.toThrow();
  });

  it("empties no container on the way back where the group keeps its text on the language table", () => {
    const num = (name: string) =>
      ({ name, label: name, type: "number" }) as FieldDefinition;
    const unnamed = (fields: FieldDefinition[]) =>
      ({ type: "group", fields }) as unknown as FieldDefinition;
    /** The way back's statements that empty a container, for a move into `to` of `held`. */
    const emptied = (
      held: (...more: FieldDefinition[]) => FieldDefinition,
      to: string[]
    ) => {
      const { down } = planEntityMoves({
        ...base,
        localized: true,
        before: [num("views"), held()],
        after: [held(num("views"))],
        moves: [{ from: ["views"], to }],
      });
      const all = [...down.stops, ...down.first, ...down.last];
      // Nothing the way back runs names a table another file, or a later save, may have changed.
      expect(all.join("\n")).not.toContain("_locales");
      return all.filter(statement => statement.includes("= '{}'"));
    };
    const into = ["meta", "views"];
    const inside = ["meta", "inner", "views"];

    expect(
      emptied((...more) => group("meta", [text("note"), ...more]), into)
    ).toEqual([]);
    expect(
      emptied(
        (...more) => group("meta", [group("inner", [text("hint"), ...more])]),
        inside
      )
    ).toEqual([]);
    // A group with no text holds all it has itself: each container it was given goes again.
    expect(
      emptied((...more) => group("meta", [num("keep"), ...more]), into)
    ).toHaveLength(1);
    expect(
      emptied(
        (...more) => group("meta", [group("inner", [num("keep"), ...more])]),
        inside
      )
    ).toHaveLength(2);
    // Inside a group with no name, a group's text is in the group's own structure.
    expect(
      emptied(
        (...more) => unnamed([group("meta", [text("note"), ...more])]),
        into
      )
    ).toHaveLength(1);
  });

  it("writes nothing for a move whose group only changes its spelling, keeping the same column and key", () => {
    // `seoMeta` and `seo_meta` are one column: copying the key onto itself, then clearing the
    // place it left, would delete every value.
    const planned = planEntityMoves({
      ...base,
      before: [group("seoMeta", [text("summary")])],
      after: [group("seo_meta", [text("summary")])],
      moves: [{ from: ["seoMeta", "summary"], to: ["seo_meta", "summary"] }],
    });
    expect([
      ...planned.up.stops,
      ...planned.up.first,
      ...planned.up.last,
      ...planned.down.stops,
      ...planned.down.first,
      ...planned.down.last,
    ]).toEqual([]);
    expect(planned.movedColumns).toEqual([]);
    expect(planned.refilledColumns).toEqual([]);
    // A key that does change within the column still moves.
    const nested = planEntityMoves({
      ...base,
      before: [group("meta", [group("inner", [text("summary")])])],
      after: [group("meta", [group("inner", []), text("summary")])],
      moves: [{ from: ["meta", "inner", "summary"], to: ["meta", "summary"] }],
    });
    expect(nested.up.first.length + nested.up.last.length).toBeGreaterThan(0);
  });

  it("refuses a group that takes the column of a JSON field it replaces, under a name of another spelling", () => {
    // `seoMeta` and `seo_meta` share one column: the JSON field's keys would stay in the group.
    const json = (name: string) =>
      ({ name, label: name, type: "json" }) as FieldDefinition;
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), json("seoMeta")],
        after: [group("seo_meta", [text("title")])],
        moves: [{ from: ["title"], to: ["seo_meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining(
                "seo_meta was not a group before this save"
              ),
            }),
          ],
        },
      })
    );
  });

  it("refuses a move whose name another field also arrives with, which no move pairs", () => {
    // One `title` left and two arrived: which one it became is not known from the definitions,
    // and the hint could carry its values to the field that was only added.
    const after = [
      group("a", []),
      group("c", [text("title")]),
      group("d", [text("title")]),
    ];
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("a", [text("title")]), group("c", []), group("d", [])],
        after,
        moves: [{ from: ["a", "title"], to: ["d", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "Another field named title (c.title) also arrives in this save"
              ),
            }),
          ],
        },
      })
    );
    // A field renamed to that name at the top arrives under it without being a rival.
    expect(() =>
      planEntityMoves({
        ...base,
        before: [group("a", [text("title")]), group("d", []), text("headline")],
        after: [group("a", []), group("d", [text("title")]), text("title")],
        moves: [{ from: ["a", "title"], to: ["d", "title"] }],
        renames: [{ from: "headline", to: "title" }],
      })
    ).not.toThrow();
  });

  it("refuses a move into a nested group that was another kind of field before this save", () => {
    const json = (name: string) =>
      ({ name, label: name, type: "json" }) as FieldDefinition;
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), group("g", [json("meta")])],
        after: [group("g", [group("meta", [text("title")])])],
        moves: [{ from: ["title"], to: ["g", "meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining(
                "g.meta was not a group before this save"
              ),
            }),
          ],
        },
      })
    );
  });

  it("does not refuse a move between groups beside a rename of an unrelated column of its field's name", () => {
    const planned = planEntityMoves({
      ...base,
      before: [
        text("title"),
        group("meta", [text("title")]),
        group("extra", []),
      ],
      after: [
        text("subtitle"),
        group("meta", []),
        group("extra", [text("title")]),
      ],
      moves: [{ from: ["meta", "title"], to: ["extra", "title"] }],
      renames: [{ from: "title", to: "subtitle" }],
    });
    expect(planned.up.first.join("\n")).toContain(`"extra"`);
  });

  it("refuses an optional field made required as it moves into a group", () => {
    expect(() =>
      planEntityMoves({
        ...base,
        before: [text("title"), group("meta", [])],
        after: [group("meta", [text("title", { required: true })])],
        moves: [{ from: ["title"], to: ["meta", "title"] }],
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "FIELD_MOVE_REFUSED",
              message: expect.stringContaining("made required as it moves"),
            }),
          ],
        },
      })
    );
  });

  it("plans nothing for a save that moves nothing", () => {
    expect(
      planEntityMoves({
        ...base,
        before: [text("title")],
        after: [text("title")],
        moves: [],
      })
    ).toEqual({
      up: { stops: [], first: [], last: [] },
      down: { stops: [], first: [], last: [] },
      movedColumns: [],
      refilledColumns: [],
      translationColumns: { added: [], dropped: [], sources: [] },
    });
  });
});

describe("every stop of a save's moves comes before any of its writes", () => {
  const flag = {
    name: "flag",
    label: "flag",
    type: "checkbox",
  } as FieldDefinition;
  const published = {
    name: "published",
    label: "published",
    type: "date",
  } as FieldDefinition;
  const before = [
    text("summary"),
    group("meta", [text("code"), flag]),
    group("seo", [text("tag")]),
    published,
  ];
  const after = [
    text("code", { unique: true }),
    flag,
    group("meta", [text("summary"), text("tag"), published]),
    group("seo", []),
  ];
  const into = { from: ["summary"], to: ["meta", "summary"] };
  const between = { from: ["seo", "tag"], to: ["meta", "tag"] };
  const unique = { from: ["meta", "code"], to: ["code"] };
  const checkbox = { from: ["meta", "flag"], to: ["flag"] };
  const date = { from: ["published"], to: ["meta", "published"] };

  /** What leads one way of the file, in order: the stops, then what the moves write first. */
  const leading = (way: {
    stops: readonly string[];
    first: readonly string[];
  }) => [...way.stops, ...way.first];
  /** Where the last stop and the first write stand among `statements`. */
  const order = (statements: readonly string[]) => {
    const at = (is: RegExp) =>
      statements.flatMap((statement, i) => (is.test(statement) ? [i] : []));
    return {
      lastStop: Math.max(
        ...at(/nextly_(unkept|unfilled|repeated|unreadable_date)_/)
      ),
      firstWrite: Math.min(...at(/^UPDATE /)),
    };
  };

  describe.each(["sqlite", "postgresql", "mysql"] as const)("%s", dialect => {
    it.each([
      ["a repeat's", [into, between, checkbox, date, unique]],
      ["a checkbox's", [between, unique, date, into, checkbox]],
      ["a date's", [into, unique, checkbox, between, date]],
    ])("with %s stop last in the request", (_, moves) => {
      const { up } = planEntityMoves({
        ...base,
        dialect,
        before,
        after,
        moves,
        mediaUses: { kind: "collection", slug: "posts" },
      });
      const { lastStop, firstWrite } = order(leading(up));
      expect(lastStop).toBeGreaterThanOrEqual(0);
      expect(lastStop).toBeLessThan(firstWrite);
    });

    it("on the way down", () => {
      const { down } = planEntityMoves({
        ...base,
        dialect,
        before,
        after,
        moves: [unique, between, checkbox, date, into],
        mediaUses: { kind: "collection", slug: "posts" },
      });
      const { lastStop, firstWrite } = order(leading(down));
      expect(lastStop).toBeGreaterThanOrEqual(0);
      expect(lastStop).toBeLessThan(firstWrite);
    });
  });
});
