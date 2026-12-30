/**
 * A data run's writes send nothing per entry while it runs, and its end sends
 * one of each: against a REAL database, on every dialect the integration run
 * configures (CI covers SQLite, PostgreSQL and MySQL).
 *
 * The run is an import of 200 entries through the restore write, 25 a step,
 * taken by the site's jobs runner as any data run is. The collection has a
 * before, an after and an in-transaction hook; webhook events are recorded,
 * as on a site with an endpoint; the app's revalidator records each flush;
 * and a listener stands for search, which a site's search plugin updates from
 * the run's in-process `data.imported` event. Between steps nothing is seen:
 * no hook, no webhook event, no in-process content event, no cache expiry.
 * When the run ends, one `data.imported` webhook event with the counts and
 * the run's id; then one flush naming every entry written, and one
 * `data.imported` in process. A second run, cancelled half way, does the same
 * for the half it wrote.
 *
 * @module domains/data/held-effects/__tests__/held-effects.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { defineCollection, text } from "../../../../config";
import { container } from "../../../../di/container";
import { getEventBus, type EventEnvelope } from "../../../../events/event-bus";
import { seedPermissionsAndRolePresets } from "../../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../../revalidation/types";
import { HELD_WRITES_TABLE } from "../../../../schemas/held-writes/table-name";
import { JobRegistry } from "../../../jobs/job-registry";
import { JobsRepository } from "../../../jobs/jobs-repository";
import { runJobsPass } from "../../../jobs/jobs-runner";
import { seedLiveAuthor } from "../../../releases/__tests__/helpers/live-author";
import {
  prepareRestore,
  restoreEntry,
} from "../../restore-write/restore-entry";
import type { RestoredEntry, RestoreRun } from "../../restore-write/types";
import { createDataRunJob, DATA_RUN_JOB_SLUG } from "../../runs/data-run-job";
import { DataRuns } from "../../runs/data-runs";
import { defineRunKind, RunKindRegistry } from "../../runs/run-kinds";
import {
  endHeldRun,
  HELD_RELEASE_JOB,
  heldRunEffects,
  type DataImported,
} from "../end-held-run";
import { createHeldReleaseJob, DATA_IMPORTED_EVENT } from "../release-job";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its
// own slugs.
const POSTS = "he_posts";
const IMPORT = "he-import";
const ENTRIES = 200;
const PER_STEP = 25;

/** Records each flush, and the intents it was handed. */
class RecordingRevalidator implements CacheRevalidator {
  readonly flushes: RevalidationIntent[][] = [];
  flush(intents: RevalidationIntent[]): void {
    this.flushes.push(intents);
  }
}

/** What a run must not set off while it runs, gathered as it happens. */
interface Seen {
  hooks: string[];
  /** The in-process `collection.<slug>.*` events. */
  announced: string[];
  /** The in-process `data.imported` events: what search updates from. */
  imported: DataImported[];
}

let current: TestNextly | undefined;
let unsubscribe: (() => void) | undefined;
afterEach(async () => {
  unsubscribe?.();
  unsubscribe = undefined;
  await current?.destroy();
  current = undefined;
});

/** The site, with the posts collection's hooks recording into `seen`. */
async function boot(dialect: TestDialect, seen: Seen): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        hooks: {
          beforeChange: [
            ({ data }: { data?: unknown }) => {
              seen.hooks.push("beforeChange");
              return data;
            },
          ],
          afterChange: [
            ({ data }: { data?: unknown }) => {
              seen.hooks.push("afterChange");
              return data;
            },
          ],
        },
        fields: [
          text({ name: "title", required: true }),
          // Set by no one: a value given for it is refused.
          text({ name: "secret", access: { create: () => false } }),
        ],
      }),
    ],
  });
  const t = current;
  for (const phase of ["beforeCreate", "afterCreate"] as const) {
    t.hooks.register(phase, POSTS, context => {
      seen.hooks.push(phase);
      return context.data;
    });
  }
  t.hooks.registerInTransaction(POSTS, async () => {
    seen.hooks.push("inTransaction");
  });
  const bus = getEventBus();
  const announced = (event: EventEnvelope) => {
    seen.announced.push(String(event.name));
  };
  const imported = (event: EventEnvelope<DataImported>) => {
    seen.imported.push(event.payload);
  };
  for (const action of ["created", "updated"]) {
    bus.on(`collection.${POSTS}.${action}`, announced);
  }
  bus.on(DATA_IMPORTED_EVENT, imported);
  unsubscribe = () => {
    for (const action of ["created", "updated"]) {
      bus.off(`collection.${POSTS}.${action}`, announced);
    }
    bus.off(DATA_IMPORTED_EVENT, imported);
  };
  await seedPermissionsAndRolePresets();
  return t;
}

