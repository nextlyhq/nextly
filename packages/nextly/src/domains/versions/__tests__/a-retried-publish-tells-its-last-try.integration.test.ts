/**
 * A publish of every language whose transaction is lost and tried again tells
 * everyone what its last try did, and nothing of the one that was lost.
 *
 * The transaction can be lost after all of its work, as when the database ends
 * it at its commit. What that try judged, wrote and meant to announce is gone
 * with it, so the events, the after hooks, the activity trail, the history,
 * the cache tags and the answer are the last try's alone. A value one try
 * leaves for the next shows in them as a language announced twice, or as a
 * pending change reported live that never went.
 *
 * Each case is held to a measured baseline, not a restated one: the same
 * publish of a twin entry, whose one try finds the rows as the last try does
 * and is not lost.
 *
 * The other half, that what a try registers on its transaction runs once, is
 * `version-conflict-callbacks.integration.test.ts`.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { VersionConflictError } from "../version-conflict";
import { VersionsRepository } from "../versions-repository";

const ARTICLES = "articles";
/** Who publishes, so the activity trail records each publish as its own. */
const ANA = { id: "user-ana", name: "Ana", email: "ana@x.test", role: "admin" };
/**
 * When every entry was last saved. In the past, so a publish always changes
 * `updatedAt`: a database that keeps whole seconds would otherwise show it
 * unchanged by a publish in the second the entry was made.
 */
const LAST_SAVED = new Date("2020-01-01T01:01:01.000Z");
/** When another save first published an entry, long before these publishes. */
const FIRST_PUBLISHED = new Date("2020-01-02T03:04:05.000Z");

/** The events a workflow subscriber is told of a status, in process. */
const STATUS_EVENTS = [
  "document.published",
  "document.statusChanged",
  "document.statusTransition",
] as const;

let handle: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await handle?.destroy();
  handle = undefined;
});

/** What the hooks and the in-process subscribers were told, in order. */
let heard: unknown[] = [];

