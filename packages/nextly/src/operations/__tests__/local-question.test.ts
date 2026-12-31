/**
 * A run on this machine asking its own question before it writes (`run/cli-local-question`):
 * asked only where the plan holds something to ask about, answered by `--yes`, refused naming
 * `--yes` where nobody can be asked, and ended with nothing written on a no or Ctrl-C.
 */
import { describe, expect, it } from "vitest";

import {
  INTERRUPTED,
  type TerminalAnswer,
} from "../../cli/site-questions/index";
import type { OperationLocalQuestion, OperationPlan } from "../definition";
import {
  askBeforeLocalRun,
  type LocalAskDeps,
  type LocalAskFacts,
} from "../run/cli-local-question";

const PLAN: OperationPlan = {
  id: "0190a000-0000-7000-8000-000000000000",
  fingerprint: "sha256:0",
  level: "change",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  steps: ["Write the record"],
  triggers: [],
  target: {},
};

const ASKS: OperationLocalQuestion = {
  question: "Write the record?",
  ifNo: "Change nothing, then run it again.",
};

/** An operation asking `ASKS` wherever its plan holds a step. */
const OPERATION = {
  command: ["schema", "record"],
  localQuestion: (plan: Pick<OperationPlan, "steps" | "target">) =>
    plan.steps.length === 0 ? undefined : ASKS,
};

/** A person at their own terminal, unless `facts` says otherwise. */
const AT_TERMINAL: LocalAskFacts = {
  canPrompt: true,
  localAgent: null,
  json: false,
};

/** Deps answering `answer`, keeping what was asked and written. */
function deps(
  answer: TerminalAnswer,
  facts: Partial<LocalAskFacts> = {}
): LocalAskDeps & { asked: string[]; written: string[] } {
  const asked: string[] = [];
  const written: string[] = [];
  return {
    asked,
    written,
    facts: { ...AT_TERMINAL, ...facts },
    answer: question => {
      asked.push(question);
      return Promise.resolve(answer);
    },
    write: line => {
      written.push(line);
    },
  };
}

describe("a run's own question on this machine", () => {
  it("asks nothing of an operation that declares no question", async () => {
    const d = deps("n");
    await expect(
      askBeforeLocalRun({ command: ["schema", "pull"] }, PLAN, false, d)
    ).resolves.toEqual({ go: true });
    expect(d.asked).toEqual([]);
  });

  it("asks nothing where the plan holds nothing to ask about", async () => {
    const d = deps("n");
    await expect(
      askBeforeLocalRun(OPERATION, { ...PLAN, steps: [] }, false, d)
    ).resolves.toEqual({ go: true });
    expect(d.asked).toEqual([]);
  });

  it("goes on with --yes, asking nothing", async () => {
    const d = deps("n", { canPrompt: false });
    await expect(askBeforeLocalRun(OPERATION, PLAN, true, d)).resolves.toEqual({
      go: true,
    });
    expect(d.asked).toEqual([]);
  });

  it("shows the plan, then asks, and goes on at y", async () => {
    const d = deps("y");
    await expect(askBeforeLocalRun(OPERATION, PLAN, false, d)).resolves.toEqual(
      {
        go: true,
      }
    );
    expect(d.written.join("\n")).toContain("Write the record");
    expect(d.asked).toEqual(["Write the record? [y/N] "]);
  });

  for (const answer of ["n", "", null]) {
    it(`ends with nothing written at ${JSON.stringify(answer)}, saying what to do instead: exit 2`, async () => {
      const ended = await askBeforeLocalRun(
        OPERATION,
        PLAN,
        false,
        deps(answer)
      );
      expect(ended).toMatchObject({ go: false, exitCode: 2 });
      expect(ended.go === false && ended.error?.code).toBe("RUN_DECLINED");
      expect(ended.go === false && ended.error?.next).toBe(ASKS.ifNo);
    });
  }

  it("ends at Ctrl-C with 130 and no error", async () => {
    await expect(
      askBeforeLocalRun(OPERATION, PLAN, false, deps(INTERRUPTED))
    ).resolves.toEqual({ go: false, exitCode: 130 });
  });

  for (const [why, facts] of [
    ["--json", { json: true }],
    ["no terminal to ask", { canPrompt: false }],
    ["a coding agent running it", { localAgent: "claude-code" }],
  ] as const) {
    it(`refuses with ${why} and no --yes, asking nothing and naming --yes: exit 2`, async () => {
      const d = deps("y", facts);
      const ended = await askBeforeLocalRun(OPERATION, PLAN, false, d);
      expect(ended).toMatchObject({ go: false, exitCode: 2 });
      expect(ended.go === false && ended.error?.code).toBe(
        "RUN_CONFIRMATION_REQUIRED"
      );
      expect(ended.go === false && ended.error?.next).toContain("--yes");
      expect(d.asked).toEqual([]);
    });
  }
});
