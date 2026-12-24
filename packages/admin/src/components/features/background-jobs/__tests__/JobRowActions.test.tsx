/**
 * Retry and Cancel on Background Jobs' rows, driven through the real table,
 * the real mutation and the real request, with only the network answered
 * here.
 *
 * What separates a correct screen from a plausible broken one: each status
 * offers exactly its actions in a menu named for its job, and a sweep offers
 * none and says why; Retry sends one request and tells its outcome; Cancel
 * sends nothing until its one line is confirmed, and that line is the one
 * for the job's status; a refusal is told in words chosen by its reason; the
 * Cancelled filter is offered; and the row says who acted and when.
 *
 * @module components/features/background-jobs/__tests__/JobRowActions.test
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { ApiError } from "@admin/lib/api/parseApiError";
import type { JobListItem } from "@admin/types/jobs";

import { JobsTable } from "../JobsTable";

const { fetcher, toast, measured } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
  // The table's measured width; null, as jsdom measures, unless a test sets it.
  measured: { width: null as number | null },
}));

vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit, isProtected?: boolean) =>
    fetcher(path, init, isProtected),
}));
vi.mock("@admin/components/shared/preview/useMeasuredWidth", () => ({
  useMeasuredWidth: () => measured.width,
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<object>()),
  toast,
}));

const NOW = new Date("2026-12-07T12:00:00.000Z");

function job(overrides: Partial<JobListItem> = {}): JobListItem {
  return {
    id: "j1",
    slug: "email:send",
    state: "failed",
    status: "failed",
    attemptCount: 5,
    lastError: "SMTP 550",
    runAt: null,
    nextAttemptAt: null,
    sweep: false,
    cancelRequestedAt: null,
    personActions: [],
    stuckSince: null,
    createdAt: "2026-12-07T11:00:00.000Z",
    updatedAt: "2026-12-07T11:35:00.000Z",
    ...overrides,
  };
}

function showTable(rows: JobListItem[], viewerId: string | null = null) {
  return render(
    <JobsTable
      rows={rows}
      windowSize={50}
      now={NOW}
      onStatusChange={() => {}}
      onWindowSizeChange={() => {}}
      viewerId={viewerId}
    />
  );
}

beforeEach(() => {
  measured.width = null;
});

/** The wide table; the cards render beside it in jsdom. */
const table = () => within(screen.getByRole("table"));

function menuFor(label: RegExp) {
  return table().getByRole("button", { name: label });
}

async function openMenu(label: RegExp) {
  const user = userEvent.setup();
  await user.click(menuFor(label));
  return { user, menu: await screen.findByRole("menu") };
}

function refusal(reason: string): ApiError {
  const error = new Error("Only a failed job can be retried.") as ApiError;
  error.status = 409;
  error.code = "CONFLICT";
  error.data = { reason };
  return error;
}

