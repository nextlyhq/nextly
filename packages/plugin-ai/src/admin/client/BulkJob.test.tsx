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
import { LOOK_AGAIN_MS, STANDS_LOOK_MS } from "./use-bulk-job";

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
    // As a pass leaves one that found another in front of it.
    card({ state: "running", waitsForTurn: true });
    expect(title()).toBe("Waiting: writing alt text for 214 images");
    expect(screen.getByText(/Another job of this kind is first/)).toBeTruthy();
  });

  it("says that the job in front is paused, as both stand until somebody resumes it", () => {
    card({ state: "running", waitsForTurn: true, behindPaused: true });
    expect(screen.getByText(/The job in front of it is paused/)).toBeTruthy();
  });

  it("says that what ran it stopped, and offers to resume it", () => {
    const props = card({ state: "running", runnerStopped: true });
    expect(title()).toBe("Stopped: alt text isn’t finished");
    expect(screen.queryByText(/You can leave this page/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(props.onSteer).toHaveBeenCalledWith("resume");
    expect(buttons()).toContain("Cancel");
  });

  it("asks about a new price, says what the rest comes to, and resumes only by a button that names it", () => {
    card({
      state: "paused",
      pause: {
        code: "price_changed",
        text: "The price changed. An entry is estimated at $0.0061 now, and was at $0.0042. Resume to go on at the new price.",
      },
      newPrice: {
        entryMicroUsd: 6_100,
        wasMicroUsd: 4_200,
        leftMicroUsd: 561_200,
      },
    });
    expect(title()).toBe("Paused: The price changed");
    expect(
      screen.getByText(/at \$0\.0061 now, and was at \$0\.0042/)
    ).toBeTruthy();
    expect(
      screen.getByText("The rest comes to about $0.56 at the new price.")
    ).toBeTruthy();
    expect(buttons()).toContain("Resume at the new price");
    expect(buttons()).not.toContain("Resume");
  });

  it("doesn't put a figure on a rest whose cost nobody knows", () => {
    card({
      state: "paused",
      pause: {
        code: "price_changed",
        text: "The price changed: the model has none any more. Resume to go on at a cost nobody knows, or give it a price in the AI settings first.",
      },
      newPrice: { entryMicroUsd: null, wasMicroUsd: 4_200, leftMicroUsd: null },
    });
    expect(
      screen.getByText("Nobody can say what the rest will cost.")
    ).toBeTruthy();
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
    [
      {
        code: "entries_too_long",
        text: "Several entries need more than is left of November 2026's site budget. Raise it and resume, or just resume: the others go first, and one still too long fails.",
      },
      "Several entries need more than is left of November 2026's site budget",
      "the others go first",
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

  it.each([BUDGET_PAUSE.code, "entries_too_long"])(
    "offers to raise the budget to whoever may, on a budget's pause (%s)",
    code => {
      vi.mocked(navigateTo).mockClear();
      const pause = { ...BUDGET_PAUSE, code };
      card({ state: "paused", pause, managesSettings: true });
      fireEvent.click(screen.getByRole("button", { name: "Raise budget" }));
      expect(navigateTo).toHaveBeenCalledWith("/admin/settings/ai/usage");
    }
  );

  it("offers no budget to raise on a pause for another reason", () => {
    const pause = { code: "provider_not_answering", text: "It isn't." };
    card({ state: "paused", pause, managesSettings: true });
    expect(buttons()).not.toContain("Raise budget");
  });

  it("shows why a resume was refused, and moves to the title once it is taken", async () => {
    const props = card({ state: "paused", pause: BUDGET_PAUSE });
    props.onSteer.mockResolvedValueOnce("The budget is still used up.");
    const resume = screen.getByRole("button", { name: "Resume" });
    fireEvent.click(resume);
    expect(resume.textContent).toBe("Resuming…");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "still used up"
    );
    expect(resume.textContent).toBe("Resume");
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
      "The 120 finished results are kept and wait for review. The 92 images left aren’t done, but for one that may be under way."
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

  it("doesn't call it ready for review once all of it was decided on", () => {
    card(doneJob({ waitingForReview: 0 }));
    expect(title()).toBe("Alt text is done");
    expect(
      screen.getByText("Nothing of it waits for review any more.")
    ).toBeTruthy();
  });

  it("doesn't call somebody else's results the reader's to review", () => {
    card(doneJob({ startedByYou: false }));
    expect(figures()[0]).toBe("210 wait for review");
  });

  it("doesn't say an answer whose price nobody knows cost nothing", () => {
    const [none, some] = doneJob().failures;
    card(
      doneJob({
        failures: [
          { ...none, entries: 1, unpriced: 1 } as never,
          { ...some, unpriced: 1 } as never,
        ],
        unpriced: true,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Why 4 failed" }));
    const text = screen
      .getAllByRole("listitem")
      .map(each => each.textContent)
      .join("|");
    expect(text).toContain("cost not known");
    expect(text).toContain("$0.0020, and more at a cost not known");
    expect(text).not.toContain("not charged");
    expect(text).toContain(
      "$0.71 in all (estimated), without what had no price"
    );
  });

  it("says before a cancel how much of what is done waits for review still", () => {
    card({ state: "paused", pause: BUDGET_PAUSE, waitingForReview: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "The 120 finished results are kept; 1 still waits for review. The 92 images left aren’t done."
    );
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
      screen.getByText("The person who started this run can no longer run it.")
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
      screen
        .getByRole("link", { name: "How to set it up" })
        .getAttribute("href")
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
      job({ runnerStopped: true }),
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

  it("asks nothing while the page isn't in view, and seldom about a paused job, which it only reads", async () => {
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
    await wait(STANDS_LOOK_MS - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await wait(1 + 3 * STANDS_LOOK_MS);
    expect(read).toHaveBeenCalledTimes(5);
    expect(written()).toEqual([]);
    seen.mockRestore();
  });

  it.each<[string, Partial<JobDetail>]>([
    ["paused", { state: "paused", pause: BUDGET_PAUSE }],
    ["stopped", { state: "failed", error: "Gone." }],
  ])(
    "sees a %s job that was resumed elsewhere, and moves it along again",
    async (_state, stands) => {
      read.mockResolvedValue(job(stands));
      write.mockResolvedValue({ item: job() });
      panel([job(stands)]);
      await wait();
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      read.mockResolvedValue(job());
      await wait(STANDS_LOOK_MS);
      expect(title()).toBe("Writing alt text for 214 images");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
      expect(written()).toEqual([]);
      await wait(LOOK_AGAIN_MS);
      expect(written()).toEqual(["/bulk/jobs/job-1/advance"]);
    }
  );

  it("keeps the job as last seen when a look fails, and says so", async () => {
    read.mockResolvedValueOnce(job({ maySteer: false }));
    read.mockRejectedValueOnce(new Error("The site can't be reached."));
    panel([job()]);
    await wait();
    await wait(LOOK_AGAIN_MS);
    expect(title()).toBe("Writing alt text for 214 images");
    expect(screen.getByRole("alert").textContent).toContain("can't be reached");
  });

  /** Answers each job by its id, from what a case holds of it now. */
  const answerEach = (held: Record<string, JobDetail>) => {
    const idIn = (path: string) => path.split("/")[3] ?? "";
    read.mockImplementation((({ path }: { path: string }) =>
      Promise.resolve(held[idIn(path)])) as never);
    write.mockImplementation((({ path }: { path: string }) =>
      Promise.resolve({ item: held[idIn(path)] })) as never);
  };
  const EARLIER = "2026-11-12T09:00:00.000Z";
  /** A newer job as a pass leaves it behind another: running, and waiting. */
  const waiting = (over: Partial<JobDetail> = {}) =>
    job({ id: "newer", state: "running", waitsForTurn: true, ...over });

  const titles = () =>
    screen
      .queryAllByRole("heading", { level: 2 })
      .map(each => each.textContent);

  it("draws every job that isn't over and moves along the one in front, reading a newer one that waits behind it", async () => {
    const front = job({ startedAt: EARLIER });
    answerEach({ "job-1": front, newer: waiting() });
    panel([waiting(), front]);
    await wait();
    await wait(LOOK_AGAIN_MS);
    expect(written()).toEqual(["/bulk/jobs/job-1/advance"]);
    expect(titles()).toEqual([
      "Writing alt text for 214 images",
      "Waiting: writing alt text for 214 images",
    ]);
  });

  it("moves a job that waited once none is in front of it any more", async () => {
    const front = job({ startedAt: EARLIER });
    answerEach({ "job-1": front, newer: waiting() });
    const { rerender } = panel([waiting(), front]);
    await wait();
    const over = doneJob({ startedAt: EARLIER });
    answerEach({ "job-1": over, newer: waiting() });
    vi.mocked(usePluginRoute).mockReturnValue({
      data: { items: [waiting(), over] },
      pending: false,
      error: null,
      refetch: vi.fn(),
      fetching: false,
    } as never);
    rerender(<AIBulkJobPanel task={TASK} words={WORDS} />);
    await wait(LOOK_AGAIN_MS);
    expect(written()).toEqual(["/bulk/jobs/newer/advance"]);
  });

  it("draws a stopped job below a newer one that goes on, as the page is opened again too, until it is put away", async () => {
    const stopped = job({
      startedAt: EARLIER,
      state: "failed",
      error: "Gone.",
    });
    const newer = job({ id: "newer" });
    answerEach({ "job-1": stopped, newer });
    const both = [
      "Writing alt text for 214 images",
      "Stopped: alt text isn’t finished",
    ];
    for (let opened = 0; opened < 2; opened += 1) {
      const { unmount } = panel([newer, stopped]);
      await wait();
      expect(titles()).toEqual(both);
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      unmount();
    }
    panel([newer, stopped]);
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(titles()).toEqual([both[0]]);
  });

  it("draws a job whose runner stopped, though a newer one waits behind it", async () => {
    const stalled = job({ startedAt: EARLIER, runnerStopped: true });
    answerEach({ "job-1": stalled, newer: waiting() });
    panel([waiting(), stalled]);
    await wait();
    expect(titles()).toEqual([
      "Stopped: alt text isn’t finished",
      "Waiting: writing alt text for 214 images",
    ]);
  });

  it("draws a job that was put away and goes on again, and keeps several put away apart", async () => {
    const one = job({ id: "one", state: "failed", startedAt: EARLIER });
    const two = job({ id: "two", state: "failed" });
    answerEach({ one, two });
    const first = panel([two, one]);
    await wait();
    for (let left = 2; left > 0; left -= 1) {
      fireEvent.click(
        screen.getAllByRole("button", { name: "Dismiss" })[0] as HTMLElement
      );
      expect(titles()).toHaveLength(left - 1);
    }
    first.unmount();
    const second = panel([two, one]);
    expect(second.container.textContent).toBe("");
    second.unmount();
    // Resumed elsewhere, as from the command line.
    const again = job({ id: "one", startedAt: EARLIER });
    answerEach({ one: again, two });
    panel([two, again]);
    await wait();
    expect(titles()).toEqual(["Writing alt text for 214 images"]);
  });

  it("draws the job just started here at once, before the list has it, below a paused one that stays in reach", async () => {
    const front = job({
      startedAt: EARLIER,
      state: "paused",
      pause: BUDGET_PAUSE,
    });
    const own = waiting({ behindPaused: true });
    answerEach({ "job-1": front, newer: own });
    panel([front], "newer");
    await wait();
    expect(titles()).toEqual([
      "Paused: November 2026's site budget is used up",
      "Waiting: writing alt text for 214 images",
    ]);
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText(/The job in front of it is paused/)).toBeTruthy();
  });

  it("puts away a job just started here that ended before the list had it", async () => {
    read.mockResolvedValue(doneJob());
    panel([], "job-1");
    await wait();
    expect(titles()).toEqual(["Alt text is ready for review"]);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(titles()).toEqual([]);
  });

  /** Cancels the one job drawn, as a person does, and answers it when `answer` is called. */
  const cancelling = async () => {
    let answer: (sent: { item: JobDetail }) => void = () => undefined;
    write.mockReturnValueOnce(new Promise(done => (answer = done)) as never);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel job" }));
    await wait();
    return () => answer({ item: job({ state: "cancelled" }) });
  };

  it("keeps what a cancel answered though an older look is answered right after it", async () => {
    read.mockResolvedValue(job());
    let look: (sent: { item: JobDetail }) => void = () => undefined;
    write.mockReturnValueOnce(new Promise(done => (look = done)) as never);
    panel([job()]);
    await wait();
    await wait(LOOK_AGAIN_MS);
    const answer = await cancelling();
    await act(async () => {
      answer();
      look({ item: job({ done: 150, left: 62 }) });
      await Promise.resolve();
    });
    await wait();
    expect(title()).toBe("Cancelled");
  });

  it("no longer says that a look failed once a cancel answered the job", async () => {
    read.mockResolvedValueOnce(job());
    write.mockRejectedValueOnce(new Error("The site can't be reached."));
    panel([job()]);
    await wait();
    await wait(LOOK_AGAIN_MS);
    expect(screen.getByRole("alert").textContent).toContain("can't be reached");
    const answer = await cancelling();
    answer();
    await wait();
    expect(title()).toBe("Cancelled");
    expect(screen.queryByText(/can't be reached/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
  });

  it("reads the task's jobs again as one is first seen and as it ends, to find the next in front", async () => {
    read.mockResolvedValue(job());
    write.mockResolvedValue({ item: doneJob() });
    panel([job()]);
    const refetch = vi.mocked(usePluginRoute).mock.results[0]?.value
      .refetch as ReturnType<typeof vi.fn>;
    await wait();
    expect(refetch).toHaveBeenCalledTimes(1);
    await wait(LOOK_AGAIN_MS);
    expect(title()).toBe("Alt text is ready for review");
    expect(refetch).toHaveBeenCalledTimes(2);
    await wait(5 * LOOK_AGAIN_MS);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("resumes a job that asks about a new price at the price it showed", async () => {
    const newPrice = {
      entryMicroUsd: 6_100,
      wasMicroUsd: 4_200,
      leftMicroUsd: 561_200,
    };
    read.mockResolvedValue(
      job({
        state: "paused",
        pause: { code: "price_changed", text: "The price changed. Look." },
        newPrice,
      })
    );
    write.mockResolvedValue({ item: job() });
    panel([job()]);
    await wait();
    fireEvent.click(
      screen.getByRole("button", { name: "Resume at the new price" })
    );
    await wait();
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      path: "/bulk/jobs/job-1/resume",
      body: { entryMicroUsd: 6_100 },
    });
  });

  it("stays away once dismissed", async () => {
    read.mockResolvedValue(doneJob());
    const { unmount } = panel([doneJob()]);
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("heading")).toBeNull();
    unmount();
    // Put away for good, on this browser.
    expect(panel([doneJob()]).container.textContent).toBe("");
  });
});