/** Boots the site: a collection in two languages that keeps pending changes. */
async function boot(dialect: TestDialect): Promise<CollectionEntryService> {
  heard = [];
  handle = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: ARTICLES,
        localized: true,
        status: true,
        versions: { drafts: true },
        // Config `afterChange` runs once an update is durable.
        hooks: {
          afterChange: [
            ({ data, originalData }) => {
              heard.push({ hook: "afterChange", data, originalData });
            },
          ],
        },
        fields: [
          text({
            name: "title",
            localized: true,
            hooks: {
              afterChange: [
                ({ value }) => {
                  heard.push({ hook: "title's afterChange", value });
                  return value;
                },
              ],
            },
          }),
          text({ name: "slug", localized: true }),
        ],
      }),
    ],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
  });
  const now = new Date();
  await handle.adapter.insert("users", {
    id: ANA.id,
    email: ANA.email,
    name: ANA.name,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  for (const event of STATUS_EVENTS) {
    handle.events.on(event, payload => {
      heard.push({ event, payload });
    });
  }
  handle.events.on(`collection.${ARTICLES}.updated`, payload => {
    heard.push({ event: "updated", payload });
  });
  return (
    handle.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService() as CollectionEntryService;
}

const at = (entryId: string, locale: string) => ({
  collectionName: ARTICLES,
  entryId,
  overrideAccess: true,
  locale,
});

/**
 * An entry in English and Spanish, both `status`, told apart by `name`: a word
 * nothing else uses, since it is taken out of what is compared.
 */
async function entryIn(
  entries: CollectionEntryService,
  name: string,
  status: "draft" | "published"
): Promise<string> {
  const created = await entries.createEntry(
    { collectionName: ARTICLES, overrideAccess: true, locale: "en" },
    { title: `Hello ${name}`, slug: `hello-${name}`, status }
  );
  expect(created.success, JSON.stringify(created)).toBe(true);
  const id = (created.data as { id: string }).id;
  await save(entries, id, "es", {
    title: `Hola ${name}`,
    slug: `hola-${name}`,
    status,
  });
  return id;
}

async function save(
  entries: CollectionEntryService,
  id: string,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const saved = await entries.updateEntry(at(id, locale), {
    ...data,
    _overwrite: true,
  });
  expect(saved.success, JSON.stringify(saved)).toBe(true);
}

/** Changes an entry's stored rows, as another save that landed would have. */
type Change = (tx: TransactionContext, entryId: string) => Promise<unknown>;
type Meanwhile = (tx: TransactionContext) => Promise<unknown>;

/** One language's stored translation of an entry. */
const translationOf = (entryId: string, locale: string) => ({
  and: [
    { column: "_parent", op: "=" as const, value: entryId },
    { column: "_locale", op: "=" as const, value: locale },
  ],
});

/**
 * English's pending change withdrawn, and Spanish moved to another address:
 * what a lost try kept of the addresses before it is then no longer theirs.
 */
const withdrawEnglish: Change = async (tx, entryId) => {
  await new VersionsRepository(tx).deleteWorkingDraft(
    { scopeKind: "collection", scopeSlug: ARTICLES, entryId },
    "en"
  );
  await tx.update(
    `dc_${ARTICLES}_locales`,
    { slug: "moved" },
    translationOf(entryId, "es")
  );
};

/** English published by itself, dated as its first publication. */
const publishEnglish: Change = async (tx, entryId) => {
  await tx.update(
    `dc_${ARTICLES}`,
    { status: "published", first_published_at: FIRST_PUBLISHED },
    { and: [{ column: "id", op: "=", value: entryId }] }
  );
  await tx.update(
    `dc_${ARTICLES}_locales`,
    { _status: "published" },
    translationOf(entryId, "en")
  );
};

/**
 * Makes `meanwhile` as the next publish's last try begins: after the publish
 * read what it reads before its transaction, before the try reads anything.
 * With `loseFirst` there is a try before that one, lost after all of its work,
 * as a database that ends the transaction at its commit loses it. Answers how
 * many tries there were.
 */
function stage(
  adapter: DrizzleAdapter,
  { loseFirst, meanwhile }: { loseFirst: boolean; meanwhile: Meanwhile }
): () => number {
  let tries = 0;
  const open = adapter.transaction.bind(adapter);
  vi.spyOn(adapter, "transaction").mockImplementation(
    <T>(
      work: (tx: TransactionContext) => Promise<T>,
      options?: TransactionOptions
    ): Promise<T> => {
      // The publish's own transaction: the one opened to be tried again.
      if (options?.retryWhen === undefined) return open(work, options);
      return open(async tx => {
        tries += 1;
        const lost = loseFirst && tries === 1;
        if (!lost) await meanwhile(tx);
        const done = await work(tx);
        if (lost) throw new VersionConflictError();
        return done;
      }, options);
    }
  );
  return () => tries;
}

type Row = Record<string, unknown>;

/** The tables a publish leaves records in, by what they are kept for. */
const RECORDS = {
  outbox: "nextly_events",
  history: "nextly_content_events",
  activity: "activity_log",
  versions: "nextly_versions",
} as const;

const rowsIn = (table: string): Promise<Row[]> =>
  handle!.adapter.select<Row>(table);

/** `value` without what tells one entry from its twin: ids, its name, times. */
function plain(value: unknown, entry: { id: string; name: string }): unknown {
  return JSON.parse(
    JSON.stringify(value)
      .replaceAll(entry.id, "<entry>")
      .replaceAll(entry.name, "<name>")
      .replaceAll(FIRST_PUBLISHED.toISOString(), "<first published>")
      .replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, "<id>")
      .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, "<time>")
  );
}

