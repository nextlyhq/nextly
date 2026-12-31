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
 * What the discovery finds is what the write takes, and no more: a zone's one
 * instance sent back without its id is kept, as its save keeps it, and a
 * field group whose companion is not there yet, its values still on its own
 * table, is judged from that table inside the transaction, as the discovery
 * found it. A field cleared inside a kept instance, and a kept instances'
 * level's reads, are in the files beside this one.
 */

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
  text,
} from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { forgetCompanionReadiness } from "../../i18n/runtime/companion-readiness";
import { FieldGroupMutationService } from "../services/field-group-mutation-service";
import { writeFieldGroupType } from "../storage/field-group-type-key";

import {
  guard,
  guardPlugin,
  outcome,
  type Doc,
  type Method,
} from "./removal-judgement-fixtures";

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

/** A Single whose saves of its published document are held as its pending change. */
const HELD_HOME = "heldjudgedhome";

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
