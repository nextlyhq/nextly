/**
 * The writes of the collection and Single mutation services, traced: every statement each one
 * sends, the hooks it runs, the events it emits and the after-commit effects it holds, in order,
 * per dialect (`helpers/mutation-trace`). Each scenario sets up its own rows untraced, then runs
 * one write through the doors real callers use.
 *
 * In an ordinary run it asserts a few fixed points, so the trace itself stays sound: every
 * scenario ran and sent statements, a write's transaction boundaries are in the trace, the
 * after-commit effects run after the commit that holds them, and the hooks and events are seen.
 *
 * With `NEXTLY_TRACE_OUT` set to a folder it also writes the whole trace there as
 * `<dialect>.trace`. Two commits are compared by running this file on each, into two folders,
 * and diffing them: a moved statement, a hold taken later, an event sent before its commit, or a
 * read off its transaction's connection shows as a difference; the same commit twice shows none.
 *
 *     NEXTLY_TRACE_OUT=/tmp/trace/base pnpm test:integration:postgres17 --filter=nextly \
 *       -- src/__tests__/mutation-trace.integration.test.ts
 *     diff -r /tmp/trace/base /tmp/trace/head
 *
 * @module __tests__/mutation-trace.integration.test
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../config";
import type { SingleEntryService } from "../domains/singles/services/single-entry-service";
import { resetHookRegistry } from "../hooks/hook-registry";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";
import type { CollectionEntryService } from "../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../services/collections-handler";

import { traceMutations, type MutationTrace } from "./helpers/mutation-trace";

const PLAIN = "trace_plain";
const DRAFTS = "trace_drafts";
const I18N = "trace_i18n";
const HOOKED = "trace_hooked";
const SETTINGS = "trace_settings";
const SETTINGS_I18N = "trace_settings_i18n";

/** A hook that changes nothing, so a hooked write takes the hooked path and nothing else. */
const none = (): undefined => undefined;

/** Every collection and Single carries the same field group, so components are traced too. */
const meta = () => fieldGroup({ name: "meta", component: "trace_meta" });

