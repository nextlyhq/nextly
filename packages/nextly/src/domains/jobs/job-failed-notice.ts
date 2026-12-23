/**
 * The alert a background job that failed for good raises: a system alert,
 * to everyone who receives system alerts and may manage background jobs
 * (`notices/system-alerts`; super admins by default), naming the job and its
 * last error, and linked to the jobs screen filtered to that job's kind. Its
 * hourly email follows the site's "Email system alerts" setting.
 *
 * One open item per failed job, grouped by the job's slug, so five failed jobs
 * of one kind read as one row: "5 'email:send' jobs failed".
 *
 * Its subject is the WORK the job did, not the job's row: a job with a dedupe
 * key is the same work as every later job queued under that key, so when one
 * of them finishes, the earlier failures of that work are fixed. A job without
 * a key is work of its own. A terminal job releases its key, so the key is
 * kept here, as a digest that fits the subject column.
 *
 * Fixed when later work under the same key finishes (the runner says so), or
 * once none of its failed jobs remains on the jobs screen: retention removes a
 * failed job after its window, and the kind's `resolve` then finds the work
 * gone.
 *
 * Each failure for good is its own item, named by the job and when it failed
 * (`${jobId}@${failedAt}`), as a webhook delivery's failure is: a job a person
 * retries can fail again, and that is a new failure, never a rewrite of the
 * last one. So a success closes exactly the failures it saw, a later failure
 * stays open, and a failure reported late writes its own item and cannot
 * replace a newer one. A job still shows once, with its newest failure: a
 * newer failure fixes the same job's older items as it is recorded, and one
 * reported late is fixed at once, leaving the newer open.
 *
 * A person acting on the failed job decides it too. Retried, its alerts stay
 * open while the job waits and runs again: the work is not done yet. They are
 * fixed when the retried job finishes (the runner says so); a new failure
 * takes their place, under the subject they already had. Cancelled, they
 * are fixed at once (the cancel says so): nobody is left to act. A retried job
 * may no longer hold the key it failed under, which is why its items are found
 * by the job's id, the start of each item's occurrence, rather than by the
 * subject. An item from before the time was part of the name is the job's id
 * alone, and is found and closed the same way.
 *
 * Registered by the jobs registration (`register-jobs`); recorded and closed
 * by the runner (`run-jobs`).
 *
 * @module domains/jobs/job-failed-notice
 */
import { createHash } from "node:crypto";

