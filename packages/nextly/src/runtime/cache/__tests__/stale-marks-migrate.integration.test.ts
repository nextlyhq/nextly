/**
 * A site from before the stale marks table, upgraded with `nextly migrate`
 * (`migrateCore`, its core), on every dialect with a database in this run.
 *
 * Before the migrate, a process already running has the expiry ledger but no
 * stale marks table: a revalidate profile expires its tags at once, as it
 * did before marks were kept, and the missing table is warned about once.
 * The migrate creates the table, empty, with its index. The same process, not
 * restarted, then keeps a profile's mark in it.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  availableDialects,
  withFreshDatabase,
  type FreshDatabase,
} from "../../../__tests__/helpers/fresh-database";
import {
  migrateFresh,
  noMigrationsDir,
} from "../../../__tests__/helpers/migrate-core";
import { setNextlyLogger } from "../../../observability/logger";
import { CACHE_TAG_STALE_MARKS_TABLE } from "../../../schemas/cache-tag-stale-marks";
import { ledgerFor, type TagExpiryLedgerAdapter } from "../tag-expiry-ledger";
import { publishTagExpiryLedger } from "../tag-expiry-view";
import { createTagStaleMarks } from "../tag-stale-marks";
import useCacheHandler from "../use-cache-handler";

import { MAX, resetCacheState } from "./stale-marks-fixtures";

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-stale-marks-");
afterAll(remove);

const warn = vi.fn();
const ignore = () => undefined;

beforeEach(() => {
  resetCacheState();
  warn.mockReset();
  setNextlyLogger({ warn, error: ignore, info: ignore, debug: ignore });
});
afterEach(() => {
  publishTagExpiryLedger(null);
  setNextlyLogger(undefined);
});

/** The adapter surface the ledger and the stale marks take, over a fresh database. */
function adapterOver(fresh: FreshDatabase): TagExpiryLedgerAdapter {
  return {
    getCapabilities: () => ({ dialect: fresh.dialect }),
    getDrizzle: <T>() => fresh.db as T,
    tableExists: async table => (await fresh.columnsOf(table)).length > 0,
  };
}

describe.each(availableDialects())(
  "the stale marks table reaching a site from before it (%s)",
  dialect => {
    it("is created by nextly migrate, and a process started before it uses it without a restart", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_stale_marks_migrate",
        async fresh => {
          // The site as an earlier release left it: migrated, without the table.
          await migrateFresh(fresh, NO_MIGRATIONS);
          await fresh.exec(`DROP TABLE ${CACHE_TAG_STALE_MARKS_TABLE}`);
          expect(await fresh.columnsOf(CACHE_TAG_STALE_MARKS_TABLE)).toEqual(
            []
          );

          // A process running the new release, started before the migrate.
          const adapter = adapterOver(fresh);
          const ledger = ledgerFor(adapter);
          const marks = createTagStaleMarks(adapter);
          publishTagExpiryLedger(ledger, marks);

          await useCacheHandler.updateTags(["before"], MAX);
          await useCacheHandler.updateTags(["before-again"], MAX);
          // Expired at once, for every instance, as before marks were kept.
          expect(
            (await ledger.expiriesOf(["before", "before-again"]))?.expired.size
          ).toBe(2);
          expect(await marks.marksOf(["before"])).toBeUndefined();
          expect(
            warn.mock.calls.filter(
              ([payload]) =>
                (payload as { kind?: unknown }).kind ===
                "cache-tag-stale-marks-missing"
            )
          ).toHaveLength(1);

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
          expect(
            (await fresh.columnsOf(CACHE_TAG_STALE_MARKS_TABLE)).sort()
          ).toEqual([
            "gone_before",
            "id",
            "stale_at",
            "stale_expires_at",
            "tag",
          ]);
          expect(
            await fresh.indexColumnsOf(
              CACHE_TAG_STALE_MARKS_TABLE,
              "nctsm_stale_at_idx"
            )
          ).toEqual(["stale_at"]);
          expect((await marks.marksOf(["before"]))?.marks.size).toBe(0);

          // The same process, not restarted, now keeps the mark.
          await useCacheHandler.updateTags(["after"], MAX);
          expect((await marks.marksOf(["after"]))?.marks.has("after")).toBe(
            true
          );
          expect((await ledger.expiriesOf(["after"]))?.expired.size).toBe(0);

          // Nothing left to do.
          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
        }
      );
    }, 180_000);
  }
);
