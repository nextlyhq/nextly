/**
 * The rules an approved request's run is asked through: a run the policy
 * sends to the approval page goes ahead only when its plan is one the page
 * approved, by fingerprint, and is refused naming the page otherwise. A
 * plausible broken version answers "run" to every page-level run, which
 * leaves only the run path's plan binding between an approval and any other
 * plan; the second case separates the two.
 */
import { describe, expect, it } from "vitest";

import type { ApprovalQuestion } from "../../../operations/run/approval";
import { approvedRunApprovals } from "../run";

const APPROVED = "fingerprint-approved";

/**
 * A critical run by an agent pass, which the policy sends to the page on
 * production. The run path names the caller as the person the pass acts for;
 * the credential kind reaches the rules through `approvedRunApprovals`.
 */
function question(
  fingerprint: string,
  overrides: Partial<ApprovalQuestion> = {}
): ApprovalQuestion {
  return {
    operation: {
      id: "posts.purge",
      command: ["posts", "purge"],
      personOnly: false,
    },
    door: "site",
    caller: "person",
    level: "critical",
    effects: {
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
    triggers: [],
    planId: "0193b1f4-0000-7000-8000-000000000000",
    plan: { items: 1 },
    heldPlan: {
      id: "0193b1f4-0000-7000-8000-000000000000",
      fingerprint,
      steps: ["Purge 40 posts"],
      summary: null,
    },
    dryRun: false,
    ...overrides,
  };
}

const rules = approvedRunApprovals(
  "agent-pass",
  { level: "full", locked: false },
  "production",
  [APPROVED]
);

describe("the rules of an approved request's run", () => {
  it("let the approved plan go ahead past the approval page", async () => {
    await expect(rules.decide(question(APPROVED))).resolves.toEqual({
      kind: "run",
    });
  });

  it("refuse a plan the page never approved, naming the page", async () => {
    const answer = await rules.decide(question("fingerprint-other"));
    expect(answer).toMatchObject({
      kind: "refuse",
      error: { code: "APPROVALS_NOT_AVAILABLE" },
    });
  });

  it("show a dry run its plan, which changes nothing", async () => {
    await expect(
      rules.decide(question("fingerprint-other", { dryRun: true }))
    ).resolves.toEqual({ kind: "run" });
  });
});
