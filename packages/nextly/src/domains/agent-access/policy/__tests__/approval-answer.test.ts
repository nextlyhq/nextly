/**
 * The approval policy's answers as the run path takes them: a run goes
 * ahead, the approval page is refused naming the page and the group, and
 * each refusal reaches the command line under its own code.
 *
 * What separates a correct mapping from a plausible broken one: the page
 * let through as a run, the group left out or named wrongly, a refusal
 * printed as an unexpected error, and the level refusal saying what agents
 * may run one level off.
 */
import { describe, expect, it } from "vitest";

import { CliError } from "../../../../cli/errors/cli-error";
import { approvalAnswerOf } from "../approval-answer";
import type { PolicyAnswer, PolicyRefusalCode } from "../policy";

const RUN = {
  command: ["posts", "purge"],
  level: "critical",
  setting: "full",
} as const;

function refusalOf(answer: PolicyAnswer): CliError {
  const mapped = approvalAnswerOf(answer, RUN);
  if (mapped.kind !== "refuse") throw new Error(`answered ${mapped.kind}`);
  return mapped.error;
}

describe("the policy's answer as the run path takes it", () => {
  it("lets a run go ahead", () => {
    expect(approvalAnswerOf({ kind: "run" }, RUN)).toEqual({ kind: "run" });
  });

  it("refuses a run that waits for the approval page, naming the page and its group", () => {
    const error = refusalOf({
      kind: "approval-page",
      group: "people-roles-and-keys",
      cannotBeUndone: false,
      reason: "An agent started a run on the live site.",
    });
    expect(error).toBeInstanceOf(CliError);
    expect(error.code).toBe("APPROVALS_NOT_AVAILABLE");
    expect(error.what).toBe(
      "`nextly posts purge` waits for a person's approval on the site's approval page (People, roles and keys), which this version of Nextly can't hold a run for yet. Nothing was changed."
    );
  });

  it("names no group where the page's list places no such run", () => {
    const error = refusalOf({
      kind: "approval-page",
      group: null,
      cannotBeUndone: true,
      reason: "An agent started a critical run on the live site.",
    });
    expect(error.what).toContain("on the site's approval page, which");
  });

  it.each([
    "RUN_REFUSED_AI_ACCESS_OFF",
    "SAFETY_COPY_NOT_AVAILABLE",
    "CALLER_NOT_ON_DOOR",
    "NOT_A_LOCAL_DATABASE",
    "UNKNOWN_CALLER",
  ] satisfies PolicyRefusalCode[])(
    "refuses %s under its own code, with the policy's sentence",
    code => {
      const error = refusalOf({
        kind: "refuse",
        code,
        reason: "Nothing was changed, for a reason of the policy's.",
      });
      expect(error.code).toBe(code);
      expect(error.what).toBe(
        "Nothing was changed, for a reason of the policy's."
      );
    }
  );

  it.each([
    ["read", "reads"],
    ["draft", "reads and drafts"],
    ["change", "reads, drafts and changes"],
  ] as const)("says an agent held to %s work may run %s", (cap, words) => {
    const error = approvalAnswerOf(
      {
        kind: "refuse",
        code: "AI_ACCESS_LEVEL_EXCEEDED",
        reason: "Above the cap.",
        cap,
      },
      { command: ["posts", "purge"], level: "critical", setting: "drafts" }
    );
    if (error.kind !== "refuse") throw new Error("not refused");
    expect(error.error.code).toBe("AI_ACCESS_LEVEL_EXCEEDED");
    expect(error.error.what).toBe(
      `This site's AI access is Drafts, which lets agents run ${words}, and this run of \`nextly posts purge\` is a critical. Nothing was changed. Someone who manages AI access can change the level in Settings › AI › Access.`
    );
  });
});
