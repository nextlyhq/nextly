/**
 * The notice that is meant to be mountable anywhere.
 *
 * Its value depends entirely on staying silent: a component intended to sit on
 * a release or a webhook page must add nothing when there is nothing wrong, and
 * must not fire for a retry that needs nobody. A notice that appears routinely
 * is one its reader learns to skip, which costs exactly the failure it exists
 * to surface.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import {
  ATTENTION_STATES,
  JOB_DISPLAY_STATUSES,
  jobNeedsAttention,
  type JobListItem,
} from "@admin/types/jobs";

import { JobFailureSummary, jobsNeedingAttention } from "../JobFailureSummary";

const { useJobs, canFor } = vi.hoisted(() => ({
  useJobs: vi.fn(),
  canFor: vi.fn((_slug: string) => true),
}));

vi.mock("@admin/hooks/queries/useJobs", () => ({
  useJobs: (params: unknown, opts: unknown) => useJobs(params, opts),
  JOBS_POLL_INTERVAL_MS: 15_000,
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => canFor(slug),
}));

function job(overrides: Partial<JobListItem> = {}): JobListItem {
  return {
    id: "j1",
    slug: "releases:drain",
    state: "failed",
    status: "failed",
    attemptCount: 5,
    lastError: "boom",
    runAt: null,
    nextAttemptAt: null,
    sweep: false,
    cancelRequestedAt: null,
    personActions: [],
    stuckSince: null,
    createdAt: "2026-09-02T11:00:00.000Z",
    updatedAt: "2026-09-02T11:30:00.000Z",
    ...overrides,
  };
}

const holding = (items: JobListItem[], hasNext = false) => ({
  data: { items, meta: { hasNext } },
  isError: false,
});

describe("jobsNeedingAttention", () => {
  it("agrees with the CORE predicate on every status it declares", () => {
    /*
     * A guard rather than a defect test, and worth saying so: the core answers
     * `failed` and nothing else today, so a reverted `=== "failed"` would still
     * pass this. What it pins is the day that changes — a second actionable
     * terminal state makes the two disagree, and this is what notices it, since
     * the exhaustive presentation map would compile either way.
     */
    for (const status of JOB_DISPLAY_STATUSES) {
      const rows = [job({ status })];
      expect(jobsNeedingAttention(rows).length, status).toBe(
        jobNeedsAttention(status) ? 1 : 0
      );
    }
    // The premise: the vocabulary really has both kinds in it, so agreeing
    // everywhere is not agreement over a single case.
    expect(JOB_DISPLAY_STATUSES.some(s => jobNeedsAttention(s))).toBe(true);
    expect(JOB_DISPLAY_STATUSES.some(s => !jobNeedsAttention(s))).toBe(true);
  });

  it("takes terminal failures and NOT retries", () => {
    const rows = [
      job({ id: "a", status: "failed" }),
      job({ id: "b", status: "retrying" }),
      job({ id: "c", status: "waiting" }),
      job({ id: "d", status: "succeeded" }),
    ];
    expect(
      jobsNeedingAttention(rows).map((row: JobListItem) => row.id)
    ).toEqual(["a"]);
  });

  it("KEEPS a status this build does not know", () => {
    /*
     * The direction that matters during a rolling deploy. `jobNeedsAttention`
     * answers false for an unfamiliar status, so filtering on it alone would
     * drop exactly the rows carrying a new kind of failure — the notice goes
     * quiet about the one thing nobody has seen before.
     */
    const rows = [job({ id: "a", status: "quarantined" })];
    expect(
      jobsNeedingAttention(rows).map((row: JobListItem) => row.id)
    ).toEqual(["a"]);
  });

  it("still drops a status it knows to be QUIET", () => {
    // The control. Without it the case above passes against a filter that keeps
    // everything, which would report a healthy queue as failing.
    const rows = [
      job({ id: "a", status: "retrying" }),
      job({ id: "b", status: "succeeded" }),
      job({ id: "c", status: "waiting" }),
    ];
    expect(jobsNeedingAttention(rows)).toEqual([]);
  });

  it("restricts to one task when asked, and admits it otherwise", () => {
    const rows = [
      job({ id: "a", slug: "releases:drain" }),
      job({ id: "b", slug: "webhooks:drain" }),
    ];
    expect(
      jobsNeedingAttention(rows, "webhooks:drain").map(
        (row: JobListItem) => row.id
      )
    ).toEqual(["b"]);
    // The control: without the filter both are failures, so the case above
    // narrowed something rather than matching nothing for another reason.
    expect(jobsNeedingAttention(rows)).toHaveLength(2);
  });
});

