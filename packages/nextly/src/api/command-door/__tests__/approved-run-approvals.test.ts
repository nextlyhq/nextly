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
      pageOnly: false,
      handsOver: false,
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

/**
 * A page-only run (a key an agent asked for) on staging, where the policy alone would let a
 * critical run of an agent pass go ahead without the page. What separates the door's rules from
 * a plausible broken copy: the policy's "run" is turned into the page's question, so an
 * unapproved plan is refused rather than run, while the policy's refusals stay refusals of their
 * own (AI access Off is never turned into a wait for the page).
 */
describe("the rules of a page-only run on staging", () => {
  const pageOnly = {
    operation: {
      id: "api-keys.request",
      command: ["api-keys", "request"],
      personOnly: false,
      pageOnly: true,
      handsOver: true,
    },
  } as const;

  function stagingRules(level: "full" | "off") {
    return approvedRunApprovals(
      "agent-pass",
      { level, locked: false },
      "staging",
      [APPROVED]
    );
  }

  it("let the approved plan go ahead (control)", async () => {
    await expect(
      stagingRules("full").decide(question(APPROVED, pageOnly))
    ).resolves.toEqual({ kind: "run" });
  });

  it("refuse a plan the page never approved, which the policy alone would run", async () => {
    // The control: the same run of an operation that is not page-only goes ahead on staging.
    await expect(
      stagingRules("full").decide(question("fingerprint-other"))
    ).resolves.toEqual({ kind: "run" });
    const answer = await stagingRules("full").decide(
      question("fingerprint-other", pageOnly)
    );
    expect(answer).toMatchObject({
      kind: "refuse",
      error: { code: "APPROVALS_NOT_AVAILABLE" },
    });
    // Never the page's own refusal, which sends the caller to a staging site where a page-only
    // run waits for the page all the same.
    expect(answer.kind === "refuse" && answer.error.next).not.toContain(
      "staging"
    );
  });

  it("keep the policy's own refusal while AI access is Off, even for an approved plan", async () => {
    const answer = await stagingRules("off").decide(
      question(APPROVED, pageOnly)
    );
    expect(answer).toMatchObject({
      kind: "refuse",
      error: { code: "RUN_REFUSED_AI_ACCESS_OFF" },
    });
  });
});
