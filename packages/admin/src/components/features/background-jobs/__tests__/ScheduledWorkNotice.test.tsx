/**
 * Background Jobs' scheduled-work notice and Run now, driven through the real
 * read and the real pass request, with only the network answered here.
 *
 * What separates a correct notice from a plausible broken one is that it
 * follows the SERVER'S answer: it appears for late and not running, says
 * "never" when no pass ever ran, shows nothing for "none" (which is all a
 * development server ever answers), goes away by itself when a later read
 * says "none", and is never offered to someone the read tells less than
 * everything. Run now must send one pass however often it is pressed while
 * one is on its way, and say what the pass did.
 *
 * @module components/features/background-jobs/__tests__/ScheduledWorkNotice.test
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient } from "@tanstack/react-query";

import {
  act,
  createTestQueryClient,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";

import { ScheduledWorkNotice } from "../ScheduledWorkNotice";

const { fetcher, canFor, toast } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  canFor: vi.fn((_slug: string) => true),
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit, isProtected?: boolean) =>
    fetcher(path, init, isProtected),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: (s: string) => canFor(s) }));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...real,
    useCurrentUserPermissions: () => ({
      capabilities: real.buildCapabilities(
        ["read-content-releases", "manage-background-jobs"].filter(slug =>
          canFor(slug)
        ),
        false,
        undefined
      ),
    }),
  };
});
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<object>()),
  toast,
}));

const NOW = new Date("2026-12-07T11:40:00.000Z");
const LAST_PASS = "2026-12-07T10:58:00.000Z";

/** The read answers `answer`; a pass answers `pass`. */
function serverAnswers(
  answer: () => unknown,
  pass: () => Promise<unknown> = async () => ({
    message: "Background job pass completed.",
    item: { claimed: 4, done: 4, failed: 0, retried: 0, unrecorded: 0 },
  })
): void {
  fetcher.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.startsWith("/scheduled-work")) return answer();
    if (path === "/jobs/run" && init?.method === "POST") return pass();
    throw new Error(`unexpected request ${path}`);
  });
}

const late = {
  access: "manage",
  level: "late",
  lastPassStartedAt: LAST_PASS,
  missedReleases: 0,
};
const neverRan = {
  access: "manage",
  level: "not-running",
  lastPassStartedAt: null,
  missedReleases: 2,
};
const none = {
  access: "manage",
  level: "none",
  lastPassStartedAt: LAST_PASS,
  missedReleases: 0,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fetcher.mockReset();
  canFor.mockReset();
  canFor.mockImplementation(() => true);
  toast.loading.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("the notice", () => {
  it("says scheduled work is late, when it last ran, and offers Run now and the setup guide", async () => {
    serverAnswers(() => late);
    render(<ScheduledWorkNotice />);

    const notice = await screen.findByRole("status", {
      name: "Scheduled work is late",
    });
    expect(notice).toHaveTextContent(
      "Nothing has run the queue for 42 minutes, and jobs have waited longer than 15 minutes."
    );
    expect(notice).toHaveTextContent(
      /Last ran 42 minutes ago, at \d\d:\d\d( [AP]M)?\./
    );
    expect(
      within(notice).getByRole("button", { name: "Run now" })
    ).toBeInTheDocument();
    const guide = within(notice).getByRole("link", { name: /^Setup guide/ });
    expect(guide).toHaveAttribute(
      "href",
      "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops"
    );
    expect(guide).toHaveAttribute("target", "_blank");
    expect(notice).toHaveTextContent(
      "Vercel Cron, a cron line on your server, or a worker"
    );
    // Nothing closes it while it lasts.
    expect(within(notice).getAllByRole("button")).toHaveLength(1);
    // The read asked about the whole site, not a document.
    expect(fetcher).toHaveBeenCalledWith("/scheduled-work", {}, true);
  });

  it("says a release was missed, and that the queue never ran, at the problem level", async () => {
    serverAnswers(() => neverRan);
    render(<ScheduledWorkNotice />);

    const notice = await screen.findByRole("status", {
      name: "Scheduled work isn’t running: a scheduled release was missed",
    });
    expect(notice).toHaveTextContent(
      "2 scheduled releases have missed their time, and nothing has ever run the queue on this site."
    );
    expect(notice).toHaveTextContent("Never ran.");
    expect(notice).toHaveAttribute("data-slot", "alert.destructive");
  });

  it("shows nothing while the server reports nothing, as it always does under next dev", async () => {
    serverAnswers(() => none);
    render(<ScheduledWorkNotice />);
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("scheduled-work-notice")).toBeNull();
  });

  it("shows nothing to a release reader, whose answer carries no way to fix it", async () => {
    canFor.mockImplementation(s => s === "read-content-releases");
    serverAnswers(() => ({ access: "releases", level: "not-running" }));
    render(<ScheduledWorkNotice />);
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("scheduled-work-notice")).toBeNull();
  });

  it("goes away by itself when a later read finds scheduled work running", async () => {
    let answer: unknown = late;
    serverAnswers(() => answer);
    const queryClient = createTestQueryClient();
    render(<ScheduledWorkNotice />, { queryClient });
    await screen.findByTestId("scheduled-work-notice");

    answer = none;
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["scheduled-work"] })
    );
    await waitFor(() =>
      expect(screen.queryByTestId("scheduled-work-notice")).toBeNull()
    );
  });
});

