/**
 * Super admins hear once an hour when a schema change is applied to a live
 * site's database, on every configured dialect.
 *
 * Whether a database is a live site's is its own environment stamp, the one
 * a site's first start or a deploy's first `nextly migrate` writes, read the
 * way a command reads it: production's, and nothing else, counts. So the
 * deploy step's `nextly migrate`, run where `NODE_ENV` says nothing, still
 * reaches the super admins.
 *
 * Changes reach the journal through its real writers: the push pipeline's
 * journal, as a database sync and a schema save write it on a running site,
 * and `nextly migrate` itself, run for real against a database of the test's
 * own. The clock is set so the changes fall in the hours each case names.
 *
 * - On a production database: one item each for the two super admins, none
 *   for an editor; "by a deploy" where no person applied the change.
 * - Within an hour, a later change updates that hour's item in place and
 *   makes it unread again for the person who had read it; the next hour is
 *   an item of its own.
 * - The person who applied a change is not told of it: their item for the
 *   hour counts only the changes others made.
 * - On a development (local) database, nothing is recorded, whatever wrote
 *   the change.
 * - `nextly migrate` with `NODE_ENV` unset: the super admins hear of a
 *   migration on a production database, and of none on a local one.
 *
 * What separates a correct recorder from a plausible broken one: an item per
 * change rather than per hour (the hourly case finds two, not four), a read
 * item left read after a later change, the applier told of their own change,
 * an editor reached, the process's `NODE_ENV` taken for the database's
 * environment (the migrate cases run with it unset), and a recorder that
 * never ran (every case asserts the items that must be there, not only the
 * ones that must not).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { runWithRequestCaller } from "../../../../auth/caller-scope";
import { makeSuperAdmin } from "../../../../cli/__tests__/helpers/local-people";
import { runMigrate } from "../../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../../cli/program";
import type { mergeSetupResultIntoConfig as MergeSetupResultIntoConfig } from "../../../../cli/utils/config-loader";
import { createLogger } from "../../../../cli/utils/logger";
import { defineCollection, defineConfig, text } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { getDialectTables } from "../../../../database/index";
import { container } from "../../../../di/container";
import { shutdownServices } from "../../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../../../routeHandler";
import { ServiceContainer } from "../../../../services";
import { isSuperAdmin } from "../../../../services/lib/permissions";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { sanitizeConfig } from "../../../../shared/types/config";
import { consoleLogger } from "../../../../shared/types";
import type { SiteEnvironment } from "../../../environments/environments";
import type { SiteStamp } from "../../../environments/stamp/shape";
import { writeFirstStamp } from "../../../environments/stamp/store";
import { readThisDatabaseEnvironment } from "../../../environments/this-database";
import { MetaService } from "../../../meta/services/meta-service";
import { NOTICE_SUMMARY_EMAIL_JOB } from "../../../notices/notice-summary-queue";
import type {
  NoticesService,
  NoticeView,
} from "../../../notices/notices-service";
import { SchemaEventsRepository } from "../../events/schema-events-repository";
import { setNonInteractive } from "../../migrate/can-prompt";
import { DrizzleMigrationJournal } from "../migration-journal";
import { recordSchemaChangeNotices } from "../schema-change-notice";

type LoadedConfig = Parameters<typeof MergeSetupResultIntoConfig>[0];

/** The config `nextly migrate` loads, and the folder it runs in. */
const state = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));

vi.mock("../../../../cli/utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<
      typeof import("../../../../cli/utils/config-loader")
    >();
  return {
    ...original,
    loadConfig: async () => {
      const config = state.config as LoadedConfig;
      const merged = original.mergeSetupResultIntoConfig(
        config,
        config,
        config.plugins ?? []
      );
      return {
        config: merged,
        appConfig: config,
        pluginConsent: undefined,
        projectRoot: state.dir,
        dependencies: [],
      };
    },
  };
});

