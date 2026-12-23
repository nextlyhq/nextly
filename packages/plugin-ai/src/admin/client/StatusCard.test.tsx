// @vitest-environment jsdom

/**
 * The status and Test my key: what the status says from the providers and
 * the last test; the button busy while a test runs, focusable throughout;
 * focus on the status heading and one polite sentence when it ends; and each
 * line of the results with its hidden word, time, cost, plain message, code
 * and what to do.
 */
import type { AIKeyTestCheck } from "nextly/ai-contract";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  orderedChecks,
  StatusCard,
  statusWords,
  testSummary,
  type FinishedTest,
  type KeyTestOutcome,
  type StatusFacts,
} from "./StatusCard";

const FACTS: StatusFacts = {
  providers: 2,
  rolesWithModel: 4,
  waitingFor: null,
  unreadable: null,
};
const nameOf = (id: string) =>
  ({ openai: "OpenAI", anthropic: "Anthropic" })[id] ?? id;
const AT = new Date(2026, 10, 20, 10, 2);

function check(overrides: Partial<AIKeyTestCheck>): AIKeyTestCheck {
  return {
    kind: "role",
    provider: "openai",
    role: "fast",
    fallback: false,
    model: "gpt-5-mini",
    result: "passed",
    message: "Answered.",
    code: null,
    docs: null,
    ms: 600,
    costMicroUsd: 100,
    ...overrides,
  };
}

const PASSED = [
  check({
    kind: "provider",
    role: null,
    model: null,
    ms: null,
    costMicroUsd: null,
  }),
  check({}),
  check({
    role: "image",
    result: "not-tested",
    ms: null,
    costMicroUsd: null,
    message: "No model, so nothing to test.",
  }),
];
const FAILED = [
  check({
    kind: "provider",
    provider: "anthropic",
    role: null,
    model: null,
    result: "failed",
    message: "The saved key can’t be read. Enter the key again.",
    code: "AI_KEY_UNREADABLE",
    docs: "https://nextlyhq.com/docs/errors/AI_KEY_UNREADABLE",
    ms: null,
    costMicroUsd: null,
  }),
  check({}),
];

// The day is read from the clock: the tests' report was made "today".
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AT });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("what the status says", () => {
  it("says a report kept from an earlier day is from that day, not today", () => {
    vi.setSystemTime(new Date(2026, 10, 21, 9, 0));
    expect(statusWords(FACTS, { checks: PASSED, at: AT }, nameOf).meta).toBe(
      "2 providers · 4 of 5 roles have a model · tested on 20 November at 10:02"
    );
    expect(testSummary({ checks: PASSED, at: AT })).toBe(
      "Test my key, 20 November at 10:02: 2 passed · 1 not tested · under $0.01 estimated"
    );
  });

  it("gives a failure's own reason where the key isn't what failed", () => {
    const vision = [
      check({
        role: "vision",
        result: "failed",
        code: "AI_VISION_UNSUPPORTED",
        message: "This model can’t read images. Choose one that can.",
        ms: null,
        costMicroUsd: null,
      }),
    ];
    expect(statusWords(FACTS, { checks: vision, at: AT }, nameOf).meta).toBe(
      "This model can’t read images. Choose one that can."
    );
  });

  it("says AI is set up and not tested yet, with how many providers and roles", () => {
    expect(statusWords(FACTS, null, nameOf)).toEqual({
      tone: "quiet",
      title: "AI is set up",
      meta: "2 providers · 4 of 5 roles have a model · not tested yet",
    });
  });

  it("doesn't say AI works when the test passed nothing: every check not tested, or none", () => {
    const untested = [
      check({
        kind: "provider",
        role: null,
        model: null,
        result: "not-tested",
      }),
    ];
    for (const checks of [untested, []]) {
      const words = statusWords(FACTS, { checks, at: AT }, nameOf);
      expect(words.title).toBe("AI is set up");
      expect(words.tone).toBe("quiet");
      expect(words.meta).toBe(
        "2 providers · 4 of 5 roles have a model · nothing could be tested: give a role a model, then press Test my key"
      );
    }
  });

  it("says AI works once a test passed, with when", () => {
    const words = statusWords(FACTS, { checks: PASSED, at: AT }, nameOf);
    expect(words.title).toBe("AI is set up and working");
    expect(words.meta).toBe(
      "2 providers · 4 of 5 roles have a model · tested today at 10:02"
    );
  });

  it("says how many checks failed and which provider's tasks are refused", () => {
    expect(statusWords(FACTS, { checks: FAILED, at: AT }, nameOf)).toEqual({
      tone: "problem",
      title: "AI isn’t working: 1 check failed",
      meta: "Tasks that use Anthropic are refused until its key works.",
    });
  });

  it("says a used-up budget, not the key, when that is why a check failed", () => {
    const refused = [
      check({
        result: "failed",
        code: "AI_BUDGET_USED_UP",
        message: "The budget is used up.",
        ms: null,
        costMicroUsd: null,
      }),
    ];
    expect(statusWords(FACTS, { checks: refused, at: AT }, nameOf)).toEqual({
      tone: "problem",
      title: "AI isn’t working: a budget is used up",
      meta: "Test my key counts against the budgets too. Raise the budget in Settings › AI › Usage, then test again.",
    });
  });

  it("says which variable to set while a provider has no key anywhere", () => {
    expect(
      statusWords({ ...FACTS, waitingFor: "OPENAI_API_KEY" }, null, nameOf).meta
    ).toBe(
      "Set OPENAI_API_KEY where the site is deployed, then restart the site and press Test my key."
    );
  });

  it("says AI isn't working while a saved key can't be read", () => {
    expect(
      statusWords({ ...FACTS, unreadable: "Anthropic" }, null, nameOf).title
    ).toBe("AI isn’t working");
  });
});

