/**
 * What an update removes of a field group is found before its transaction
 * opens, and the transaction never asks the pool.
 *
 * An update that clears a field-group field, or sends a list or a zone that
 * leaves stored instances out, removes them, and their translations are
 * judged inside the save's transaction, where a companion's readiness can only
 * be read. So the removals are found first, on the pool, with the companions
 * of everything they take resolved. Found inside the transaction instead, the
 * same reads wait for the one connection the transaction holds wherever the
 * pool has only one (PostgreSQL or MySQL sized to one), and the save stalls
 * until a timeout; on a larger pool it saves all the same. So the test watches
 * where each read is asked, not only whether the save completes: whether a
 * transaction is open in the read's own flow as it is made, wherever in the
 * write that transaction was opened.
 *
 * What the discovery finds is what the write takes, and no more: a field
 * cleared inside an instance the update keeps is found as the top-level clear
 * is, a zone's one instance sent back without its id is kept, as its save
 * keeps it, and a field group whose companion is not there yet, its values
 * still on its own table, is judged from that table inside the transaction,
 * as the discovery found it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  pluginField,
  text,
} from "../../../config";
import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { createAdapter } from "../../../database/factory";
import { Nextly } from "../../../direct-api/nextly";
import type { PluginFieldValidateArgs } from "../../../plugins/contributions";
import { definePlugin } from "../../../plugins/plugin-context";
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
import { nameStoredInstance } from "../one-instance";
import { zoneLeftOut } from "../services/field-group-left-out";
import { FieldGroupMutationService } from "../services/field-group-mutation-service";
import { writeFieldGroupType } from "../storage/field-group-type-key";

type Doc = Record<string, unknown>;
type Method = (this: unknown, ...args: unknown[]) => Promise<unknown>;

const PAGES = "foundfirstpages";

/** One instance of the zone, typed as the zone stores it. */
function typed(data: Doc): Doc {
  const instance = { ...data };
  writeFieldGroupType(instance, "foundnote");
  return instance;
}

describe.each(getConfiguredTestDialects())(
  "a removal found before its transaction (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let trusted: Nextly;
    /** Each read of stored instances asked on the pool, and whether a transaction was open in its flow. */
    let poolReads: { method: string; inside: boolean }[] = [];

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "foundnote",
            localized: true,
            fields: [text({ name: "heading" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: PAGES,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "one", component: "foundnote" }),
              fieldGroup({
                name: "many",
                component: "foundnote",
                repeatable: true,
              }),
              fieldGroup({
                name: "zone",
                components: ["foundnote"],
                repeatable: true,
              }),
            ],
          }),
        ],
      } as never);
      trusted = new Nextly({ overrideAccess: true });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    afterEach(() => {
      vi.restoreAllMocks();
      poolReads = [];
    });

    /**
     * Watches the pooled reads of stored instances, each with whether a
     * transaction is open in its flow as it is made: the adapter's own
     * answer, so a read moved anywhere inside the transaction's callback is
     * seen there, before any field-group save starts.
     */
    function watch(): void {
      const proto = FieldGroupMutationService.prototype as unknown as Record<
        string,
        Method
      >;
      const record = (method: string, pooled: (args: unknown[]) => boolean) => {
        const original = proto[method];
        vi.spyOn(proto, method).mockImplementation(function (
          this: unknown,
          ...args: unknown[]
        ) {
          if (pooled(args)) {
            poolReads.push({
              method,
              inside: t.adapter.transactionOpenInFlow(),
            });
          }
          return original.apply(this, args);
        });
      };
      // A clear's read of the field's instances with no transaction.
      record("instancesHeldBy", args => args[2] === undefined);
      // The discovery reads what a clear, a list or a zone takes a level at
      // a time, always pooled; a pooled save's own read of them too.
      record("levelRowsOf", () => true);
      record("getExistingInstances", () => true);
    }

    async function stored(): Promise<string> {
      const { item } = await trusted.create({
        collection: PAGES,
        data: {
          title: "Home",
          one: { heading: "one" },
          many: [{ heading: "a" }, { heading: "b" }],
          zone: [typed({ heading: "c" }), typed({ heading: "d" })],
        },
      } as never);
      return String((item as Doc).id);
    }

    const read = async (id: string) =>
      (await trusted.findByID({
        collection: PAGES,
        id,
        depth: 1,
      } as never)) as Doc;

    it("finds a cleared field's instances on the pool, before the transaction", async () => {
      const id = await stored();
      watch();
      await trusted.update({
        collection: PAGES,
        id,
        data: { one: null, _overwrite: true },
      } as never);

      expect(poolReads).toContainEqual({
        method: "levelRowsOf",
        inside: false,
      });
      expect(poolReads.filter(r => r.inside)).toEqual([]);
      expect((await read(id)).one ?? null).toBeNull();
    });

    it("finds what a list and a zone leave out on the pool, before the transaction", async () => {
      const id = await stored();
      const before = await read(id);
      const keep = (field: string) => [(before[field] as Doc[])[0]];
      watch();
      await trusted.update({
        collection: PAGES,
        id,
        data: { many: keep("many"), zone: keep("zone"), _overwrite: true },
      } as never);

      expect(poolReads).toContainEqual({
        method: "levelRowsOf",
        inside: false,
      });
      expect(poolReads.filter(r => r.inside)).toEqual([]);
      const after = await read(id);
      expect((after.many as Doc[]).map(r => r.heading)).toEqual(["a"]);
      expect((after.zone as Doc[]).map(r => r.heading)).toEqual(["c"]);
    });
  }
);