import type { SelectOptions } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import { batches } from "../../auth/access/retired-manage-permissions";
import { container } from "../../di/container";
import type { JobState } from "../../schemas/jobs/types";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import type { Logger } from "../../services/shared";
import { errorForLog } from "../media/remove-stored-files";
import {
  defineNoticeKind,
  type NoticeText,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";
import {
  JOBS_SCREEN,
  SYSTEM_ALERTS_AUDIENCE,
  systemAlertSiteEmail,
} from "../notices/system-alerts";

/**
 * The reads this alert makes, with the adapter's own select options: a
 * job's items are found by a prefix of their occurrence (`LIKE`), which the
 * narrower versions port does not offer.
 */
interface AlertsDb {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
}

/** The jobs table, as the adapter names it. */
const JOBS_TABLE = "nextly_jobs";

/** The kind's key, stated once so its reads and its declaration agree. */
const JOB_FAILED_KIND_KEY = "jobs.failed";

/** The longest error line an alert repeats. */
const ERROR_LINE_LIMIT = 200;

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** What the alert keeps of the failed job. */
const failedJobData = z.object({
  /** The job's kind, as the jobs screen shows it. */
  slug: z.string(),
  /** The first line of its last error, with credentials taken out. */
  error: z.string(),
  /**
   * Whether the job is Stuck: a recurring job that ran out of attempts and is
   * tried on a slow schedule, reported once. Absent on an alert of a job
   * that failed for good, and on every alert recorded before it existed.
   */
  stuck: z.boolean().optional(),
});

export type FailedJobNoticeData = z.infer<typeof failedJobData>;

/** A failed job, as the runner holds it when the failure is recorded. */
export interface FailedJob {
  id: string;
  slug: string;
  dedupeKey: string | null;
  /**
   * Whether a person retried this job after it failed for good, so it may
   * already have an alert of its own, found by its id. Absent means no.
   */
  retried?: boolean;
  /**
   * Whether this job was reported while it stayed queued (a Stuck job), so
   * it has an alert of its own, found by its id, that its success fixes.
   * Absent means no.
   */
  reported?: boolean;
  /** Whether the failure being recorded leaves the job Stuck. Absent means no. */
  stuck?: boolean;
}

/**
 * One failure for good of a job, as its alert's occurrence: the job, and when
 * the failure was written (the time the runner's finalize stamped on the row).
 */
export function jobFailureOccurrence(jobId: string, failedAt: Date): string {
  return `${jobId}@${failedAt.toISOString()}`;
}

/**
 * When an occurrence's failure was written, as the ISO time after its last
 * `@`, which orders as text; `""` for one written before the time was part
 * of the name, so it reads as older than any that has one.
 */
function occurrenceTime(occurrence: string): string {
  const at = occurrence.lastIndexOf("@");
  return at === -1 ? "" : occurrence.slice(at + 1);
}

/**
 * The job an occurrence is about: the part before its last `@`. An occurrence
 * written before the time was part of the name is the job's id alone, and is
 * read as that job's, whichever of its failures it was.
 */
export function jobOfOccurrence(occurrence: string): string {
  const at = occurrence.lastIndexOf("@");
  return at === -1 ? occurrence : occurrence.slice(0, at);
}

/** One alert of this kind, by the subject and occurrence that identify it. */
export interface FailedJobItem {
  subjectId: string;
  occurrence: string;
}

/**
 * The work a job did, as the alert's subject: a digest of its slug and dedupe
 * key when it has one, so every job queued under that key is the same work;
 * the job itself otherwise. A digest, since a key may be as long as the
 * subject column on its own.
 */
export function failedWorkSubject(
  job: Pick<FailedJob, "id" | "slug" | "dedupeKey">
): string {
  if (job.dedupeKey === null) return `job:${job.id}`;
  const digest = createHash("sha256")
    .update(`${job.slug}\u0000${job.dedupeKey}`)
    .digest("hex");
  return `work:${digest}`;
}

/**
 * A job's last error as an alert may repeat it: credentials and URL queries
 * taken out as a log line's are, then its first line, at most 200 characters.
 */
export function failedJobErrorLine(lastError: string): string {
  const line = redactedErrorLine(lastError);
  return line.length > ERROR_LINE_LIMIT
    ? `${line.slice(0, ERROR_LINE_LIMIT - 1)}…`
    : line;
}

/**
 * A job's last error with credentials and URL queries taken out, its first
 * line whole: what `failedJobErrorLine` shortens for an alert, and what a
 * failure's fingerprint reads before any shortening, so a cut that drops a
 * closing quote cannot make one fault read as many.
 */
export function redactedErrorLine(lastError: string): string {
  const redacted = errorForLog(new Error(lastError));
  const first = redacted.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return first.length > 0 ? first : "No error was recorded.";
}

/**
 * The alert's text: the job and its error for one, the count and the kind
 * for a group of them.
 */
export function failedJobWords(
  data: FailedJobNoticeData,
  grouped: number
): NoticeText {
  if (grouped > 1) {
    return { title: `${grouped} '${data.slug}' jobs failed` };
  }
  // A Stuck job is still queued and tried again, so it has not "failed":
  // it keeps failing, and the alert says so.
  if (data.stuck === true) {
    return { title: `'${data.slug}' keeps failing: ${data.error}` };
  }
  return { title: `Job '${data.slug}' failed: ${data.error}` };
}

/**
 * The jobs screen, filtered to one kind's failed jobs, or its Stuck ones for
 * the alert of a Stuck job, which the Failed filter does not show.
 */
export function failedJobsPath(slug: string, stuck = false): string {
  return `/admin/settings/background-jobs?slug=${encodeURIComponent(slug)}&status=${stuck ? "stuck" : "failed"}`;
}

/** The adapter's reads, when the install has one. */
function reader(): AlertsDb | undefined {
  return container.has("adapter")
    ? container.get<AlertsDb>("adapter")
    : undefined;
}

/**
 * The items of these subjects, each with its job and its snapshot: the open
 * ones, or every one with `{ open: false }`. Read through the notices'
 * subject index, a statement per 500 subjects.
 */
async function itemsOf(
  db: AlertsDb,
  subjects: readonly string[],
  { open }: { open: boolean } = { open: true }
): Promise<
  { subjectId: string; occurrence: string; jobId: string; data: unknown }[]
> {
  const items: {
    subjectId: string;
    occurrence: string;
    jobId: string;
    data: unknown;
  }[] = [];
  for (const run of batches([...new Set(subjects)], ID_CHUNK)) {
    const rows = await db.select<{
      subjectId: unknown;
      occurrence: unknown;
      data: unknown;
    }>(NOTICES_TABLE, {
      columns: ["subjectId", "occurrence", "data"],
      where: {
        and: [
          { column: "subjectType", op: "=", value: "job" },
          { column: "subjectId", op: "IN", value: run },
          { column: "kind", op: "=", value: JOB_FAILED_KIND_KEY },
          ...(open ? [{ column: "resolvedAt", op: "IS NULL" } as const] : []),
        ],
      },
    });
    for (const row of rows) {
      const occurrence = String(row.occurrence);
      items.push({
        subjectId: String(row.subjectId),
        occurrence,
        jobId: jobOfOccurrence(occurrence),
        data: row.data,
      });
    }
  }
  return items;
}

/** A stored snapshot: JSON text on SQLite, a value elsewhere. */
function storedData(value: unknown): FailedJobNoticeData | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const data = failedJobData.safeParse(parsed);
  return data.success ? data.data : null;
}

