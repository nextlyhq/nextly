/**
 * `nextly/testing` — in-memory integration test harness (D46).
 *
 * Kept on a dedicated subpath so the native SQLite driver and boot machinery
 * stay out of the main `nextly` entry. Re-exported from
 * `@nextlyhq/plugin-sdk/testing` for plugin authors.
 *
 * @module testing
 */

export {
  createTestNextly,
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "./plugins/test-nextly";

/**
 * One card of a widget answered for a given person, exactly as the dashboard
 * answers it. @experimental
 */
export {
  runWidgetLoad,
  type RunWidgetLoadOptions,
} from "./plugins/test-widget-load";

/**
 * A barrier for concurrency tests: resolves once another session in the test's
 * database waits on a lock, so a test races two writes at the moment one is
 * known to be blocked rather than after a delay. PostgreSQL and MySQL.
 * @experimental
 */
export { untilSomeoneWaitsOnALock } from "./plugins/lock-wait";

/**
 * A plugin's routes that declare neither a permission, `public`, a
 * `principal`, nor `siteWide: false`, and so are refused for every caller.
 * A plugin's own test asserts it is empty.
 */
export { undeclaredPluginRoutes } from "./plugins/routes/undeclared-routes";

/**
 * Whether a plugin named `name` counts as a package of Nextly's own, as a
 * plugin's email to the site's owners is judged: for a build test that asks
 * it inside a deployed app, where only the installed packages are on disk.
 * @internal Not a runtime API: only the test entries export it.
 */
export { isVerifiedNextlyPackage } from "./plugins/plugin-label";

/**
 * Whether a preset role grants an action on an ordinary content collection,
 * as core seeds it: for a test that checks what a preset holds, so it asks
 * the presets' own rule rather than keeping a copy. @internal Not a runtime
 * API: only the test entries export it.
 */
export { presetGrantsContentAction } from "./auth/role-presets";
// The answer's states, declared beside the card helpers that draw them.
export type { WidgetLoadResult } from "./plugins/test-widget-card";

/**
 * A widget as the registry publishes it to the admin, for the SDK's card
 * helper. @internal Not a runtime API: only the test entries export it.
 *
 * Also published alone as `nextly/testing/widget-card`, which a test under
 * jsdom can load: this entry's harness cannot be loaded where `window` is
 * defined. Re-exported here so what this entry exported stays as it was.
 */
export {
  publishedWidgetDefinition,
  widgetCardSlot,
} from "./plugins/test-widget-card";

/**
 * The aborted-transaction guard, for suites running against a real PostgreSQL server.
 *
 * `createTestNextly` records any transaction it leaves in PostgreSQL's aborted state, but
 * recording is not asserting: without a per-test check the run still reports green over a
 * transaction that silently discarded its writes. These make the recording readable, so a
 * consumer's own runner can fail the test:
 *
 * ```ts
 * import { describeAbortedTransactions } from "nextly/testing";
 *
 * afterEach(() => {
 *   const aborted = describeAbortedTransactions();
 *   if (aborted) expect.fail(aborted);
 * });
 * ```
 *
 * Nothing here throws, and nothing imports a test framework — that is why the assertion is the
 * caller's to make rather than something installed automatically.
 */
export {
  describeAbortedTransactions,
  takeAbortedTransactionSightings,
  isAbortedTransactionError,
  PG_ABORTED_TRANSACTION_SQLSTATE,
} from "./plugins/aborted-transaction-sightings";

/**
 * A plugin's archive hook run through the calls core makes (`@experimental`):
 * `archiveTestKit(t)` over a site booted with the plugin collects the
 * declarations, writes what an export or a backup would hold of the plugins'
 * data through the outgoing filter, imports table parts back with an ID map,
 * rewrites an entry's references, and asks for the rebuild.
 * `findSeededSecrets` scans what it wrote for secrets a test seeded.
 *
 * ```ts
 * import { archiveTestKit, createTestNextly, findSeededSecrets } from "nextly/testing";
 *
 * const t = await createTestNextly({ plugins: [myPlugin] });
 * const kit = archiveTestKit(t);
 * const { parts } = await kit.export({ kind: "export", includePersonal: false });
 * const found = findSeededSecrets(
 *   parts.map(part => ({ where: part.where, content: JSON.stringify(part.rows) })),
 *   [{ label: "api key", value: seededKey }]
 * );
 * ```
 */
export {
  archiveTestKit,
  type ArchivePart,
  type ArchiveTestExport,
  type ArchiveTestImport,
  type ArchiveTestKit,
} from "./plugins/archive/test-kit";
export {
  findSeededSecrets,
  type OutputPart,
  type SeededSecret,
  type SecretSighting,
} from "./domains/data/secrets/scan";
export type { OutgoingProfile } from "./domains/data/secrets/labels";

/**
 * The limit store contract, as cases a store can be run through (`@experimental`).
 *
 * An app supplying its own store through `rateLimit.store` runs these against it, one test per
 * case, handing each case two handles on the store as two instances of the site would hold them:
 *
 * ```ts
 * import { limitStoreContract } from "nextly/testing";
 *
 * for (const contractCase of limitStoreContract) {
 *   it(contractCase.name, () => contractCase.run({ first: storeA, second: storeB }));
 * }
 * ```
 *
 * A case that fails throws `LimitStoreContractViolation` with what broke.
 */
export {
  limitStoreContract,
  LimitStoreContractViolation,
  type LimitStoreContractCase,
  type LimitStorePair,
} from "./domains/limits/limit-store-contract";

/**
 * The REST operations table and the OpenAPI document built from it. @internal Not a runtime API:
 * exported here for the repository's own scripts (the documentation's endpoint list is generated
 * from the document), and its shape may change while the document is completed.
 */
export {
  buildOpenApiDocument,
  type OpenApiDocument,
  type OpenApiDocumentOptions,
} from "./api/rest-operations/openapi";
export type {
  RestAuth,
  RestEnvelope,
  RestOperation,
  RestStability,
  RestVerb,
} from "./api/rest-operations/operation";
export { REST_OPERATIONS } from "./api/rest-operations/table";