/**
 * Entry `n` of the import, as the site it came from held it, with `values`
 * in the site's default language: the harness's site keeps text per
 * language.
 */
function post(
  n: number,
  values: Record<string, unknown> = { title: `Post ${n}` }
): RestoredEntry {
  const at = new Date(Date.UTC(2024, 0, 1, 0, 0, n));
  return {
    kind: "collection",
    slug: POSTS,
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    createdAt: at,
    updatedAt: at,
    createdBy: null,
    firstPublishedAt: null,
    revision: 1,
    changedAt: null,
    changedBy: null,
    // The address every language shares.
    values: { slug: `post-${n}` },
    languages: {
      en: {
        values,
        revision: 1,
        updatedAt: at,
        changedAt: null,
        changedBy: null,
      },
    },
  };
}

/**
 * The import: 25 entries a step through the restore write, as the run's
 * person; the last step ends the run's held writes in its own write, as an
 * import's last step does.
 */
function importKind(
  entries: readonly RestoredEntry[],
  person: RestoreRun["person"],
  beforeStep?: (step: number, runId: string) => Promise<void>
) {
  return defineRunKind<{ total: number }, { next: number }>({
    kind: IMPORT,
    start: async input => ({
      position: { next: 0 },
      stage: "entries",
      counts: { entries: { done: 0, total: input.total } },
    }),
    step: async ({ runId, position, step }) => {
      await beforeStep?.(step, runId);
      const batch = entries.slice(position.next, position.next + PER_STEP);
      await prepareRestore(batch);
      const next = position.next + batch.length;
      const last = next >= entries.length;
      return {
        position: { next },
        stage: "entries",
        counts: { entries: { done: next, total: entries.length } },
        write: async tx => {
          for (const entry of batch) {
            const answer = await restoreEntry(tx, entry, { runId, person });
            if (!answer.restored) {
              throw new Error(
                `entry ${entry.id} was refused: ${JSON.stringify(answer)}`
              );
            }
          }
          if (last) await endHeldRun(tx, runId, "finished");
        },
        ...(last ? { finished: { result: { written: next } } } : {}),
      };
    },
  });
}

/** The webhook events recorded, by type. */
async function outbox(
  t: TestNextly
): Promise<Array<{ type: string; payload: unknown }>> {
  return t.adapter.select<{ type: string; payload: unknown }>("nextly_events", {
    columns: ["type", "payload"],
  });
}

/** A stored event payload, whichever way the driver handed it back. */
function payloadOf(value: unknown): Record<string, unknown> {
  return (typeof value === "string" ? JSON.parse(value) : value) as Record<
    string,
    unknown
  >;
}

/** Everything a run could have sent, counted, and how many posts there are. */
async function observe(t: TestNextly, seen: Seen, spy: RecordingRevalidator) {
  const events = await outbox(t);
  const written = await t.nextly.find({ collection: POSTS, limit: 1 });
  return {
    written: written.meta.total,
    hooks: seen.hooks.length,
    entryEvents: events.filter(event => event.type.startsWith("entry.")).length,
    dataImportedEvents: events.filter(event => event.type === "data.imported")
      .length,
    announced: seen.announced.length,
    imported: seen.imported.length,
    flushes: spy.flushes.length,
  };
}

/** The jobs runner, with the data run's passes and the run's release. */
function jobsFor(
  t: TestNextly,
  kinds: RunKindRegistry,
  spy: RecordingRevalidator
): JobRegistry {
  const registry = new JobRegistry();
  registry.register(
    createDataRunJob({
      db: () => t.adapter,
      kinds,
      heldEffects: heldRunEffects,
    })
  );
  registry.register(
    createHeldReleaseJob({ db: () => t.adapter, revalidator: () => spy })
  );
  return registry;
}

/** Whether a run's pass or its release is still queued. */
async function jobsLeft(t: TestNextly): Promise<boolean> {
  const jobs = new JobsRepository(t.adapter);
  const now = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  for (const slug of [DATA_RUN_JOB_SLUG, HELD_RELEASE_JOB]) {
    if ((await jobs.findDue({ now, limit: 1, slug })).length > 0) return true;
  }
  return false;
}