async function boot(dialect: TestDialect): Promise<TestNextly> {
  return createTestNextly({
    dialect,
    localization: { locales: ["en", "fr"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "trace_meta",
        fields: [text({ name: "note" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: PLAIN,
        fields: [text({ name: "title" }), meta()],
      }),
      defineCollection({
        slug: DRAFTS,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" }), meta()],
      }),
      defineCollection({
        slug: I18N,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          // Shared: one value in every language.
          text({ name: "code", localized: false }),
          meta(),
        ],
      }),
      defineCollection({
        slug: HOOKED,
        status: true,
        versions: { drafts: true },
        hooks: {
          beforeOperation: [none],
          beforeValidate: [none],
          beforeChange: [none],
          afterChange: [none],
          beforeDelete: [none],
          afterDelete: [none],
        },
        fields: [text({ name: "title" }), meta()],
      }),
    ],
    singles: [
      defineSingle({
        slug: SETTINGS,
        fields: [text({ name: "title" }), meta()],
      }),
      defineSingle({
        slug: SETTINGS_I18N,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" }), meta()],
      }),
    ],
  });
}

/** The doors the scenarios write through, as real callers reach them. */
function doors(t: TestNextly) {
  const handler = t.getService<CollectionsHandler>("collectionsHandler");
  return {
    handler,
    entries: handler.getEntryService() as CollectionEntryService,
    singles: t.getService<SingleEntryService>("singleEntryService"),
  };
}

/** One write, named, with the rows it needs made first and left out of the trace. */
interface Scenario {
  name: string;
  run: (t: TestNextly, trace: MutationTrace) => Promise<void>;
}

/** An entry of `collection`, made untraced, and its id. */
async function entry(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const created = await t.nextly.create({
    collection,
    data: { meta: { note: "n" }, ...data },
    overrideAccess: true,
  });
  return String(created.item.id);
}

/** An entry that is live, with an edit held as its draft. */
async function liveWithDraft(t: TestNextly, collection: string) {
  const id = await entry(t, collection, { title: "live", status: "published" });
  await t.nextly.update({
    collection,
    id,
    data: { title: "held", _overwrite: true },
    overrideAccess: true,
  });
  return id;
}

/** `collection`'s entry as stored, for the version a rewrite names. */
async function versionOf(
  t: TestNextly,
  collection: string,
  id: string
): Promise<string> {
  const read = await doors(t).handler.getEntry({
    collectionName: collection,
    entryId: id,
    overrideAccess: true,
  });
  return String((read.data as { _rev?: unknown } | null)?._rev);
}

async function saveSingle(
  t: TestNextly,
  slug: string,
  data: Record<string, unknown>,
  locale?: string
): Promise<void> {
  await doors(t).singles.update(
    slug,
    { _overwrite: true, ...data },
    { overrideAccess: true, ...(locale === undefined ? {} : { locale }) }
  );
}

async function singleVersionOf(t: TestNextly, slug: string): Promise<string> {
  const read = await doors(t).singles.get(slug, { overrideAccess: true });
  return String((read.data as { _rev?: unknown } | null)?._rev);
}

const overwrite = { _overwrite: true };

const SCENARIOS: Scenario[] = [
  // A collection with no status and no versions.
  {
    name: "plain: create",
    run: (t, trace) =>
      trace.run("plain: create", () =>
        t.nextly.create({
          collection: PLAIN,
          data: { title: "a", meta: { note: "n" } },
          overrideAccess: true,
        })
      ),
  },
  {
    name: "plain: update",
    run: async (t, trace) => {
      const id = await entry(t, PLAIN, { title: "a" });
      await trace.run("plain: update", () =>
        t.nextly.update({
          collection: PLAIN,
          id,
          data: { title: "b", ...overwrite },
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "plain: delete",
    run: async (t, trace) => {
      const id = await entry(t, PLAIN, { title: "a" });
      await trace.run("plain: delete", () =>
        t.nextly.delete({ collection: PLAIN, id, overrideAccess: true })
      );
    },
  },
  {
    name: "plain: rewrite field",
    run: async (t, trace) => {
      const id = await entry(t, PLAIN, { title: "a" });
      const version = await versionOf(t, PLAIN, id);
      await trace.run("plain: rewrite field", () =>
        t.nextly.rewriteField({
          collection: PLAIN,
          id,
          field: "title",
          expectedVersion: version,
          set: { value: "r" },
          reason: "traced",
          overrideAccess: true,
        })
      );
    },
  },
  // A collection with drafts.
  {
    name: "drafts: create a draft",
    run: (t, trace) =>
      trace.run("drafts: create a draft", () =>
        t.nextly.create({
          collection: DRAFTS,
          data: { title: "a", status: "draft", meta: { note: "n" } },
          overrideAccess: true,
        })
      ),
  },
  {
    name: "drafts: update a draft",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "draft" });
      await trace.run("drafts: update a draft", () =>
        t.nextly.update({
          collection: DRAFTS,
          id,
          data: { title: "b", ...overwrite },
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "drafts: update a published entry",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "published" });
      await trace.run("drafts: update a published entry", () =>
        t.nextly.update({
          collection: DRAFTS,
          id,
          data: { title: "b", ...overwrite },
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "drafts: delete",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "published" });
      await trace.run("drafts: delete", () =>
        t.nextly.delete({ collection: DRAFTS, id, overrideAccess: true })
      );
    },
  },
  {
    name: "drafts: publish every language",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "draft" });
      await trace.run("drafts: publish every language", () =>
        doors(t).handler.publishAllLocales({
          collectionName: DRAFTS,
          entryId: id,
          overrideAccess: true,
          data: overwrite,
        })
      );
    },
  },
  {
    name: "drafts: unpublish every language",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "published" });
      await trace.run("drafts: unpublish every language", () =>
        doors(t).handler.unpublishAllLocales({
          collectionName: DRAFTS,
          entryId: id,
          overrideAccess: true,
          data: overwrite,
        })
      );
    },
  },
  {
    name: "drafts: discard the working draft",
    run: async (t, trace) => {
      const id = await liveWithDraft(t, DRAFTS);
      await trace.run("drafts: discard the working draft", () =>
        doors(t).handler.discardWorkingDraft({
          collectionName: DRAFTS,
          entryId: id,
          version: overwrite,
          locale: "en",
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "i18n: take the live shared values",
    run: async (t, trace) => {
      const id = await liveWithDraft(t, I18N);
      await trace.run("i18n: take the live shared values", () =>
        doors(t).entries.takeLiveSharedValues({
          collectionName: I18N,
          entryId: id,
          locale: "en",
          overrideAccess: true,
          version: overwrite,
        })
      );
    },
  },
  {
    name: "drafts: create in a caller's transaction",
    run: (t, trace) =>
      trace.run("drafts: create in a caller's transaction", () =>
        t.adapter.transaction(tx =>
          doors(t).entries.createEntryInTransaction(
            tx as never,
            { collectionName: DRAFTS, overrideAccess: true },
            { title: "a", meta: { note: "n" } }
          )
        )
      ),
  },
  {
    name: "drafts: update in a caller's transaction",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "draft" });
      await trace.run("drafts: update in a caller's transaction", () =>
        t.adapter.transaction(tx =>
          doors(t).entries.updateEntryInTransaction(
            tx as never,
            { collectionName: DRAFTS, entryId: id, overrideAccess: true },
            { title: "b", ...overwrite }
          )
        )
      );
    },
  },
  {
    name: "drafts: delete in a caller's transaction",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "draft" });
      await trace.run("drafts: delete in a caller's transaction", () =>
        t.adapter.transaction(tx =>
          doors(t).entries.deleteEntryInTransaction(tx as never, {
            collectionName: DRAFTS,
            entryId: id,
            overrideAccess: true,
          })
        )
      );
    },
  },
  {
    name: "drafts: restore from the trash",
    run: async (t, trace) => {
      const id = await entry(t, DRAFTS, { title: "a", status: "published" });
      await t.nextly.delete({ collection: DRAFTS, id, overrideAccess: true });
      await trace.run("drafts: restore from the trash", () =>
        t.nextly.trash.restore({ id })
      );
    },
  },
  // A translated collection.
  {
    name: "i18n: create in English",
    run: (t, trace) =>
      trace.run("i18n: create in English", () =>
        t.nextly.create({
          collection: I18N,
          data: {
            title: "en",
            code: "c",
            status: "draft",
            meta: { note: "n" },
          },
          overrideAccess: true,
        })
      ),
  },
  {
    name: "i18n: update in French",
    run: async (t, trace) => {
      const id = await entry(t, I18N, { title: "en", status: "draft" });
      await trace.run("i18n: update in French", () =>
        t.nextly.update({
          collection: I18N,
          id,
          locale: "fr",
          data: { title: "fr", ...overwrite },
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "i18n: delete",
    run: async (t, trace) => {
      const id = await entry(t, I18N, { title: "en", status: "published" });
      await trace.run("i18n: delete", () =>
        t.nextly.delete({ collection: I18N, id, overrideAccess: true })
      );
    },
  },
  {
    name: "i18n: publish every language",
    run: async (t, trace) => {
      const id = await entry(t, I18N, { title: "en", status: "draft" });
      await t.nextly.update({
        collection: I18N,
        id,
        locale: "fr",
        data: { title: "fr", ...overwrite },
        overrideAccess: true,
      });
      await trace.run("i18n: publish every language", () =>
        doors(t).handler.publishAllLocales({
          collectionName: I18N,
          entryId: id,
          overrideAccess: true,
          data: overwrite,
        })
      );
    },
  },
  {
    name: "i18n: unpublish every language",
    run: async (t, trace) => {
      const id = await entry(t, I18N, { title: "en", status: "published" });
      await trace.run("i18n: unpublish every language", () =>
        doors(t).handler.unpublishAllLocales({
          collectionName: I18N,
          entryId: id,
          overrideAccess: true,
          data: overwrite,
        })
      );
    },
  },
  {
    name: "i18n: discard the English working draft",
    run: async (t, trace) => {
      const id = await liveWithDraft(t, I18N);
      await trace.run("i18n: discard the English working draft", () =>
        doors(t).handler.discardWorkingDraft({
          collectionName: I18N,
          entryId: id,
          version: overwrite,
          locale: "en",
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "i18n: rewrite a translated field",
    run: async (t, trace) => {
      const id = await entry(t, I18N, { title: "en", status: "published" });
      const version = await versionOf(t, I18N, id);
      await trace.run("i18n: rewrite a translated field", () =>
        t.nextly.rewriteField({
          collection: I18N,
          id,
          field: "title",
          locale: "en",
          expectedVersion: version,
          set: { value: "r" },
          reason: "traced",
          overrideAccess: true,
        })
      );
    },
  },
  // A collection with a hook on every phase, and one in its transaction.
  {
    name: "hooked: create",
    run: (t, trace) =>
      trace.run("hooked: create", () =>
        t.nextly.create({
          collection: HOOKED,
          data: { title: "a", meta: { note: "n" } },
          overrideAccess: true,
        })
      ),
  },
  {
    name: "hooked: update",
    run: async (t, trace) => {
      const id = await entry(t, HOOKED, { title: "a", status: "published" });
      await trace.run("hooked: update", () =>
        t.nextly.update({
          collection: HOOKED,
          id,
          data: { title: "b", ...overwrite },
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "hooked: delete",
    run: async (t, trace) => {
      const id = await entry(t, HOOKED, { title: "a" });
      await trace.run("hooked: delete", () =>
        t.nextly.delete({ collection: HOOKED, id, overrideAccess: true })
      );
    },
  },
  {
    name: "hooked: update in a caller's transaction",
    run: async (t, trace) => {
      const id = await entry(t, HOOKED, { title: "a" });
      await trace.run("hooked: update in a caller's transaction", () =>
        t.adapter.transaction(tx =>
          doors(t).entries.updateEntryInTransaction(
            tx as never,
            { collectionName: HOOKED, entryId: id, overrideAccess: true },
            { title: "b", ...overwrite }
          )
        )
      );
    },
  },
  // Singles.
  {
    name: "settings: update",
    run: (t, trace) =>
      trace.run("settings: update", () =>
        doors(t).singles.update(
          SETTINGS,
          { title: "a", meta: { note: "n" }, ...overwrite },
          { overrideAccess: true }
        )
      ),
  },
  {
    name: "settings: rewrite field",
    run: async (t, trace) => {
      await saveSingle(t, SETTINGS, { title: "a" });
      const version = await singleVersionOf(t, SETTINGS);
      await trace.run("settings: rewrite field", () =>
        t.nextly.rewriteField({
          single: SETTINGS,
          field: "title",
          expectedVersion: version,
          set: { value: "r" },
          reason: "traced",
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "settings i18n: update the English draft",
    run: (t, trace) =>
      trace.run("settings i18n: update the English draft", () =>
        doors(t).singles.update(
          SETTINGS_I18N,
          { title: "en", meta: { note: "n" }, ...overwrite },
          { overrideAccess: true, locale: "en" }
        )
      ),
  },
  {
    name: "settings i18n: update in French",
    run: async (t, trace) => {
      await saveSingle(t, SETTINGS_I18N, { title: "en" }, "en");
      await trace.run("settings i18n: update in French", () =>
        doors(t).singles.update(
          SETTINGS_I18N,
          { title: "fr", ...overwrite },
          { overrideAccess: true, locale: "fr" }
        )
      );
    },
  },
  {
    name: "settings i18n: publish every language",
    run: async (t, trace) => {
      await saveSingle(t, SETTINGS_I18N, { title: "en" }, "en");
      await saveSingle(t, SETTINGS_I18N, { title: "fr" }, "fr");
      await trace.run("settings i18n: publish every language", () =>
        doors(t).singles.publishAllLocales(SETTINGS_I18N, {
          overrideAccess: true,
          data: overwrite,
        })
      );
    },
  },
  {
    name: "settings i18n: discard the English working draft",
    run: async (t, trace) => {
      await saveSingle(
        t,
        SETTINGS_I18N,
        { title: "live", status: "published" },
        "en"
      );
      await saveSingle(t, SETTINGS_I18N, { title: "held" }, "en");
      await trace.run("settings i18n: discard the English working draft", () =>
        doors(t).singles.discardWorkingDraft({
          slug: SETTINGS_I18N,
          locale: "en",
          version: overwrite,
          overrideAccess: true,
        })
      );
    },
  },
  {
    name: "settings i18n: take the live shared values",
    run: async (t, trace) => {
      await saveSingle(
        t,
        SETTINGS_I18N,
        { title: "live", status: "published" },
        "en"
      );
      await saveSingle(t, SETTINGS_I18N, { title: "held" }, "en");
      await trace.run("settings i18n: take the live shared values", () =>
        doors(t).singles.takeLiveSharedValues({
          slug: SETTINGS_I18N,
          locale: "en",
          overrideAccess: true,
          version: overwrite,
        })
      );
    },
  },
];

/** The lines of one scenario in `trace`, which every assertion below reads. */
function linesOf(trace: MutationTrace, name: string): string[] {
  const found = trace.scenarios().find(scenario => scenario.name === name);
  if (!found) throw new Error(`no scenario named ${name}`);
  return found.lines;
}

/** Where the first line matching `pattern` is, or -1. */
const at = (lines: string[], pattern: RegExp): number =>
  lines.findIndex(line => pattern.test(line));

describe.each(getConfiguredTestDialects())(
  "the mutation services' writes, traced (%s)",
  dialect => {
    let t: TestNextly;
    let trace: MutationTrace;

    beforeAll(async () => {
      t = await boot(dialect);
      trace = await traceMutations(t, dialect);
      // The one in-transaction handler: it says where in the write it ran.
      t.hooks.registerInTransaction(HOOKED, async () => {
        trace.mark(`inTransaction ${HOOKED}`);
      });
      for (const scenario of SCENARIOS) await scenario.run(t, trace);
      const out = process.env.NEXTLY_TRACE_OUT;
      if (out) trace.write(out);
    }, 300_000);

    afterAll(async () => {
      trace?.uninstall();
      await t?.destroy();
      resetHookRegistry();
    });

    it("ran every scenario, each sending statements", () => {
      expect(trace.scenarios().map(scenario => scenario.name)).toEqual(
        SCENARIOS.map(scenario => scenario.name)
      );
      for (const { name, lines } of trace.scenarios()) {
        expect(
          lines.filter(line => line.startsWith("sql ")),
          name
        ).not.toEqual([]);
      }
    });

    it("keeps a write's transaction boundaries, around its row", () => {
      const lines = linesOf(trace, "drafts: create a draft");
      const begin = at(lines, /^sql \S+ (BEGIN|START TRANSACTION)\b/i);
      const insert = at(
        lines,
        /^sql \S+ insert into [`"]?dc_trace_drafts[`"]?/i
      );
      const commit = lines.findLastIndex(line =>
        /^sql \S+ COMMIT\b/i.test(line)
      );
      expect(begin, lines.join("\n")).toBeGreaterThanOrEqual(0);
      expect(insert, lines.join("\n")).toBeGreaterThan(begin);
      expect(commit, lines.join("\n")).toBeGreaterThan(insert);
      if (dialect === "sqlite") {
        // SQLite's write lock is taken with the transaction, where the recorder sees it.
        expect(lines[begin]).toMatch(/BEGIN IMMEDIATE/i);
      }
    });

    it("runs a held effect only once the commit holding it is sent", () => {
      const lines = linesOf(trace, "drafts: create a draft");
      const held = at(lines, /^effect #1 held$/);
      const runs = at(lines, /^effect #1 runs$/);
      const commit = lines.findLastIndex(line =>
        /^sql \S+ COMMIT\b/i.test(line)
      );
      expect(held, lines.join("\n")).toBeGreaterThanOrEqual(0);
      expect(runs, lines.join("\n")).toBeGreaterThan(commit);
    });

    it("sees the hooks a write runs, and the event it emits", () => {
      const lines = linesOf(trace, "hooked: create");
      for (const phase of [
        "beforeOperation",
        "beforeCreate",
        "beforeChange",
        "afterCreate",
      ]) {
        expect(
          lines.some(line => line.startsWith(`hook ${phase} ${HOOKED} `)),
          `${phase}\n${lines.join("\n")}`
        ).toBe(true);
      }
      expect(lines.some(line => line === `mark inTransaction ${HOOKED}`)).toBe(
        true
      );
      expect(lines.some(line => line.startsWith("event "))).toBe(true);
    });
  }
);