describe("Run now", () => {
  it("runs one pass however often it is pressed, says it is running, then what it did, and the notice clears", async () => {
    let answer: unknown = late;
    let finishPass: (value: unknown) => void = () => {};
    serverAnswers(
      () => answer,
      () =>
        new Promise(resolve => {
          finishPass = resolve;
        })
    );
    const user = userEvent.setup();
    render(
      <main>
        <h1>Background Jobs</h1>
        <ScheduledWorkNotice />
      </main>
    );
    const button = await screen.findByRole("button", { name: "Run now" });

    await user.click(button);
    const running = screen.getByRole("button", { name: "Running…" });
    // Kept focusable and in place, marked unavailable.
    expect(running).toHaveAttribute("aria-disabled", "true");
    expect(running).not.toBeDisabled();
    expect(toast.loading).toHaveBeenCalledWith(
      "Running scheduled work…",
      expect.anything()
    );
    await user.click(running);
    await user.click(running);
    const passes = () =>
      fetcher.mock.calls.filter(([path]) => path === "/jobs/run");
    expect(passes()).toHaveLength(1);
    expect(passes()[0]).toEqual(["/jobs/run", { method: "POST" }, true]);

    answer = none;
    await act(async () => {
      finishPass({
        message: "Background job pass completed.",
        item: { claimed: 4, done: 4, failed: 0, retried: 0, unrecorded: 0 },
      });
    });

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Scheduled work ran", {
        id: expect.any(String),
        description: "4 jobs ran. The warning is gone.",
      })
    );
    expect(screen.queryByTestId("scheduled-work-notice")).toBeNull();
    // Focus is not lost with the button that went with the notice.
    expect(
      screen.getByRole("heading", { name: "Background Jobs" })
    ).toHaveFocus();
  });

  it("says the warning stays when the pass left work waiting", async () => {
    serverAnswers(() => late);
    const user = userEvent.setup();
    render(<ScheduledWorkNotice />);
    await user.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Scheduled work ran", {
        id: expect.any(String),
        description:
          "4 jobs ran. Some work is still waiting, so the warning stays.",
      })
    );
    expect(screen.getByTestId("scheduled-work-notice")).toBeInTheDocument();
  });

  it("says a refused pass was not run, and offers it again", async () => {
    serverAnswers(
      () => late,
      async () => {
        throw Object.assign(new Error("You may not do that."), {
          status: 403,
        });
      }
    );
    const user = userEvent.setup();
    render(<ScheduledWorkNotice />);
    await user.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Scheduled work could not be run",
        { id: expect.any(String), description: "You may not do that." }
      )
    );
    expect(screen.getByRole("button", { name: "Run now" })).not.toHaveAttribute(
      "aria-disabled"
    );
  });
});

describe("Run now's outcome and focus", () => {
  it("is told from the answers read again after the pass, not from one kept for a screen no longer open", async () => {
    let answer: unknown = late;
    serverAnswers(() => answer);
    // Kept after its screen closed: a document's answer still saying it is
    // held up, which nothing on this screen reads again.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    queryClient.setQueryData(
      [
        "scheduled-work",
        "read",
        { scopeKind: "collection", scopeSlug: "posts", entryId: "e1" },
      ],
      {
        access: "document",
        document: {
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: "e1",
        },
        delayed: true,
      }
    );
    const user = userEvent.setup();
    render(<ScheduledWorkNotice />, { queryClient });
    const button = await screen.findByRole("button", { name: "Run now" });

    answer = none;
    await user.click(button);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Scheduled work ran", {
        id: expect.any(String),
        description: "4 jobs ran. The warning is gone.",
      })
    );
  });

  it("leaves focus where the person moved it while the pass ran", async () => {
    let answer: unknown = late;
    let finishPass: (value: unknown) => void = () => {};
    serverAnswers(
      () => answer,
      () =>
        new Promise(resolve => {
          finishPass = resolve;
        })
    );
    const queryClient = createTestQueryClient();
    const user = userEvent.setup();
    render(
      <main>
        <h1>Background Jobs</h1>
        <ScheduledWorkNotice />
        <button type="button">Elsewhere</button>
      </main>,
      { queryClient }
    );
    await user.click(await screen.findByRole("button", { name: "Run now" }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    await user.click(elsewhere);

    // A scheduler clears the warning while this pass is still on its way,
    // so the button goes before its pass answers.
    answer = none;
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["scheduled-work"] })
    );
    await waitFor(() =>
      expect(screen.queryByTestId("scheduled-work-notice")).toBeNull()
    );
    await act(async () => {
      finishPass({
        message: "Background job pass completed.",
        item: { claimed: 1, done: 1, failed: 0, retried: 0, unrecorded: 0 },
      });
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await act(async () => {});
    expect(elsewhere).toHaveFocus();
  });
});