describe("a job row's Retry and Cancel", () => {
  beforeEach(() => {
    fetcher.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
  });

  it.each([
    ["failed", ["Retry", "Discard…"]],
    ["stuck", ["Retry now", "Discard…"]],
    ["waiting", ["Cancel…"]],
    ["retrying", ["Cancel…"]],
    ["running", ["Cancel…"]],
  ])("offers a %s job %j, in a menu named for it", async (status, items) => {
    showTable([job({ status })]);
    const { menu } = await openMenu(
      new RegExp(`^Actions for email:send, ${status}, last activity`)
    );
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(items);
  });

  it("opens by keyboard with focus on its first item, and keeps it open", async () => {
    showTable([job()]);
    const user = userEvent.setup();
    // Focus is on the menu's button as it opens, unlike a click's, which
    // opens it before focus moves.
    menuFor(/^Actions for email:send, failed/).focus();
    await user.keyboard("{Enter}");

    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(
        within(menu).getByRole("menuitem", { name: "Retry" })
      ).toHaveFocus()
    );
    // Past the moment a stray hand-off would take focus back to the button.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(
      within(screen.getByRole("menu")).getByRole("menuitem", { name: "Retry" })
    ).toHaveFocus();
  });

  it.each(["succeeded", "cancelled"])("draws no menu on a %s job", status => {
    showTable([job({ status })]);
    expect(table().queryByRole("button", { name: /^Actions for/ })).toBeNull();
  });

  it("draws no menu on a sweep, and says it runs automatically", () => {
    showTable([
      job({ slug: "releases:drain", status: "waiting", sweep: true }),
    ]);
    expect(table().queryByRole("button", { name: /^Actions for/ })).toBeNull();
    expect(
      table().getByText("Runs automatically, every round")
    ).toBeInTheDocument();
  });

  it("offers only Retry now on a Stuck sweep: the next pass would queue it again", async () => {
    showTable([
      job({
        slug: "releases:drain",
        status: "stuck",
        state: "pending",
        sweep: true,
        stuckSince: "2026-12-07T11:00:00.000Z",
        nextAttemptAt: "2026-12-07T12:40:00.000Z",
      }),
    ]);
    const { menu } = await openMenu(/^Actions for releases:drain, stuck/);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["Retry now"]);
  });

  it("shows a Stuck job with its red Stuck badge and what it means", () => {
    showTable([
      job({
        slug: "releases:drain",
        status: "stuck",
        state: "pending",
        sweep: true,
        stuckSince: "2026-12-07T11:00:00.000Z",
      }),
    ]);
    const badge = table().getByText("Stuck");
    expect(badge).toHaveAttribute(
      "title",
      expect.stringMatching(/keeps trying it on a slow schedule/)
    );
  });

  it("tries a Stuck job again now with one request, and tells the outcome", async () => {
    const stuck = job({
      slug: "releases:drain",
      status: "stuck",
      state: "pending",
      sweep: true,
      stuckSince: "2026-12-07T11:00:00.000Z",
      nextAttemptAt: "2026-12-07T12:40:00.000Z",
    });
    fetcher.mockResolvedValue({
      message: "Trying it again on the next pass.",
      item: { ...stuck, nextAttemptAt: null },
    });
    showTable([stuck]);
    const { user, menu } = await openMenu(/^Actions for releases:drain, stuck/);
    await user.click(within(menu).getByRole("menuitem", { name: "Retry now" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Trying again now", {
        description:
          "releases:drain runs on the next pass. If it fails again, you’ll get an alert.",
      })
    );
    expect(fetcher).toHaveBeenCalledWith(
      "/jobs/j1/retry",
      { method: "POST" },
      true
    );
  });

  it("tells a refused Retry now of a Stuck job being tried right now in plain words", async () => {
    fetcher.mockRejectedValue(refusal("running"));
    showTable([
      job({ status: "stuck", stuckSince: "2026-12-07T11:00:00.000Z" }),
    ]);
    const { user, menu } = await openMenu(/^Actions for email:send, stuck/);
    await user.click(within(menu).getByRole("menuitem", { name: "Retry now" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Can’t retry this job", {
        description: "It’s being tried right now. Wait for this try to finish.",
      })
    );
  });

  it("asks once before Discard of a failed job, and discards it once confirmed", async () => {
    fetcher.mockResolvedValue({
      message: "Job cancelled.",
      item: job({ status: "cancelled", state: "cancelled" }),
    });
    showTable([job()]);
    const { user, menu } = await openMenu(/^Actions for email:send, failed/);
    await user.click(within(menu).getByRole("menuitem", { name: "Discard…" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard this job?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "It won’t run again, and its alert closes. It stays in the list until finished jobs are cleaned up, after 7 days unless this installation keeps them for a different time."
    );
    expect(fetcher).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Discard job" })
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Job discarded", {
        description:
          "email:send won’t run again. It stays in the list until it’s cleaned up.",
      })
    );
    // The same request Cancel makes: Discard is its name on a stopped job.
    expect(fetcher).toHaveBeenCalledWith(
      "/jobs/j1/cancel",
      { method: "POST" },
      true
    );
  });

  it("tells a refused Discard as a Discard", async () => {
    fetcher.mockRejectedValue(refusal("finished"));
    showTable([job()]);
    const { user, menu } = await openMenu(/^Actions for email:send, failed/);
    await user.click(within(menu).getByRole("menuitem", { name: "Discard…" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Discard job" })
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Can’t discard this job", {
        description: "It has already finished.",
      })
    );
  });

  it("draws no menu on a running job whose cancel is requested, and says so", () => {
    showTable([
      job({
        status: "running",
        cancelRequestedAt: "2026-12-07T11:59:50.000Z",
        personActions: [
          {
            action: "cancel",
            at: "2026-12-07T11:59:50.000Z",
            by: { type: "user", id: "u1", name: "Ada Lovelace" },
          },
        ],
      }),
    ]);
    expect(table().queryByRole("button", { name: /^Actions for/ })).toBeNull();
    expect(
      table().getByText(
        "Cancel requested by Ada Lovelace · just now · no further attempts"
      )
    ).toBeInTheDocument();
  });

  it("retries a failed job with one request, and tells the outcome", async () => {
    fetcher.mockResolvedValue({
      message: "Job queued again.",
      item: job({ status: "waiting", state: "pending", attemptCount: 0 }),
    });
    showTable([job()]);
    const { user, menu } = await openMenu(/^Actions for email:send, failed/);
    await user.click(within(menu).getByRole("menuitem", { name: "Retry" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Job queued again", {
        description: "email:send runs on the next pass, with fresh attempts.",
      })
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      "/jobs/j1/retry",
      { method: "POST" },
      true
    );
  });

  it("tells a refused Retry in the words its reason chooses", async () => {
    fetcher.mockRejectedValue(refusal("run-as-missing"));
    showTable([job()]);
    const { user, menu } = await openMenu(/^Actions for email:send, failed/);
    await user.click(within(menu).getByRole("menuitem", { name: "Retry" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Can’t retry this job", {
        description:
          "It runs as a person whose account no longer exists, so it would only fail again. Cancel it instead.",
      })
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("asks once before Cancel, on its title, in the line for the status, and sends nothing on Keep it", async () => {
    showTable([job({ status: "waiting", attemptCount: 0 })]);
    const { user, menu } = await openMenu(/^Actions for email:send, waiting/);
    await user.click(within(menu).getByRole("menuitem", { name: "Cancel…" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Cancel this job?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "email:send hasn’t started yet. Cancelled, it never runs."
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("heading", { name: "Cancel this job?" })
      ).toHaveFocus()
    );
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(fetcher).not.toHaveBeenCalled();
    // Back on the menu that opened the question.
    expect(menuFor(/^Actions for email:send, waiting/)).toHaveFocus();
  });

  it("cancels once confirmed, and tells the outcome", async () => {
    fetcher.mockResolvedValue({
      message: "Job cancelled.",
      item: job({ status: "cancelled", state: "cancelled" }),
    });
    showTable([job({ status: "waiting", attemptCount: 0 })]);
    const { user, menu } = await openMenu(/^Actions for email:send, waiting/);
    await user.click(within(menu).getByRole("menuitem", { name: "Cancel…" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel job" })
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Job cancelled", {
        description: "email:send is kept as Cancelled until it is pruned.",
      })
    );
    expect(fetcher).toHaveBeenCalledWith(
      "/jobs/j1/cancel",
      { method: "POST" },
      true
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("asks a running job's Cancel in its own words", async () => {
    showTable([job({ status: "running" })]);
    const { user, menu } = await openMenu(/^Actions for email:send, running/);
    await user.click(within(menu).getByRole("menuitem", { name: "Cancel…" }));
    expect(
      await screen.findByRole("alertdialog", { name: "Cancel this job?" })
    ).toHaveAccessibleDescription(
      "email:send is running now. That attempt finishes; if it fails, it isn’t tried again."
    );
  });
});

describe("the Cancelled filter and the record of who acted", () => {
  it("offers Cancelled among the statuses", async () => {
    const user = userEvent.setup();
    showTable([]);
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    expect(
      screen.getByRole("option", { name: "Cancelled" })
    ).toBeInTheDocument();
  });

  it("offers Stuck among the statuses", async () => {
    const user = userEvent.setup();
    showTable([]);
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    expect(screen.getByRole("option", { name: "Stuck" })).toBeInTheDocument();
  });

  it("shows on a row who cancelled it and when, in both layouts", () => {
    showTable([
      job({
        status: "cancelled",
        personActions: [
          {
            action: "cancel",
            at: "2026-12-07T11:00:00.000Z",
            by: { type: "user", id: "u1", name: "Ada Lovelace" },
          },
        ],
      }),
    ]);
    // The table and the phone's cards each carry it.
    expect(
      screen.getAllByText("Cancelled by Ada Lovelace · 1 hour ago")
    ).toHaveLength(2);
  });
});

describe("who acted, as the person reading sees it", () => {
  const cancelledBy = (id: string, name: string) =>
    job({
      status: "cancelled",
      personActions: [
        {
          action: "cancel",
          at: "2026-12-07T11:00:00.000Z",
          by: { type: "user", id, name },
        },
      ],
    });

  it("says you for the signed-in person's own cancel", () => {
    showTable([cancelledBy("u1", "Ada Lovelace")], "u1");
    expect(screen.getAllByText("Cancelled by you · 1 hour ago")).toHaveLength(
      2
    );
  });

  it("names anyone else", () => {
    showTable([cancelledBy("u2", "Omar Haddad")], "u1");
    expect(
      screen.getAllByText("Cancelled by Omar Haddad · 1 hour ago")
    ).toHaveLength(2);
  });
});

describe("the table's columns by its width", () => {
  const retrying = job({
    status: "retrying",
    attemptCount: 2,
    nextAttemptAt: "2026-12-07T12:03:00.000Z",
  });
  const headers = () =>
    table()
      .getAllByRole("columnheader")
      .map(cell => cell.textContent);

  it("shows Attempts and Due where the table is wide", () => {
    measured.width = 1046;
    showTable([retrying]);
    expect(headers()).toEqual([
      "Status",
      "Job",
      "Attempts",
      "Last error",
      "Due",
      "Last activity",
      "Actions",
    ]);
    expect(table().queryByText("Due in 3 minutes")).toBeNull();
  });

  it("drops Attempts and Due where it is narrower, and says Due under the name", () => {
    measured.width = 662;
    showTable([retrying]);
    expect(headers()).toEqual([
      "Status",
      "Job",
      "Last error",
      "Last activity",
      "Actions",
    ]);
    expect(table().getByText("Due in 3 minutes")).toBeInTheDocument();
  });
});