/** Everything one publish of every language of `entry` told anyone. */
async function toldByPublishing(
  entries: CollectionEntryService,
  entry: { id: string; name: string }
): Promise<Record<"answer" | "heard" | keyof typeof RECORDS, unknown>> {
  const before = new Set(
    (await Promise.all(Object.values(RECORDS).map(rowsIn)))
      .flat()
      .map(row => row.id)
  );
  /** The rows added since, in an order of their own: a table gives none. */
  const added = async (table: string) =>
    (await rowsIn(table))
      .filter(row => !before.has(row.id))
      .map(row => plain(row, entry))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  heard = [];
  const answer = await entries.publishAllLocales({
    collectionName: ARTICLES,
    entryId: entry.id,
    overrideAccess: true,
    user: ANA,
    data: { _overwrite: true },
  });
  expect(answer.success, JSON.stringify(answer)).toBe(true);
  return {
    // With the cache tags it clears (`revalidationIntent`).
    answer: plain(answer, entry),
    heard: heard.map(one => plain(one, entry)),
    outbox: await added(RECORDS.outbox),
    history: await added(RECORDS.history),
    activity: await added(RECORDS.activity),
    versions: await added(RECORDS.versions),
  };
}

/** What the after hooks were told, of all that was heard. */
function hooksHeard(told: { heard: unknown }): unknown[] {
  return (told.heard as Row[]).filter(one => "hook" in one);
}

/**
 * What the entry holds when the publish is asked for, and what another save
 * changes before the try that commits. `tells` is what must be in
 * the baseline, so that a case cannot pass on a publish that told nothing.
 */
const CASES: ReadonlyArray<{
  name: string;
  status: "draft" | "published";
  /** English's pending change, held before the publish. */
  pending: boolean;
  meanwhile?: Change;
  tells: (told: Awaited<ReturnType<typeof toldByPublishing>>) => void;
}> = [
  {
    name: "every language goes live, with nothing changed meanwhile",
    status: "draft",
    pending: false,
    tells: told => {
      expect(told.outbox).toHaveLength(7);
    },
  },
  {
    name: "a pending change goes live, with nothing changed meanwhile",
    status: "published",
    pending: true,
    tells: told => {
      expect(hooksHeard(told)).toHaveLength(2);
    },
  },
  {
    name: "a pending change was withdrawn and an address moved meanwhile",
    status: "published",
    pending: true,
    meanwhile: withdrawEnglish,
    tells: told => {
      expect(JSON.stringify(told)).not.toContain("again");
      expect(JSON.stringify(told.answer)).toContain(":slug:moved");
    },
  },
  {
    name: "one language was published meanwhile",
    status: "draft",
    pending: false,
    meanwhile: publishEnglish,
    tells: told => {
      expect(JSON.stringify(told)).toContain("<first published>");
    },
  },
];

describe.each(getConfiguredTestDialects())(
  "a publish of every language whose first try is lost (%s)",
  dialect => {
    it.each(CASES)(
      "tells what its last try did, and nothing of the lost one: $name",
      async ({ status, pending, meanwhile, tells }) => {
        const entries = await boot(dialect);
        const adapter = handle!.adapter as unknown as DrizzleAdapter;
        const make = async (name: string) => {
          const id = await entryIn(entries, name, status);
          if (pending) {
            await save(entries, id, "en", {
              title: `Hello again ${name}`,
              slug: `hello-again-${name}`,
            });
          }
          await adapter.update(
            `dc_${ARTICLES}`,
            { updated_at: LAST_SAVED },
            { and: [{ column: "id", op: "=", value: id }] }
          );
          return { id, name };
        };

        /** Publishes a new entry, its first try lost or not. */
        const publish = async (name: string, loseFirst: boolean) => {
          const entry = await make(name);
          const tries = stage(adapter, {
            loseFirst,
            meanwhile: async tx => meanwhile?.(tx, entry.id),
          });
          const told = await toldByPublishing(entries, entry);
          vi.restoreAllMocks();
          return { told, tries: tries() };
        };

        const baseline = await publish("alder", false);
        expect(baseline.tries).toBe(1);
        tells(baseline.told);

        const retried = await publish("birch", true);
        expect(retried.tries).toBe(2);
        expect(retried.told).toEqual(baseline.told);
      }
    );
  }
);
