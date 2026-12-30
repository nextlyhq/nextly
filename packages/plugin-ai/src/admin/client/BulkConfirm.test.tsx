// @vitest-environment jsdom

/**
 * The question before a job: nothing starts until Start, which sends back the
 * very estimate shown; the approved lines; the warning over a budget, with its
 * amounts or without them; and a job that can't start for want of a price. In
 * both modes' tokens.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  writePluginRoute: vi.fn(),
}));

import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import type { JobEstimate } from "../contract";

import { estimate, job, left, TASK, WORDS } from "./__tests__/bulk";
import {
  expectThemeColours,
  MODES,
  renderIn,
  type Mode,
} from "./__tests__/theme";
import { AIBulkConfirm } from "./BulkConfirm";

const write = vi.mocked(writePluginRoute);
const target = { collection: "media", field: "alt" };
const entries = Array.from({ length: 214 }, (_, at) => String(at));

/** Opens the dialog over a route that estimates `answer` and starts `job-1`. */
function open(
  answer: Partial<JobEstimate> = {},
  start: () => Promise<unknown> = () => Promise.resolve({ item: job() }),
  mode: Mode = "light"
) {
  write.mockImplementation((({ path }: { path: string }) =>
    path === "/bulk/estimate"
      ? Promise.resolve(estimate(answer))
      : start()) as never);
  const onStarted = vi.fn();
  const onClose = vi.fn();
  renderIn(
    mode,
    <AIBulkConfirm
      task={TASK}
      target={target}
      entries={entries}
      words={WORDS}
      onStarted={onStarted}
      onClose={onClose}
    />
  );
  return { onStarted, onClose };
}

const startButton = () => screen.getByRole("button", { name: /^Start/ });
/** The value beside a line's name. */
const valueOf = async (name: string | RegExp) =>
  (await screen.findByText(name)).nextElementSibling?.textContent;
const sentTo = (path: string) =>
  write.mock.calls.filter(([sent]) => sent.path === path);

beforeEach(() => {
  write.mockReset();
});

describe("the question before a job over many entries", () => {
  it("shows what it will do and cost, as approved, and starts nothing by itself", async () => {
    open();
    const dialog = screen.getByRole("dialog", {
      name: "Write alt text for 214 images?",
    });
    expect(dialog.textContent).toContain(
      "Results wait for review as suggestions. Nothing is published."
    );
    expect(await valueOf("Images")).toBe("214");
    expect(await valueOf("Already have a saved result")).toBe("38 · no cost");
    expect(await valueOf("To send to OpenAI (Vision, gpt-5.1-mini)")).toBe(
      "176"
    );
    expect(await valueOf("Estimated cost")).toBe("$0.74");
    expect(await valueOf("Site budget")).toBe("$7.60 left of $20.00");
    expect(await valueOf("Your budget")).toBe("none set");
    expect(await valueOf("Alt text budget")).toBe("none set");
    expect(screen.queryByText(/This is more than/)).toBeNull();
    expect(dialog.textContent).toContain(
      "takes the place of a suggestion already waiting for the same field, whoever it was made for"
    );
    expect(sentTo("/bulk/jobs")).toHaveLength(0);
  });

  it("says it is working the cost out, and can't be started before it is known", () => {
    write.mockReturnValue(new Promise(() => undefined));
    renderIn(
      "light",
      <AIBulkConfirm
        task={TASK}
        target={target}
        entries={entries}
        words={WORDS}
        onStarted={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole("status").textContent).toContain("Working out");
    expect(startButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(startButton());
    expect(sentTo("/bulk/jobs")).toHaveLength(0);
  });

  it("starts the job shown, once, however often Start is pressed", async () => {
    const { onStarted, onClose } = open();
    await screen.findByText("Estimated cost");
    fireEvent.click(startButton());
    fireEvent.click(startButton());
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith("job-1"));
    expect(sentTo("/bulk/jobs").map(([sent]) => sent.body)).toEqual([
      { task: TASK, target, entries, confirm: "the-estimate" },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("warns where a budget has less left, and may be started all the same", async () => {
    open({
      costMicroUsd: 9_000_000,
      budgets: [left("site", { over: true }), left("person"), left("task")],
      overBudget: "site",
    });
    expect(
      await screen.findByText(
        "This is more than the site budget has left ($7.60 of $20.00). It will pause when the budget runs out, keeping what’s done."
      )
    ).toBeTruthy();
    expect(startButton().getAttribute("aria-disabled")).toBeNull();
  });

  it("says only whether a budget has enough, where its amounts aren't told", async () => {
    const untold = { limitMicroUsd: null, leftMicroUsd: null };
    open({
      budgets: [
        left("site", { ...untold, over: true }),
        left("person"),
        left("task", untold),
      ],
      overBudget: "site",
    });
    expect(await valueOf("Site budget")).toBe("less left than this may cost");
    expect(await valueOf("Alt text budget")).toBe("enough left");
    expect(await valueOf("Your budget")).toBe("$7.60 left of $20.00");
    const warning = screen.getByText(/This is more than/).textContent;
    expect(warning).toContain("the site budget has left. It will pause");
    expect(warning).not.toContain("$");
  });

  it("can't start without a price where a budget applies, and says what is missing", async () => {
    open({ costMicroUsd: null });
    expect(await valueOf("Estimated cost")).toBe(
      "not known · the model has no price"
    );
    expect(screen.getByText(/the model needs a price/)).toBeTruthy();
    fireEvent.click(startButton());
    expect(sentTo("/bulk/jobs")).toHaveLength(0);
  });

  it("tells of entries that can't have a result, and of those not looked at", async () => {
    open({ cannotRun: 3, notLooked: 20 });
    expect(await valueOf("Can’t have a result")).toBe("3 · no cost");
    expect(await valueOf("Of these, not looked at yet")).toBe(
      "20 · counted as paid"
    );
  });

  it("shows why a start was refused, stays open, and estimates again", async () => {
    const { onStarted, onClose } = open({}, () =>
      Promise.reject(new Error("This isn't the job that was estimated."))
    );
    await screen.findByText("Estimated cost");
    fireEvent.click(startButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("isn't the job that was estimated");
    expect(onStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Estimate again" }));
    await waitFor(() => expect(sentTo("/bulk/estimate")).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(MODES)("takes its colours from the theme in %s", async mode => {
    open({ overBudget: "site", budgets: [left("site")] }, undefined, mode);
    await screen.findByText("Estimated cost");
    const dialog = screen.getByRole("dialog");
    expectThemeColours(dialog);
    expect(within(dialog).getAllByRole("button").length).toBeGreaterThan(1);
  });
});
