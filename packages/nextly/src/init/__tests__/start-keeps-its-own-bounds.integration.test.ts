/**
 * A production start keeps its own transaction bounds whoever begins it, and
 * the request that begins it keeps the request bounds for its own work.
 *
 * A request's transactions are held to the request bounds (the site's
 * `db.transactionBounds`, 30 s idle and 40 s lock wait by default): its
 * handler runs in their scope, as does a standalone handler under
 * `withErrorHandler`. A start that request begins belongs to no one request,
 * so its transactions take the start's own bounds: none for the core's, and
 * what a plugin's start-up pass names for its own, as the page builder bounds
 * its passes (5 s idle, 10 s lock wait). The database is migrated and the
 * plugin installed, as a deployment that ran `nextly migrate`.
 *
 * Two plausible broken starts are told apart from a sound one:
 * - one that runs in the request's scope, whose core transactions send the
 *   request bounds the Direct API's start never sends;
 * - one that leaves the scope by dropping it for the caller too, whose
 *   request's own transaction after the start goes unbounded.
 *
 * The bounds are read from the statements the driver is handed: PostgreSQL's
 * `SET LOCAL`, per transaction, and MySQL's lock wait (it keeps no idle bound),
 * set on the transaction's connection and put back after it. SQLite keeps
 * neither, so the file runs on the other two.
 *
 * @module init/__tests__/start-keeps-its-own-bounds.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { AsyncLocalStorage } from "node:async_hooks";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { recordStatements } from "../../__tests__/helpers/record-statements";
import { withErrorHandler } from "../../api/with-error-handler";
import { defineCollection, defineConfig, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { DEFAULT_TRANSACTION_BOUNDS } from "../../database/transaction-bounds";
import { getService } from "../../di";
import { shutdownServices } from "../../di/register";
import { SchemaEventsRepository } from "../../domains/schema/events/schema-events-repository";
import { recordPluginLifecycle } from "../../domains/schema/ownership/plugin-lifecycle-state";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../routeHandler";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";

/** The bounds the plugin's start-up pass names, as the page builder's do. */
const PASS_BOUNDS = { idleMs: 5_000, lockWaitMs: 10_000 } as const;

const PLUGIN = "@test/start-pass-bounds";
/** How many times the plugin's start-up pass has run its transaction. */
let passes = 0;

const startPass = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  async onReady(ctx) {
    // A start-up pass: its transaction is bounded by what it names.
    await ctx.db.withTransactionBounds(PASS_BOUNDS, () =>
      ctx.db.transaction(async () => undefined)
    );
    passes += 1;
  },
});

const COLLECTIONS = [
  defineCollection({ slug: "skob", fields: [text({ name: "title" })] }),
];
const CONFIG = defineConfig({
  collections: COLLECTIONS,
  plugins: [startPass],
});

/** Statements sent for the request's own transaction, as the test marks it. */
const ownWork = new AsyncLocalStorage<"own">();

const DIALECTS = getConfiguredTestDialects().filter(
  (dialect): dialect is Exclude<TestDialect, "sqlite"> => dialect !== "sqlite"
);

/** A statement that sets a transaction bound, on either dialect. */
const BOUND =
  /^(SET LOCAL (lock_timeout|idle_in_transaction_session_timeout)|SET SESSION innodb_lock_wait_timeout) = \d+$/;

/** The statements each bound sends on `dialect`, idle first where kept. */
function boundsSent(
  dialect: Exclude<TestDialect, "sqlite">,
  bounds: { idleMs: number; lockWaitMs: number }
): string[] {
  return dialect === "postgresql"
    ? [
        `SET LOCAL idle_in_transaction_session_timeout = ${bounds.idleMs}`,
        `SET LOCAL lock_timeout = ${bounds.lockWaitMs}`,
      ]
    : [
        `SET SESSION innodb_lock_wait_timeout = ${Math.ceil(bounds.lockWaitMs / 1000)}`,
      ];
}

/** `statements`' bound-setting ones, sorted, so two starts compare as sets with counts. */
const boundsAmong = (statements: readonly string[]): string[] =>
  statements
    .map(text => text.replace(/\s+/g, " ").trim())
    .filter(text => BOUND.test(text))
    .sort();

if (DIALECTS.length === 0) {
  describe("a start keeps its own transaction bounds", () => {
    it.skip("Skipping: neither TEST_POSTGRES_URL nor TEST_MYSQL_URL is set", () => {});
  });
} else {
  describe.each(DIALECTS)(
    "a start keeps its own transaction bounds, whoever begins it (%s)",
    suite
  );
}

