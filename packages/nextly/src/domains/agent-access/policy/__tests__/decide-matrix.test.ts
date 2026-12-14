/**
 * The policy's answer for every caller, environment, run level, AI access
 * level and lock, written out cell by cell: the table is the second,
 * independent statement of the rules, so a rule changed by accident moves a
 * cell and fails here.
 *
 * Every run here has no plan (no safety copy is asked about) and effects
 * that remove nothing and reach nothing outside; the safety copy, the
 * group and "can't be undone" have their own tests below.
 */
import { describe, expect, it } from "vitest";

import { AI_ACCESS_LEVELS } from "../../../ai/ai-contract";
import { RISK_LEVELS, type RiskLevel } from "../../../../operations/definition";
import type { AIAccessLevel } from "../../../ai/ai-contract";
import {
  BULK_NUMBER,
  POLICY_CALLERS,
  decide,
  type PolicyAnswer,
  type PolicyCaller,
  type PolicyEnvironment,
  type PolicyInput,
  type PolicyPlan,
} from "../policy";

/**
 * A cell's expected answer:
 * R run; P the approval page; OFF refused, AI access Off or locked;
 * CAP refused, above the level's cap; LOCAL refused, not a local database.
 */
type Cell = "R" | "P" | "OFF" | "CAP" | "LOCAL";

type Row = readonly [
  caller: PolicyCaller,
  environment: PolicyEnvironment,
  aiAccess: AIAccessLevel,
  locked: boolean,
  read: Cell,
  draft: Cell,
  change: Cell,
  critical: Cell,
];

const ENVIRONMENTS: readonly PolicyEnvironment[] = [
  "local",
  "staging",
  "production",
  "unknown",
];