/** Jobs passes until neither is left to run, or `most` have run. */
async function runJobs(
  t: TestNextly,
  registry: JobRegistry,
  most = 20
): Promise<void> {
  for (let pass = 0; pass < most && (await jobsLeft(t)); pass += 1) {
    await runJobsPass(t.adapter, registry, { retentionMs: null });
  }
}

/** Every tag the flushes named. */
function flushedTags(spy: RecordingRevalidator): string[] {
  return spy.flushes.flat().flatMap(intent => intent.tags);
}

describe.each(getConfiguredTestDialects())(
  "held side effects (%s)",
  dialect => {
    it("imports 200 entries sending nothing per entry, then one webhook event, one flush and one in-process event", async () => {
      const spy = new RecordingRevalidator();
      // Registered before boot, so the services flush to it.
      container.registerSingleton<CacheRevalidator>(
        "cacheRevalidator",
        () => spy
      );
      const seen: Seen = { hooks: [], announced: [], imported: [] };
      const t = await boot(dialect, seen);
      const person = { id: await seedLiveAuthor(t), name: "Sara Malik" };
      const entries = Array.from({ length: ENTRIES }, (_, n) => post(n + 1));
      // What was seen before each step after the first: the steps before it
      // have committed their writes.
      const between: Array<Awaited<ReturnType<typeof observe>>> = [];
      const kinds = new RunKindRegistry();
      kinds.register(
        importKind(entries, person, async step => {
          if (step > 0) between.push(await observe(t, seen, spy));
        })
      );
      const runs = new DataRuns({
        adapter: t.adapter,
        kinds,
        heldEffects: heldRunEffects,
      });
      // What setting the site up flushed (its roles' grants) is not the run's.
      spy.flushes.length = 0;
      const run = await runs.start({
        kind: IMPORT,
        input: { total: ENTRIES },
        startedBy: person.id,
        startedWith: { kind: "local-owner" },
        onBehalfOf: person.id,
      });

      await runJobs(t, jobsFor(t, kinds, spy));
      const ended = await runs.get(run.id);
      expect({ state: ended?.state, error: ended?.error }).toEqual({
        state: "done",
        error: null,
      });

      // Seven steps' writes were committed while the run went on, and none
      // of them set anything off.
      expect(between).toHaveLength(ENTRIES / PER_STEP - 1);
      between.forEach((seenThen, index) => {
        expect(seenThen).toEqual({
          written: (index + 1) * PER_STEP,
          hooks: 0,
          entryEvents: 0,
          dataImportedEvents: 0,
          announced: 0,
          imported: 0,
          flushes: 0,
        });
      });

      expect(await observe(t, seen, spy)).toEqual({
        written: ENTRIES,
        hooks: 0,
        entryEvents: 0,
        dataImportedEvents: 1,
        announced: 0,
        imported: 1,
        flushes: 1,
      });
      const counts = {
        runId: run.id,
        kind: IMPORT,
        outcome: "finished",
        collections: { [POSTS]: { created: ENTRIES, updated: 0 } },
        singles: {},
      };
      const [event] = (await outbox(t)).filter(
        recorded => recorded.type === "data.imported"
      );
      expect(payloadOf(event?.payload)).toMatchObject({
        type: "data.imported",
        resource: { kind: "run", id: run.id },
        data: counts,
        actor: { type: "user", id: person.id },
      });
      expect(seen.imported).toEqual([counts]);
      // The one flush names every entry the run wrote, and the collection.
      expect(flushedTags(spy)).toEqual(
        expect.arrayContaining([
          `nextly:${POSTS}`,
          ...entries.map(entry => `nextly:${POSTS}:id:${entry.id}`),
        ])
      );
      expect(await t.adapter.select(HELD_WRITES_TABLE)).toEqual([]);

      // The controls: a person's create sets each of them off, so each count
      // above was able to see one.
      await t.nextly.create({
        collection: POSTS,
        locale: "en",
        data: { title: "Control" },
      });
      expect(seen.hooks).toEqual(
        expect.arrayContaining([
          "beforeChange",
          "afterChange",
          "beforeCreate",
          "afterCreate",
          "inTransaction",
        ])
      );
      expect(seen.announced).toEqual([`collection.${POSTS}.created`]);
      expect(
        (await outbox(t)).filter(recorded => recorded.type === "entry.created")
      ).toHaveLength(1);
      expect(spy.flushes.length).toBeGreaterThan(1);
    }, 180_000);

    it("sends the same for what a run cancelled half way wrote, counted as far as it got", async () => {
      const spy = new RecordingRevalidator();
      container.registerSingleton<CacheRevalidator>(
        "cacheRevalidator",
        () => spy
      );
      const seen: Seen = { hooks: [], announced: [], imported: [] };
      const t = await boot(dialect, seen);
      const person = { id: await seedLiveAuthor(t), name: "Sara Malik" };
      const entries = Array.from({ length: ENTRIES }, (_, n) => post(n + 1));
      const between: Array<Awaited<ReturnType<typeof observe>>> = [];
      let runs: DataRuns | undefined;
      const kinds = new RunKindRegistry();
      kinds.register(
        importKind(entries, person, async (step, runId) => {
          if (step > 0) between.push(await observe(t, seen, spy));
          // A person stops the run while its fourth of eight steps is in
          // flight: that step finishes and is kept, and no fifth starts.
          if (step === 3) await runs?.cancel(runId);
        })
      );
      runs = new DataRuns({
        adapter: t.adapter,
        kinds,
        heldEffects: heldRunEffects,
      });
      // What setting the site up flushed (its roles' grants) is not the run's.
      spy.flushes.length = 0;
      const run = await runs.start({
        kind: IMPORT,
        input: { total: ENTRIES },
        startedBy: person.id,
        startedWith: { kind: "local-owner" },
        onBehalfOf: person.id,
      });

      await runJobs(t, jobsFor(t, kinds, spy));
      const ended = await runs.get(run.id);
      expect({ state: ended?.state, error: ended?.error }).toEqual({
        state: "cancelled",
        error: null,
      });

      const half = ENTRIES / 2;
      expect(between).toHaveLength(3);
      for (const seenThen of between) {
        expect(seenThen).toMatchObject({
          hooks: 0,
          entryEvents: 0,
          dataImportedEvents: 0,
          announced: 0,
          imported: 0,
          flushes: 0,
        });
      }
      expect(await observe(t, seen, spy)).toEqual({
        written: half,
        hooks: 0,
        entryEvents: 0,
        dataImportedEvents: 1,
        announced: 0,
        imported: 1,
        flushes: 1,
      });
      const counts = {
        runId: run.id,
        kind: IMPORT,
        outcome: "cancelled",
        collections: { [POSTS]: { created: half, updated: 0 } },
        singles: {},
      };
      const [event] = (await outbox(t)).filter(
        recorded => recorded.type === "data.imported"
      );
      expect(payloadOf(event?.payload)).toMatchObject({ data: counts });
      expect(seen.imported).toEqual([counts]);
      const tags = flushedTags(spy);
      expect(tags).toEqual(
        expect.arrayContaining(
          entries.slice(0, half).map(entry => `nextly:${POSTS}:id:${entry.id}`)
        )
      );
      // Only what it wrote: the half it never reached is not named.
      expect(tags).not.toContain(`nextly:${POSTS}:id:${entries[half]?.id}`);
      expect(await t.adapter.select(HELD_WRITES_TABLE)).toEqual([]);
    }, 180_000);

    it("still validates and judges field access while a run holds the write, and holds nothing it refused", async () => {
      const seen: Seen = { hooks: [], announced: [], imported: [] };
      const t = await boot(dialect, seen);
      const run: RestoreRun = {
        runId: "held-run-refusals",
        person: { id: await seedLiveAuthor(t), name: "Sara Malik" },
      };
      const restore = async (entry: RestoredEntry) => {
        await prepareRestore([entry]);
        return t.adapter.transaction(tx => restoreEntry(tx, entry, run));
      };

      // Validation: a required value missing.
      expect(await restore(post(1, { title: null }))).toMatchObject({
        restored: false,
        issues: [expect.objectContaining({ path: "title", locale: "en" })],
      });
      // Field access: a value given for a field no one may set.
      expect(
        await restore(post(2, { title: "Two", secret: "x" }))
      ).toMatchObject({
        restored: false,
        issues: [expect.objectContaining({ path: "secret", locale: "en" })],
      });

      expect(await t.adapter.select(HELD_WRITES_TABLE)).toEqual([]);
      expect(await restore(post(3))).toMatchObject({ restored: true });
      expect(await t.adapter.select(HELD_WRITES_TABLE)).toHaveLength(1);
    });
  }
);
