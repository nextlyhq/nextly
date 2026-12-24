/**
 * The boot's background warm-up of the translation tables' readiness: its
 * teardown leaves no read of it running past the connection, and a failure
 * that is the database's is logged with a code naming the error's class and
 * the driver's code, never its message.
 *
 * The adapter is a double that says whether it is connected and lets a case
 * hold its catalogue read open, so a case can close it while the read runs,
 * as a database far from the process does.
 */
import { describe, expect, it } from "vitest";

import type { CompanionIntrospectAdapter } from "../../domains/i18n/runtime/companion-io";
import type { StoredRegistries } from "../../domains/i18n/runtime/translated-unique-boot-check";
import {
  companionReadinessWarmedForTests,
  startCompanionReadinessWarmUp,
  stopCompanionReadinessWarmUp,
} from "../warm-companion-readiness";

/** One translated collection, whose translation table the warm-up reads. */
const registries: StoredRegistries = {
  collections: {
    getAllCollectionsForRead: async () => [
      {
        slug: "posts",
        tableName: "dc_posts",
        localized: true,
        // A translatable field, so the collection has a translation table.
        fields: [{ name: "title", type: "text" }],
      },
    ],
  },
  singles: { getAllSinglesForRead: async () => [] },
  fieldGroups: { getAllComponentsForRead: async () => [] },
};

/**
 * An adapter whose catalogue read waits for `release` when `held`, and fails
 * as a closed pool does when it runs after `disconnect`.
 */
function adapterDouble(opts: { held?: boolean; fails?: unknown } = {}) {
  const state = { connected: true, reads: 0, readWhileClosed: false };
  let release: () => void = () => {};
  const gate = opts.held
    ? new Promise<void>(resolve => {
        release = resolve;
      })
    : Promise.resolve();
  let reading: () => void = () => {};
  const readBegun = new Promise<void>(resolve => {
    reading = resolve;
  });
  const adapter = {
    listTables: async (): Promise<string[]> => {
      state.reads += 1;
      reading();
      await gate;
      if (opts.fails !== undefined) throw opts.fails;
      if (!state.connected) {
        state.readWhileClosed = true;
        throw new Error("Cannot use a pool after calling end on the pool");
      }
      return ["dc_posts_locales"];
    },
    disconnect: () => {
      state.connected = false;
    },
  };
  return {
    adapter: adapter as unknown as CompanionIntrospectAdapter,
    disconnect: adapter.disconnect,
    state,
    release: () => release(),
    readBegun,
  };
}

function capturingLogger() {
  const warned: { message: string; context: unknown }[] = [];
  return {
    logger: {
      warn: (message: string, context?: unknown) => {
        warned.push({ message, context });
      },
    },
    warned,
  };
}

/** Whether `promise` has settled by the time the queued turns have run. */
async function settledYet(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  return settled;
}