// prettier-ignore
const TABLE: readonly Row[] = [
  // caller, environment, AI access, locked: read, draft, change, critical
  // local-cli
  ["local-cli", "local", "off", false, "R", "R", "R", "R"],
  ["local-cli", "local", "read-only", false, "R", "R", "R", "R"],
  ["local-cli", "local", "drafts", false, "R", "R", "R", "R"],
  ["local-cli", "local", "full", false, "R", "R", "R", "R"],
  ["local-cli", "local", "off", true, "R", "R", "R", "R"],
  ["local-cli", "local", "read-only", true, "R", "R", "R", "R"],
  ["local-cli", "local", "drafts", true, "R", "R", "R", "R"],
  ["local-cli", "local", "full", true, "R", "R", "R", "R"],
  ["local-cli", "staging", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "staging", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "production", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "unknown", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  // person-session
  ["person-session", "local", "off", false, "R", "R", "R", "R"],
  ["person-session", "local", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "local", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "local", "full", false, "R", "R", "R", "R"],
  ["person-session", "local", "off", true, "R", "R", "R", "R"],
  ["person-session", "local", "read-only", true, "R", "R", "R", "R"],
  ["person-session", "local", "drafts", true, "R", "R", "R", "R"],
  ["person-session", "local", "full", true, "R", "R", "R", "R"],
  ["person-session", "staging", "off", false, "R", "R", "R", "R"],
  ["person-session", "staging", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "staging", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "staging", "full", false, "R", "R", "R", "R"],
  ["person-session", "staging", "off", true, "R", "R", "R", "R"],
  ["person-session", "staging", "read-only", true, "R", "R", "R", "R"],
  ["person-session", "staging", "drafts", true, "R", "R", "R", "R"],
  ["person-session", "staging", "full", true, "R", "R", "R", "R"],
  ["person-session", "production", "off", false, "R", "R", "R", "R"],
  ["person-session", "production", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "production", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "production", "full", false, "R", "R", "R", "R"],
  ["person-session", "production", "off", true, "R", "R", "R", "R"],
  ["person-session", "production", "read-only", true, "R", "R", "R", "R"],
  ["person-session", "production", "drafts", true, "R", "R", "R", "R"],
  ["person-session", "production", "full", true, "R", "R", "R", "R"],
  ["person-session", "unknown", "off", false, "R", "R", "R", "R"],
  ["person-session", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "unknown", "full", false, "R", "R", "R", "R"],
  ["person-session", "unknown", "off", true, "R", "R", "R", "R"],
  ["person-session", "unknown", "read-only", true, "R", "R", "R", "R"],
  ["person-session", "unknown", "drafts", true, "R", "R", "R", "R"],
  ["person-session", "unknown", "full", true, "R", "R", "R", "R"],
  // cli-sign-in
  ["cli-sign-in", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "local", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "local", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "local", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "staging", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "staging", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "staging", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "production", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "production", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "production", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "unknown", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "unknown", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "unknown", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-pass
  ["agent-pass", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "local", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "production", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // ai-app
  ["ai-app", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "local", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "staging", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "production", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "unknown", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-key
  ["agent-key", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "local", "full", false, "R", "R", "R", "R"],
  ["agent-key", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-key", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "production", "full", false, "R", "R", "R", "P"],
  ["agent-key", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-key", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // api-key
  ["api-key", "local", "off", false, "R", "R", "R", "R"],
  ["api-key", "local", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "local", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "local", "full", false, "R", "R", "R", "R"],
  ["api-key", "local", "off", true, "R", "R", "R", "R"],
  ["api-key", "local", "read-only", true, "R", "R", "R", "R"],
  ["api-key", "local", "drafts", true, "R", "R", "R", "R"],
  ["api-key", "local", "full", true, "R", "R", "R", "R"],
  ["api-key", "staging", "off", false, "R", "R", "R", "R"],
  ["api-key", "staging", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "staging", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "staging", "full", false, "R", "R", "R", "R"],
  ["api-key", "staging", "off", true, "R", "R", "R", "R"],
  ["api-key", "staging", "read-only", true, "R", "R", "R", "R"],
  ["api-key", "staging", "drafts", true, "R", "R", "R", "R"],
  ["api-key", "staging", "full", true, "R", "R", "R", "R"],
  ["api-key", "production", "off", false, "R", "R", "R", "R"],
  ["api-key", "production", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "production", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "production", "full", false, "R", "R", "R", "R"],
  ["api-key", "production", "off", true, "R", "R", "R", "R"],
  ["api-key", "production", "read-only", true, "R", "R", "R", "R"],
  ["api-key", "production", "drafts", true, "R", "R", "R", "R"],
  ["api-key", "production", "full", true, "R", "R", "R", "R"],
  ["api-key", "unknown", "off", false, "R", "R", "R", "R"],
  ["api-key", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "unknown", "full", false, "R", "R", "R", "R"],
  ["api-key", "unknown", "off", true, "R", "R", "R", "R"],
  ["api-key", "unknown", "read-only", true, "R", "R", "R", "R"],
  ["api-key", "unknown", "drafts", true, "R", "R", "R", "R"],
  ["api-key", "unknown", "full", true, "R", "R", "R", "R"],
];

const PLAIN_EFFECTS = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

function question(
  caller: PolicyCaller,
  environment: PolicyEnvironment,
  aiAccess: AIAccessLevel,
  locked: boolean,
  level: RiskLevel,
  plan: PolicyPlan | null = null
): PolicyInput {
  return {
    operation: { id: "fixture.run", level, effects: PLAIN_EFFECTS },
    plan,
    caller,
    environment,
    aiAccess,
    locked,
  };
}

/** The answer as one of the table's cells, keeping only what the cell names. */
function cellOf(answer: PolicyAnswer): string {
  if (answer.kind === "run") return "R";
  if (answer.kind === "approval-page") return "P";
  switch (answer.code) {
    case "AI_ACCESS_OFF":
      return "OFF";
    case "AI_ACCESS_LEVEL_EXCEEDED":
      return "CAP";
    case "NOT_A_LOCAL_DATABASE":
      return "LOCAL";
    default:
      return `refuse:${answer.code}`;
  }
}

describe("the policy's matrix", () => {
  it("states every combination exactly once", () => {
    const keys = TABLE.map(([c, e, a, l]) => `${c}|${e}|${a}|${l}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(
      POLICY_CALLERS.length * ENVIRONMENTS.length * AI_ACCESS_LEVELS.length * 2
    );
  });

  it.each(TABLE)(
    "%s on %s at %s (locked: %s)",
    (caller, environment, aiAccess, locked, ...cells) => {
      const answers = RISK_LEVELS.map(level =>
        cellOf(decide(question(caller, environment, aiAccess, locked, level)))
      );
      expect(answers).toEqual(cells);
    }
  );
});

describe("the approval page's answer", () => {
  it("names a run the list doesn't place, which can be undone, with no group", () => {
    expect(
      decide(question("agent-pass", "production", "full", false, "critical"))
    ).toEqual({
      kind: "approval-page",
      group: null,
      cannotBeUndone: false,
      reason:
        "An agent started a critical run on the live site, which waits for a person's approval on the approval page.",
    });
  });

  it.each([
    ["removes data", { destroys: true, outside: false }],
    ["reaches outside the site", { destroys: false, outside: true }],
  ])("says a run that %s can't be undone", (_what, effects) => {
    const answer = decide({
      ...question("cli-sign-in", "production", "read-only", false, "critical"),
      operation: {
        id: "fixture.run",
        level: "critical",
        effects: { ...PLAIN_EFFECTS, ...effects },
      },
    });
    expect(answer).toMatchObject({
      kind: "approval-page",
      group: "cannot-be-undone",
      cannotBeUndone: true,
    });
  });
});

describe("a safety copy first", () => {
  const plan = (items: number | null, removesData = false): PolicyPlan => ({
    items,
    removesData,
  });

  it("is a bulk change only above the bulk number, which is 25", () => {
    expect(BULK_NUMBER).toBe(25);
    for (const environment of ["staging", "production", "unknown"] as const) {
      expect(
        decide(
          question("api-key", environment, "full", false, "change", plan(25))
        )
      ).toEqual({ kind: "run" });
      expect(
        decide(
          question("api-key", environment, "full", false, "change", plan(26))
        )
      ).toMatchObject({ kind: "refuse", code: "SAFETY_COPY_NOT_AVAILABLE" });
    }
  });

  it("is asked for a run that removes data, whatever its count", () => {
    for (const items of [null, 0, 1]) {
      expect(
        decide(
          question(
            "person-session",
            "staging",
            "off",
            false,
            "change",
            plan(items, true)
          )
        )
      ).toMatchObject({ kind: "refuse", code: "SAFETY_COPY_NOT_AVAILABLE" });
    }
  });

  it("is not asked for where the plan can't count and removes nothing", () => {
    expect(
      decide(
        question("api-key", "production", "full", false, "change", plan(null))
      )
    ).toEqual({ kind: "run" });
  });

  it("is not asked for on the person's own machine", () => {
    for (const caller of ["local-cli", "person-session", "api-key"] as const) {
      expect(
        decide(
          question(caller, "local", "off", false, "change", plan(1000, true))
        )
      ).toEqual({ kind: "run" });
    }
  });

  it("comes before the approval page, so no request is made that can't run", () => {
    expect(
      decide(
        question(
          "agent-pass",
          "production",
          "full",
          false,
          "critical",
          plan(26)
        )
      )
    ).toMatchObject({ kind: "refuse", code: "SAFETY_COPY_NOT_AVAILABLE" });
  });

  it("comes after AI access and the cap, which refuse first", () => {
    expect(
      decide(
        question("agent-pass", "production", "off", false, "change", plan(26))
      )
    ).toMatchObject({ kind: "refuse", code: "AI_ACCESS_OFF" });
    expect(
      decide(
        question("ai-app", "production", "full", false, "change", plan(26))
      )
    ).toMatchObject({ kind: "refuse", code: "AI_ACCESS_LEVEL_EXCEEDED" });
  });
});

describe("values from outside the types", () => {
  // A caller written in plain JavaScript can hand any value; each fails closed.
  const base = question("agent-pass", "staging", "full", false, "change");

  it("refuses an unknown caller", () => {
    expect(
      decide({ ...base, caller: "robot" as unknown as PolicyCaller })
    ).toMatchObject({ kind: "refuse", code: "UNKNOWN_CALLER" });
  });

  it("reads an unknown environment as production", () => {
    expect(
      decide({
        ...base,
        environment: "preview" as unknown as PolicyEnvironment,
        operation: { ...base.operation, level: "critical" },
      })
    ).toMatchObject({ kind: "approval-page" });
  });

  it("reads an unknown AI access level as Off", () => {
    expect(
      decide({ ...base, aiAccess: "everything" as unknown as AIAccessLevel })
    ).toMatchObject({ kind: "refuse", code: "AI_ACCESS_OFF" });
  });

  it("reads an unknown risk level as critical", () => {
    expect(
      decide({
        ...question("cli-sign-in", "production", "full", false, "read"),
        operation: {
          id: "fixture.run",
          level: "harmless" as unknown as RiskLevel,
          effects: PLAIN_EFFECTS,
        },
      })
    ).toMatchObject({ kind: "approval-page" });
  });
});