/**
 * The open alerts about one job, every failure of it, whatever their subject.
 * A retried job may no longer hold the key its failure was recorded under, so
 * its alerts are found by the job's id: each occurrence starts with it, or is
 * it, for an item from before the time was part of the name.
 */
async function itemsOfJob(
  db: AlertsDb,
  jobId: string
): Promise<FailedJobItem[]> {
  const rows = await db.select<{ subjectId: unknown; occurrence: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["subjectId", "occurrence"],
      where: {
        and: [
          { column: "subjectType", op: "=", value: "job" },
          { column: "kind", op: "=", value: JOB_FAILED_KIND_KEY },
          {
            or: [
              { column: "occurrence", op: "=", value: jobId },
              { column: "occurrence", op: "LIKE", value: `${jobId}@%` },
            ],
          },
          { column: "resolvedAt", op: "IS NULL" },
        ],
      },
    }
  );
  const seen = new Map<string, FailedJobItem>();
  for (const row of rows) {
    const item = {
      subjectId: String(row.subjectId),
      occurrence: String(row.occurrence),
    };
    // A wildcard in an id only widens the match: kept only when it is this
    // job's.
    if (jobOfOccurrence(item.occurrence) !== jobId) continue;
    seen.set(`${item.subjectId}\u0000${item.occurrence}`, item);
  }
  return [...seen.values()];
}

/**
 * The states in which a job's failure is not over: failed, or retried by a
 * person and not finished yet (waiting, retrying or running). A job's alert
 * exists only once it failed for good, so it is pending again only because
 * someone retried it.
 */
const UNFINISHED_FAILURE_STATES: readonly JobState[] = [
  "failed",
  "pending",
  "running",
];

/**
 * Of these jobs, the ones whose failure is not over: failed, or retried and
 * not finished (see {@link UNFINISHED_FAILURE_STATES}). The one question
 * every check of this alert asks, a statement per 500 jobs.
 */
