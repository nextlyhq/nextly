/**
 * The level of instances an update keeps, judged and read together: a field
 * cleared inside a kept instance is found before the transaction as a
 * top-level clear is, and what every kept instance holds, its translations
 * and the rows a level down, is read once for the whole list or zone, not
 * once per instance.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  pluginField,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  cachedCompanionReadiness,
  forgetCompanionReadiness,
} from "../../i18n/runtime/companion-readiness";
import { FieldGroupMutationService } from "../services/field-group-mutation-service";
import { writeFieldGroupType } from "../storage/field-group-type-key";

import {
  guard,
  guardPlugin,
  outcome,
  type Doc,
  type Method,
} from "./removal-judgement-fixtures";

/**
 * A field cleared inside an instance the update keeps, on a cold worker: one
 * database file, two boots. The first places a translated field group two
 * levels down and stores one; the second no longer places it, so only its
 * stored rows lead to it, and this worker holds no verdict for its companion.
 * Clearing the field above it, inside a kept instance, takes it.
 *
 * Runs on SQLite alone: the fixture needs one database file across two boots.
 */
describe("a field cleared inside a kept instance, found before its transaction", () => {
  let t: TestNextly | undefined;
  let dir: string | undefined;
  let previousDialect: string | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
    if (previousDialect === undefined) delete process.env.DB_DIALECT;
    else process.env.DB_DIALECT = previousDialect;
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function boot(dbPath: string, placesTile: boolean) {
    await t?.destroy();
    // The dialect a supplied adapter boots under is the caller's to name.
    process.env.DB_DIALECT = "sqlite";
    const adapter = await createAdapter({
      type: "sqlite",
      url: `file:${dbPath}`,
    } as Parameters<typeof createAdapter>[0]);
    t = await createTestNextly({
      adapter,
      plugins: [guardPlugin],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: "coldtile",
          localized: true,
          fields: [text({ name: "caption", localized: true }), guard()],
        }),
        defineFieldGroup({
          slug: "colddeck",
          fields: [
            text({ name: "title" }),
            ...(placesTile
              ? [fieldGroup({ name: "tile", component: "coldtile" })]
              : []),
          ],
        }),
        defineFieldGroup({
          slug: "coldwrap",
          fields: [
            text({ name: "label" }),
            fieldGroup({ name: "deck", component: "colddeck" }),
          ],
        }),
      ],
      collections: [
        defineCollection({
          slug: "coldpages",
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "wrap", component: "coldwrap" }),
          ],
        }),
        defineCollection({
          // Drafts kept: a save of a published entry that sends no status
          // is held as its working draft.
          slug: "coldheldpages",
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "wrap", component: "coldwrap" }),
          ],
        }),
      ],
      singles: [
        defineSingle({
          slug: "coldhome",
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "wrap", component: "coldwrap" }),
          ],
        }),
      ],
    } as never);
    return t;
  }

  /** The stored document: a deck holding a translated tile, published. */
  const published = {
    title: "Home",
    status: "published",
    wrap: {
      label: "w",
      deck: { title: "d", tile: { caption: "c", guard: "free" } },
    },
  };

  it("takes a stored descendant of the cleared field as a top-level clear does", async () => {
    previousDialect = process.env.DB_DIALECT;
    dir = mkdtempSync(join(tmpdir(), "nested-clear-"));
    const dbPath = join(dir, "nextly.db");
    await boot(dbPath, true);
    const { item } = await new Nextly({ overrideAccess: true }).create({
      collection: "coldpages",
      data: {
        title: "Home",
        wrap: {
          label: "w",
          deck: { title: "d", tile: { caption: "c", guard: "free" } },
        },
      },
    } as never);
    const id = String((item as Doc).id);

    const cold = await boot(dbPath, false);
    // Cold for the tile: nothing this worker has resolved names its companion.
    forgetCompanionReadiness(cold.adapter, "fg_coldtile_locales");
    expect(
      cachedCompanionReadiness(cold.adapter, "fg_coldtile_locales")
    ).toBeUndefined();

    const said = await outcome(
      new Nextly({ overrideAccess: true }).update({
        collection: "coldpages",
        id,
        data: { wrap: { label: "w2", deck: null }, _overwrite: true },
      } as never)
    );
    expect(said).toBe("saved");
    expect(await cold.adapter.select("fg_coldtile", {})).toEqual([]);
  }, 120_000);

  /**
   * A held change clearing the deck (`wrap: { deck: null }`), published by a
   * save that sends a sibling of it alone (`wrap: { label }`): the promotion
   * lays the publish over the held change field by field, so the deck's clear
   * goes live with it, and the discovery before the transaction finds what it
   * takes the same way, a stored tile no definition places among it.
   */
  it.each(["collection", "Single"])(
    "takes what a held nested clear removes, published by a %s save that sends a sibling",
    async kind => {
      previousDialect = process.env.DB_DIALECT;
      dir = mkdtempSync(join(tmpdir(), "held-nested-clear-"));
      const dbPath = join(dir, "nextly.db");
      await boot(dbPath, true);
      let id = "";
      if (kind === "collection") {
        const { item } = await new Nextly({ overrideAccess: true }).create({
          collection: "coldheldpages",
          data: published,
        } as never);
        id = String((item as Doc).id);
      } else {
        expect(
          await outcome(
            t!.nextly.updateSingle({
              slug: "coldhome",
              data: { ...published, _overwrite: true },
            } as never)
          )
        ).toBe("saved");
      }

      // The deck no longer places the tile: only its stored row leads to it.
      const cold = await boot(dbPath, false);
      const save = (data: Doc) =>
        outcome(
          kind === "collection"
            ? new Nextly({ overrideAccess: true }).update({
                collection: "coldheldpages",
                id,
                data: { ...data, _overwrite: true },
              } as never)
            : cold.nextly.updateSingle({
                slug: "coldhome",
                data: { ...data, _overwrite: true },
              } as never)
        );
      // Published again as this worker reads it, so the change below begins
      // from live values it can read; the tile stays stored.
      expect(await save({ title: "Home 2", status: "published" })).toBe(
        "saved"
      );
      // No status sent: the clear is held as the pending change.
      expect(await save({ wrap: { deck: null } })).toBe("saved");
      expect(await cold.adapter.select("fg_coldtile", {})).toHaveLength(1);
      // Published on a worker cold for the tile: nothing it has resolved names
      // the tile's companion, and the publish names neither deck nor tile.
      forgetCompanionReadiness(cold.adapter, "fg_coldtile_locales");

      expect(
        await save({ wrap: { label: "updated" }, status: "published" })
      ).toBe("saved");
      expect(await cold.adapter.select("fg_coldtile", {})).toEqual([]);
    },
    120_000
  );
});