function suite(dialect: Exclude<TestDialect, "sqlite">): void {
  let url: string;
  let drop: () => Promise<void>;

  const adapterFor = (): Promise<DrizzleAdapter> =>
    createAdapter({ type: dialect, url } as Parameters<
      typeof createAdapter
    >[0]) as Promise<DrizzleAdapter>;

  /** Everything a start leaves behind in this process, taken down. */
  async function stopEverything(): Promise<void> {
    await shutdownNextly();
    await shutdownServices();
    resetDispatcherForTests();
  }

  beforeEach(async () => {
    const scratch = await createScratchDatabase(dialect, "nextly_own_bounds");
    url = scratch.url;
    drop = scratch.drop;
    // Every entry point opens the database the environment names.
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
    // Migrated for the configuration, and the plugin installed, as a
    // deployment that ran `nextly migrate` and `nextly plugins install`.
    const setup = await adapterFor();
    await createTestNextly({
      adapter: setup as never,
      collections: COLLECTIONS,
      plugins: [startPass],
    });
    await shutdownServices();
    await setup.disconnect();
    // A production start serves only installed plugins, as `nextly plugins
    // install` records them.
    const installer = await adapterFor();
    try {
      await recordPluginLifecycle(
        new SchemaEventsRepository(installer.getDrizzle(), dialect),
        PLUGIN,
        { state: "installed" }
      );
    } finally {
      await installer.disconnect();
    }
  }, 180_000);

  afterEach(async () => {
    await stopEverything();
    vi.unstubAllEnvs();
    _resetEnvCache();
    await drop();
  });

  /**
   * Every statement sent from the moment `begin` begins a production start
   * until the start and the work it leaves running have settled, each with
   * whether it was sent for the request's own transaction.
   */
  async function recordStart(
    begin: () => Promise<unknown>
  ): Promise<{ start: string[]; own: string[] }> {
    vi.stubEnv("NODE_ENV", "production");
    passes = 0;
    // Only to find the driver to record on: the recorder is installed on
    // the driver's prototypes, so the start's own connections are recorded.
    const probe = await adapterFor();
    const recorder = await recordStatements(probe, dialect, {
      context: () => ownWork.getStore(),
    });
    try {
      await begin();
      await startSettled();
      // The start ran its plugin's pass: without it, "the same bounds"
      // could be two starts that sent none.
      expect(passes).toBe(1);
      return {
        start: recorder.calls
          .filter(call => call.context !== "own")
          .map(call => call.text),
        own: recorder.calls
          .filter(call => call.context === "own")
          .map(call => call.text),
      };
    } finally {
      recorder.uninstall();
      await probe.disconnect();
      await stopEverything();
    }
  }

  const config = () => sanitizeConfig(CONFIG) as never;

  /** The Direct API's start, begun outside any request. */
  const directStart = () => getNextly({ config: config() });

  /**
   * A first production start after the setup may still write what the setup
   * left out; started once beforehand, the database is as every later start
   * finds it, so both recorded starts begin alike.
   */
  const warmUp = () => recordStart(directStart);

  it("begun by a REST request, the start sends the bounds the Direct API's start sends: its pass's, and none of the request's", async () => {
    const path = ["collections", "skob", "entries"];
    // Handlers made for each recording, as a route module evaluated by the
    // process that starts is.
    const request = () =>
      createDynamicHandlers({ config: config() }).GET(
        new Request(`http://localhost/api/${path.join("/")}`),
        { params: Promise.resolve({ params: path }) }
      );

    await warmUp();
    // The reference: the Direct API's start, then the same request once it
    // has started, so both recordings carry that request's own statements.
    const reference = await recordStart(async () => {
      await directStart();
      await request();
    });
    const begun = await recordStart(request);

    // The pass's bounds reach the driver: the comparison below is not of
    // two starts that sent nothing.
    expect(boundsAmong(reference.start)).toEqual(
      expect.arrayContaining(boundsSent(dialect, PASS_BOUNDS))
    );
    expect(boundsAmong(begun.start), "begun by a request").toEqual(
      boundsAmong(reference.start)
    );
  }, 300_000);

  it("begun by a standalone handler, the start keeps its own bounds, and the handler's own transaction after it the request bounds", async () => {
    await warmUp();
    const reference = await recordStart(directStart);
    const route = withErrorHandler(async (_request: Request) => {
      await getNextly({ config: config() });
      // The handler's own work, once the start has returned to it.
      await ownWork.run("own", () =>
        getService("adapter").transaction(async () => undefined)
      );
      return new Response("done");
    });
    const begun = await recordStart(async () => {
      const response = await route(
        new Request("http://localhost/api/start-keeps-its-own-bounds")
      );
      expect(response.status).toBe(200);
    });

    // The start's transactions: the Direct API start's bounds, the pass's
    // among them, and none of the request's.
    expect(boundsAmong(reference.start)).toEqual(
      expect.arrayContaining(boundsSent(dialect, PASS_BOUNDS))
    );
    expect(boundsAmong(begun.start), "the start's").toEqual(
      boundsAmong(reference.start)
    );
    // The handler's own transaction is still held to the request bounds:
    // the start left the request's scope for its own flow only.
    expect(boundsAmong(begun.own), "the handler's own").toEqual(
      expect.arrayContaining(boundsSent(dialect, DEFAULT_TRANSACTION_BOUNDS))
    );
  }, 300_000);
}
