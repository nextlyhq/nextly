"use client";

/**
 * "Something the queue was doing for you did not happen."
 *
 * Mounted on the background jobs screen, and designed to be mounted BESIDE the
 * object whose work failed — a release that was supposed to publish, a webhook
 * endpoint whose deliveries are draining. That is why it fetches and authorizes
 * for itself rather than taking rows from a parent: a page that wants the
 * notice adds one element and nothing else, and a page that has no business
 * showing it renders nothing.
 *
 * It renders NOTHING in three cases, all of them silence rather than emptiness:
 * the viewer may not read jobs, the window is still loading, or nothing failed.
 * A notice that appears only when there is something to say can be placed on a
 * page that is usually fine without adding permanent furniture to it.
 *
 * Retrying jobs are excluded on purpose. They are the system healing itself,
 * and a notice that fires for them teaches its reader to ignore it — which
 * costs exactly the failure this component exists to surface.
 */

import { Alert, AlertDescription, AlertTitle } from "@nextlyhq/ui";
import type React from "react";

import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useJobs } from "@admin/hooks/queries/useJobs";
import { useCan } from "@admin/hooks/useCan";
import {
  ATTENTION_INCLUDES_STUCK,
  ATTENTION_STATES,
  JOB_DISPLAY_STATUSES,
  DEFAULT_JOB_RETENTION_DAYS,
  jobNeedsAttention,
  type JobListItem,
} from "@admin/types/jobs";

export interface JobFailureSummaryProps {
  /**
   * Restrict to one task, e.g. `releases:drain`.
   *
   * Omitted means every task, which is what the jobs screen itself wants.
   */
  slug?: string;
  /** Render a link to the full monitor. Off where this IS the monitor. */
  linkToMonitor?: boolean;
  /**
   * How many recent rows to consider.
   *
   * The window is the endpoint's own recent history, so this reports failures
   * among what it can see rather than a true count — see the wording below,
   * which never claims to be exhaustive.
   */
  limit?: number;
}

/**
 * The jobs a person has to do something about.
 *
 * Two rules, and the second is the one that is easy to leave out. A status the
 * core calls actionable is kept, obviously. A status THIS BUILD DOES NOT KNOW
 * is also kept — because during a rolling deploy a newer server can send one,
 * and `jobNeedsAttention` answers false for it. Dropping those would make the
 * notice go quiet about the new kind of failure nobody has seen yet, which is
 * the one failure mode a notice must not have.
 *
 * What is dropped is only what this build knows to be QUIET: a retry in flight,
 * a job waiting, one that succeeded. That keeps the component honest about a
 * server sending rows it did not ask for, rather than reporting them as
 * failures because they arrived.
 */
export function jobsNeedingAttention(
  items: readonly JobListItem[],
  slug?: string
): JobListItem[] {
  const known = new Set<string>(JOB_DISPLAY_STATUSES);
  return items.filter(job => {
    if (slug !== undefined && job.slug !== slug) return false;
    return jobNeedsAttention(job.status) || !known.has(job.status);
  });
}

/**
 * Where to retry or cancel the failures from: on the jobs screen itself the
 * rows are right below, each with its own Retry and Discard; elsewhere the
 * notice's link leads there, and this says nothing.
 */
function fromItsRow(linkToMonitor: boolean, count: number): string | null {
  if (linkToMonitor) return null;
  return ` Retry or discard ${count === 1 ? "it" : "each"} from its row.`;
}

/** The distinct task names among a set of failures, in first-seen order. */
export function failedSlugs(failures: readonly JobListItem[]): string[] {
  return [...new Set(failures.map(job => job.slug))];
}

export const JobFailureSummary: React.FC<JobFailureSummaryProps> = ({
  slug,
  linkToMonitor = true,
  limit = 50,
}) => {
  const canRead = useCan("manage-background-jobs");
  // Narrowed by the SERVER when a task is named. Filtering the global window
  // here would filter rows a busier task had already crowded out, so this
  // notice would stay silent about exactly the failure it was mounted to
  // report.
  const { data, isError } = useJobs(
    {
      limit,
      ...(slug === undefined ? {} : { slug }),
      // Ask for the jobs that NEED ATTENTION, rather than for recent jobs to
      // sift. A window of the most recent rows cannot answer "did anything
      // fail": N healthy jobs running afterwards push the failure out of it,
      // and the notice then reports silence with the confidence of a check it
      // never performed.
      states: ATTENTION_STATES,
      // And every Stuck job, which is stored `pending` and found by its mark.
      ...(ATTENTION_INCLUDES_STUCK ? { stuck: "also" as const } : {}),
    },
    { enabled: canRead }
  );

  if (!canRead) return null;

  /*
   * A read that FAILED is not a read that found nothing.
   *
   * Collapsing them renders the same silence in both cases, which tells an
   * operator that nothing needs attention when the truth is that nothing could
   * be checked — the one wrong answer a safety notice must not give. Said
   * quietly, because it is a degraded monitor rather than a failed job.
   */
  if (isError) {
    return (
      <Alert variant="warning" role="status">
        <AlertTitle>Background job status unavailable</AlertTitle>
        <AlertDescription>
          The queue could not be read, so this page cannot say whether anything
          failed.
        </AlertDescription>
      </Alert>
    );
  }

  if (!data) return null;

  const needing = jobsNeedingAttention(data.items, slug);
  // Stuck jobs are told apart: they are still tried, so "will not be
  // retried" would be false of them.
  const stuck = needing.filter(job => job.status === "stuck");
  const failures = needing.filter(job => job.status !== "stuck");
  if (needing.length === 0) return null;

  return (
    <>
      {failures.length > 0 && (
        <FailedJobsNotice
          failures={failures}
          truncated={data.meta.hasNext === true}
          linkToMonitor={linkToMonitor}
        />
      )}
      {stuck.length > 0 && (
        <StuckJobsNotice
          stuck={stuck}
          truncated={data.meta.hasNext === true}
          linkToMonitor={linkToMonitor}
        />
      )}
    </>
  );
};