/**
 * A list or zone update keeping every stored instance, each sending its
 * shared repeater whose judging field is kept per language: each kept
 * instance's drops are judged in every language it is stored in, so the
 * update reads their translations, and reads them once for the whole list or
 * zone, not once per instance.
 */
describe.each(getConfiguredTestDialects())(
  "a list's or a zone's kept instances' translations, read together (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const COMPANION = "fg_slidenote_locales";

    afterEach(async () => {
      vi.restoreAllMocks();
      await t?.destroy();
      t = undefined;
    });

    /**
     * The reads of the companion asked by parent ids (`IN`) while `write`
     * runs: on the adapter, which a transaction's own reads are forwarded to,
     * so a read on the pool and one on the write's transaction are each seen
     * once. Those whose query holds `asking` are counted: by default, those
     * asked by parent ids.
     */
    async function companionReadsOf(
      handle: TestNextly,
      write: () => Promise<unknown>,
      asking = '"op":"IN"'
    ): Promise<number> {
      let reads = 0;
      const adapter = handle.adapter as unknown as Record<string, Method>;
      const select = adapter.select.bind(handle.adapter);
      vi.spyOn(adapter, "select").mockImplementation((...args: unknown[]) => {
        if (
          args[0] === COMPANION &&
          JSON.stringify(args[1] ?? {}).includes(asking)
        ) {
          reads++;
        }
        return select(...args);
      });
      await write();
      return reads;
    }

    it.each(["many", "zone"])(
      "reads the translations of every instance %s keeps in one read",
      async (field: string) => {
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({
              slug: "slidenote",
              localized: true,
              fields: [
                text({ name: "heading" }),
                {
                  // Shared by every language, its guard kept per language.
                  name: "slides",
                  type: "repeater",
                  fields: [
                    pluginField({
                      name: "guard",
                      type: "removal-guard",
                      localized: true,
                    }),
                  ],
                } as never,
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "slidepages",
              fields: [
                text({ name: "title" }),
                fieldGroup({
                  name: "many",
                  component: "slidenote",
                  repeatable: true,
                }),
                fieldGroup({
                  name: "zone",
                  components: ["slidenote"],
                  repeatable: true,
                }),
              ],
            }),
          ],
        } as never);
        const trusted = new Nextly({ overrideAccess: true });
        const note = (heading: string) => {
          const instance: Doc = { heading, slides: [{ guard: "free" }] };
          if (field === "zone") writeFieldGroupType(instance, "slidenote");
          return instance;
        };
        const { item } = await trusted.create({
          collection: "slidepages",
          data: { title: "Home", [field]: [note("a"), note("b"), note("c")] },
        } as never);
        const id = String((item as Doc).id);
        const before = (await trusted.findByID({
          collection: "slidepages",
          id,
          depth: 1,
        } as never)) as Doc;
        const kept = before[field] as Doc[];
        expect(kept).toHaveLength(3);

        const reads = await companionReadsOf(t, () =>
          trusted.update({
            collection: "slidepages",
            id,
            data: {
              [field]: kept.map(each => ({
                ...each,
                heading: `${each.heading}2`,
              })),
              _overwrite: true,
            },
          } as never)
        );

        expect(reads).toBe(1);
        const after = (await trusted.findByID({
          collection: "slidepages",
          id,
          depth: 1,
        } as never)) as Doc;
        expect((after[field] as Doc[]).map(each => each.heading)).toEqual([
          "a2",
          "b2",
          "c2",
        ]);
      }
    );

    /**
     * Its judging field shared by every language, beside translated text:
     * each kept instance's drops are judged against its stored containers in
     * the write's language alone, and those are read once for the whole list
     * or zone too. Every read of the companion by parent is counted, whatever
     * it asks, as the one-instance read asks by equality.
     */
    it.each(["many", "zone"])(
      "reads the written language of every instance %s keeps in one read, its judging field shared",
      async (field: string) => {
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({
              slug: "slidenote",
              localized: true,
              fields: [
                text({ name: "heading", localized: true }),
                {
                  // Shared by every language, its guard too.
                  name: "box",
                  type: "group",
                  fields: [guard()],
                } as never,
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "slidepages",
              fields: [
                text({ name: "title" }),
                fieldGroup({
                  name: "many",
                  component: "slidenote",
                  repeatable: true,
                }),
                fieldGroup({
                  name: "zone",
                  components: ["slidenote"],
                  repeatable: true,
                }),
              ],
            }),
          ],
        } as never);
        const trusted = new Nextly({ overrideAccess: true });
        const note = (heading: string) => {
          const instance: Doc = { heading, box: { guard: "free" } };
          if (field === "zone") writeFieldGroupType(instance, "slidenote");
          return instance;
        };
        const { item } = await trusted.create({
          collection: "slidepages",
          data: { title: "Home", [field]: [note("a"), note("b"), note("c")] },
        } as never);
        const id = String((item as Doc).id);
        const before = (await trusted.findByID({
          collection: "slidepages",
          id,
          depth: 1,
        } as never)) as Doc;
        const kept = before[field] as Doc[];
        expect(kept).toHaveLength(3);

        const reads = await companionReadsOf(
          t,
          () =>
            trusted.update({
              collection: "slidepages",
              id,
              data: {
                [field]: kept.map(each => ({
                  ...each,
                  heading: `${each.heading}2`,
                })),
                _overwrite: true,
              },
            } as never),
          '"_parent"'
        );

        expect(reads).toBe(1);
        const after = (await trusted.findByID({
          collection: "slidepages",
          id,
          depth: 1,
        } as never)) as Doc;
        expect((after[field] as Doc[]).map(each => each.heading)).toEqual([
          "a2",
          "b2",
          "c2",
        ]);
      }
    );
  }
);