/**
 * A field type judging its value being dropped: a value `kept` may not be
 * taken, nor one `kept-live` by a write that publishes, and one that can't be
 * read may not either, so a removal of any of them is refused and any other
 * removal passes.
 */
const guardPlugin = definePlugin({
  name: "@test/removal-guard",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    fieldTypes: [
      {
        type: "removal-guard",
        storage: "text",
        component: "@test/removal-guard/admin#Guard",
        validateEmpty: true,
        validate: (_value: unknown, args: PluginFieldValidateArgs) => {
          const dropped = args.dropped;
          if (dropped === undefined) return true;
          if (!dropped.readable) return "An unread guard may not be dropped";
          if (
            dropped.stored === "kept-live" &&
            (args.data as { status?: unknown } | undefined)?.status ===
              "published"
          ) {
            return "A kept guard may not be dropped";
          }
          return dropped.stored === "kept"
            ? "A kept guard may not be dropped"
            : true;
        },
      },
    ],
  },
});

const guard = () => pluginField({ name: "guard", type: "removal-guard" });

/** A Single whose saves of its published document are held as its pending change. */
const HELD_HOME = "heldjudgedhome";

/** What a write said: `saved`, or its refusal as JSON. */
const outcome = (write: Promise<unknown>) =>
  write.then(
    () => "saved",
    (error: unknown) => JSON.stringify(error)
  );

