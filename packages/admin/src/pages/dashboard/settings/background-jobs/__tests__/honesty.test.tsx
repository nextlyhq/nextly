/**
 * The two sentences that stop this screen from lying.
 *
 * A monitor's failure mode is not a wrong number, it is a confident absence.
 * If the window is truncated and says nothing, an operator reads fifty rows as
 * the whole story; if finished jobs are pruned and the screen does not say so,
 * a job that ran last week and was cleaned up is indistinguishable from one
 * that never ran. Both conclusions are wrong in the direction that stops
 * someone looking further, so both sentences are asserted here.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { JobListItem } from "@admin/types/jobs";

import BackgroundJobsPage, {
  BackgroundJobsContent,
  jobsFilterFromUrl,
  jobsQueryFor,
} from "../index";

const { useJobs, canFor } = vi.hoisted(() => ({
  useJobs: vi.fn(),
  canFor: vi.fn((_slug: string) => true),
}));

vi.mock("@admin/hooks/queries/useJobs", async importOriginal => ({
  // The row actions' mutation is the real one; only the list read is
  // answered here.
  ...(await importOriginal<object>()),
  useJobs: (params: unknown, opts: unknown) => useJobs(params, opts),
  JOBS_POLL_INTERVAL_MS: 15_000,
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "u-viewer",
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => canFor(slug),
}));

function job(overrides: Partial<JobListItem> = {}): JobListItem {
  return {
    id: "j1",
    slug: "releases:drain",
    state: "done",
    status: "succeeded",
    attemptCount: 1,
    lastError: null,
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

const window_ = (items: JobListItem[], hasNext: boolean) => ({
  data: { items, meta: { hasNext } },
  isLoading: false,
  isError: false,
  isPlaceholderData: false,
});

describe("what the background jobs screen admits to", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canFor.mockImplementation(() => true);
  });

  it("says the window is truncated when the server says there is more", () => {
    useJobs.mockReturnValue(window_([job()], true));
    render(<BackgroundJobsContent />);
    expect(
      screen.getByText(/More exist than this window holds/i)
    ).toBeVisible();
  });

  it("does NOT say so when the window is complete", () => {
    // The control: without it the notice could be permanent furniture, which
    // would tell every reader their list is incomplete whether or not it is.
    useJobs.mockReturnValue(window_([job()], false));
    render(<BackgroundJobsContent />);
    expect(screen.queryByText(/More exist than this window holds/i)).toBeNull();
  });

  it("states the retention window, so an absence is not read as never-ran", () => {
    useJobs.mockReturnValue(window_([job()], false));
    render(<BackgroundJobsContent />);
    // Cancelled jobs are pruned on the same window, so they are named too.
    expect(
      screen.getByText(/Finished and cancelled jobs are pruned/i)
    ).toBeVisible();
    expect(screen.getByText(/may have run and been cleaned up/i)).toBeVisible();
  });

  it("presents the retention as a DEFAULT rather than as this installation's", () => {
    /*
     * `runJobsPass` takes a `retentionMs`, and `null` disables pruning
     * altogether, so nothing the read path can see says what this deployment
     * actually keeps. A flat "removed after 7 days" is therefore a claim the
     * screen cannot support — and this sentence exists precisely so operators
     * trust what it says about absent rows.
     */
    useJobs.mockReturnValue(window_([job()], false));
    render(<BackgroundJobsContent />);
    expect(
      screen.getByText(/unless this installation configured otherwise/i)
    ).toBeVisible();
    expect(screen.queryByText(/removed after 7 days/i)).toBeNull();
  });

  it("no longer calls itself read-only, since rows offer Retry and Cancel", () => {
    useJobs.mockReturnValue(window_([job()], false));
    render(<BackgroundJobsPage />);
    expect(
      screen.getByText(
        "What the queue recently ran, and what it could not finish."
      )
    ).toBeVisible();
    expect(screen.queryByText(/Read-only/i)).toBeNull();
  });

  it("tells the signed-in person their own action as theirs", () => {
    useJobs.mockReturnValue(
      window_(
        [
          job({
            status: "cancelled",
            state: "cancelled",
            personActions: [
              {
                action: "cancel",
                at: "2026-09-02T11:30:00.000Z",
                by: { type: "user", id: "u-viewer", name: "Ada Lovelace" },
              },
            ],
          }),
        ],
        false
      )
    );
    render(<BackgroundJobsContent />);
    expect(screen.getAllByText(/^Cancelled by you · /).length).toBeGreaterThan(
      0
    );
    expect(screen.queryByText(/Cancelled by Ada Lovelace/)).toBeNull();
  });

  it("refuses the whole screen without the permission, and asks for nothing", () => {
    canFor.mockImplementation(() => false);
    useJobs.mockReturnValue(window_([job()], false));
    render(<BackgroundJobsContent />);
    expect(
      screen.getByText(/do not have permission to view background jobs/i)
    ).toBeVisible();
    expect(useJobs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ enabled: false })
    );
  });

  it("carries the error text into the NARROW render as well as the wide one", () => {
    /*
     * `DataTableView` renders both a table and a card list and lets the layout
     * choose, and `hideOnMobile` does not truncate a column — it REMOVES it
     * from the card list. Marking `lastError` that way left a phone showing
     * that a job failed with no way to read why, which is the single fact this
     * screen exists to deliver.
     *
     * So the assertion is that the reason appears in BOTH renders. One
     * occurrence is precisely the broken state.
     */
    useJobs.mockReturnValue(
      window_([job({ status: "failed", lastError: "smtp refused" })], false)
    );
    render(<BackgroundJobsContent />);
    // Asserted on the TEXT rather than a tooltip: a `title` is unreachable on a
    // touch device, so an error that lives only there is not reported at all on
    // the screens an operator checks a queue from.
    expect(screen.getAllByText("smtp refused").length).toBeGreaterThan(1);
  });

  it("offers a long error as an operable disclosure, not a clipped line", () => {
    /*
     * A clipped line plus `title` reads fine with a mouse and is unreadable
     * without one. A native disclosure works by pointer, touch and keyboard,
     * and the full text is in the DOM either way — so the reason is reachable
     * rather than merely present.
     */
    const long = `connect ECONNREFUSED 10.0.0.5:587 ${"x".repeat(120)}`;
    useJobs.mockReturnValue(
      window_([job({ status: "failed", lastError: long })], false)
    );
    render(<BackgroundJobsContent />);
    const disclosures = screen.getAllByText("Show full error");
    expect(disclosures.length).toBeGreaterThan(0);
    // The whole message is present, not a prefix of it.
    expect(screen.getAllByText(long).length).toBeGreaterThan(0);
  });
  it("asks the SERVER for the states a chosen status can hold", () => {
    /*
     * A window is the most recent N rows. Narrowing it only after it arrives
     * showed an empty table under a notice reporting a failure — the summary
     * asked the database and the table did not, so one screen contradicted
     * itself.
     */
    expect(jobsQueryFor(50, "failed")).toEqual({
      limit: 50,
      states: ["failed"],
    });
  });

  it("asks the server for Stuck jobs by their mark, not for every pending job", () => {
    // Stuck is stored `pending`, as waiting and retrying are: asked by state
    // alone, a busy queue's waiting jobs would crowd the stuck one out of
    // the window and the filter would show nothing.
    expect(jobsQueryFor(50, "stuck", "releases:drain")).toEqual({
      limit: 50,
      states: ["pending"],
      stuck: "only",
      slug: "releases:drain",
    });
    expect(jobsFilterFromUrl({ status: "stuck" })).toEqual({ status: "stuck" });
  });

  it("asks for a status's WHOLE stored set, not the one that shares its name", () => {
    // `running` is produced by a live lease on a row in any state, so narrowing
    // to the column value `running` would hide every job actually executing.
    expect(jobsQueryFor(50, "running").states).toEqual([
      "pending",
      "running",
      "done",
      "failed",
      "cancelled",
    ]);
  });

  it("sends no state filter when no status is chosen", () => {
    // The control: without it the cases above pass against a query that always
    // narrows, which would hide every job the moment the screen opened.
    expect(jobsQueryFor(25, undefined)).toEqual({ limit: 25 });
  });
});