/**
 * A list update keeping every stored instance, each sending its own list or
 * zone of a field group a level down: the discovery before the transaction
 * reads the rows each kept instance holds there, and reads them once for the
 * whole level, not once per kept instance: whether it keeps them all, or
 * clears them.
 */
describe.each(getConfiguredTestDialects())(
  "a level's kept instances' rows, found together before the transaction (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const LEAVES = "fg_leafnote";

    afterEach(async () => {
      vi.restoreAllMocks();
      await t?.destroy();
      t = undefined;
    });

    /**
     * The reads of the field group a level down, beneath the kept branches,
     * asked while the discovery before the transaction runs
     * (`warmRemovalReadiness`), on the adapter.
     */
    async function discoveryReadsOf(
      handle: TestNextly,
      write: () => Promise<unknown>
    ): Promise<number> {
      let reads = 0;
      let discovering = false;
      const proto = FieldGroupMutationService.prototype as unknown as Record<
        string,
        Method
      >;
      const warm = proto.warmRemovalReadiness;
      vi.spyOn(proto, "warmRemovalReadiness").mockImplementation(
        async function (this: unknown, ...args: unknown[]) {
          discovering = true;
          try {
            return await warm.apply(this, args);
          } finally {
            discovering = false;
          }
        }
      );
      const adapter = handle.adapter as unknown as Record<string, Method>;
      const select = adapter.select.bind(handle.adapter);
      vi.spyOn(adapter, "select").mockImplementation((...args: unknown[]) => {
        // Those beneath the branches: not a removed leaf's own descendants.
        if (
          discovering &&
          args[0] === LEAVES &&
          JSON.stringify(args[1] ?? {}).includes('"fg_branchnote"')
        ) {
          reads++;
        }
        return select(...args);
      });
      await write();
      return reads;
    }

    /**
     * A page holding three branches, each with two leaves in `inner`, and
     * the branches as a read gives them back.
     */
    async function seeded(inner: string) {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "leafnote",
            localized: true,
            fields: [text({ name: "heading" })],
          }),
          defineFieldGroup({
            slug: "branchnote",
            fields: [
              text({ name: "label" }),
              fieldGroup({
                name: "leaves",
                component: "leafnote",
                repeatable: true,
              }),
              fieldGroup({
                name: "stems",
                components: ["leafnote"],
                repeatable: true,
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "branchpages",
            fields: [
              text({ name: "title" }),
              fieldGroup({
                name: "many",
                component: "branchnote",
                repeatable: true,
              }),
            ],
          }),
        ],
      } as never);
      const trusted = new Nextly({ overrideAccess: true });
      const leaf = (heading: string) => {
        const instance: Doc = { heading };
        if (inner === "stems") writeFieldGroupType(instance, "leafnote");
        return instance;
      };
      const branch = (label: string) => ({
        label,
        [inner]: [leaf(`${label}1`), leaf(`${label}2`)],
      });
      const { item } = await trusted.create({
        collection: "branchpages",
        data: {
          title: "Home",
          many: [branch("a"), branch("b"), branch("c")],
        },
      } as never);
      const id = String((item as Doc).id);
      const read = async () =>
        ((
          (await trusted.findByID({
            collection: "branchpages",
            id,
            depth: 2,
          } as never)) as Doc
        ).many ?? []) as Doc[];
      const kept = await read();
      expect(kept).toHaveLength(3);
      expect((kept[0]![inner] as Doc[]).length).toBe(2);
      const update = (many: Doc[]) =>
        trusted.update({
          collection: "branchpages",
          id,
          data: { many, _overwrite: true },
        } as never);
      return { kept, read, update, handle: t };
    }

    it.each(["leaves", "stems"])(
      "reads what every kept instance holds in %s in one read",
      async (inner: string) => {
        const { kept, read, update, handle } = await seeded(inner);

        const reads = await discoveryReadsOf(handle, () =>
          // Every branch kept, each keeping every leaf: nothing removed.
          update(
            kept.map(each => ({
              ...each,
              [inner]: (each[inner] as Doc[]).map(one => ({
                ...one,
                heading: `${String(one.heading)}x`,
              })),
            }))
          )
        );

        expect(reads).toBe(1);
        expect(
          (await read()).map(each =>
            (each[inner] as Doc[]).map(one => one.heading)
          )
        ).toEqual([
          ["a1x", "a2x"],
          ["b1x", "b2x"],
          ["c1x", "c2x"],
        ]);
      }
    );

    it.each(["leaves", "stems"])(
      "reads what every kept instance clears in %s in one read",
      async (inner: string) => {
        const { kept, read, update, handle } = await seeded(inner);

        const reads = await discoveryReadsOf(handle, () =>
          // Every branch kept, each clearing its leaves.
          update(kept.map(each => ({ ...each, [inner]: null })))
        );

        expect(reads).toBe(1);
        expect(
          (await read()).map(each => (each[inner] as Doc[] | null) ?? [])
        ).toEqual([[], [], []]);
      }
    );
  }
);