const POSTS = defineCollection({
  slug: "scn-posts",
  labels: { singular: "Post", plural: "Posts" },
  fields: [text({ name: "title" })],
});
const PAGES = defineCollection({
  slug: "scn-pages",
  labels: { singular: "Page", plural: "Pages" },
  fields: [text({ name: "title" })],
});
const AUTHORS = defineCollection({
  slug: "scn-authors",
  labels: { singular: "Author", plural: "Authors" },
  fields: [text({ name: "title" })],
});
/** Posts with a field added: the change a deploy's migration applies. */
const POSTS_WITH_TAGS = defineCollection({
  slug: "scn-posts",
  labels: { singular: "Post", plural: "Posts" },
  fields: [text({ name: "title" }), text({ name: "tags" })],
});

/** The key the site's stamp is kept under in `nextly_meta`. */
const SITE_STAMP_KEY = "site.stamp";

/** A stamp of `environment`, as a first start writes one. */
function stampOf(environment: SiteEnvironment): SiteStamp {
  return {
    environment,
    environmentSource: "config",
    siteId: null,
    stampedAt: "2026-12-01T00:00:00.000Z",
    stampedBy: "start",
    hostProject: null,
    storageFingerprint: null,
    databaseFingerprint: null,
    adoptedFrom: null,
  };
}

/** Make `environment` the database's stamp, and check it reads back so. */
async function stampAs(
  adapter: DrizzleAdapter,
  environment: SiteEnvironment
): Promise<void> {
  const meta = new MetaService(adapter, consoleLogger);
  await meta.delete(SITE_STAMP_KEY);
  await writeFirstStamp(meta, stampOf(environment));
  // Positive control: the database is the environment the case says.
  expect(
    (await readThisDatabaseEnvironment(adapter, consoleLogger)).environment
  ).toBe(environment);
}

/**
 * When each case's site is set up: two days before its changes, so its own
 * first push and first migration fall outside the day a site looks back on.
 */
const SET_UP_AT = new Date(Date.UTC(2026, 11, 16, 2, 0, 0, 0));

/** 18 December 2026 at `hour`:`minute`, UTC. */
function at(hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 11, 18, hour, minute, 0, 0));
}

/** A snapshot as a dialect hands it back: parsed, or as stored text. */
function parsed(value: unknown): Record<string, unknown> {
  return (typeof value === "string" ? JSON.parse(value) : value) as Record<
    string,
    unknown
  >;
}

