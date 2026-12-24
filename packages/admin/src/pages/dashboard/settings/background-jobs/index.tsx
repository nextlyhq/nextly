"use client";

/**
 * Background jobs — what the queue recently did.
 *
 * A background job that fails is invisible. There is no request to inspect, no
 * status code, and no page that went blank, so a scheduled release that did not
 * publish looks exactly like one that was not due yet. This screen is the place
 * that difference becomes visible.
 *
 * Three writes are offered, each under the permission that lets a person see
 * this screen at all, `manage-background-jobs`: Retry and Cancel in each
 * job's own row menu (there is no job detail screen), and Run now, in the
 * notice shown while scheduled work is late or not running: a whole pass, as
 * a scheduler runs it. What Retry and Cancel may do is the server's rule; the
 * screen offers them where that rule would and says what each refusal means.
 * Below the list, the people who receive system alerts also find the site's
 * "Email system alerts" switch (`SystemAlertEmailsSection`).
 *
 * Two honesty rules shape the layout. Failures are stated ABOVE the table,
 * because an operator opening this page is nearly always answering "did the
 * thing I expected happen", and a red row twelve lines down is a worse answer
 * than a sentence at the top. And the retention window is stated at the bottom,
 * because a list that silently forgets is one an operator will read as proof
 * that a job never ran.
 */

import { Alert, AlertDescription, TableSkeleton } from "@nextlyhq/ui";
import type React from "react";
import { useEffect, useState } from "react";

import {
  JobFailureSummary,
  JobsTable,
} from "@admin/components/features/background-jobs";
import { ScheduledWorkNotice } from "@admin/components/features/background-jobs/ScheduledWorkNotice";
import { SystemAlertEmailsSection } from "@admin/components/features/background-jobs/SystemAlertEmailsSection";
import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { JOBS_POLL_INTERVAL_MS, useJobs } from "@admin/hooks/queries/useJobs";
import { useCan } from "@admin/hooks/useCan";
import { useCurrentUserId } from "@admin/hooks/useCurrentUserId";
import { useSearchParams } from "@admin/hooks/useSearchParams";
import { getSearchParam, type SearchParams } from "@admin/lib/search-params";
import {
  DEFAULT_JOB_RETENTION_DAYS,
  JOB_DISPLAY_STATUSES,
  storedNarrowingFor,
  type JobDisplayStatus,
  type JobWindowSize,
  type ListJobsParams,
} from "@admin/types/jobs";

const BACKGROUND_JOBS_PAGE = {
  title: "Background Jobs",
  description: "What the queue recently ran, and what it could not finish.",
  crumb: "Background Jobs",
} as const;

const DEFAULT_WINDOW: JobWindowSize = 50;

/** One kind of job as a query names it, or every kind when none is named. */
function kindScope(slug: string | undefined): { slug?: string } {
  return slug === undefined ? {} : { slug };
}

/**
 * What the table asks the server for.
 *
 * A window is the most recent N rows, so narrowing it only after it arrives
 * showed an empty table under a notice reporting a failure — the summary asked
 * the database and the table did not, and one screen contradicted itself.
 *
 * The display vocabulary does not map onto the stored column one-for-one, so
 * this narrows to the states that CAN produce the chosen status and the caller
 * separates the ones that share a state. Exported because it is the decision
 * worth asserting, and driving it through the select control would test the
 * control rather than the query.
 */
export function jobsQueryFor(
  windowSize: JobWindowSize,
  status: JobDisplayStatus | undefined,
  slug?: string
): ListJobsParams {
  // One kind's jobs are asked of the server too, for the same reason: the
  // window a busier kind filled would hide this kind's rows.
  const kind = kindScope(slug);
  if (status === undefined) return { limit: windowSize, ...kind };
  // The stored states, and for Stuck its mark as well: Stuck is stored
  // `pending`, and a window of every pending job would crowd it out.
  return { limit: windowSize, ...storedNarrowingFor(status), ...kind };
}

/**
 * The filter a link to this screen asks for: `?slug=` names one kind of job,
 * and `?status=` one display status. A failed job's alert links here with
 * both. A blank slug, or a status the screen does not show, asks for nothing
 * rather than an empty table.
 */
export function jobsFilterFromUrl(params: SearchParams): {
  slug?: string;
  status?: JobDisplayStatus;
} {
  const slug = getSearchParam(params, "slug")?.trim() ?? "";
  const status = getSearchParam(params, "status");
  const shown = JOB_DISPLAY_STATUSES.find(known => known === status);
  return {
    ...(slug === "" ? {} : { slug }),
    ...(shown === undefined ? {} : { status: shown }),
  };
}

/**
 * The status filter: the one the URL asks for, taken again whenever the URL
 * asks for another filter, and the select's choice in between. Taken from the
 * URL only when the screen first draws, a link followed while the screen is
 * already open would narrow it to its kind but not its status.
 *
 * "Another filter" is the kind and the status together: two alerts' links can
 * name the same status for different kinds, and following the second must
 * reapply its status even if the select was changed by hand meanwhile.
 */
function useStatusFollowingUrl(fromUrl: {
  slug?: string;
  status?: JobDisplayStatus;
}): [JobDisplayStatus | undefined, (status?: JobDisplayStatus) => void] {
  const [status, setStatus] = useState(fromUrl.status);
  // A string key, compared by value: the parsed filter is a new object on
  // every draw.
  const linked = JSON.stringify([fromUrl.slug ?? null, fromUrl.status ?? null]);
  const [asked, setAsked] = useState(linked);
  if (linked !== asked) {
    // Adjusted while drawing rather than in an effect, so the screen never
    // draws, or asks the server, with the status the URL just replaced.
    setAsked(linked);
    setStatus(fromUrl.status);
  }
  return [status, setStatus];
}

