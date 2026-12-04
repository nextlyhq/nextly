/**
 * The alert a background job that failed for good raises: to every super
 * admin and everyone who may manage background jobs, naming the job and its
 * last error, and linked to the jobs screen filtered to that job's kind.
 *
 * One item per failed job, grouped by the job's slug, so five failed jobs of
 * one kind read as one row: "5 'email:send' jobs failed".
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
 * Registered by the jobs registration (`register-jobs`); recorded and closed
 * by the runner (`run-jobs`).
 *
 * @module domains/jobs/job-failed-notice
 */
import { createHash } from "node:crypto";

import { z } from "zod";

import { batches } from "../../auth/access/retired-manage-permissions";
import { container } from "../../di/container";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import type { Logger } from "../../services/shared";
import { errorForLog } from "../media/remove-stored-files";
import {
  defineNoticeKind,
  type NoticeText,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";
import type { VersionsDbApi } from "../versions/db-api";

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
});

export type FailedJobNoticeData = z.infer<typeof failedJobData>;

/** A failed job, as the runner holds it when the failure is recorded. */
export interface FailedJob {
  id: string;
  slug: string;
  dedupeKey: string | null;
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
  const redacted = errorForLog(new Error(lastError));
  const first = redacted.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const line = first.length > 0 ? first : "No error was recorded.";
  return line.length > ERROR_LINE_LIMIT
    ? `${line.slice(0, ERROR_LINE_LIMIT - 1)}…`
    : line;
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
  return { title: `Job '${data.slug}' failed: ${data.error}` };
}

/** The jobs screen, filtered to one kind's failed jobs. */
export function failedJobsPath(slug: string): string {
  return `/admin/settings/background-jobs?slug=${encodeURIComponent(slug)}&status=failed`;
}

/** The adapter's reads, when the install has one. */
function reader(): Pick<VersionsDbApi, "select"> | undefined {
  return container.has("adapter")
    ? container.get<Pick<VersionsDbApi, "select">>("adapter")
    : undefined;
}

/**
 * The items of these subjects, each with its job and its snapshot: the open
 * ones, or every one with `{ open: false }`. Read through the notices'
 * subject index, a statement per 500 subjects.
 */
async function itemsOf(
  db: Pick<VersionsDbApi, "select">,
  subjects: readonly string[],
  { open }: { open: boolean } = { open: true }
): Promise<{ subjectId: string; jobId: string; data: unknown }[]> {
  const items: { subjectId: string; jobId: string; data: unknown }[] = [];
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
      items.push({
        subjectId: String(row.subjectId),
        jobId: String(row.occurrence),
        data: row.data,
      });
    }
  }
  return items;
}

/** A stored snapshot's slug: JSON text on SQLite, a value elsewhere. */
function storedSlug(value: unknown): string | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const data = failedJobData.safeParse(parsed);
  return data.success ? data.data.slug : null;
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
  const links = new Map<string, string>();
  for (const item of await itemsOf(db, subjects, { open: false })) {
    if (links.has(item.subjectId)) continue;
    const slug = storedSlug(item.data);
    if (slug !== null) links.set(item.subjectId, failedJobsPath(slug));
  }
  return links;
}

/**
 * Of these subjects, the work no longer failing on the jobs screen: none of
 * its open items' failed jobs remains, so retention has removed them all. A
 * subject with no open item is over too.
 */
async function failedWorkGone(
  db: Pick<VersionsDbApi, "select">,
  subjects: readonly string[]
): Promise<Set<string>> {
  const items = await itemsOf(db, subjects);
  const remaining = new Set<string>();
  for (const run of batches(
    [...new Set(items.map(item => item.jobId))],
    ID_CHUNK
  )) {
    const rows = await db.select<{ id: unknown }>(JOBS_TABLE, {
      columns: ["id"],
      where: {
        and: [
          { column: "id", op: "IN", value: run },
          { column: "state", op: "=", value: "failed" },
        ],
      },
    });
    for (const row of rows) remaining.add(String(row.id));
  }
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
    // Every super admin, and everyone who may manage background jobs: the
    // people who can already read a job's error on the jobs screen.
    audience: { action: "manage", resource: "background-jobs" },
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
    // summary of the hour's failures. Declared for when notice emails follow
    // each kind's channels; until then nothing emails this kind.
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
  failed(job: FailedJob, lastError: string): Promise<void>;
  /**
   * The open failures of this job's work, read before its finish is written:
   * while the job runs it holds the work's key, so no other job of the work
   * can fail and raise one in between. Never throws: a failed read finds none.
   */
  earlierFailures(job: FailedJob): Promise<readonly string[]>;
  /**
   * A job finished: the failures `earlierFailures` found for it are fixed. A
   * failure recorded after its finish was written, once the key was free
   * again, is newer and stays open.
   */
  finished(job: FailedJob, occurrences: readonly string[]): Promise<void>;
}

/**
 * The alerts as the installed notices service records them. Without one,
 * nothing is recorded.
 */
export function jobFailureAlerts(
  logger: Pick<Logger, "warn"> | undefined
): JobFailureAlerts {
  return {
    async failed(job, lastError) {
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        const service = notices();
        if (service === undefined) return;
        await service.recordForAudience({
          kind: JOB_FAILED_NOTICE,
          subjectId: failedWorkSubject(job),
          occurrence: job.id,
          data: { slug: job.slug, error: failedJobErrorLine(lastError) },
          // The site's own runner, not anyone's act.
          actor: null,
        });
      } catch (error) {
        logger?.warn("A failed job's alert could not be recorded", {
          jobId: job.id,
          slug: job.slug,
          error: errorForLog(error),
        });
      }
    },
    async earlierFailures(job) {
      // Only work with a key has earlier jobs; a job of its own has none.
      if (job.dedupeKey === null) return [];
      try {
        const db = reader();
        if (db === undefined) return [];
        return (await itemsOf(db, [failedWorkSubject(job)])).map(
          item => item.jobId
        );
      } catch (error) {
        logger?.warn("A job's earlier failure alerts could not be read", {
          jobId: job.id,
          slug: job.slug,
          error: errorForLog(error),
        });
        return [];
      }
    },
    async finished(job, occurrences) {
      if (job.dedupeKey === null || occurrences.length === 0) return;
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        const service = notices();
        if (service === undefined) return;
        // Each failure found before the finish, by its job: never the whole
        // work, which may have failed again since the key was released.
        for (const occurrence of occurrences) {
          await service.resolve({
            kind: JOB_FAILED_NOTICE,
            subjectId: failedWorkSubject(job),
            occurrence,
          });
        }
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
  };
}
