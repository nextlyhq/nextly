/**
 * Where focus goes when a job's Retry or Cancel takes its row off a
 * filtered list.
 *
 * Under the Failed filter, a retried job is waiting and a cancelled one is
 * cancelled, so the screen no longer shows either: the row goes, and its
 * menu with it, which held focus. Focus moves to the next row's menu, to
 * the previous row's where the row was the last, and to the page's heading
 * where no row is left, never to the top of the document.
 *
 * The screen, its jobs read, the action and the refetch after it are the
 * real ones; only the network is answered here, by a list that changes as
 * the server's would.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { ROUTES } from "@admin/constants/routes";
import type { JobListItem } from "@admin/types/jobs";

import { BackgroundJobsContent } from "../index";

const { fetcher, toast, server } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
  // `answerLost`: the server acts, but its answer never reaches the screen.
  server: { jobs: [] as JobListItem[], answerLost: false },
}));

vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit, isProtected?: boolean) =>
    fetcher(path, init, isProtected),
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<object>()),
  toast,
}));
// The notice asks after scheduled work, which these rows do not need.
vi.mock(
  "@admin/components/features/background-jobs/ScheduledWorkNotice",
  () => ({ ScheduledWorkNotice: () => null })
);
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "u-viewer",
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

function failed(id: string, slug: string): JobListItem {
  return {
    id,
    slug,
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
  };
}

/** The server: the jobs as they stand, changed by each action it is sent. */
function answer(path: string): unknown {
  const acted = /^\/jobs\/([^/]+)\/(retry|cancel)$/.exec(path);
  if (acted !== null) {
    const [, id, action] = acted;
    server.jobs = server.jobs.map(job =>
      job.id !== id
        ? job
        : action === "retry"
          ? { ...job, state: "pending", status: "waiting", attemptCount: 0 }
          : { ...job, state: "cancelled", status: "cancelled" }
    );
    if (server.answerLost) throw new TypeError("Failed to fetch");
    return {
      message: "Done.",
      item: server.jobs.find(job => job.id === id),
    };
  }
  if (path.startsWith("/jobs")) {
    return { items: server.jobs, meta: { hasNext: false } };
  }
  throw new Error(`Nothing answers ${path} here.`);
}

/** The screen under the Failed filter, below its page's heading. */
async function showFailed(jobs: JobListItem[]) {
  server.jobs = jobs;
  server.answerLost = false;
  window.history.replaceState(
    null,
    "",
    `${ROUTES.SETTINGS_BACKGROUND_JOBS}?status=failed`
  );
  render(
    <>
      <h1>Background Jobs</h1>
      <BackgroundJobsContent />
    </>
  );
  await screen.findByRole("table", { name: "Background jobs" });
}

/** A row's menu in the wide table; the phone's cards draw their own. */
function menuFor(slug: string) {
  return within(
    screen.getByRole("table", { name: "Background jobs" })
  ).getByRole("button", { name: new RegExp(`^Actions for ${slug}, failed`) });
}

/**
 * Choose `item` from `slug`'s menu, and wait for the outcome to be told: as
 * done, or, where the answer is lost, as not done.
 */
async function actOn(slug: string, item: "Retry" | "Discard…") {
  const told = server.answerLost ? toast.error : toast.success;
  const user = userEvent.setup();
  await user.click(menuFor(slug));
  const menu = await screen.findByRole("menu");
  await user.click(within(menu).getByRole("menuitem", { name: item }));
  if (item === "Discard…") {
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Discard job" })
    );
  }
  await waitFor(() => expect(told).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: new RegExp(`^Actions for ${slug}`) })
    ).toBeNull()
  );
}

describe("focus once a job's action takes its row off the Failed list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetcher.mockImplementation(async (path: string) => answer(path));
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("moves from a retried row to the next row's menu", async () => {
    await showFailed([
      failed("j1", "email:send"),
      failed("j2", "webhooks:deliver"),
    ]);
    await actOn("email:send", "Retry");
    await waitFor(() => expect(menuFor("webhooks:deliver")).toHaveFocus());
  });

  it("moves from the last row, retried, to the previous row's menu", async () => {
    await showFailed([
      failed("j1", "email:send"),
      failed("j2", "webhooks:deliver"),
    ]);
    await actOn("webhooks:deliver", "Retry");
    await waitFor(() => expect(menuFor("email:send")).toHaveFocus());
  });

  it("moves to the page's heading when the retried row was the only one", async () => {
    await showFailed([failed("j1", "email:send")]);
    await actOn("email:send", "Retry");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus()
    );
  });

  it("moves from a discarded row to the next row's menu, as from a retried one", async () => {
    await showFailed([
      failed("j1", "email:send"),
      failed("j2", "webhooks:deliver"),
    ]);
    await actOn("email:send", "Discard…");
    await waitFor(() => expect(menuFor("webhooks:deliver")).toHaveFocus());
  });

  it("moves to the page's heading when the discarded row was the only one", async () => {
    await showFailed([failed("j1", "email:send")]);
    await actOn("email:send", "Discard…");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus()
    );
  });

  // The request reached the server, so the refetch after it finds the job
  // no longer failed and takes its row away, though the screen was told
  // nothing of the outcome.
  it.each(["Discard…", "Retry"] as const)(
    "moves to the next row's menu when %s reaches the server but its answer is lost",
    async item => {
      await showFailed([
        failed("j1", "email:send"),
        failed("j2", "webhooks:deliver"),
      ]);
      server.answerLost = true;
      await actOn("email:send", item);
      await waitFor(() => expect(menuFor("webhooks:deliver")).toHaveFocus());
    }
  );
});