describe("the results' order and summary", () => {
  it("lists providers first, then roles in their order, each fallback after its role", () => {
    const shuffled = [
      check({ role: "writer", fallback: true }),
      check({ role: "vision" }),
      check({ kind: "provider", role: null }),
      check({ role: "writer" }),
    ];
    expect(
      orderedChecks(shuffled).map(
        each => `${each.kind}:${each.role}:${each.fallback}`
      )
    ).toEqual([
      "provider:null:false",
      "role:writer:false",
      "role:writer:true",
      "role:vision:false",
    ]);
  });

  it("sums a passing test with its cost, and a failing one by its failures first", () => {
    expect(testSummary({ checks: PASSED, at: AT })).toBe(
      "Test my key, today at 10:02: 2 passed · 1 not tested · under $0.01 estimated"
    );
    expect(testSummary({ checks: FAILED, at: AT })).toBe(
      "Test my key, today at 10:02: 1 failed · 1 passed · 0 not tested"
    );
  });
});

/** The card as the page holds it: the last finished test kept in state. */
function Harness({
  runTest,
  onEnterKeyAgain = () => {},
}: {
  runTest: () => Promise<KeyTestOutcome>;
  onEnterKeyAgain?: (provider: string) => void;
}) {
  const [test, setTest] = useState<FinishedTest | null>(null);
  return (
    <StatusCard
      facts={FACTS}
      nameOf={nameOf}
      runTest={runTest}
      test={test}
      onTested={setTest}
      onEnterKeyAgain={onEnterKeyAgain}
    />
  );
}

describe("Test my key", () => {
  it("stays focusable and says it is busy while a test runs, then focuses the status and says the result once", async () => {
    let finish: (outcome: KeyTestOutcome) => void = () => {};
    const runTest = vi.fn(
      () => new Promise<KeyTestOutcome>(resolve => (finish = resolve))
    );
    render(<Harness runTest={runTest} />);
    const button = screen.getByRole("button", { name: "Test my key" });
    fireEvent.click(button);

    const busy = screen.getByRole("button", { name: "Testing…" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    // A second press while it runs asks nothing.
    fireEvent.click(busy);
    expect(runTest).toHaveBeenCalledTimes(1);

    await act(async () => finish({ checks: PASSED }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "AI is set up and working" })
      )
    );
    expect(screen.getByRole("status").textContent).toBe(
      "2 checks passed. 1 not tested."
    );
    // Results stay folded when nothing failed.
    expect(
      screen
        .getByRole("button", { name: "Show results" })
        .getAttribute("aria-expanded")
    ).toBe("false");
  });

  it("publishes no report the settings changed under, checked as it is published", async () => {
    render(
      <Harness
        runTest={() =>
          Promise.resolve({ checks: PASSED, stillCurrent: () => false })
        }
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    // Shown under the button and announced alike.
    expect(
      await screen.findAllByText(
        "The settings changed while the test ran. Press Test my key again."
      )
    ).toHaveLength(2);
    expect(
      screen.queryByRole("heading", { name: "AI is set up and working" })
    ).toBeNull();
  });

  it("clears the announcement as each test starts, so a second like result is announced again", async () => {
    let finish: (outcome: KeyTestOutcome) => void = () => {};
    const runTest = vi.fn(
      () => new Promise<KeyTestOutcome>(resolve => (finish = resolve))
    );
    render(<Harness runTest={runTest} />);
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    await act(async () => finish({ checks: PASSED }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "2 checks passed. 1 not tested."
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("opens the results when a check failed, each line with its hidden word, message, code and what to do", async () => {
    const onEnterKeyAgain = vi.fn();
    render(
      <Harness
        runTest={() => Promise.resolve({ checks: FAILED })}
        onEnterKeyAgain={onEnterKeyAgain}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));

    const toggle = await screen.findByRole("button", { name: "Hide results" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe("ai-test-results");
    const results = document.getElementById("ai-test-results");
    expect(results?.textContent).toContain("Failed: Anthropic key");
    expect(results?.textContent).toContain(
      "Passed: Fast gpt-5-mini · OpenAI · 0.6 s · $0.0001"
    );
    expect(results?.textContent).toContain(
      "The saved key can’t be read. Enter the key again.AI_KEY_UNREADABLE"
    );
    expect(
      screen
        .getByRole("link", { name: "What to do (AI_KEY_UNREADABLE)" })
        .getAttribute("href")
    ).toBe("https://nextlyhq.com/docs/errors/AI_KEY_UNREADABLE");
    fireEvent.click(
      screen.getByRole("button", { name: "Enter the key again" })
    );
    expect(onEnterKeyAgain).toHaveBeenCalledWith("anthropic");
    expect(screen.getByRole("status").textContent).toBe(
      "1 check failed. 1 passed."
    );
  });

  it("leaves the status as it was when the test request itself failed, saying why", async () => {
    render(
      <Harness
        runTest={() => Promise.resolve({ refused: "The test couldn’t run." })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Test my key" })).toBeTruthy()
    );
    expect(screen.getByRole("heading", { name: "AI is set up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /results/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "The test couldn’t run."
    );
  });
});
