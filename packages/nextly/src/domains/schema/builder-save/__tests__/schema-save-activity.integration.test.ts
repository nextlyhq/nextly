/**
 * A Schema Builder save writes one activity row, naming the type and the
 * fields it added, removed and changed, in the transaction that records the
 * save's files: a save rolled back there leaves none, and a save nobody made
 * (no request caller) is the site's own work and writes none here.
 *
 * That transaction locks the person saving before the file's first
 * statement, as every recorded change locks the account before the rows it
 * changes.
 */
import { AsyncResource } from "node:async_hooks";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runWithRequestCaller } from "../../../../auth/caller-scope";
import { defineConfig } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { getDialectTables } from "../../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { makeUser } from "../../../audit/__tests__/security-rows-fixture";
import { activityRowKindReading } from "../../../audit/kind-readings";
import { withStopPoints } from "../../migrate/stop-points";
import {
  writeCollectionSave,
  type CollectionSave,
  type CollectionSaveDeps,
} from "../collection-save";

/**
 * Every write the settings recorder is asked for, passed through: whether a
 * save's row was handed the transaction the save's files are recorded in.
 * The activity service's own write would join that transaction anyway, so
 * the row alone cannot show the save handed it over.
 */
const recorder = vi.hoisted(() => ({
  calls: [] as Array<{ collection: string; tx: unknown; inFlow: boolean }>,
  adapter: undefined as undefined | { inTransaction(): boolean },
}));

vi.mock("../../../audit/record-settings-activity", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../audit/record-settings-activity")
    >();
  return {
    ...actual,
    recordSettingsActivity: async (
      ...args: Parameters<typeof actual.recordSettingsActivity>
    ) => {
      recorder.calls.push({
        collection: args[0].collection,
        tx: args[1]?.tx,
        inFlow: recorder.adapter?.inTransaction() ?? false,
      });
      return actual.recordSettingsActivity(...args);
    },
  };
});

/**
 * Every row lock taken, in order, beside the migration's statements as the
 * save reaches them (`events`): `lock <use> <table> <first param>`.
 */
const order = vi.hoisted(() => ({ events: [] as string[] }));

vi.mock("../../../../shared/lib/row-lock", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../../shared/lib/row-lock")>();
  return {
    ...actual,
    readUnderRowLock: (...args: Parameters<typeof actual.readUnderRowLock>) => {
      const query = (
        args[0] as { toSQL?: () => { sql: string; params: unknown[] } }
      ).toSQL?.();
      const table =
        /\bfrom\s+[`"]?([a-z_]+)[`"]?/i.exec(query?.sql ?? "")?.[1] ?? "";
      order.events.push(
        `lock ${args[2]} ${table} ${String(query?.params[0] ?? "")}`
      );
      return actual.readUnderRowLock(...args);
    },
  };
});

/**
 * Whether `error` is the database refusing a lock it would have had to wait
 * for (`NOWAIT`): PostgreSQL's `lock_not_available`, MySQL's
 * `ER_LOCK_NOWAIT`.
 */
function refusedAsLocked(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code, errno } = cause as { code?: unknown; errno?: unknown };
    if (code === "55P03" || code === "ER_LOCK_NOWAIT" || errno === 3572) {
      return true;
    }
  }
  return false;
}

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-schema-activity-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
});

afterEach(async () => {
  await instance?.destroy();
  instance = undefined;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** An app over a fresh database of `dialect`; SQLite in a file of this case's folder. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  if (dialect !== "sqlite") return createTestNextly({ dialect });
  const url = `file:${join(dir, "test.db")}`;
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = url;
  _resetEnvCache();
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  return createTestNextly({ adapter });
}

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

function posts(fields: UiSchemaEntity["fields"]): UiSchemaEntity {
  return {
    slug: "posts",
    labels: { singular: "Post", plural: "Posts" },
    fields,
  } as UiSchemaEntity;
}

const text = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, type: "text", ...extra }) as UiSchemaEntity["fields"][number];

/** The admin making a save, as the request pins them. */
const ADMIN = {
  userId: "admin-1",
  actor: { type: "user" as const, id: "admin-1" },
};