describe.each(getConfiguredTestDialects())(
  "what a removal judges, as its write takes it (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const q = (id: string) => (dialect === "mysql" ? `\`${id}\`` : `"${id}"`);

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    async function boot(): Promise<TestNextly> {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [guardPlugin],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "keptnote",
            fields: [text({ name: "heading" }), guard()],
          }),
          defineFieldGroup({
            slug: "fallnote",
            localized: true,
            fields: [text({ name: "heading", localized: true }), guard()],
          }),
        ],
        collections: [
          defineCollection({
            slug: "judgedpages",
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "hero", components: ["keptnote"] }),
              fieldGroup({ name: "one", component: "fallnote" }),
            ],
          }),
          defineCollection({
            // Drafts kept: a save of a published entry that sends no status
            // is held as its working draft.
            slug: "heldjudgedpages",
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "one", component: "fallnote" }),
            ],
          }),
        ],
        singles: [
          defineSingle({
            slug: HELD_HOME,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "one", component: "fallnote" }),
            ],
          }),
        ],
      } as never);
      return t;
    }

    const trusted = () => new Nextly({ overrideAccess: true });

    async function made(data: Doc): Promise<string> {
      const { item } = await trusted().create({
        collection: "judgedpages",
        data: { title: "Home", ...data },
      } as never);
      return String((item as Doc).id);
    }

    const update = (id: string, data: Doc) =>
      outcome(
        trusted().update({
          collection: "judgedpages",
          id,
          data: { ...data, _overwrite: true },
        } as never)
      );

    const read = async (id: string) =>
      (await trusted().findByID({
        collection: "judgedpages",
        id,
        depth: 1,
      } as never)) as Doc;

    it("keeps a zone's one instance sent back without its id, as its save keeps it", async () => {
      await boot();
      const note = (heading: string) => {
        const instance: Doc = { heading, guard: "kept" };
        writeFieldGroupType(instance, "keptnote");
        return instance;
      };
      const id = await made({ hero: note("one") });
      // A zone reads as a list, of one here.
      const [before] = (await read(id)).hero as Doc[];
      expect(before?.id).toBeDefined();

      // The same field group, under no id: the stored instance, updated in
      // place, its guard kept as it was.
      expect(await update(id, { hero: note("two") })).toBe("saved");
      const after = (await read(id)).hero as Doc[];
      expect(after.map(each => [each.id, each.heading])).toEqual([
        [before!.id, "two"],
      ]);
    });

    /**
     * An entry holding `one`, its field group's companion then gone and its
     * translated column on its own table, as before the companion's
     * migration: the values a removal takes are all on that table.
     */
    async function beforeItsCompanion(one: Doc): Promise<string> {
      const handle = await boot();
      await handle.adapter.executeQuery(
        `ALTER TABLE ${q("fg_fallnote")} ADD COLUMN ${q("heading")} text`
      );
      const id = await made({ one });
      const companion = "fg_fallnote_locales";
      await handle.adapter.executeQuery(`DROP TABLE IF EXISTS ${q(companion)}`);
      forgetCompanionReadiness(handle.adapter, companion);
      return id;
    }

    it("judges a removal from the field group's own table where its companion is not there yet", async () => {
      const id = await beforeItsCompanion({ heading: "Hello", guard: "free" });

      expect(await update(id, { one: null })).toBe("saved");
      expect((await read(id)).one ?? null).toBeNull();
    });

    it("judges a held clear of a published entry from the field group's own table too", async () => {
      const handle = await boot();
      await handle.adapter.executeQuery(
        `ALTER TABLE ${q("fg_fallnote")} ADD COLUMN ${q("heading")} text`
      );
      const published = async (guarded: string) => {
        const { item } = await trusted().create({
          collection: "heldjudgedpages",
          data: {
            title: "Home",
            status: "published",
            one: { heading: "Hello", guard: guarded },
          },
        } as never);
        return String((item as Doc).id);
      };
      const free = await published("free");
      const kept = await published("kept");
      const companion = "fg_fallnote_locales";
      await handle.adapter.executeQuery(`DROP TABLE IF EXISTS ${q(companion)}`);
      forgetCompanionReadiness(handle.adapter, companion);
      // No status sent: each clear is held as the entry's working draft.
      const heldClear = (id: string) =>
        outcome(
          trusted().update({
            collection: "heldjudgedpages",
            id,
            data: { one: null, _overwrite: true },
          } as never)
        );

      expect(await heldClear(free)).toBe("saved");
      // Held: the live entry still holds what the draft clears.
      const live = (await trusted().findByID({
        collection: "heldjudgedpages",
        id: free,
        depth: 1,
      } as never)) as Doc;
      expect((live.one as Doc).guard).toBe("free");
      expect(await heldClear(kept)).toContain(
        "A kept guard may not be dropped"
      );
    });

    it("judges a held clear a Single's status-only publish puts live from the field group's own table", async () => {
      const handle = await boot();
      await handle.adapter.executeQuery(
        `ALTER TABLE ${q("fg_fallnote")} ADD COLUMN ${q("heading")} text`
      );
      const save = (data: Doc) =>
        outcome(
          handle.nextly.updateSingle({
            slug: HELD_HOME,
            data: { ...data, _overwrite: true },
          } as never)
        );
      const live = async () =>
        (await handle.nextly.findSingle({
          slug: HELD_HOME,
          depth: 1,
        } as never)) as Doc;
      expect(
        await save({
          title: "Home",
          status: "published",
          one: { heading: "Hello", guard: "free" },
        })
      ).toBe("saved");
      // No status sent: the clear is held as the Single's pending change.
      expect(await save({ one: null })).toBe("saved");
      expect(((await live()).one as Doc).guard).toBe("free");
      const companion = "fg_fallnote_locales";
      await handle.adapter.executeQuery(`DROP TABLE IF EXISTS ${q(companion)}`);
      forgetCompanionReadiness(handle.adapter, companion);

      // The publish sends no field group: the clear it puts live is the
      // pending change's.
      expect(await save({ status: "published" })).toBe("saved");
      expect((await live()).one ?? null).toBeNull();
    });

    it.each([
      ["free", "publishes"],
      // Kept from a write that publishes alone: held, then judged as it goes live.
      ["kept-live", "refuses"],
    ])(
      "judges a held clear a Single's publish of every language puts live from the field group's own table (%s guard: %s)",
      async (guarded: string, verdict: string) => {
        const handle = await boot();
        await handle.adapter.executeQuery(
          `ALTER TABLE ${q("fg_fallnote")} ADD COLUMN ${q("heading")} text`
        );
        const save = (data: Doc) =>
          outcome(
            handle.nextly.updateSingle({
              slug: HELD_HOME,
              data: { ...data, _overwrite: true },
            } as never)
          );
        const live = async () =>
          (await handle.nextly.findSingle({
            slug: HELD_HOME,
            depth: 1,
          } as never)) as Doc;
        expect(
          await save({
            title: "Home",
            status: "published",
            one: { heading: "Hello", guard: guarded },
          })
        ).toBe("saved");
        // No status sent: the clear is held as the Single's pending change.
        expect(await save({ one: null })).toBe("saved");
        const companion = "fg_fallnote_locales";
        await handle.adapter.executeQuery(
          `DROP TABLE IF EXISTS ${q(companion)}`
        );
        forgetCompanionReadiness(handle.adapter, companion);

        // Every language published at once: the clear it puts live is the
        // pending change's, judged from the field group's own table.
        const said = await outcome(
          handle
            .getService("singleEntryService")
            .publishAllLocales(HELD_HOME, {
              overrideAccess: true,
              data: { _overwrite: true },
            })
            .then(result => {
              if ((result as { success?: boolean }).success === false) {
                throw result;
              }
              return result;
            })
        );

        if (verdict === "publishes") {
          expect(said).toBe("saved");
          expect((await live()).one ?? null).toBeNull();
        } else {
          expect(said).toContain("A kept guard may not be dropped");
          expect(((await live()).one as Doc).guard).toBe("kept-live");
        }
      }
    );

    it("judges a held clear an entry's status-only publish puts live from the field group's own table", async () => {
      const handle = await boot();
      await handle.adapter.executeQuery(
        `ALTER TABLE ${q("fg_fallnote")} ADD COLUMN ${q("heading")} text`
      );
      const { item } = await trusted().create({
        collection: "heldjudgedpages",
        data: {
          title: "Home",
          status: "published",
          one: { heading: "Hello", guard: "free" },
        },
      } as never);
      const id = String((item as Doc).id);
      const save = (data: Doc) =>
        outcome(
          trusted().update({
            collection: "heldjudgedpages",
            id,
            data: { ...data, _overwrite: true },
          } as never)
        );
      const live = async () =>
        (await trusted().findByID({
          collection: "heldjudgedpages",
          id,
          depth: 1,
        } as never)) as Doc;
      // No status sent: the clear is held as the entry's working draft.
      expect(await save({ one: null })).toBe("saved");
      expect(((await live()).one as Doc).guard).toBe("free");
      const companion = "fg_fallnote_locales";
      await handle.adapter.executeQuery(`DROP TABLE IF EXISTS ${q(companion)}`);
      forgetCompanionReadiness(handle.adapter, companion);

      // The publish sends no field group: the clear it puts live is the
      // working draft's.
      expect(await save({ status: "published" })).toBe("saved");
      expect((await live()).one ?? null).toBeNull();
    });

    it("refuses such a removal by what the field group's own table holds", async () => {
      const id = await beforeItsCompanion({ heading: "Hello", guard: "kept" });

      const said = await update(id, { one: null });
      expect(said).toContain("A kept guard may not be dropped");
      expect(((await read(id)).one as Doc).guard).toBe("kept");
    });
  }
);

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