describe.each(getConfiguredTestDialects())(
  "super admins hear of schema changes on a live site (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // The site starts days before the changes: its own first push is
      // journaled at its start, outside every hour a case reads.
      vi.setSystemTime(SET_UP_AT);
    });

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      vi.useRealTimers();
    }, 60_000);

    /** A running site: two super admins, Sara and Omar, and an editor, Eve. */
    async function site(environment: SiteEnvironment) {
      current = await createTestNextly({
        dialect,
        collections: [POSTS, PAGES, AUTHORS],
      });
      const nextly = current.nextly as unknown as {
        users: {
          create: (a: { data: Record<string, unknown> }) => Promise<{
            item: { id: string };
          }>;
        };
      };
      const person = async (name: string): Promise<string> =>
        (
          await nextly.users.create({
            data: {
              email: `${name.toLowerCase()}@example.com`,
              password: "Password123!",
              name,
              isActive: true,
            },
          })
        ).item.id;
      // The site's first account is its super admin.
      const sara = await person("Sara");
      const omar = await person("Omar");
      const eve = await person("Eve");
      await makeSuperAdmin(current, omar);
      // Positive control: the people are who the cases say.
      expect(await isSuperAdmin(sara)).toBe(true);
      expect(await isSuperAdmin(omar)).toBe(true);
      expect(await isSuperAdmin(eve)).toBe(false);
      await stampAs(current.adapter as unknown as DrizzleAdapter, environment);
      return { sara, omar, eve };
    }

    /** The push pipeline's journal, as the running site writes it. */
    function journal(): DrizzleMigrationJournal {
      const adapter = current!.adapter as unknown as {
        getDrizzle(): unknown;
      };
      return new DrizzleMigrationJournal({
        db: adapter.getDrizzle(),
        dialect,
        logger: consoleLogger,
      });
    }

    /**
     * One change applied at `when` to the collection `slug`: a schema save by
     * `by`, or with no one named, a push from code (a database sync, a config
     * reload).
     */
    async function change(
      when: Date,
      slug: string,
      by?: string,
      through: "session" | "apiKey" = "session"
    ): Promise<void> {
      vi.setSystemTime(when);
      const writer = journal();
      const start = () =>
        writer.recordStart({
          source: by === undefined ? "code" : "ui",
          statementsPlanned: 1,
          scope: { kind: "collection", slug },
        });
      const id =
        by === undefined
          ? await start()
          : await runWithRequestCaller(
              {
                userId: by,
                actor:
                  through === "apiKey"
                    ? { type: "apiKey", id: "scn-key" }
                    : { type: "user", id: by },
              },
              start
            );
      await writer.recordEnd(id, { success: true, statementsExecuted: 1 });
    }

    function notices(): NoticesService {
      return container.get<NoticesService>("noticesService");
    }

    /** `userId`'s schema-change items, newest first. */
    async function items(userId: string): Promise<NoticeView[]> {
      const page = await notices().find({ userId });
      return page.rows.filter(row => row.kind === "schema.changed");
    }

    it("gives each super admin one item for a sync, and the editor none", async () => {
      const { sara, omar, eve } = await site("production");
      await change(at(5, 10), "scn-posts");
      for (const admin of [sara, omar]) {
        const mine = await items(admin);
        expect(mine.map(item => [item.title, item.body])).toEqual([
          ["Schema changed by a deploy", "Posts"],
        ]);
      }
      expect(await items(eve)).toEqual([]);
    });

    it("updates the hour's item in place, unread again, and starts a new one the next hour", async () => {
      const { sara, omar } = await site("production");
      await change(at(5, 5), "scn-posts", sara);
      await change(at(5, 10), "scn-pages");
      const [first] = await items(omar);
      expect(first?.title).toBe(
        "Schema changed by Sara and 1 other · 2 changes"
      );
      await notices().markRead({ userId: omar, ids: [first!.id] });
      expect((await items(omar))[0]?.readAt).not.toBeNull();

      await change(at(5, 20), "scn-authors", sara);
      const sameHour = await items(omar);
      expect(sameHour).toHaveLength(1);
      expect(sameHour[0]?.id).toBe(first!.id);
      expect(sameHour[0]?.title).toBe(
        "Schema changed by Sara and 1 other · 3 changes"
      );
      expect(sameHour[0]?.body).toBe("Posts, and 2 more");
      // A later change of the hour reports it anew.
      expect(sameHour[0]?.readAt).toBeNull();

      await change(at(6, 5), "scn-posts");
      const twoHours = await items(omar);
      expect(twoHours.map(item => [item.title, item.body])).toEqual([
        ["Schema changed by a deploy", "Posts"],
        ["Schema changed by Sara and 1 other · 3 changes", "Posts, and 2 more"],
      ]);
    });

    it("never tells the person who applied a change of it", async () => {
      const { sara, omar } = await site("production");
      await change(at(5, 5), "scn-posts", sara);
      expect(await items(sara)).toEqual([]);
      expect((await items(omar)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by Sara", "Posts"],
      ]);

      // Her item for the hour counts only what others changed.
      await change(at(5, 10), "scn-pages");
      expect((await items(sara)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by a deploy", "Pages"],
      ]);
    });

    it("tells each of two super admins who changed it in one hour of the other's change, on a catch-up", async () => {
      // Sara, then Omar, both journaled before anything records them: the
      // catch-up meets an hour whose newest change is Omar's, and he must
      // still hear of Sara's, as she must of his.
      const { sara, omar } = await site("local");
      await change(at(5, 5), "scn-posts", sara);
      await change(at(5, 10), "scn-pages", omar);
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      await stampAs(adapter, "production");
      vi.setSystemTime(at(5, 20));
      await recordSchemaChangeNotices({
        adapter,
        logger: consoleLogger,
        notices: notices(),
        lookbackHours: 24,
      });
      expect((await items(omar)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by Sara", "Posts"],
      ]);
      expect((await items(sara)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by Omar", "Pages"],
      ]);
    });

    /**
     * A notices service whose writes wait until `release` is called, the
     * first of them saying so through `reached`: a pass that has read the
     * journal and stops before it writes, as one held up looking up its
     * recipients does.
     */
    function held(): {
      service: NoticesService;
      reached: Promise<void>;
      release: () => void;
    } {
      const real = notices();
      let arrived: () => void = () => {};
      const reached = new Promise<void>(resolve => {
        arrived = resolve;
      });
      let release: () => void = () => {};
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const service = {
        record: async (...args: Parameters<NoticesService["record"]>) => {
          arrived();
          await gate;
          return real.record(...args);
        },
      } as unknown as NoticesService;
      return { service, reached, release };
    }

    /**
     * Once the database's clock has moved past now: a pass read before this
     * returns carries an earlier time than any read after it, so the cases
     * never pass or fail on two reads landing in one millisecond.
     */
    async function databaseClockMovedOn(): Promise<void> {
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      const now = async () =>
        Number(
          (
            await adapter.executeQuery<{ now: unknown }>(
              dialect === "postgresql"
                ? "SELECT floor(extract(epoch from statement_timestamp()) * 1000) AS now"
                : dialect === "mysql"
                  ? "SELECT floor(unix_timestamp(now(3)) * 1000) AS now"
                  : "SELECT cast((julianday('now') - 2440587.5) * 86400000 as integer) AS now"
            )
          )[0]?.now
        );
      const then = await now();
      while ((await now()) <= then) {
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    }

    /** A catch-up of the last day through `service`, as a start runs one. */
    function catchUpThrough(service: NoticesService): Promise<boolean> {
      return recordSchemaChangeNotices({
        adapter: current!.adapter as unknown as DrizzleAdapter,
        logger: consoleLogger,
        notices: service,
        lookbackHours: 24,
      });
    }

    /**
     * The applied changes to `slug` superseded, as a migration that adopts
     * the saves which already made its schema leaves them.
     */
    async function supersede(slug: string): Promise<void> {
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      const moved = await adapter.updateCount(
        "nextly_schema_events",
        { status: "superseded", supersededAt: new Date() },
        {
          and: [
            { column: "scopeSlug", op: "=", value: slug },
            { column: "status", op: "=", value: "applied" },
          ],
        }
      );
      // Positive control: the case's change was there to supersede.
      expect(moved).toBe(1);
    }

    it("never lets a pass that read the journal earlier replace the item a later pass wrote", async () => {
      // The order the overlap takes: a catch-up reads one change and stops
      // before it writes; a second change commits and its own write records
      // both; the first pass then writes its one change last.
      const { sara, omar } = await site("local");
      await change(at(5, 5), "scn-posts", sara);
      await stampAs(
        current!.adapter as unknown as DrizzleAdapter,
        "production"
      );
      vi.setSystemTime(at(5, 7));
      const first = held();
      const earlier = catchUpThrough(first.service);
      await first.reached;
      await databaseClockMovedOn();
      await change(at(5, 10), "scn-pages");
      const [later] = await items(omar);
      expect([later?.title, later?.body]).toEqual([
        "Schema changed by Sara and 1 other · 2 changes",
        "Posts, and 1 more",
      ]);
      await notices().markRead({ userId: omar, ids: [later!.id] });
      first.release();
      await earlier;
      const after = await items(omar);
      expect(after.map(item => [item.title, item.body])).toEqual([
        ["Schema changed by Sara and 1 other · 2 changes", "Posts, and 1 more"],
      ]);
      // Still read: the earlier pass's write was refused, not counted anew.
      expect(after[0]?.readAt).not.toBeNull();
    });

    it("keeps the item a migration's adoption left when a pass that read before it writes last", async () => {
      // Sara's save and a deploy's push; a pass reads both and stops; the
      // migration then adopts Sara's save (superseded), and a pass after it
      // records the hour as it now stands, before the first writes.
      const { sara, omar } = await site("local");
      await change(at(5, 5), "scn-posts", sara);
      await change(at(5, 10), "scn-pages");
      await stampAs(
        current!.adapter as unknown as DrizzleAdapter,
        "production"
      );
      vi.setSystemTime(at(5, 20));
      const first = held();
      const earlier = catchUpThrough(first.service);
      await first.reached;
      await databaseClockMovedOn();
      await supersede("scn-posts");
      await catchUpThrough(notices());
      const adopted = (await items(omar)).map(item => [item.title, item.body]);
      expect(adopted).toEqual([["Schema changed by a deploy", "Pages"]]);
      first.release();
      await earlier;
      expect((await items(omar)).map(item => [item.title, item.body])).toEqual(
        adopted
      );
    });

    it("takes a change made after an uninstalled plugin's rows left the journal", async () => {
      // A plugin's three module applies and Sara's save in one hour; the
      // plugin is then uninstalled, which deletes its module rows; a later
      // deploy in that hour must still reach the item.
      const { sara, omar } = await site("production");
      await change(at(5, 5), "scn-posts", sara);
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      const repo = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
      for (const module of ["0001_a", "0002_b", "0003_c"]) {
        await repo.insertEvent({
          eventType: "file_apply",
          status: "applied",
          source: "cli-migrate",
          filename: `plugin:@test/scn-plugin/${module}`,
          startedAt: at(5, 6),
          endedAt: at(5, 6),
        });
      }
      vi.setSystemTime(at(5, 7));
      await catchUpThrough(notices());
      expect((await items(omar))[0]?.title).toBe(
        "Schema changed by Sara and 1 other · 4 changes"
      );
      await repo.deletePluginModuleRows("@test/scn-plugin");
      await databaseClockMovedOn();

      await change(at(5, 20), "scn-pages");
      expect((await items(omar)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by Sara and 1 other · 2 changes", "Posts, and 1 more"],
      ]);
    });

    it("reaches back to the start of an apply that ran longer than the hours it reads", async () => {
      const { omar } = await site("production");
      // Begun at 02:59 and applied at 05:10: the row that just ended started
      // well before the two hours the post-apply read covers.
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 18, 2, 59)));
      const writer = journal();
      const id = await writer.recordStart({
        source: "code",
        statementsPlanned: 1,
        scope: { kind: "collection", slug: "scn-posts" },
      });
      vi.setSystemTime(at(5, 10));
      await writer.recordEnd(id, { success: true, statementsExecuted: 1 });
      expect((await items(omar)).map(item => [item.title, item.body])).toEqual([
        ["Schema changed by a deploy", "Posts"],
      ]);
    });

    it("queues the hourly summary with the item, so a person who turns its email on is sent one", async () => {
      await site("production");
      await change(at(5, 5), "scn-posts");
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      const q = (name: string): string =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      const queued = await adapter.executeQuery<{ slug: unknown }>(
        `SELECT ${q("slug")} AS ${q("slug")} FROM ${q("nextly_jobs")} WHERE ${q("slug")} = '${NOTICE_SUMMARY_EMAIL_JOB}'`
      );
      // The summary job of the hour, for each super admin's new item.
      expect(queued.length).toBeGreaterThan(0);
    });

    it("leaves a read item read when the reader then changes the schema themselves", async () => {
      const { omar } = await site("production");
      await change(at(5, 5), "scn-posts");
      const [mine] = await items(omar);
      await notices().markRead({ userId: omar, ids: [mine!.id] });
      const readItem = (await items(omar))[0];
      expect(readItem?.readAt).not.toBeNull();

      await change(at(5, 10), "scn-pages", omar);
      await catchUpThrough(notices());
      const after = await items(omar);
      expect(after.map(item => [item.title, item.body])).toEqual([
        ["Schema changed by a deploy", "Posts"],
      ]);
      // Neither unread again nor moved: nothing was reported anew.
      expect(after[0]?.readAt).toEqual(readItem?.readAt);
      expect(after[0]?.updatedAt).toEqual(readItem?.updatedAt);
    });

    it("leaves a read item read when a step the reader cannot see moves the journal on", async () => {
      // Another writer's attempt in the same hour that lost its race: it
      // ends superseded without ever applying, which says nothing new.
      const { omar } = await site("production");
      await change(at(5, 5), "scn-posts");
      const [mine] = await items(omar);
      await notices().markRead({ userId: omar, ids: [mine!.id] });
      const readItem = (await items(omar))[0];

      vi.setSystemTime(at(5, 10));
      const writer = journal();
      const attempt = await writer.recordStart({
        source: "code",
        statementsPlanned: 1,
        scope: { kind: "collection", slug: "scn-authors" },
      });
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      expect(
        await adapter.updateCount(
          "nextly_schema_events",
          { status: "superseded", supersededAt: at(5, 10), endedAt: at(5, 10) },
          { and: [{ column: "id", op: "=", value: attempt }] }
        )
      ).toBe(1);
      await catchUpThrough(notices());
      const after = await items(omar);
      expect(after.map(item => [item.title, item.body])).toEqual([
        ["Schema changed by a deploy", "Posts"],
      ]);
      expect(after[0]?.readAt).toEqual(readItem?.readAt);
      expect(after[0]?.updatedAt).toEqual(readItem?.updatedAt);
    });

    it("takes a key's owner id as the database compares it, so its change is its owner's own", async () => {
      // An API key authenticates with its row's owner id as stored, which on
      // MySQL may spell the account's id in another case and still be it.
      const { sara, omar } = await site("production");
      await change(at(5, 5), "scn-posts");
      const [mine] = await items(omar);
      await notices().markRead({ userId: omar, ids: [mine!.id] });
      const readItem = (await items(omar))[0];

      await change(at(5, 10), "scn-pages", omar.toUpperCase(), "apiKey");
      await change(at(5, 15), "scn-authors", omar);
      const after = await items(omar);
      const sarasItem = (await items(sara)).map(item => [
        item.title,
        item.body,
      ]);
      if (dialect === "mysql") {
        // Omar's own changes, however his id is spelled: his read item is
        // left as it was, and Sara hears of him once.
        expect(after.map(item => [item.title, item.body])).toEqual([
          ["Schema changed by a deploy", "Posts"],
        ]);
        expect(after[0]?.readAt).toEqual(readItem?.readAt);
        expect(after[0]?.updatedAt).toEqual(readItem?.updatedAt);
        expect(sarasItem).toEqual([
          [
            "Schema changed by Omar and 1 other · 3 changes",
            "Posts, and 2 more",
          ],
        ]);
      } else {
        // PostgreSQL and SQLite compare ids exactly: an id in another case
        // names no account, so its change is someone else's, as before.
        expect(after.map(item => [item.title, item.body])).toEqual([
          [
            "Schema changed by Someone and 1 other · 2 changes",
            "Posts, and 1 more",
          ],
        ]);
        expect(after[0]?.readAt).toBeNull();
        expect(sarasItem).toEqual([
          [
            "Schema changed by Someone and 2 others · 3 changes",
            "Posts, and 2 more",
          ],
        ]);
      }
    });

    it("gives one item, counted right, when two instances catch up on the same hour at once", async () => {
      // The changes journaled while the database reads as local, so nothing
      // records them yet; then production's, and two catch-ups run at once,
      // as two instances starting together do.
      const { sara, omar } = await site("local");
      await change(at(5, 5), "scn-posts", sara);
      await change(at(5, 10), "scn-pages");
      expect(await items(omar)).toEqual([]);
      const adapter = current!.adapter as unknown as DrizzleAdapter;
      await stampAs(adapter, "production");
      vi.setSystemTime(at(5, 20));
      const catchUp = () =>
        recordSchemaChangeNotices({
          adapter,
          logger: consoleLogger,
          notices: notices(),
          lookbackHours: 24,
        });
      await Promise.all([catchUp(), catchUp()]);
      const mine = await items(omar);
      expect(mine.map(item => [item.title, item.body, item.readAt])).toEqual([
        [
          "Schema changed by Sara and 1 other · 2 changes",
          "Posts, and 1 more",
          null,
        ],
      ]);
      // Read once, a third catch-up of the same hour leaves it read: the
      // same snapshot again is no repeat to report.
      await notices().markRead({ userId: omar, ids: [mine[0]!.id] });
      await catchUp();
      const after = await items(omar);
      expect(after).toHaveLength(1);
      expect(after[0]?.readAt).not.toBeNull();
    });

    it("records nothing on a development database, whatever wrote the change", async () => {
      const { sara, omar, eve } = await site("local");
      // A push from code, a schema save and a config reload's push.
      await change(at(5, 5), "scn-posts");
      await change(at(5, 10), "scn-pages", sara);
      await change(at(5, 15), "scn-authors");
      for (const person of [sara, omar, eve]) {
        expect(await items(person)).toEqual([]);
      }
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "nextly migrate on a live site's database, NODE_ENV unset (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      state.dir = mkdtempSync(join(tmpdir(), "nextly-schema-notice-"));
      mkdirSync(join(state.dir, "migrations"));
      if (dialect === "sqlite") {
        url = `file:${join(state.dir, "site.db")}`;
        drop = async () => {};
      } else {
        const scratch = await createScratchDatabase(
          dialect,
          "nextly_schema_notice"
        );
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      // A deploy step's shell, which says nothing of production.
      vi.stubEnv("NODE_ENV", undefined);
      _resetEnvCache();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(SET_UP_AT);
    }, 60_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      rmSync(state.dir, { recursive: true, force: true });
    }, 60_000);

    function command(): { context: CommandContext; said: string[] } {
      const said: string[] = [];
      const base = createLogger({ quiet: true });
      const capture = (message: string) => {
        said.push(message);
      };
      return {
        context: {
          logger: {
            ...base,
            info: capture,
            warn: capture,
            success: capture,
            error: capture,
          },
          options: {},
          cwd: state.dir,
        } as CommandContext,
        said,
      };
    }

    async function exiting(
      fn: () => Promise<void>
    ): Promise<number | undefined> {
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      try {
        await fn();
        return undefined;
      } catch (error) {
        const match = /^exit (\d+)$/.exec((error as Error).message);
        if (match) return Number(match[1]);
        throw error;
      } finally {
        exit.mockRestore();
      }
    }

    /** `nextly migrate:create` then `nextly migrate`, both of which must succeed. */
    async function deploy(name: string, config: unknown): Promise<void> {
      state.config = config;
      const created = command();
      setNonInteractive(true);
      const createCode = await exiting(() =>
        runMigrateCreate(name, { cwd: state.dir }, created.context)
      ).finally(() => setNonInteractive(false));
      expect(createCode, created.said.join("\n")).toBeUndefined();
      const migrated = command();
      const code = await exiting(() =>
        runMigrate({ cwd: state.dir }, migrated.context)
      );
      expect(code, migrated.said.join("\n")).toBeUndefined();
    }

    async function open(): Promise<DrizzleAdapter> {
      return (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;
    }

    /**
     * The site set up by a first deploy, stamped `environment`, with two
     * super admins and an editor: their ids.
     */
    async function liveSite(environment: SiteEnvironment) {
      await deploy("init", defineConfig({ collections: [POSTS] }));
      const adapter = await open();
      try {
        await stampAs(adapter, environment);
        const tables = getDialectTables(dialect);
        const writes = adapter.getDrizzle() as unknown as {
          insert(table: unknown): { values(row: unknown): Promise<unknown> };
        };
        const role = (
          await new ServiceContainer(adapter).roles.ensureSuperAdminRole()
        ).id;
        const ids: Record<string, string> = {};
        for (const name of ["sara", "omar", "eve"]) {
          ids[name] = randomUUID();
          await writes.insert(tables.users).values({
            id: ids[name],
            email: `${name}@example.com`,
            name,
            isActive: true,
            createdAt: SET_UP_AT,
            updatedAt: SET_UP_AT,
          });
        }
        for (const admin of [ids.sara!, ids.omar!]) {
          await writes.insert(tables.userRoles).values({
            id: randomUUID(),
            userId: admin,
            roleId: role,
            createdAt: SET_UP_AT,
          });
        }
        return ids;
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
    }

    /** Quotes a name for this dialect, as the fixture's raw reads spell them. */
    const q = (name: string): string =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /**
     * The schema-change items stored, by person. Read raw: a connection of
     * the test's own has not registered the system tables `nextly migrate`
     * made, so the adapter builds no statement for them.
     */
    async function stored(): Promise<
      { userId: string; data: Record<string, unknown> }[]
    > {
      const adapter = await open();
      try {
        const rows = await adapter.executeQuery<{
          userId: unknown;
          data: unknown;
        }>(
          `SELECT ${q("user_id")} AS ${q("userId")}, ${q("data")} AS ${q("data")} FROM ${q("nextly_notices")} WHERE ${q("kind")} = 'schema.changed'`
        );
        return rows.map(row => ({
          userId: String(row.userId),
          data: parsed(row.data),
        }));
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
    }

    /** The file name of the migration applied last, as the ledger keeps it. */
    async function lastApplied(): Promise<string> {
      const adapter = await open();
      try {
        const rows = await adapter.executeQuery<{ filename: unknown }>(
          `SELECT ${q("filename")} AS ${q("filename")} FROM ${q("nextly_schema_events")} WHERE ${q("event_type")} = 'file_apply' AND ${q("status")} = 'applied' ORDER BY ${q("started_at")} DESC`
        );
        return String(rows[0]?.filename);
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
    }

    /**
     * A production start of `config` once the deploy has migrated, as the
     * site restarting after a deploy is: each person's schema-change items,
     * by their title and body, once the start's background work settled.
     */
    async function afterProductionStart(
      config: unknown,
      people: readonly string[]
    ): Promise<string[][][]> {
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      try {
        await getNextly({ config: sanitizeConfig(config as never) as never });
        await startSettled();
        const notices = container.get<NoticesService>("noticesService");
        const each: string[][][] = [];
        for (const userId of people) {
          const page = await notices.find({ userId });
          each.push(
            page.rows
              .filter(row => row.kind === "schema.changed")
              .map(row => [row.title, row.body ?? ""])
          );
        }
        return each;
      } finally {
        await shutdownNextly();
        await shutdownServices();
        vi.stubEnv("NODE_ENV", undefined);
        _resetEnvCache();
      }
    }

    it("tells the super admins of a deploy's migration once production's site starts", async () => {
      const { sara, omar, eve } = await liveSite("production");
      vi.setSystemTime(at(5, 0));
      const config = defineConfig({ collections: [POSTS_WITH_TAGS] });
      await deploy("add_tags", config);
      const file = await lastApplied();
      // The command itself records nothing: it starts no site, so who is a
      // super admin cannot be decided there.
      expect(await stored()).toEqual([]);
      vi.setSystemTime(at(5, 20));
      expect(await afterProductionStart(config, [sara!, omar!, eve!])).toEqual([
        [["Schema changed by a deploy", file]],
        [["Schema changed by a deploy", file]],
        [],
      ]);
    });

    it("tells the super admins of a deploy's migration once a request boots production's site without a config", async () => {
      // A site mounted through `createDynamicHandlers()` alone starts on its
      // first request: no start of `getNextly`'s, so no post-init tasks, and
      // the version its registration loaded is the stored one.
      const { sara, omar, eve } = await liveSite("production");
      vi.setSystemTime(at(5, 0));
      await deploy(
        "add_tags",
        defineConfig({ collections: [POSTS_WITH_TAGS] })
      );
      const file = await lastApplied();
      expect(await stored()).toEqual([]);
      vi.setSystemTime(at(5, 20));
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      try {
        const path = ["collections", "scn-posts", "entries"];
        await createDynamicHandlers().GET(
          new Request(`http://localhost/api/${path.join("/")}`),
          { params: Promise.resolve({ params: path }) }
        );
        await startSettled();
      } finally {
        await shutdownServices();
        resetDispatcherForTests();
        vi.stubEnv("NODE_ENV", undefined);
        _resetEnvCache();
      }
      const told = await stored();
      const byPerson = (userId: string) =>
        told.filter(row => row.userId === userId).map(row => row.data.changed);
      expect(byPerson(sara!)).toEqual([[file]]);
      expect(byPerson(omar!)).toEqual([[file]]);
      expect(byPerson(eve!)).toEqual([]);
    });

    it("tells no one of a migration on a local database, whatever starts after it", async () => {
      const { sara, omar, eve } = await liveSite("local");
      vi.setSystemTime(at(5, 0));
      const config = defineConfig({ collections: [POSTS_WITH_TAGS] });
      await deploy("add_tags", config);
      vi.setSystemTime(at(5, 20));
      expect(await afterProductionStart(config, [sara!, omar!, eve!])).toEqual([
        [],
        [],
        [],
      ]);
      expect(await stored()).toEqual([]);
    });
  }
);
