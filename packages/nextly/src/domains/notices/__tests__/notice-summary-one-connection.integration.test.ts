/**
 * Recording a notice whose email is summed up, inside a caller's transaction,
 * on a database pool of ONE connection, on every configured dialect.
 *
 * `record(input, tx)` queues the notice's summary job in the same
 * transaction (`queueNoticeSummary`): for a daily kind it reads the site's
 * time zone from `site_settings`, and for an hourly kind it reads the earlier
 * notices of the hour. Both reads must go through `tx`. The transaction holds
 * the pool's only connection, so a read made through the pool instead waits
 * for the connection its own transaction holds and the record never settles;
 * each case bounds the transaction well inside the suite's timeout, so that
 * fails by name rather than timing out the file. The pool's own wait for a
 * connection is set longer than that bound, because the settings service
 * swallows a failed read into UTC: a pool read that gave up first would
 * settle, in the wrong zone, instead of failing the bound.
 *
 * The settings service keeps what it last read of the settings row for
 * {@link GENERAL_SETTINGS_READ_INTERVAL_MS}, and saving the zone reads it
 * back. A zone read through that service right after the save would be
 * answered from what it kept, with no pool read to wait on. So each daily
 * case lets that interval pass before the transaction opens, as on any
 * request that comes later than that after the last read: a read of the zone
 * through the service then has to go to the database.
 *
 * The control, on PostgreSQL and MySQL, shows the harness really has one
 * connection and that the lapse reaches the database: the settings service's
 * own zone read, started while another transaction holds the connection,
 * does not settle until that transaction ends, and then answers with the
 * saved zone. It is made from outside the transaction's async flow, as a
 * second request would be, so it waits for the connection without being an
 * escape from the transaction. SQLite has one connection by construction and
 * no pool to queue on, so the control does not apply there; the record cases
 * still run on it.
 */
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import {
  GENERAL_SETTINGS_READ_INTERVAL_MS,
  type GeneralSettingsService,
} from "../../../services/general-settings/general-settings-service";
import { configuredTimezone } from "../../../shared/lib/date-formatting";
import { JOBS_TABLE } from "../../jobs/jobs-table";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
  type NoticeKind,
} from "../notice-kinds";
import { NOTICE_SUMMARY_EMAIL_JOB } from "../notice-summary-queue";
import type { NoticesService } from "../notices-service";

/** How long a record's transaction may take before the case fails as hung. */
const RECORD_BOUND_MS = 5_000;
/**
 * How long a request waits for the pool's connection before it gives up:
 * longer than {@link RECORD_BOUND_MS}, so a pool read inside the transaction
 * fails the bound rather than giving up and settling in UTC.
 */
const POOL_WAIT_MS = 12_000;
/** How long the control watches a read that waits for the held connection. */
const WATCHED_MS = 1_000;
/** How long teardown may take, a hung transaction's pool wait included. */
const TEARDOWN_BOUND_MS = 20_000;
/** A case's own timeout: a boot provisions a database on a server. */
const CASE_TIMEOUT_MS = 60_000;

/** The site's zone: its day is not UTC's, so a UTC fallback shows. */
const ZONE = "Asia/Tokyo";

const titled = z.object({ title: z.string() });
type Titled = z.infer<typeof titled>;

/** An activity summed up once a day, in the site's zone. */
const DAILY = defineNoticeKind<Titled>({
  key: "test-summary-pool.daily",
  intent: "activity",
  label: "Daily",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "daily" },
});