/**
 * The line saying the screen shows one kind of job, with the way back to
 * every kind. Nothing when no kind is named.
 */
function JobsKindNote({
  slug,
}: {
  slug: string | undefined;
}): React.JSX.Element | null {
  if (slug === undefined) return null;
  return (
    <p className="text-sm text-muted-foreground" role="status">
      Showing only <span className="font-medium text-foreground">{slug}</span>{" "}
      jobs.{" "}
      <Link
        href={ROUTES.SETTINGS_BACKGROUND_JOBS}
        className="font-medium underline underline-offset-4"
      >
        Show every kind
      </Link>
    </p>
  );
}

/**
 * What the window holds, said under the table: how many jobs it shows, that
 * more exist when the server says so, and that finished jobs are pruned, so
 * an absence is not read as a job that never ran.
 */
function JobsWindowNote({
  status,
  loaded,
  shown,
  hasMore,
}: {
  status: JobDisplayStatus | undefined;
  loaded: number;
  shown: number;
  hasMore: boolean;
}): React.JSX.Element {
  return (
    <p className="text-xs text-muted-foreground">
      {status === undefined
        ? `Showing ${loaded} of the most recently active jobs.`
        : `Showing ${shown} of ${loaded} loaded jobs.`}{" "}
      {hasMore && (
        <>
          More exist than this window holds — raise &ldquo;Show&rdquo; to load
          them.{" "}
        </>
      )}
      Finished and cancelled jobs are pruned — after{" "}
      {DEFAULT_JOB_RETENTION_DAYS} days unless this installation configured
      otherwise — so a job missing from this list may have run and been cleaned
      up rather than never having run. Refreshes every{" "}
      {Math.round(JOBS_POLL_INTERVAL_MS / 1000)} seconds while this tab is open.
    </p>
  );
}

export const BackgroundJobsContent: React.FC = () => {
  const canRead = useCan("manage-background-jobs");
  // Whose actions read "by you" on the rows.
  const viewerId = useCurrentUserId();
  const fromUrl = jobsFilterFromUrl(useSearchParams());
  // The kind is the URL's alone, so the way back to every kind is a link. The
  // status follows the URL when it changes and is the select's otherwise.
  const slug = fromUrl.slug;
  const [windowSize, setWindowSize] = useState<JobWindowSize>(DEFAULT_WINDOW);
  const [status, setStatus] = useStatusFollowingUrl(fromUrl);

  /*
   * The status filter is sent to the SERVER, not only applied to what came
   * back.
   *
   * A window is the most recent N rows, so filtering it locally showed an empty
   * table under a notice reporting a failure — the summary asks the database
   * and the table did not, and the two disagreed on one screen. The display
   * vocabulary does not map onto the column one-for-one, so the query narrows
   * by the stored states that CAN produce the chosen status and the refinement
   * below separates the ones sharing a state.
   */
  const { data, isLoading, isError, error, isPlaceholderData } = useJobs(
    jobsQueryFor(windowSize, status, slug),
    { enabled: canRead }
  );

  /*
   * The clock ages are measured against, advanced on the poll's own cadence.
   *
   * Read once per render from `new Date()` instead, and every row's "4 minutes
   * ago" would freeze between fetches while the page looks live — and any
   * render for an unrelated reason would jump them forward. One ticking value
   * keeps every row's age consistent with every other row's.
   */
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), JOBS_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  if (!canRead) {
    return (
      <Alert variant="info" role="status">
        <AlertDescription>
          You do not have permission to view background jobs.
        </AlertDescription>
      </Alert>
    );
  }

  if (isError) {
    return (
      <PageErrorFallback error={error ?? new Error("Failed to load jobs")} />
    );
  }

  if (isLoading && !data) {
    return <TableSkeleton columns={6} rowCount={8} />;
  }

  // While a new kind's request is in flight the query keeps the previous
  // rows as placeholder data, which may be another kind's: they are never
  // shown under the kind the screen says it shows.
  const items = (data?.items ?? []).filter(
    job => slug === undefined || job.slug === slug
  );
  // The remaining refinement, and it is a property of the vocabulary rather
  // than a shortcut: `waiting` and `retrying` are the SAME stored state, and a
  // live lease makes any state display as `running`, so the column cannot
  // separate them. The query above has already narrowed to the states that can
  // produce this status, so what is dropped here is only the rows that share a
  // state with it.
  const visible =
    status === undefined ? items : items.filter(job => job.status === status);

  return (
    <div className="space-y-6">
      {/* Above the failures: while nothing runs the queue, every row below
          is waiting on it, and Run now is the fix. */}
      <ScheduledWorkNotice />

      <JobFailureSummary
        linkToMonitor={false}
        limit={windowSize}
        {...kindScope(slug)}
      />

      <JobsKindNote slug={slug} />

      <JobsTable
        rows={visible}
        isLoading={isPlaceholderData}
        status={status}
        windowSize={windowSize}
        now={now}
        onStatusChange={setStatus}
        onWindowSizeChange={setWindowSize}
        viewerId={viewerId}
      />

      <JobsWindowNote
        status={status}
        loaded={items.length}
        shown={visible.length}
        hasMore={data?.meta.hasNext === true}
      />

      {/* Whether the failures above are also emailed: for the people they
          reach, who alone may change it. */}
      <SystemAlertEmailsSection />
    </div>
  );
};

export default function BackgroundJobsPage(): React.JSX.Element {
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="list">
        <SettingsLayout {...BACKGROUND_JOBS_PAGE}>
          <BackgroundJobsContent />
        </SettingsLayout>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