async function failuresUnfinished(
  db: AlertsDb,
  jobIds: readonly string[]
): Promise<Set<string>> {
  const remaining = new Set<string>();
  for (const run of batches([...new Set(jobIds)], ID_CHUNK)) {
    const rows = await db.select<{ id: unknown }>(JOBS_TABLE, {
      columns: ["id"],
      where: {
        and: [
          { column: "id", op: "IN", value: run },
          {
            column: "state",
            op: "IN",
            value: [...UNFINISHED_FAILURE_STATES],
          },
        ],
      },
    });
    for (const row of rows) remaining.add(String(row.id));
  }
  return remaining;
}

/**
 * Where each subject's failed jobs are on the jobs screen: filtered to its
 * kind. Read from every item, so a fixed alert still leads there; a subject
 * with no item has no link.
 */
async function failedWorkLinks(
  subjects: readonly string[]
): Promise<Map<string, string>> {
  const db = reader();
  if (subjects.length === 0 || db === undefined) return new Map();
  // The newest item per subject decides, by the failure time its occurrence
  // names: the read has no order, and an older failure for good read first
  // would send the link of the work's live Stuck alert to the Failed filter.
  const newest = new Map<string, { at: string; data: FailedJobNoticeData }>();
  for (const item of await itemsOf(db, subjects, { open: false })) {
    const data = storedData(item.data);
    if (data === null) continue;
    const at = occurrenceTime(item.occurrence);
    const seen = newest.get(item.subjectId);
    if (seen === undefined || at > seen.at) {
      newest.set(item.subjectId, { at, data });
    }
  }
  const links = new Map<string, string>();
  for (const [subjectId, { data }] of newest) {
    links.set(subjectId, failedJobsPath(data.slug, data.stuck === true));
  }
  return links;
}

/**
 * Of these subjects, the work no longer failing on the jobs screen: none of
 * its open items' jobs remains failed or retried and unfinished, so they
 * finished, were cancelled, or retention removed them. A subject with no open
 * item is over too.
 */
async function failedWorkGone(
  db: AlertsDb,
  subjects: readonly string[]
): Promise<Set<string>> {
  const items = await itemsOf(db, subjects);
  const remaining = await failuresUnfinished(
    db,
    items.map(item => item.jobId)
  );
  const still = new Set(
    items.filter(item => remaining.has(item.jobId)).map(item => item.subjectId)
  );
  return new Set(subjects.filter(subject => !still.has(subject)));
}

export const JOB_FAILED_NOTICE: OperationalNoticeKind<FailedJobNoticeData> =
  defineNoticeKind<FailedJobNoticeData>({
    key: JOB_FAILED_KIND_KEY,
    // A site problem: an alert, open until fixed. Not critical: the work
    // stopped, but nothing about the site is down because of it.
    intent: "operational",
    critical: false,
    label: "Background job failed",
    subjectType: "job",
    data: failedJobData,
    render: (data, { grouped }) => failedJobWords(data, grouped ?? 1),
    link: failedWorkLinks,
    // A system alert: the people given "Receive system alerts" (super admins
    // by default), and of them only those who can open the jobs screen it
    // links to, where a job's error is already theirs to read.
    audience: SYSTEM_ALERTS_AUDIENCE,
    alsoHolding: JOBS_SCREEN,
    // Its email goes only while the site's "Email system alerts" is on.
    siteEmail: systemAlertSiteEmail,
    // Five failures of one kind are one row.
    group: data => data.slug,
    // Fixed once none of the work's failed jobs remains. Without a database
    // to ask, none: an alert is never closed on a guess.
    resolve: async subjects => {
      const db = reader();
      return db === undefined
        ? new Set<string>()
        : failedWorkGone(db, subjects);
    },
    // Its defaults: in the app, and by email at most once an hour, as one
    // summary of the hour's failures to each person it reaches.
    channels: { inApp: true, email: true, emailTiming: "hourly" },
  });