describe("the translation tables' readiness warm-up", () => {
  it("is waited for by its teardown while its read runs, so the read never meets a closed connection", async () => {
    const db = adapterDouble({ held: true });
    const { logger, warned } = capturingLogger();

    startCompanionReadinessWarmUp({ adapter: db.adapter, registries, logger });
    await db.readBegun;
    // The teardown, then the disconnect a command makes as soon as it returns.
    const teardown = stopCompanionReadinessWarmUp().then(() => db.disconnect());

    expect(await settledYet(teardown), "the teardown waited for the read").toBe(
      false
    );
    db.release();
    await expect(teardown).resolves.toBeUndefined();

    expect(db.state.reads).toBe(1);
    expect(db.state.readWhileClosed).toBe(false);
    expect(warned).toEqual([]);
  });

  it("never begins a read once its teardown stopped it", async () => {
    const db = adapterDouble();
    const { logger, warned } = capturingLogger();

    startCompanionReadinessWarmUp({ adapter: db.adapter, registries, logger });
    await stopCompanionReadinessWarmUp();
    db.disconnect();
    await companionReadinessWarmedForTests();

    expect(db.state.reads).toBe(0);
    expect(warned).toEqual([]);
  });

  // The control for the two above: left running, the same warm-up does read.
  it("reads the translation table when nothing stops it", async () => {
    const db = adapterDouble();
    const { logger, warned } = capturingLogger();

    startCompanionReadinessWarmUp({ adapter: db.adapter, registries, logger });
    await companionReadinessWarmedForTests();

    expect(db.state.reads).toBe(1);
    expect(warned).toEqual([]);
  });

  // An entity with no translatable field has no translation table, so asking
  // the database whether it has one costs a statement at every start for an
  // answer its definition already gives.
  it("asks nothing about an entity with no translatable field", async () => {
    const probed: string[] = [];
    let listed = 0;
    const adapter = {
      dialect: "postgresql",
      listTables: async (): Promise<string[]> => {
        listed += 1;
        return ["dc_posts_locales"];
      },
      executeQuery: async (sql: string) => {
        probed.push(sql);
        return [];
      },
    } as unknown as CompanionIntrospectAdapter;
    const withUsage: StoredRegistries = {
      collections: {
        getAllCollectionsForRead: async () => [
          ...(await registries.collections.getAllCollectionsForRead()),
          {
            slug: "usage",
            tableName: "dc_usage",
            localized: true,
            fields: [{ name: "count", type: "number" }],
          },
        ],
      },
      singles: {
        getAllSinglesForRead: async () => [
          {
            slug: "settings",
            tableName: "single_settings",
            localized: true,
            fields: [{ name: "enabled", type: "checkbox" }],
          },
        ],
      },
      fieldGroups: registries.fieldGroups,
    };
    const { logger, warned } = capturingLogger();

    startCompanionReadinessWarmUp({ adapter, registries: withUsage, logger });
    await companionReadinessWarmedForTests();

    // The listing ran, for `posts`; nothing was probed for `usage` or `settings`.
    expect(listed).toBe(1);
    expect(probed).toEqual([]);
    expect(warned).toEqual([]);
  });

  describe("a failure while it is wanted", () => {
    const failureLogged = async (error: unknown) => {
      const db = adapterDouble({ fails: error });
      const { logger, warned } = capturingLogger();
      startCompanionReadinessWarmUp({
        adapter: db.adapter,
        registries,
        logger,
      });
      await companionReadinessWarmedForTests();
      return warned;
    };

    it("is logged with the error's class and PostgreSQL's SQLSTATE, not its message", async () => {
      // As pg-protocol builds one: its own class, the SQLSTATE as `code`.
      class DatabaseError extends Error {
        code = "42501";
      }
      const warned = await failureLogged(
        new DatabaseError('permission denied for table "secret_table"')
      );

      expect(warned).toEqual([
        {
          message:
            "The translation tables' readiness could not be resolved at boot",
          context: { code: "DatabaseError:42501" },
        },
      ]);
      expect(JSON.stringify(warned)).not.toContain("secret_table");
    });

    it("names MySQL's SQLSTATE over its own code", async () => {
      // As mysql2 builds one: a plain Error carrying both.
      const error = Object.assign(
        new Error("Table 'site.dc_posts_locales' doesn't exist"),
        { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlState: "42S02" }
      );

      expect((await failureLogged(error))[0]?.context).toEqual({
        code: "Error:42S02",
      });
    });

    it("names an adapter's database error by its name and the driver's code", async () => {
      // As an adapter's `createDatabaseError` builds one: a plain Error renamed.
      const error = Object.assign(
        new Error("PostgresAdapter is not connected"),
        {
          name: "DatabaseError",
          kind: "connection",
        }
      );

      expect((await failureLogged(error))[0]?.context).toEqual({
        code: "DatabaseError",
      });
    });

    it("never logs a code that reads as a sentence", async () => {
      const error = Object.assign(new TypeError("boom"), {
        code: "connection to host db.internal refused",
      });

      expect((await failureLogged(error))[0]?.context).toEqual({
        code: "TypeError",
      });
    });
  });
});