/** Whether the switched guard refuses a drop now; see `switchGuardPlugin`. */
const guarding = { on: true };

/**
 * A field type judging its value being dropped, as `guardPlugin`'s does, but
 * only while `guarding.on`: so a change can be held with the guard off and
 * judged as it goes live with the guard on.
 */
const switchGuardPlugin = definePlugin({
  name: "@test/switch-guard",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    fieldTypes: [
      {
        type: "switch-guard",
        storage: "text",
        component: "@test/switch-guard/admin#Guard",
        validateEmpty: true,
        validate: (_value: unknown, args: PluginFieldValidateArgs) =>
          guarding.on && args.dropped !== undefined
            ? "A guarded value may not be dropped"
            : true,
      },
    ],
  },
});

/**
 * A Single's change of its shared part alone, published: its pending change
 * holds the instance's structure and shared values, never the text kept per
 * language, and the publish keeps each kept row's text as it is. So a kept
 * row's translated judging field is not dropped by it, while a row the change
 * removes is, in every language.
 */
describe.each(getConfiguredTestDialects())(
  "a Single's shared part published alone, judged as it writes (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const SLUG = "sharedguardhome";

    afterEach(async () => {
      guarding.on = true;
      await t?.destroy();
      t = undefined;
    });

    async function boot() {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [switchGuardPlugin],
        // Drafts kept by part: the shared part's change is held apart.
        perLanguageStorage: true,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "slideguard",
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
                    type: "switch-guard",
                    localized: true,
                  }),
                ],
              } as never,
            ],
          }),
        ],
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              text({ name: "author", localized: false }),
              fieldGroup({ name: "one", component: "slideguard" }),
            ],
          }),
        ],
      } as never);
      const singles = t.getService("singleEntryService");
      const save = (data: Doc) =>
        singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { overrideAccess: true, locale: "en" }
        );
      const live = async () =>
        ((
          await singles.get(SLUG, {
            overrideAccess: true,
            locale: "en",
            fallbackLocale: false,
          })
        ).data ?? {}) as Doc;
      const publishShared = () =>
        singles.publishParts(
          { slug: SLUG, overrideAccess: true, data: { _overwrite: true } },
          { direction: "publish", locales: [], shared: true } as never
        );
      const first = await save({
        title: "Home",
        author: "Bea",
        one: { heading: "Hello", slides: [{ guard: "kept" }] },
        status: "published",
      });
      expect(first.success, JSON.stringify(first)).toBe(true);
      return { save, live, publishShared };
    }

    /** The live document as a form sends it back: no status, so a save of it is held. */
    function form(doc: Doc): Doc {
      const { status: _status, ...rest } = doc;
      return rest;
    }

    it("keeps a kept row's translated guard, which the shared part does not hold", async () => {
      const { save, live, publishShared } = await boot();
      const before = form(await live());
      // The whole form, its shared author changed: held.
      const held = await save({ ...before, author: "Ada" });
      expect(held.success, JSON.stringify(held)).toBe(true);
      expect((await live()).author).toBe("Bea");

      const published = await publishShared();

      expect(published.success, JSON.stringify(published)).toBe(true);
      const after = await live();
      expect(after.author).toBe("Ada");
      expect(((after.one as Doc).slides as Doc[]).map(s => s.guard)).toEqual([
        "kept",
      ]);
    });

    it("still judges a row the shared part removes", async () => {
      const { save, live, publishShared } = await boot();
      const before = form(await live());
      // Held with the guard off, the row taken out; judged as it goes live.
      guarding.on = false;
      const held = await save({
        ...before,
        author: "Ada",
        one: { ...(before.one as Doc), slides: [] },
      });
      expect(held.success, JSON.stringify(held)).toBe(true);
      guarding.on = true;

      const said = await outcome(publishShared());

      expect(said).toContain("slides[0].guard");
      expect(said).toContain("A guarded value may not be dropped");
      const after = await live();
      expect(after.author).toBe("Bea");
      expect(((after.one as Doc).slides as Doc[]).map(s => s.guard)).toEqual([
        "kept",
      ]);
    });
  }
);