/** An activity summed up once a clock hour. */
const HOURLY = defineNoticeKind<Titled>({
  key: "test-summary-pool.hourly",
  intent: "activity",
  label: "Hourly",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/**
 * The pool settings the run was started with, put back after each case: a
 * case sets its own, which must not reach the next file in this worker.
 */
const CALLERS_POOL_MAX = process.env.DB_POOL_MAX;
const CALLERS_POOL_WAIT = process.env.DB_POOL_CONNECTION_TIMEOUT;

function restorePoolSettings(): void {
  if (CALLERS_POOL_MAX === undefined) delete process.env.DB_POOL_MAX;
  else process.env.DB_POOL_MAX = CALLERS_POOL_MAX;
  if (CALLERS_POOL_WAIT === undefined) {
    delete process.env.DB_POOL_CONNECTION_TIMEOUT;
  } else {
    process.env.DB_POOL_CONNECTION_TIMEOUT = CALLERS_POOL_WAIT;
  }
}

/** The booted instance, kept apart so a boot that fails half-way is still torn down. */
let booted: TestNextly | undefined;

afterEach(async () => {
  vi.useRealTimers();
  const instance = booted;
  booted = undefined;
  try {
    // Bounded: a case that hung may still hold the pool's only connection.
    if (instance) {
      await within(instance.destroy(), TEARDOWN_BOUND_MS, "teardown");
    }
  } finally {
    // After the teardown, whose own environment restore must not undo this.
    restorePoolSettings();
    clearNoticeKindsForTests();
  }
});

/**
 * `work`, or a rejection naming `what` once `ms` pass: on a pool of one, a
 * read that waits for a second connection never settles, and the case fails
 * rather than hangs.
 */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not settle within ${ms} ms`)),
      ms
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

interface Site {
  t: TestNextly;
  service: NoticesService;
  settings: GeneralSettingsService;
  /** The one person the notices are for. */
  userId: string;
}

/** An instance on a pool of one connection, with this file's kinds and a person. */
async function boot(dialect: TestDialect): Promise<Site> {
  // Read when the instance's adapter is made, at boot.
  process.env.DB_POOL_MAX = "1";
  process.env.DB_POOL_CONNECTION_TIMEOUT = String(POOL_WAIT_MS);
  const t = await createTestNextly({ dialect });
  booted = t;
  registerNoticeKind(DAILY);
  registerNoticeKind(HOURLY);
  const service = t.getService("noticesService") as NoticesService;
  // A record inside a caller's transaction needs the table seen first,
  // before the transaction opens.
  expect(await service.ready()).toBe(true);
  const userId = await seedLiveAuthor(t);
  return {
    t,
    service,
    settings: t.getService("generalSettingsService") as GeneralSettingsService,
    userId,
  };
}

/**
 * Let the settings service's kept read of the settings row lapse, as it has
 * on any request later than its interval after the last read: the next zone
 * read through the service goes to the database. Real time, on the clock the
 * service measures with, which faking `Date` does not move.
 */
async function lapseKeptSettings(): Promise<void> {
  await new Promise(resolve =>
    setTimeout(resolve, GENERAL_SETTINGS_READ_INTERVAL_MS + 250)
  );
}

/** Move the clock to an instant: a notice's time, and its window's, are this. */
function at(iso: string): void {
  vi.setSystemTime(new Date(iso));
}

/** One notice of `kind` for `userId`, recorded on the caller's transaction. */
async function recordOn(
  site: Site,
  tx: Parameters<NoticesService["record"]>[1],
  kind: NoticeKind<Titled>,
  title: string
): Promise<string> {
  const result = await site.service.record(
    {
      kind,
      userId: site.userId,
      subjectId: title,
      occurrence: "1",
      data: { title },
    },
    tx
  );
  if (!result.created || result.id === null) {
    throw new Error(`"${title}" was not recorded`);
  }
  return result.id;
}

/** A stored instant as each dialect answers it: a Date, epoch ms, or text. */
function asDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  return new Date(typeof value === "number" ? value : String(value));
}

interface StoredJob {
  runAt: Date | null;
  input: Record<string, unknown>;
}

/** The summary jobs queued for `kind`, read after the commit. */
async function summaryJobsOf(
  t: TestNextly,
  kind: NoticeKind<Titled>
): Promise<StoredJob[]> {
  const rows = await t.adapter.select<Record<string, unknown>>(JOBS_TABLE, {
    where: {
      and: [{ column: "slug", op: "=", value: NOTICE_SUMMARY_EMAIL_JOB }],
    },
  });
  return rows
    .map(row => ({
      runAt: asDate(row.runAt ?? row.run_at),
      input: (typeof row.input === "string"
        ? JSON.parse(row.input)
        : row.input) as Record<string, unknown>,
    }))
    .filter(job => job.input.kind === kind.key);
}

/** The ids of the notices of `kind` stored for `userId`, read after the commit. */
async function noticeIdsOf(
  t: TestNextly,
  kind: NoticeKind<Titled>,
  userId: string
): Promise<string[]> {
  const rows = await t.adapter.select<{ id: unknown }>(NOTICES_TABLE, {
    columns: ["id"],
    where: {
      and: [
        { column: "userId", op: "=", value: userId },
        { column: "kind", op: "=", value: kind.key },
      ],
    },
  });
  return rows.map(row => String(row.id)).sort();
}

describeEachDialect(
  "a summed-up notice recorded in a caller's transaction on a pool of one connection",
  dialect => {
    // Proves the daily kind's zone is read on the notice's own transaction:
    // with the kept settings lapsed, a zone read through the pool waits for
    // the connection the transaction holds and the record does not settle.
    // The window asserted is Tokyo's day, which a read that gave up and fell
    // back to UTC would not give.
    it(
      "records a daily notice and queues its day's summary, in the site's zone",
      async () => {
        const site = await boot(dialect);
        await site.settings.updateSettings({ timezone: ZONE });
        vi.useFakeTimers({ toFake: ["Date"] });
        // 19:05 on 4 March in Tokyo: that day is 3 March 15:00 to 4 March
        // 15:00 in UTC, where the UTC day would be 4 March 00:00 to 5 March.
        at("2030-03-04T10:05:00.000Z");
        await lapseKeptSettings();

        const id = await within(
          site.t.adapter.transaction(tx =>
            recordOn(site, tx, DAILY, "In Tokyo's day")
          ),
          RECORD_BOUND_MS,
          "the daily record's transaction"
        );

        expect(await noticeIdsOf(site.t, DAILY, site.userId)).toEqual([id]);
        const jobs = await summaryJobsOf(site.t, DAILY);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.input).toEqual({
          userId: site.userId,
          kind: DAILY.key,
          windowStart: "2030-03-03T15:00:00.000Z",
          windowEnd: "2030-03-04T15:00:00.000Z",
          zone: ZONE,
          utcFallback: false,
        });
        // A minute after the day ends.
        expect(jobs[0]?.runAt?.toISOString()).toBe("2030-03-04T15:01:00.000Z");
      },
      CASE_TIMEOUT_MS
    );

    // Proves the hourly kind's look for an earlier notice of the hour is made
    // on the notice's own transaction: the second notice finds the first,
    // written in the same transaction and not yet committed, and queues no
    // job of its own. A read through the pool would wait for the held
    // connection, and one on another connection could not see the first
    // notice and would queue a second job.
    it(
      "records two hourly notices in one transaction and queues the hour's summary once",
      async () => {
        const site = await boot(dialect);
        vi.useFakeTimers({ toFake: ["Date"] });

        const ids = await within(
          site.t.adapter.transaction(async tx => {
            at("2030-03-04T10:05:00.000Z");
            const first = await recordOn(site, tx, HOURLY, "First");
            at("2030-03-04T10:20:00.000Z");
            const second = await recordOn(site, tx, HOURLY, "Second");
            return [first, second];
          }),
          RECORD_BOUND_MS,
          "the hourly records' transaction"
        );

        expect(await noticeIdsOf(site.t, HOURLY, site.userId)).toEqual(
          [...ids].sort()
        );
        const jobs = await summaryJobsOf(site.t, HOURLY);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.input).toEqual({
          userId: site.userId,
          kind: HOURLY.key,
          windowStart: "2030-03-04T10:00:00.000Z",
          windowEnd: "2030-03-04T11:00:00.000Z",
          zone: null,
          utcFallback: false,
        });
        expect(jobs[0]?.runAt?.toISOString()).toBe("2030-03-04T11:01:00.000Z");
      },
      CASE_TIMEOUT_MS
    );

    // The control: without it, a pool that quietly had a second connection,
    // or a zone answered from the kept read, would let a pool read of the
    // zone settle and both cases above pass whatever the record read on.
    // SQLite has no pool to queue on, so there is nothing to show there.
    it.skipIf(dialect === "sqlite")(
      "control: the settings service's zone read waits while a transaction holds the connection",
      async () => {
        const site = await boot(dialect);
        await site.settings.updateSettings({ timezone: ZONE });
        await lapseKeptSettings();

        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));
        // Released anyway well before the pool's wait runs out, so a broken
        // control fails its own assertions instead of holding the teardown.
        const safety = setTimeout(() => release(), RECORD_BOUND_MS);
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        const held = site.t.adapter.transaction(async tx => {
          await tx.execute("SELECT 1");
          opened();
          await gate;
        });
        await isOpen;

        // From the test's own flow, not the transaction's: a second request.
        let settled = false;
        const read = configuredTimezone().then(zone => {
          settled = true;
          return zone;
        });
        await new Promise(resolve => setTimeout(resolve, WATCHED_MS));
        const settledWhileHeld = settled;
        // The pool opened one connection, the one the transaction holds.
        const connections = site.t.adapter.getPoolStats()?.total;
        release();
        clearTimeout(safety);
        await within(held, RECORD_BOUND_MS, "the holding transaction");
        const zone = await within(read, RECORD_BOUND_MS, "the zone read");

        expect(settledWhileHeld).toBe(false);
        expect(connections).toBe(1);
        // Read from the database once the connection was free: the kept read
        // had lapsed, so it was the database that answered.
        expect(zone).toBe(ZONE);
      },
      CASE_TIMEOUT_MS
    );
  }
);
