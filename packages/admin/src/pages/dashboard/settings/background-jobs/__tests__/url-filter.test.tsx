/**
 * The jobs screen opened from a link that names a kind and a status, as a
 * failed job's alert links to it.
 *
 * The kind and the status are asked of the SERVER with the window, as a
 * status chosen on the screen is, and the screen says it shows one kind with
 * a way back to every kind. A link naming nothing, or a status the screen
 * does not show, asks for nothing rather than an empty table.
 */
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { act, render, screen } from "@admin/__tests__/utils";
import { ROUTES } from "@admin/constants/routes";
import { storedStatesFor, type JobListItem } from "@admin/types/jobs";

import {
  BackgroundJobsContent,
  jobsFilterFromUrl,
  jobsQueryFor,
} from "../index";

const { useJobs } = vi.hoisted(() => ({ useJobs: vi.fn() }));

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
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

function job(overrides: Partial<JobListItem> = {}): JobListItem {
  return {
    id: "j1",
    slug: "email:send",
    state: "failed",
    status: "failed",
    attemptCount: 3,
    lastError: "SMTP refused",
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

/** Open the screen at this query string. */
function at(search: string): void {
  window.history.replaceState(
    null,
    "",
    `${ROUTES.SETTINGS_BACKGROUND_JOBS}${search}`
  );
}

/**
 * What the table asked the server for: the screen's own query, made before
 * the failure summary inside it renders and makes its own.
 */
function tableQuery(): unknown {
  return useJobs.mock.calls[0]?.[0];
}

/**
 * What the table asked the server for last: each draw asks the screen's
 * query, then the summary's.
 */
function latestTableQuery(): unknown {
  return useJobs.mock.calls.at(-2)?.[0];
}

/** What the failure summary asked the server for. */
function summaryQuery(): unknown {
  return useJobs.mock.calls[1]?.[0];
}

describe("the filter a link to the jobs screen asks for", () => {
  it("reads a kind and a status", () => {
    expect(jobsFilterFromUrl({ slug: "email:send", status: "failed" })).toEqual(
      {
        slug: "email:send",
        status: "failed",
      }
    );
  });

  it("asks for nothing by a blank kind or a status the screen does not show", () => {
    expect(jobsFilterFromUrl({ slug: "  ", status: "exploded" })).toEqual({});
    expect(jobsFilterFromUrl({})).toEqual({});
  });

  it("takes the first of a repeated key", () => {
    expect(
      jobsFilterFromUrl({ slug: ["a", "b"], status: ["failed", "waiting"] })
    ).toEqual({ slug: "a", status: "failed" });
  });

  it("sends the kind to the server with the window and the status", () => {
    expect(jobsQueryFor(50, "failed", "email:send")).toEqual({
      limit: 50,
      states: storedStatesFor("failed"),
      slug: "email:send",
    });
    expect(jobsQueryFor(25, undefined, "email:send")).toEqual({
      limit: 25,
      slug: "email:send",
    });
  });
});

describe("the jobs screen opened from a failed job's alert", () => {
  // Radix opens its select by pointer capture and scrolls the chosen item
  // into view, neither of which jsdom has.
  beforeAll(() => {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => undefined;
    Element.prototype.releasePointerCapture = () => undefined;
    Element.prototype.scrollIntoView = () => undefined;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useJobs.mockReturnValue({
      data: { items: [job()], meta: { hasNext: false } },
      isLoading: false,
      isError: false,
      isPlaceholderData: false,
    });
  });

  afterEach(() => at(""));

  it("asks the server for the kind's failed jobs, and says it shows one kind", () => {
    at("?slug=email%3Asend&status=failed");
    render(<BackgroundJobsContent />);

    expect(tableQuery()).toEqual({
      limit: 50,
      states: storedStatesFor("failed"),
      slug: "email:send",
    });
    // The summary above the table counts the same kind's failures.
    expect(summaryQuery()).toMatchObject({ slug: "email:send" });
    expect(screen.getByText(/Showing only/)).toHaveTextContent(
      "Showing only email:send jobs."
    );
    expect(
      screen.getByRole("link", { name: "Show every kind" })
    ).toHaveAttribute("href", ROUTES.SETTINGS_BACKGROUND_JOBS);
  });

  it("asks for every kind, and says nothing of one, when the link names none", () => {
    // The control: the line above is the link's doing, not the screen's own.
    at("");
    render(<BackgroundJobsContent />);

    expect(tableQuery()).toEqual({ limit: 50 });
    expect(summaryQuery()).not.toHaveProperty("slug");
    expect(screen.queryByText(/Showing only/)).toBeNull();
  });

  it("shows no row of another kind while the named kind's jobs load", () => {
    // The previous query's rows, kept as placeholder data while the new
    // kind's request is in flight.
    useJobs.mockReturnValue({
      data: {
        items: [
          job({
            id: "j2",
            slug: "webhooks:drain",
            state: "pending",
            status: "waiting",
            lastError: null,
          }),
        ],
        meta: { hasNext: false },
      },
      isLoading: false,
      isError: false,
      isPlaceholderData: true,
    });
    at("?slug=email%3Asend");
    render(<BackgroundJobsContent />);

    expect(screen.queryByText("webhooks:drain")).toBeNull();
  });

  it("takes a link's status again when it names another kind, after the select chose one", async () => {
    // Two alerts' links share the status and differ in kind: following the
    // second must narrow to its failed jobs, not keep the status picked by
    // hand in between.
    at("?slug=email%3Asend&status=failed");
    render(<BackgroundJobsContent />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(screen.getByRole("option", { name: "Succeeded" }));
    expect(latestTableQuery()).toEqual({
      limit: 50,
      states: storedStatesFor("succeeded"),
      slug: "email:send",
    });

    act(() => {
      at("?slug=webhooks%3Adrain&status=failed");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(latestTableQuery()).toEqual({
      limit: 50,
      states: storedStatesFor("failed"),
      slug: "webhooks:drain",
    });
  });

  it("follows a link opened while the screen is already showing", async () => {
    // An Inbox link followed from the open screen changes the URL without a
    // new screen: its kind AND its status apply.
    at("");
    render(<BackgroundJobsContent />);
    expect(tableQuery()).toEqual({ limit: 50 });

    act(() => {
      at("?slug=email%3Asend&status=failed");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(latestTableQuery()).toEqual({
      limit: 50,
      states: storedStatesFor("failed"),
      slug: "email:send",
    });
  });
});
