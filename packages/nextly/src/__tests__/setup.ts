import { beforeAll, afterAll, afterEach, beforeEach, expect, vi } from "vitest";

import { loadDialectTables } from "../database/dialect-tables";
import { describeAbortedTransactions } from "../plugins/aborted-transaction-sightings";

import {
  endTest,
  layoutForBoot,
  migrateDataStepsView,
  startTest,
  startTestFile,
} from "./storage-layout";
import {
  describeTransactionEscapes,
  installTransactionEscapeObserver,
  recordTestFileRan,
  recordTransactionEscapes,
  takeTransactionEscapes,
} from "./transaction-escapes";
import {
  CLAIMS_ENV,
  claimWorker,
  pointAtWorkerDatabases,
  releaseWorker,
} from "./worker-database-guard";

// The storage layout the suites run on (`./storage-layout`): the earlier layout, through the
// test-only hook, unless a file opts into per-language storage or a boot of an older suite asks
// for it with `perLanguageStorage: true`. Put in force before the file's suites load, and again
// before each test, so a test that moved the hook never decides the next one's layout.
startTestFile();
beforeEach(() => startTest());
// Each test reads its migration fixtures anew: they are written under the same names, sizes and
// change times, to the millisecond, in folder after folder (`domains/schema/migrate/read-unchanged`).
// Through the global rather than that module, which a file may load with `node:fs/promises` mocked.
beforeEach(() => {
  delete (globalThis as { __nextly_readUnchanged?: unknown })
    .__nextly_readUnchanged;
});
// And after each test, after the file's own hooks: a file whose tests move the hook ends as it
// began, so the shared-module guard finds the singleton as the file found it, and the next file
// in a shared worker starts from the setup's layout rather than the last test's.
afterEach(() => endTest());
// An older suite's `nextly migrate` runs without the localisation data steps on the earlier
// layout, as it ran on dev before they existed (`migrateDataStepsView`).
vi.mock("../cli/commands/upgrade-steps", async importActual => {
  const actual =
    await importActual<typeof import("../cli/commands/upgrade-steps")>();
  return {
    ...actual,
    MIGRATE_DATA_STEPS: migrateDataStepsView(
      actual.MIGRATE_DATA_STEPS,
      actual.LOCALISATION_DATA_STEPS
    ),
  };
});
vi.mock("../plugins/test-nextly", async importActual => {
  const actual = await importActual<typeof import("../plugins/test-nextly")>();
  return {
    ...actual,
    createTestNextly: (
      ...args: Parameters<typeof actual.createTestNextly>
    ): ReturnType<typeof actual.createTestNextly> => {
      layoutForBoot(
        (args[0] as { perLanguageStorage?: unknown } | undefined)
          ?.perLanguageStorage
      );
      return actual.createTestNextly(...args);
    },
  };
});

// On PostgreSQL or MySQL with more than one worker, this file's suites connect
// to its worker's own database, which the run's global setup created. Pointing
// the URLs there before any suite loads moves every suite that reads them.
pointAtWorkerDatabases(process.env);

// This file's claim on its worker's pool id, and so on its database, for as
// long as its tests run. Vitest may start a slot's next process while the last
// one is still exiting, so the claim is held per file rather than per process:
// what must never happen is two files running at once on one database. Only
// integration runs set the claims directory (their global setup); a unit run,
// which loads this file too, has none.
const claims = process.env[CLAIMS_ENV];
if (claims) {
  const poolId = process.env.VITEST_POOL_ID ?? "unknown";
  beforeAll(() => claimWorker(claims, poolId));
  afterAll(() => releaseWorker(claims, poolId));
}

beforeAll(() => {
  // Setup test environment
  console.log("🧪 Setting up nextly tests...");
});

// A real install always has this: production refuses to boot without it, and
// anything storing a credential refuses to write without it. Leaving it unset
// made the suite exercise a configuration no deployment can be in, so a test
// touching provider credentials failed for a reason unrelated to its subject.
//
// Assigned rather than overwritten, so a run that deliberately supplies its own
// secret keeps it, and a file testing the absent case can still delete it.
process.env.NEXTLY_SECRET ??= "nextly-test-encryption-secret-at-least-32-chars";

// The dialect these suites actually run on. `DB_DIALECT` defaults to
// `postgresql`, which then demands a `DATABASE_URL` — so any unit test whose
// subject happened to read the environment failed validation for a database it
// never touches. The fixtures here are in-memory SQLite, and saying so is what
// makes the environment describe the run rather than contradict it.
//
// Assigned rather than overwritten, like the secret above: an integration run
// that supplies its own dialect keeps it, and a file testing the unset case can
// still delete it.
process.env.DB_DIALECT ??= "sqlite";

// The tables of that dialect, loaded as `createAdapter` loads them for an app.
// Unit fixtures read tables without creating an adapter, so the run's dialect
// is loaded here, before any test file is imported; a file that reads another
// dialect's tables loads that one itself.
await loadDialectTables(process.env.DB_DIALECT);

// An integration run boots on every dialect it has a server for, and its
// fixtures read those dialects' tables over connections of their own, so it
// loads all three. Only the unit run, which loads one, is the check that
// product code loads a dialect before reading it.
if (claims) {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(dialect => loadDialectTables(dialect))
  );
}

/**
 * Fail any test that leaves a PostgreSQL transaction aborted.
 *
 * `current transaction is aborted` is always a SECONDARY error: some earlier statement in the
 * transaction failed and was swallowed, and every statement after it reports this instead. The
 * pattern that produces it is an existence check written as "run a query and catch the
 * failure" — valid on SQLite and MySQL, fatal on PostgreSQL, and therefore invisible to a suite
 * that passes on the first two.
 *
 * Asserted centrally rather than per test, because the failure surfaces far from its cause and
 * no individual test knows to look for it.
 *
 * Runs after EVERY test so the failure is attributed to the test that caused it rather than to
 * whichever one happens to run last. The message comes from the same function published through
 * `nextly/testing`, so this suite and a plugin author's suite report the identical diagnosis;
 * only the assertion differs, because each runner reports its own best.
 */
afterEach(() => {
  const aborted = describeAbortedTransactions();
  if (aborted) expect.fail(aborted);
});

/**
 * Fail any test whose statements ran outside the transaction they were meant
 * to be part of (`./transaction-escapes`).
 *
 * The adapters report a pool access made while the same flow holds an open
 * transaction on PostgreSQL or MySQL; SQLite has one connection and cannot
 * tell. `NEXTLY_TRANSACTION_ESCAPES=report` prints them instead of failing,
 * for taking an inventory of a suite.
 */
installTransactionEscapeObserver();

// The inventory's record that this file ran, so a known escape whose witness
// ran and was not reached shows as fixed (`staleKnownEscapes`).
beforeAll(() => {
  recordTestFileRan(expect.getState().testPath);
});

afterEach(() => {
  const reported = takeTransactionEscapes();
  // Every escape, accepted ones too, goes to the run's inventory when it keeps
  // one (`./transaction-escapes-inventory`), with the file that made it.
  recordTransactionEscapes(reported, expect.getState().testPath);
  const escapes = describeTransactionEscapes(reported);
  if (!escapes) return;
  if (process.env.NEXTLY_TRANSACTION_ESCAPES === "report") {
    console.warn(`[transaction escapes] ${escapes}`);
    return;
  }
  expect.fail(escapes);
});

afterAll(() => {
  // Cleanup
  console.log("✅ nextly tests complete");
});
