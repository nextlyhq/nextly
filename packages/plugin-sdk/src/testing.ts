/**
 * @nextlyhq/plugin-sdk/testing — the integration harness (D46).
 *
 * Re-exports `createTestNextly` from `nextly/testing` so plugin authors can
 * boot a real Nextly and integration-test their plugin's lifecycle, hooks, and
 * events. In-memory SQLite by default; pass `dialect` to boot against a real
 * PostgreSQL or MySQL server, and use `getConfiguredTestDialects` to run only
 * the dialects a machine has been configured for.
 *
 * @public Graduated in P9 — exercised by every first-party plugin's test suite
 *   (D46). See `STABILITY.md`.
 */
export {
  createTestNextly,
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "nextly/testing";

/**
 * `runWidgetLoad`: one card of a widget answered for a given person against a
 * test instance, through the dashboard's own route, so the person's access
 * applies exactly as it does on the dashboard.
 *
 * ```ts
 * import { createTestNextly, runWidgetLoad } from "@nextlyhq/plugin-sdk/testing";
 *
 * const t = await createTestNextly({ plugins: [myPlugin] });
 * const answer = await runWidgetLoad(t, ordersWidget, { as: { id: editorId } });
 * expect(answer).toEqual({ state: "ready", data: { total: 3 } });
 * ```
 *
 * @experimental Until the widget SDK's test helpers settle.
 */
export {
  runWidgetLoad,
  type RunWidgetLoadOptions,
  type WidgetLoadResult,
} from "nextly/testing";

/**
 * `provisionTestDatabase`: a database for a test on a dialect, apart from any
 * instance `createTestNextly` makes: its address (`url`), an adapter on it,
 * and a `release` that removes it. A `nextly` command run in another process
 * reaches it through `url`, and `createTestNextly({ database })` starts an
 * instance on it, as production starts on a database the commands prepared.
 *
 * ```ts
 * import { createTestNextly, provisionTestDatabase } from "@nextlyhq/plugin-sdk/testing";
 *
 * const database = await provisionTestDatabase("postgresql");
 * try {
 *   // e.g. `nextly plugins install` with DATABASE_URL=database.url
 *   const t = await createTestNextly({ database, plugins: [myPlugin] });
 *   await t.destroy();
 * } finally {
 *   await database.release();
 * }
 * ```
 *
 * @experimental Until a second plugin has used it.
 */
export {
  provisionTestDatabase,
  type ProvisionTestDatabaseOptions,
  type TestDatabase,
} from "nextly/testing";

/**
 * `applyPluginMigrations`: the plugin's own migration modules applied to a
 * test's database through the runner `nextly migrate` uses, recording each as
 * an install's run does: all of them, or up to and including the one `through`
 * names. Called again with no stopping point, it applies only the rest, as the
 * next release's `nextly migrate` would. To start an instance on what the
 * modules made, with the development push off as production starts, give
 * `createTestNextly` its `pluginMigrations` option, which lays the database
 * down the same way first.
 *
 * ```ts
 * import { applyPluginMigrations, createTestNextly } from "@nextlyhq/plugin-sdk/testing";
 *
 * // The plugin as its previous release shipped it (its earlier modules and
 * // the version they end at), and a production start on what they made.
 * const t = await createTestNextly({
 *   plugins: [myPluginAsReleased],
 *   pluginMigrations: true,
 * });
 * // This release's modules, applied as the upgrade's `nextly migrate` would.
 * await applyPluginMigrations(t, myPlugin);
 * ```
 *
 * `pluginMigrations: { through: { [myPlugin.name]: "<module>" } }` stops the
 * current plugin short instead: its start is then refused with
 * `PLUGIN_SCHEMA_BEHIND`, as an install's start refuses a plugin ahead of its
 * applied modules.
 *
 * @experimental Until a second plugin has used it.
 */
export {
  applyPluginMigrations,
  type ApplyPluginMigrationsOptions,
  type AppliedPluginMigrations,
  type PluginMigrationTarget,
} from "nextly/testing";

/**
 * @public A plugin's routes that declare neither `requiredPermission`,
 * `public`, `principal` nor `siteWide: false`: each is refused for every
 * caller. Stable: assert it is empty in the plugin's own test, so an
 * undeclared route fails the suite instead of every request.
 *
 * @example
 * ```ts
 * import { undeclaredPluginRoutes } from "@nextlyhq/plugin-sdk/testing";
 * expect(undeclaredPluginRoutes(myPlugin())).toEqual([]);
 * ```
 */
export { undeclaredPluginRoutes } from "nextly/testing";

/**
 * `archiveTestKit`: a plugin's `contributes.archive` run through the calls
 * core makes, on a site `createTestNextly` booted with the plugin. It writes
 * what an export or a backup would hold of the plugin's data (its tables a
 * page at a time, its collections, Singles and settings rows) through the
 * same label filter an archive uses, imports table parts back with an ID
 * map, rewrites an entry's references, and asks for the rebuild.
 * `findSeededSecrets` scans the parts for secrets the test seeded.
 *
 * ```ts
 * import { archiveTestKit, createTestNextly, findSeededSecrets } from "@nextlyhq/plugin-sdk/testing";
 *
 * const t = await createTestNextly({ plugins: [myPlugin] });
 * const { parts } = await archiveTestKit(t).export({ kind: "export", includePersonal: false });
 * expect(
 *   findSeededSecrets(
 *     parts.map(part => ({ where: part.where, content: JSON.stringify(part.rows) })),
 *     [{ label: "api key", value: seededKey }]
 *   )
 * ).toEqual([]);
 * ```
 *
 * @experimental With the archive hook it tests.
 */
export {
  archiveTestKit,
  findSeededSecrets,
  type ArchivePart,
  type ArchiveTestExport,
  type ArchiveTestImport,
  type ArchiveTestKit,
  type OutgoingProfile,
  type OutputPart,
  type SeededSecret,
  type SecretSighting,
} from "nextly/testing";

/**
 * The aborted-transaction guard, for a suite booting against a real PostgreSQL server.
 *
 * `createTestNextly` records any transaction it leaves in PostgreSQL's aborted state, which is the
 * signature of a statement that failed inside the transaction and was swallowed. Recording is not
 * asserting: without a per-test check the suite still reports green over a transaction that
 * discarded every write, so a plugin needs this to get the benefit.
 *
 * ```ts
 * import { describeAbortedTransactions } from "@nextlyhq/plugin-sdk/testing";
 *
 * afterEach(() => {
 *   const aborted = describeAbortedTransactions();
 *   if (aborted) expect.fail(aborted);
 * });
 * ```
 *
 * `describeAbortedTransactions` returns the diagnosis or `null`, leaving the assertion to the
 * caller's own runner — nothing here throws, and nothing pulls a test framework into the package.
 * `takeAbortedTransactionSightings` is the raw list for a suite that wants to report it its own
 * way. The error matcher behind them stays on `nextly/testing`, since a consumer classifying
 * driver errors by hand is a sign something else is wrong.
 */
export {
  describeAbortedTransactions,
  takeAbortedTransactionSightings,
} from "nextly/testing";