/** The link to the full monitor, where a notice is mounted elsewhere. */
function MonitorLink({ shown }: { shown: boolean }): React.JSX.Element | null {
  if (!shown) return null;
  return (
    <>
      {" "}
      <Link
        href={ROUTES.SETTINGS_BACKGROUND_JOBS}
        className="font-medium underline underline-offset-4"
      >
        Open background jobs
      </Link>
    </>
  );
}

/** The notice for jobs that failed for good and wait for a person. */
function FailedJobsNotice({
  failures,
  truncated,
  linkToMonitor,
}: {
  failures: readonly JobListItem[];
  /**
   * The window may not hold every failure.
   *
   * `hasNext` says the server had more rows than this read asked for, so the
   * count is a LOWER BOUND rather than a total — and a notice that reports a
   * bound as a total is the same lie the screen's own truncation notice
   * exists to prevent, made worse by being the headline.
   */
  truncated: boolean;
  linkToMonitor: boolean;
}): React.JSX.Element {
  const tasks = failedSlugs(failures);
  const count = failures.length;
  return (
    <Alert variant="destructive" role="status">
      <AlertTitle>
        {truncated
          ? `At least ${count} background job${count === 1 ? "" : "s"} failed`
          : count === 1
            ? "A background job failed"
            : `${count} background jobs failed`}
      </AlertTitle>
      <AlertDescription>
        {/* Named rather than counted: "2 failed" tells an operator to go
            looking, "releases:drain failed" tells them what did not happen. */}
        <span>
          {tasks.join(", ")} stopped and will not be retried, so the work will
          not happen without someone.{" "}
          {truncated
            ? "Counted among the most recent jobs loaded; older failures may exist."
            : `Among jobs from roughly the last ${DEFAULT_JOB_RETENTION_DAYS} days, the default retention.`}
          {fromItsRow(linkToMonitor, count)}
        </span>
        <MonitorLink shown={linkToMonitor} />
      </AlertDescription>
    </Alert>
  );
}

/** The first line of a job's last error, for a notice to quote. */
function firstLine(error: string | null): string | null {
  const line = error?.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return line.length === 0 ? null : line;
}

/**
 * The notice for Stuck jobs: recurring work that keeps failing. It is still
 * tried on a slow schedule and was reported once, so it says that, names the
 * work, and quotes the newest last error.
 */
function StuckJobsNotice({
  stuck,
  truncated,
  linkToMonitor,
}: {
  stuck: readonly JobListItem[];
  /**
   * The window may not hold every Stuck job: the count is then a lower
   * bound, and says so, as the failed jobs' notice does.
   */
  truncated: boolean;
  linkToMonitor: boolean;
}): React.JSX.Element {
  const count = stuck.length;
  const tasks = failedSlugs(stuck);
  const error = firstLine(stuck[0]?.lastError ?? null);
  return (
    <Alert variant="destructive" role="status">
      <AlertTitle>
        {truncated
          ? `At least ${count} background task${count === 1 ? " is" : "s are"} stuck`
          : count === 1
            ? "A background task is stuck"
            : `${count} background tasks are stuck`}
      </AlertTitle>
      <AlertDescription>
        <span>
          {tasks.join(", ")} {count === 1 ? "keeps" : "keep"} failing. Nextly
          tries {count === 1 ? "it" : "each"} again on a slow schedule and
          won&rsquo;t email again unless the error changes or a Retry now fails.
          {truncated
            ? " Counted among the most recent jobs loaded; more may be stuck."
            : ""}
          {error === null ? "" : ` Last error: ${error}`}
          {linkToMonitor
            ? ""
            : ` Use Retry now on ${count === 1 ? "its row" : "a row"} to try it straight away.`}
        </span>
        <MonitorLink shown={linkToMonitor} />
      </AlertDescription>
    </Alert>
  );
}