describe("JobFailureSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canFor.mockImplementation(() => true);
  });

  it("names the task that failed", () => {
    useJobs.mockReturnValue(holding([job()]));
    render(<JobFailureSummary />);
    expect(screen.getByRole("status")).toHaveTextContent("releases:drain");
  });

  it("points at the rows' Retry and Cancel on the jobs screen only", () => {
    // On the jobs screen the rows are right below; elsewhere the notice's
    // link leads there, and pointing at rows that aren't shown would mislead.
    useJobs.mockReturnValue(holding([job()]));
    const { unmount } = render(<JobFailureSummary linkToMonitor={false} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Retry or discard it from its row."
    );
    unmount();
    render(<JobFailureSummary />);
    expect(screen.getByRole("status")).not.toHaveTextContent(/from its row/);
  });

  it("reports a count from a TRUNCATED window as a lower bound", () => {
    /*
     * `hasNext` says the server held more rows than this read asked for, so
     * failures may sit outside the window. A headline number stated flatly
     * would under-report them with the confidence of a total — the same lie the
     * screen's truncation notice exists to prevent, in the one place a reader
     * looks first.
     */
    useJobs.mockReturnValue(holding([job(), job({ id: "j2" })], true));
    render(<JobFailureSummary />);
    expect(screen.getByRole("status")).toHaveTextContent(
      /At least 2 background jobs failed/i
    );
  });

  it("states a count PLAINLY when the window is complete", () => {
    // The control: without it the qualifier could be permanent, which would
    // make every count read as uncertain whether or not it is.
    useJobs.mockReturnValue(holding([job(), job({ id: "j2" })], false));
    render(<JobFailureSummary />);
    const alert = screen.getByRole("status");
    expect(alert).toHaveTextContent(/2 background jobs failed/i);
    expect(alert).not.toHaveTextContent(/At least/i);
  });

  it("says the queue could not be READ rather than that nothing failed", () => {
    /*
     * The dangerous collapse. When the request fails React Query supplies no
     * data, and returning null there renders exactly what a healthy queue with
     * no failures renders. On a release page that silence reads as "nothing
     * needs attention" when the truth is that nothing could be checked — the
     * one answer a safety notice must never give.
     */
    useJobs.mockReturnValue({ data: undefined, isError: true });
    render(<JobFailureSummary />);
    expect(screen.getByRole("status")).toHaveTextContent(/could not be read/i);
  });

  it("asks the database for FAILURES rather than sifting a recent window", () => {
    /*
     * The silence this closes. A window is the most recent N rows, so N healthy
     * jobs running after a failure push it out — and a summary that looked
     * inside that window would report nothing wrong, with the confidence of a
     * check it never performed. Asking for the attention states makes the
     * question one the database answers.
     */
    useJobs.mockReturnValue(holding([]));
    render(<JobFailureSummary />);
    expect(useJobs).toHaveBeenCalledWith(
      expect.objectContaining({ states: ATTENTION_STATES }),
      expect.anything()
    );
    // The premise: the core really names at least one such state, so this is
    // not an empty filter that selects everything.
    expect(ATTENTION_STATES.length).toBeGreaterThan(0);
  });

  it("asks the server for Stuck jobs by their mark, beside the failures, never for every pending job", () => {
    // Stuck is stored `pending`. Adding `pending` to the states would fetch
    // every waiting job, and a busy queue would crowd out the failures; the
    // mark is asked for alongside instead.
    useJobs.mockReturnValue(holding([]));
    render(<JobFailureSummary />);
    expect(useJobs).toHaveBeenCalledWith(
      expect.objectContaining({ states: ["failed"], stuck: "also" }),
      expect.anything()
    );
  });

  it("tells Stuck work apart: still tried, reported once, with its last error", () => {
    useJobs.mockReturnValue(
      holding([
        job({
          status: "stuck",
          state: "pending",
          sweep: true,
          stuckSince: "2026-09-02T11:00:00.000Z",
          lastError: "connect ECONNREFUSED 10.0.0.4:5432\n    at connect",
        }),
      ])
    );
    render(<JobFailureSummary linkToMonitor={false} />);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("A background task is stuck");
    expect(notice).toHaveTextContent(
      "releases:drain keeps failing. Nextly tries it again on a slow schedule and won’t email again unless the error changes or a Retry now fails. Last error: connect ECONNREFUSED 10.0.0.4:5432 Use Retry now on its row to try it straight away."
    );
    // Never the words for a failure for good, which are false of it.
    expect(notice).not.toHaveTextContent(/will not be retried/);
  });

  it("counts Stuck jobs as a lower bound when the window was cut short", () => {
    // The server had more rows than the read asked for: the count is at
    // least this many, and the notice must not present it as the total.
    const stuckJob = (id: string, slug: string) =>
      job({
        id,
        slug,
        status: "stuck",
        state: "pending",
        stuckSince: "2026-09-02T11:00:00.000Z",
      });
    useJobs.mockReturnValue(
      holding(
        [stuckJob("j1", "releases:drain"), stuckJob("j2", "webhooks:drain")],
        true
      )
    );
    render(<JobFailureSummary />);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(/At least 2 background tasks are stuck/);
    expect(notice).toHaveTextContent(
      /Counted among the most recent jobs loaded; more may be stuck\./
    );
  });

  it("shows a failure and a Stuck job as two notices", () => {
    useJobs.mockReturnValue(
      holding([
        job(),
        job({
          id: "j2",
          slug: "webhooks:drain",
          status: "stuck",
          stuckSince: "2026-09-02T11:00:00.000Z",
        }),
      ])
    );
    render(<JobFailureSummary />);
    const notices = screen.getAllByRole("status");
    expect(notices).toHaveLength(2);
    expect(notices[0]).toHaveTextContent("A background job failed");
    expect(notices[1]).toHaveTextContent("A background task is stuck");
  });

  it("asks the SERVER for one task rather than filtering the window", () => {
    // Filtering afterwards filters a window a busier task may already have
    // filled, so this task's failure would be missing from a result that looks
    // complete.
    useJobs.mockReturnValue(holding([]));
    render(<JobFailureSummary slug="releases:drain" />);
    expect(useJobs).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "releases:drain" }),
      expect.anything()
    );
  });

  it("renders NOTHING when every job is fine", () => {
    useJobs.mockReturnValue(holding([job({ status: "succeeded" })]));
    const { container } = render(<JobFailureSummary />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders NOTHING for a job that is merely retrying", () => {
    // The distinction the whole component turns on. A retry is the system
    // healing itself; a notice here would train its reader to ignore the one
    // that matters.
    useJobs.mockReturnValue(holding([job({ status: "retrying" })]));
    const { container } = render(<JobFailureSummary />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders NOTHING, and asks for nothing, without the permission", () => {
    canFor.mockImplementation(() => false);
    useJobs.mockReturnValue(holding([job()]));
    const { container } = render(<JobFailureSummary />);
    expect(container).toBeEmptyDOMElement();
    // The query is held rather than fired-and-discarded: a viewer who may not
    // read jobs must not issue a request that can only be refused.
    expect(useJobs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ enabled: false })
    );
  });

  it("shows only the named task's failure when scoped to one", () => {
    useJobs.mockReturnValue(
      holding([job({ id: "a", slug: "releases:drain" })])
    );
    const { container } = render(<JobFailureSummary slug="webhooks:drain" />);
    expect(container).toBeEmptyDOMElement();
  });
});
