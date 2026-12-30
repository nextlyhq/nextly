// @vitest-environment jsdom

/**
 * A job's card in each state it can be in, with only the buttons that state
 * and the reader's rights leave; and the panel that watches one: moved along
 * by whoever may steer it, only read by anyone else, and asked about no more
 * once it is paused or over. In both modes' tokens.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  usePluginRoute: vi.fn(),
  readPluginRoute: vi.fn(),
  writePluginRoute: vi.fn(),
  navigateTo: vi.fn(),
}));

import {
  navigateTo,
  readPluginRoute,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import type { JobDetail } from "../contract";

import { doneJob, job, TASK, WORDS } from "./__tests__/bulk";
import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { AIBulkJobPanel, JobCard } from "./BulkJob";
import { LOOK_AGAIN_MS } from "./use-bulk-job";

const read = vi.mocked(readPluginRoute);
const write = vi.mocked(writePluginRoute);

const BUDGET_PAUSE = {
  code: "site_budget_used_up",
  text: "November 2026's site budget is used up. Resume it from 1 December 2026, or after the budget is raised.",
};

function card(over: Partial<JobDetail> | JobDetail = {}) {
  const props = {
    job: job(over),
    words: WORDS,
    onSteer: vi.fn(() => Promise.resolve<string | null>(null)),
    onReview: vi.fn(),
    onDismiss: vi.fn(),
  };
  render(<JobCard {...props} />);
  return props;
}

const title = () => screen.getByRole("heading", { level: 2 }).textContent;
const buttons = () =>
  screen.queryAllByRole("button").map(each => each.textContent);
const figures = () =>
  screen
    .getAllByRole("listitem")
    .slice(0, 4)
    .map(each => each.textContent);

describe("a job's card", () => {
  it("shows a job under way: what is done, failed and left, and its cost so far", () => {
    card();
    expect(title()).toBe("Writing alt text for 214 images");
    expect(figures()).toEqual([
      "120 done",
      "2 failed",
      "92 left",
      "$0.41 so far (estimated)",
    ]);
    const bar = screen.getByRole("progressbar", {
      name: "122 of 214 images through",
    });
    expect(bar.getAttribute("aria-valuenow")).toBe("122");
    expect(bar.getAttribute("aria-valuemax")).toBe("214");
    expect(screen.getByText(/You can leave this page/)).toBeTruthy();
    expect(buttons()).toEqual(["Why 2 failed", "Cancel"]);
  });

  it("says when it waits for another job", () => {
    card({ state: "queued", waitsForTurn: true, failed: 0, failures: [] });
    expect(title()).toBe("Waiting: writing alt text for 214 images");
    expect(screen.getByText(/Another job of this kind is first/)).toBeTruthy();
  });

  it("offers no second cancel while it stops", () => {
    card({ stopping: true, failed: 0, failures: [] });
    expect(title()).toBe("Stopping");
    expect(buttons()).toEqual([]);
  });

  it.each([
    [BUDGET_PAUSE, "November 2026's site budget is used up", "1 December 2026"],
    [
      {
        code: "provider_not_answering",
        text: "The provider isn't answering. What's done is kept. Resume to go on.",
      },
      "The provider isn't answering",
      "What's done is kept. Resume to go on.",
    ],
    [
      {
        code: "model_not_priced",
        text: "A budget applies, and the model has no price. Give it one in the AI settings, then resume.",
      },
      "A budget applies, and the model has no price",
      "Give it one in the AI settings",
    ],
  ])("says why it paused, and how it goes on (%#)", (pause, why, next) => {
    card({ state: "paused", pause });
    expect(title()).toBe(`Paused: ${why}`);
    expect(screen.getByText(new RegExp(next))).toBeTruthy();
    expect(screen.queryByText(/You can leave this page/)).toBeNull();
    expect(buttons()).toEqual(
      expect.arrayContaining(["Resume", "Cancel"]) as unknown
    );
    // Raising a budget is for whoever manages the settings.
    expect(buttons()).not.toContain("Raise budget");
  });

  it("offers to raise the budget to whoever may, on a budget's pause alone", () => {
    card({ state: "paused", pause: BUDGET_PAUSE, managesSettings: true });
    fireEvent.click(screen.getByRole("button", { name: "Raise budget" }));
    expect(navigateTo).toHaveBeenCalledWith("/admin/settings/ai/usage");
  });

  it("shows why a resume was refused, and moves to the title once it is taken", async () => {
    const props = card({ state: "paused", pause: BUDGET_PAUSE });
    props.onSteer.mockResolvedValueOnce("The budget is still used up.");
    const resume = screen.getByRole("button", { name: "Resume" });
    fireEvent.click(resume);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "still used up"
    );
    fireEvent.click(resume);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 2 })
      )
    );
    expect(props.onSteer).toHaveBeenCalledTimes(2);
  });

  it("asks before a cancel, saying what is kept and what isn't done", async () => {
    const props = card();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const dialog = screen.getByRole("dialog", { name: "Cancel this job?" });
    expect(dialog.textContent).toContain(
      "The 120 finished results are kept and wait for review. The 92 images left aren’t done."
    );
    expect(props.onSteer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep going" }));
    expect(props.onSteer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel job" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(props.onSteer).toHaveBeenCalledWith("cancel");
  });

  it("ends with what waits for review, what failed and why, and the whole cost", () => {
    const props = card(doneJob());
    expect(title()).toBe("Alt text is ready for review");
    expect(figures().slice(0, 3)).toEqual([
      "210 wait for your review",
      "4 failed",
      "$0.71 in all (estimated)",
    ]);
    expect(screen.queryByRole("progressbar")).toBeNull();
    const why = screen.getByRole("button", { name: "Why 4 failed" });
    expect(why.getAttribute("aria-expanded")).toBe("false");
    const reasons = document.getElementById(
      why.getAttribute("aria-controls") ?? ""
    );
    expect(reasons?.hidden).toBe(true);
    fireEvent.click(why);
    expect(why.getAttribute("aria-expanded")).toBe("true");
    expect(reasons?.hidden).toBe(false);
    expect(
      screen.getByText(/no place for the result/).parentElement?.textContent
    ).toContain("not charged");
    expect(
      screen.getByText(/didn't match the expected shape/).parentElement
        ?.textContent
    ).toContain("$0.0020");
    fireEvent.click(screen.getByRole("button", { name: "Review 210 results" }));
    expect(props.onReview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("doesn't call a job that made nothing ready for review", () => {
    card(doneJob({ done: 0, failed: 214, waitingForReview: 0 }));
    expect(title()).toBe("No alt text could be made");
    expect(buttons()).not.toContain("Review 0 results");
  });

  it("says a cancelled job kept what was finished", () => {
    card({ state: "cancelled" });
    expect(title()).toBe("Cancelled");
    expect(screen.getByText("What was finished is kept.")).toBeTruthy();
    expect(buttons()).toEqual([
      "Why 2 failed",
      "Review 120 results",
      "Dismiss",
    ]);
  });

  it("says why a job stopped, without the code a program reads", () => {
    card({
      state: "failed",
      error:
        "RUN_STARTER_NO_LONGER_STANDS: The person who started this run can no longer run it.",
    });
    expect(title()).toBe("Stopped: alt text isn’t finished");
    expect(
      screen.getByText(
        "The person who started this run can no longer run it."
      )
    ).toBeTruthy();
    expect(buttons()).toContain("Resume");
  });

  it("shows whoever may not steer it no button that would", () => {
    card({ state: "paused", pause: BUDGET_PAUSE, maySteer: false });
    expect(buttons()).not.toContain("Resume");
    expect(buttons()).not.toContain("Cancel");
  });

  it("says the job needs this page open where nothing runs background work", () => {
    card({ noRunner: "https://nextlyhq.com/docs/jobs" });
    expect(screen.getByText(/only while this page is open/)).toBeTruthy();
    expect(screen.queryByText(/You can leave this page/)).toBeNull();
    expect(
      screen.getByRole("link", { name: "How to set it up" }).getAttribute("href")
    ).toBe("https://nextlyhq.com/docs/jobs");
  });

  it("doesn't call a cost nobody knows nothing", () => {
    card({ unpriced: true, costMicroUsd: 0 });
    expect(figures()[3]).toBe("Cost not known: the model has no price");
  });

  it.each(MODES)("takes its colours from the theme in %s", mode => {
    for (const each of [
      job(),
      job({ state: "paused", pause: BUDGET_PAUSE }),
      doneJob(),
    ]) {
      const { container, unmount } = renderIn(
        mode,
        <JobCard
          job={each}
          words={WORDS}
          onSteer={() => Promise.resolve(null)}
        />
      );
      expectThemeColours(container);
      unmount();
    }
  });
});

describe("a task's panel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    read.mockReset();
    write.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Draws the panel over the jobs the list answers. */
  const panel = (jobs: JobDetail[], jobId?: string) => {
    vi.mocked(usePluginRoute).mockReturnValue({
      data: { items: jobs },
      pending: false,
      error: null,
      refetch: vi.fn(),
      fetching: false,
    } as never);
    return render(
      <AIBulkJobPanel task={TASK} words={WORDS} jobId={jobId ?? null} />
    );
  };
  const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
  const written = () => write.mock.calls.map(([sent]) => sent.path);

  it("draws nothing where the reader is shown no job", () => {
    expect(panel([]).container.textContent).toBe("");
  });

  it("moves a job along with each look for whoever may steer it, until it is over", async () => {
    read.mockResolvedValue(job());
    write
      .mockResolvedValueOnce({ item: job({ done: 150, left: 62 }) })
      .mockResolvedValue({ item: doneJob() });
    panel([job()]);
    await wait();
    expect(title()).toBe("Writing alt text for 214 images");
    expect(written()).toEqual([]);
    await wait(LOOK_AGAIN_MS);
    expect(written()).toEqual(["/bulk/jobs/job-1/advance"]);
    expect(figures()[0]).toBe("150 done");
    await wait(LOOK_AGAIN_MS);
    expect(title()).toBe("Alt text is ready for review");
    await wait(10 * LOOK_AGAIN_MS);
    expect(written()).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("only reads it for anyone else", async () => {
    read.mockResolvedValue(job({ maySteer: false }));
    panel([job()]);
    await wait();
    await wait(2 * LOOK_AGAIN_MS);
    expect(read).toHaveBeenCalledTimes(3);
    expect(written()).toEqual([]);
  });

  it("asks nothing while the page isn't in view, nor about a paused job", async () => {
    read.mockResolvedValue(job());
    const seen = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    panel([job()]);
    await wait(3 * LOOK_AGAIN_MS);
    expect(read).not.toHaveBeenCalled();
    seen.mockReturnValue("visible");
    read.mockResolvedValue(job({ state: "paused", pause: BUDGET_PAUSE }));
    await wait(LOOK_AGAIN_MS);
    expect(title()).toContain("Paused");
    await wait(5 * LOOK_AGAIN_MS);
    expect(read).toHaveBeenCalledTimes(1);
    expect(written()).toEqual([]);
    seen.mockRestore();
  });

  it("keeps the job as last seen when a look fails, and says so", async () => {
    read.mockResolvedValueOnce(job({ maySteer: false }));
    read.mockRejectedValueOnce(new Error("The site can't be reached."));
    panel([job()]);
    await wait();
    await wait(LOOK_AGAIN_MS);
    expect(title()).toBe("Writing alt text for 214 images");
    expect(screen.getByRole("alert").textContent).toContain("can't be reached");
  });

  it("shows the job under way before a newer one that waits, and stays away once dismissed", async () => {
    read.mockResolvedValue(doneJob());
    const { unmount } = panel([
      job({ id: "newer", state: "queued" }),
      job({ id: "job-1" }),
    ]);
    await wait();
    expect(read.mock.calls[0]?.[0].path).toBe("/bulk/jobs/job-1");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("heading")).toBeNull();
    unmount();
    // Put away for good, on this browser.
    expect(panel([doneJob()]).container.textContent).toBe("");
  });
});