/** The notices service, when the install has one. */
function notices(): NoticesService | undefined {
  return container.has("noticesService")
    ? container.get<NoticesService>("noticesService")
    : undefined;
}

/**
 * What the runner tells the alert: a job failed for good, or a job finished.
 * Each is asked after the runner's write landed, and neither ever throws: a
 * failure is logged and the pass goes on.
 */
export interface JobFailureAlerts {
  /**
   * A job failed for good, its failure written at `failedAt`: a new item, named
   * by the job and that time. A retried job that fails again is recorded under
   * the subject its earlier failure has, and that older item is fixed.
   *
   * Resolves `false` when the item could not be recorded (the error is
   * logged), so a caller holding a record of the report can take it back and
   * report again later; anything else means it was recorded, or there was
   * nothing to record. A fake that resolves nothing reads as recorded.
   */
  failed(
    job: FailedJob,
    lastError: string,
    failedAt: Date
  ): Promise<boolean | void>;
  /**
   * The open failures of this job's work, read before its finish is written:
   * while the job runs it holds the work's key, so no other job of the work
   * can fail and raise one in between. A retried job's own failure is among
   * them. Never throws: a failed read finds none.
   */
  earlierFailures(job: FailedJob): Promise<readonly FailedJobItem[]>;
  /**
   * A job finished: the failures `earlierFailures` found for it are fixed. A
   * failure recorded after its finish was written, once the key was free
   * again, is newer and stays open.
   */
  finished(job: FailedJob, items: readonly FailedJobItem[]): Promise<void>;
  /**
   * A person cancelled the job, or its attempt failed after they did: its own
   * failure alerts are fixed, since nobody is left to act on them. Never
   * throws.
   */
  cancelled(job: Pick<FailedJob, "id" | "slug">): Promise<void>;
}

/**
 * The alerts as the installed notices service records them. Without one,
 * nothing is recorded.
 */
export function jobFailureAlerts(
  logger: Pick<Logger, "warn"> | undefined
): JobFailureAlerts {
  return {
    async failed(job, lastError, failedAt) {
      // Whether the item landed: a failure after it (closing an older item)
      // still leaves this one recorded.
      let recorded = false;
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        const service = notices();
        if (service === undefined) return true;
        const db = reader();
        // A person may cancel the job between the failure's write and this
        // alert. Asked before recording, so a cancelled job raises none; and
        // again after, so a cancel landing while it was recorded (which found
        // no alert to close) still leaves none open. Asked as the alert's own
        // check asks it: a Retry landing in between is not a recovery, and the
        // alert stays open until the retried job finishes.
        if (db !== undefined && !(await failureUnfinished(db, job.id))) {
          return true;
        }
        // This failure, by its job and when it was written: a later failure
        // of the same job is another item, and this one, reported late, can
        // never replace it.
        const occurrence = jobFailureOccurrence(job.id, failedAt);
        await service.recordForAudience({
          kind: JOB_FAILED_NOTICE,
          subjectId: await failureSubject(job),
          occurrence,
          data: {
            slug: job.slug,
            error: failedJobErrorLine(lastError),
            ...(job.stuck === true ? { stuck: true } : {}),
          },
          // The site's own runner, not anyone's act.
          actor: null,
        });
        recorded = true;
        if (db === undefined) return true;
        await resolveItems(
          service,
          (await failureUnfinished(db, job.id))
            ? await supersededItems(db, job.id, occurrence)
            : await itemsOfJob(db, job.id)
        );
        return true;
      } catch (error) {
        logger?.warn("A failed job's alert could not be recorded", {
          jobId: job.id,
          slug: job.slug,
          error: errorForLog(error),
        });
        return recorded;
      }
    },
    async earlierFailures(job) {
      // Only work with a key has earlier jobs, and only a retried or reported
      // job a failure of its own; any other job has none, and asks nothing.
      const ownAlert = job.retried === true || job.reported === true;
      if (job.dedupeKey === null && !ownAlert) return [];
      try {
        const db = reader();
        if (db === undefined) return [];
        const items: FailedJobItem[] =
          job.dedupeKey === null
            ? []
            : (await itemsOf(db, [failedWorkSubject(job)])).map(item => ({
                subjectId: item.subjectId,
                occurrence: item.occurrence,
              }));
        if (ownAlert) items.push(...(await itemsOfJob(db, job.id)));
        return items;
      } catch (error) {
        logger?.warn("A job's earlier failure alerts could not be read", {
          jobId: job.id,
          slug: job.slug,
          error: errorForLog(error),
        });
        return [];
      }
    },
    async finished(job, items) {
      if (items.length === 0) return;
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        const service = notices();
        if (service === undefined) return;
        // Each failure found before the finish, by its job: never the whole
        // work, which may have failed again since the key was released.
        await resolveItems(service, items);
      } catch (error) {
        logger?.warn(
          "A finished job's earlier failure alert could not be closed",
          {
            jobId: job.id,
            slug: job.slug,
            error: errorForLog(error),
          }
        );
      }
    },
    async cancelled(job) {
      try {
        const db = reader();
        const service = notices();
        if (db === undefined || service === undefined) return;
        await resolveItems(service, await itemsOfJob(db, job.id));
      } catch (error) {
        logger?.warn("A cancelled job's failure alert could not be closed", {
          jobId: job.id,
          slug: job.slug,
          error: errorForLog(error),
        });
      }
    },
  };
}