describe.each(getConfiguredTestDialects())(
  "a Schema Builder save's activity row (%s)",
  dialect => {
    let t: TestNextly;

    beforeEach(async () => {
      t = await boot(dialect);
      instance = t;
      recorder.calls = [];
      recorder.adapter = t.adapter as unknown as { inTransaction(): boolean };
    });

    function deps(): CollectionSaveDeps {
      return {
        adapter: t.adapter as unknown as DrizzleAdapter,
        config: defineConfig({
          collections: [],
          db: { migrationsDir: "./migrations" },
        }),
        projectRoot: dir,
        migrationsDir: join(dir, "migrations"),
        applies: true,
        logger: quiet,
      };
    }

    async function rows() {
      const stored = await t.adapter.select<Record<string, unknown>>(
        "activity_log",
        { where: { and: [{ column: "collection", op: "=", value: "schema" }] } }
      );
      return stored.map(row => ({
        action: String(row.action),
        userId: String(row.userId),
        entryId: String(row.entryId),
        subjectKind: row.subjectKind == null ? null : String(row.subjectKind),
        metadata:
          typeof row.metadata === "string"
            ? (JSON.parse(row.metadata) as Record<string, unknown>)
            : (row.metadata as Record<string, unknown> | null),
      }));
    }

    const save = (change: CollectionSave, options = {}) =>
      runWithRequestCaller(ADMIN, () =>
        writeCollectionSave(deps(), change, options)
      );

    it("records a collection made, then changed, by field name", async () => {
      await save({
        slug: "posts",
        previous: null,
        entity: posts([text("title")]),
        change: "create",
      });
      await save({
        slug: "posts",
        previous: posts([text("title")]),
        entity: posts([text("title", { label: "Headline" }), text("rank")]),
        change: "update",
      });
      const recorded = await rows();
      expect(recorded).toEqual(
        expect.arrayContaining([
          {
            action: "create",
            userId: "admin-1",
            entryId: "posts",
            subjectKind: "settings",
            metadata: { kind: "collection", fieldsAdded: ["title"] },
          },
          {
            action: "update",
            userId: "admin-1",
            entryId: "posts",
            subjectKind: "settings",
            metadata: {
              kind: "collection",
              fieldsAdded: ["rank"],
              fieldsChanged: ["title"],
              changedFields: ["fields"],
            },
          },
        ])
      );
      expect(recorded).toHaveLength(2);
      expect(
        activityRowKindReading({
          subjectKind: "settings",
          collection: "schema",
          action: "update",
          agentName: null,
          agentSessionId: null,
        }).label
      ).toBe("Schema");
    });

    it("leaves no row for a save rolled back in the transaction that records its files", async () => {
      await expect(
        save(
          {
            slug: "posts",
            previous: null,
            entity: posts([text("title")]),
            change: "create",
          },
          {
            inLastTransaction: () =>
              Promise.reject(new Error("registry write refused")),
          }
        )
      ).rejects.toThrow();
      expect(await rows()).toEqual([]);

      // Positive control: the same save, its registry write taken, writes
      // one. Not on MySQL, which commits each schema statement as it runs: the
      // refused save leaves its file part-applied, and the history refuses
      // every save after it until that is resolved. There the first case,
      // the same save recorded, is the control.
      if (dialect === "mysql") return;
      await save(
        {
          slug: "posts",
          previous: null,
          entity: posts([text("title")]),
          change: "create",
        },
        { inLastTransaction: () => Promise.resolve() }
      );
      expect((await rows()).map(row => row.action)).toEqual(["create"]);
    });

    it("hands its row the transaction that records the save's files", async () => {
      await save({
        slug: "posts",
        previous: null,
        entity: posts([text("title")]),
        change: "create",
      });
      const schemaCalls = recorder.calls.filter(
        call => call.collection === "schema"
      );
      // Written once, from inside the files' transaction, and handed it.
      expect(schemaCalls).toHaveLength(1);
      expect(schemaCalls[0]?.inFlow).toBe(true);
      expect(schemaCalls[0]?.tx).toBeDefined();
    });

    it("writes no row for a save that only spells its defaults differently", async () => {
      await save({
        slug: "posts",
        previous: null,
        entity: posts([text("title")]),
        change: "create",
      });
      // The same definition: `localized` left out against `false`, which is
      // what leaving it out means, and a field's keys in another order.
      await save({
        slug: "posts",
        previous: posts([text("title")]),
        entity: {
          ...posts([{ type: "text", name: "title" } as never]),
          localized: false,
        } as UiSchemaEntity,
        change: "update",
      });
      expect((await rows()).map(row => row.action)).toEqual(["create"]);
    });

    it("records a save that only reorders the fields, and none for one that changes nothing", async () => {
      await save({
        slug: "posts",
        previous: null,
        entity: posts([text("title"), text("rank")]),
        change: "create",
      });
      // The same fields, in another order: the form they are edited in moved.
      await save({
        slug: "posts",
        previous: posts([text("title"), text("rank")]),
        entity: posts([text("rank"), text("title")]),
        change: "update",
      });
      // Saved again as it stands, spelled as a request may spell it: each
      // field's keys in another order, and `localized` left as it is meant
      // when left out. The save goes through to its record, and nothing moved.
      await save({
        slug: "posts",
        previous: posts([text("rank"), text("title")]),
        entity: {
          ...posts([
            { type: "text", name: "rank" } as never,
            { type: "text", name: "title" } as never,
          ]),
          localized: false,
        } as UiSchemaEntity,
        change: "update",
      });
      const updates = (await rows()).filter(row => row.action === "update");
      expect(updates.map(row => row.metadata)).toEqual([
        { kind: "collection", changedFields: ["fields"] },
      ]);
    });

    it("names a switch turned off whose absence means on, and a cap whose absence means 50", async () => {
      const base = {
        ...posts([text("title")]),
        versions: true,
      } as UiSchemaEntity;
      await save({
        slug: "posts",
        previous: null,
        entity: base,
        change: "create",
      });
      // Webhook recording and revalidation are on when left out, so `false`
      // turns them off; history's cap is 50 when left out, and `false` is
      // unlimited. Each is a change.
      await save({
        slug: "posts",
        previous: base,
        entity: {
          ...base,
          webhooks: false,
          revalidate: false,
          versionsMaxPerDoc: false,
        } as UiSchemaEntity,
        change: "update",
      });
      const update = (await rows()).find(row => row.action === "update");
      expect(update?.metadata?.changedFields).toEqual([
        "revalidate",
        "versionsMaxPerDoc",
        "webhooks",
      ]);
    });

    it("locks the person saving before the first statement of the file whose transaction records the save", async () => {
      const person = await makeUser(t, "saver@example.com");
      const caller = {
        userId: person,
        actor: { type: "user" as const, id: person },
      };
      const { users } = getDialectTables(dialect);
      // Another request, on a connection of its own: made here, outside the
      // save's flow, so nothing it sends joins the save's transaction.
      const elsewhere = new AsyncResource("another-request");
      /** Whether the person's account is locked now, asked without waiting. */
      const accountLocked = () =>
        elsewhere.runInAsyncScope(async () => {
          const db = t.adapter.getDrizzle() as unknown as {
            select: (fields: unknown) => {
              from: (table: unknown) => {
                where: (condition: unknown) => {
                  for: (
                    strength: "update",
                    config: { noWait: true }
                  ) => Promise<unknown>;
                };
              };
            };
          };
          try {
            await db
              .select({ id: users.id })
              .from(users)
              .where(eq(users.id, person))
              .for("update", { noWait: true });
            return false;
          } catch (error) {
            if (refusedAsLocked(error)) return true;
            throw error;
          }
        });
      // SQLite takes no row lock: its one writer is what keeps a deletion
      // out, and there the order is read from the log alone.
      const servers = dialect !== "sqlite";
      // The probe answers "free" where nothing holds the account.
      if (servers) expect(await accountLocked()).toBe(false);

      // At each statement of the file: whether the account was held.
      const heldAt: Array<{ point: string; locked: boolean }> = [];
      order.events = [];
      await runWithRequestCaller(caller, () =>
        withStopPoints(
          async point => {
            if (!/: before statement \d+$/.test(point)) return;
            order.events.push(point);
            if (servers) heldAt.push({ point, locked: await accountLocked() });
          },
          () =>
            writeCollectionSave(deps(), {
              slug: "posts",
              previous: null,
              entity: posts([text("title")]),
              change: "create",
            })
        )
      );

      // The account's lock comes before the file's first statement.
      const firstStatement = order.events.findIndex(event =>
        event.endsWith(": before statement 1")
      );
      const accountLock = order.events.findIndex(
        event => event.startsWith("lock ") && event.endsWith(` users ${person}`)
      );
      expect(firstStatement).toBeGreaterThanOrEqual(0);
      expect(accountLock).toBeGreaterThanOrEqual(0);
      expect(accountLock).toBeLessThan(firstStatement);
      // On the servers it is held, in the file's transaction, at every one of
      // its statements: on MySQL taken again after each schema statement's
      // own commit, where more of the file follows.
      if (dialect === "mysql") {
        // The file's first statement creates the table and commits on its
        // own, letting the lock go: the account is locked again where the
        // transaction opens again, between the file's statements.
        const points = order.events.flatMap((event, at) =>
          /: before statement \d+$/.test(event) ? [at] : []
        );
        const retaken = order.events
          .slice(firstStatement + 1, points.at(-1))
          .filter(event => event === `lock existence-check users ${person}`);
        expect(points.length).toBeGreaterThan(1);
        expect(retaken.length).toBeGreaterThan(0);
      }
      if (servers) {
        expect(heldAt.length).toBeGreaterThan(0);
        expect(heldAt.filter(at => !at.locked)).toEqual([]);
        // Let go with the transaction once the save is made.
        expect(await accountLocked()).toBe(false);
      }
      // And the save is recorded as the person's.
      expect((await rows()).map(row => row.userId)).toEqual([person]);
    });

    it("writes no row for a save no request made", async () => {
      await writeCollectionSave(deps(), {
        slug: "posts",
        previous: null,
        entity: posts([text("title")]),
        change: "create",
      });
      expect(await rows()).toEqual([]);
    });
  }
);