/**
 * Two field groups placed side by side in one instance, each stored in a
 * table of its own under the same instance id, which each table allows on
 * its own. Clearing the instance takes both, and each is judged by its own
 * stored row: the first's kept guard refuses the clear, whichever table is
 * read last.
 */
describe.each(getConfiguredTestDialects())(
  "two removed instances sharing an id in different tables (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    it.each([
      ["first", "second"],
      ["second", "first"],
    ])(
      "judges each by its own row, the %s holding the kept guard",
      async (keeps: string, empty: string) => {
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({ slug: "pairleft", fields: [guard()] }),
            defineFieldGroup({ slug: "pairright", fields: [guard()] }),
            defineFieldGroup({
              slug: "pairnote",
              fields: [
                text({ name: "label" }),
                fieldGroup({ name: "first", component: "pairleft" }),
                fieldGroup({ name: "second", component: "pairright" }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "pairpages",
              fields: [
                text({ name: "title" }),
                fieldGroup({ name: "parent", component: "pairnote" }),
              ],
            }),
          ],
        } as never);
        const trusted = new Nextly({ overrideAccess: true });
        const { item } = await trusted.create({
          collection: "pairpages",
          data: {
            title: "Home",
            parent: {
              label: "p",
              [keeps]: { guard: "kept" },
              [empty]: { guard: "" },
            },
          },
        } as never);
        const id = String((item as Doc).id);
        const ids = async (table: string) =>
          (await t!.adapter.select<Doc>(table, {})).map(row => String(row.id));
        // Both under one id, each in its own table: a write given a UUID keeps
        // it where its own table holds no row of it (`usableGivenInstanceId`).
        const shared = randomUUID();
        for (const table of ["fg_pairleft", "fg_pairright"]) {
          const [was] = await ids(table);
          await t.adapter.update(
            table,
            { id: shared },
            { and: [{ column: "id", op: "=", value: was }] }
          );
        }
        expect(await ids("fg_pairleft")).toEqual([shared]);
        expect(await ids("fg_pairright")).toEqual([shared]);

        const said = await outcome(
          trusted.update({
            collection: "pairpages",
            id,
            data: { parent: null, _overwrite: true },
          } as never)
        );

        expect(said).toContain("A kept guard may not be dropped");
        expect(await ids("fg_pairleft")).toEqual([shared]);
        expect(await ids("fg_pairright")).toEqual([shared]);
      }
    );
  }
);