/**
 * When an occurrence's failure was written, in milliseconds: the time after
 * its last `@`. An item from before the time was part of the name has none,
 * and reads as older than any failure that has one.
 */
function failedAtOf(occurrence: string): number {
  const at = occurrence.lastIndexOf("@");
  if (at === -1) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(occurrence.slice(at + 1));
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * A job shows once, with its newest failure: of its open items, the ones a
 * failure just recorded as `occurrence` supersedes. Those older than it are
 * fixed; and when a newer one is already open (this failure was reported
 * late), it is this one that is fixed, never the newer.
 */
async function supersededItems(
  db: AlertsDb,
  jobId: string,
  occurrence: string
): Promise<FailedJobItem[]> {
  const items = await itemsOfJob(db, jobId);
  const time = failedAtOf(occurrence);
  const newer = items.some(item => failedAtOf(item.occurrence) > time);
  return items.filter(item =>
    item.occurrence === occurrence ? newer : failedAtOf(item.occurrence) < time
  );
}

/** Whether this job's failure is not over: {@link failuresUnfinished}. */
async function failureUnfinished(
  db: AlertsDb,
  jobId: string
): Promise<boolean> {
  return (await failuresUnfinished(db, [jobId])).has(jobId);
}

/** Fix each of these alerts, for everyone who received it. */
async function resolveItems(
  service: NoticesService,
  items: readonly FailedJobItem[]
): Promise<void> {
  for (const item of items) {
    await service.resolve({
      kind: JOB_FAILED_NOTICE,
      subjectId: item.subjectId,
      occurrence: item.occurrence,
    });
  }
}

/**
 * The subject a job's failure is recorded under: the work's, from its key,
 * as {@link failedWorkSubject} gives it. A job without a key may be one a
 * person retried, whose key was released when it first failed: while its
 * first failure's alert is open, its subject is kept, read from that alert,
 * so a second failure of the same job takes the first's place, under the
 * same subject. Once that alert was fixed (later work under the key
 * finished), the new failure is under the job's own subject.
 */
async function failureSubject(job: FailedJob): Promise<string> {
  if (job.dedupeKey !== null || job.retried !== true) {
    return failedWorkSubject(job);
  }
  const db = reader();
  const [open] = db === undefined ? [] : await itemsOfJob(db, job.id);
  return open?.subjectId ?? failedWorkSubject(job);
}