/**
 * Two removed instances stored in tables of their own under the same id,
 * each holding a field group beneath it: the descendant of the one whose
 * placement the caller may not read is told as hidden, by its own parent's
 * placement, never the other's.
 */
describe.each(getConfiguredTestDialects())(
  "a removed descendant judged by its own parent's placement (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const CALLER = { id: "anc-writer", isActive: true };

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    it.each(["one", "two"])(
      "withholds what the descendant under %s holds, its placement hidden",
      async (hidden: string) => {
        const placement = (slug: string) =>
          fieldGroup({
            name: "held",
            component: "ancleaf",
            ...(slug === hidden ? { access: { read: () => false } } : {}),
          });
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({ slug: "ancleaf", fields: [guard()] }),
            defineFieldGroup({ slug: "ancone", fields: [placement("one")] }),
            defineFieldGroup({ slug: "anctwo", fields: [placement("two")] }),
            defineFieldGroup({
              slug: "ancroot",
              fields: [
                text({ name: "label" }),
                fieldGroup({ name: "one", component: "ancone" }),
                fieldGroup({ name: "two", component: "anctwo" }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "ancpages",
              fields: [
                text({ name: "title" }),
                fieldGroup({ name: "root", component: "ancroot" }),
              ],
            }),
          ],
        } as never);
        const handle = t;
        await userWhoMay(handle, CALLER.id, "read", ["ancpages"]);
        await grantTo(handle, CALLER.id, "update", ["ancpages"]);
        const guarded = (slug: string) => ({
          held: { guard: slug === hidden ? "kept" : "free" },
        });
        const { item } = await new Nextly({ overrideAccess: true }).create({
          collection: "ancpages",
          data: {
            title: "Home",
            root: { label: "r", one: guarded("one"), two: guarded("two") },
          },
        } as never);
        const id = String((item as Doc).id);
        // Both parents under one id, each in its own table, their descendants
        // beneath that id: each table allows it on its own.
        const shared = randomUUID();
        for (const table of ["fg_ancone", "fg_anctwo"]) {
          const [was] = await handle.adapter.select<Doc>(table, {});
          await handle.adapter.update(
            table,
            { id: shared },
            { and: [{ column: "id", op: "=", value: String(was!.id) }] }
          );
          await handle.adapter.update(
            "fg_ancleaf",
            { _parent_id: shared },
            {
              and: [
                { column: "_parent_id", op: "=", value: String(was!.id) },
                { column: "_parent_table", op: "=", value: table },
              ],
            }
          );
        }

        const said = await outcome(
          handle
            .getService("collectionsHandler")
            .updateEntry(
              {
                collectionName: "ancpages",
                entryId: id,
                user: CALLER,
                overrideAccess: false,
              } as never,
              { root: null, _overwrite: true }
            )
            .then(result => {
              if ((result as { success?: boolean }).success === false) {
                throw result;
              }
              return result;
            })
        );

        expect(said).toContain("UNREADABLE_FIELD");
        expect(said).not.toContain("A kept guard may not be dropped");
        expect(await handle.adapter.select("fg_ancleaf", {})).toHaveLength(2);
      }
    );
  }
);

/**
 * A zone holding one instance whose table holds more than one row of the
 * field group sent (a zone that held a list before its definition changed):
 * the instance, sent under no id, is the row its save names
 * (`nameStoredInstance`), and every other row is the removal judged.
 */
describe("a zone's one instance sent under no id, beside several stored rows", () => {
  it("is judged keeping the row its save keeps, every other left out", () => {
    const table = "fg_keptnote";
    const existing = new Map(
      ["first", "second", "third"].map(id => [
        id,
        { row: { id } as never, tableName: table },
      ])
    );
    const metas = new Map([
      ["keptnote", { slug: "keptnote", tableName: table, fields: [] } as never],
    ]);
    const sent: Doc = { heading: "two" };
    writeFieldGroupType(sent, "keptnote");
    // What the save names the instance as, on a copy: the judgement reads it as sent.
    const named: { id?: string } = {};
    nameStoredInstance({ repeatable: false } as never, named, table, existing);

    const leftOut = zoneLeftOut(existing, metas, [sent], true).map(each =>
      String(each.row.id)
    );
    expect(named.id).toBeDefined();
    expect(leftOut).toEqual([...existing.keys()].filter(id => id !== named.id));
  });
});
