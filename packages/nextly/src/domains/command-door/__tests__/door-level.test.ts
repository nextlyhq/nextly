/**
 * The command door's level rule, for every credential, AI access level and
 * run level: an agent pass is capped at the level (Read only reads, Drafts
 * drafts, Full changes), a person's sign-in and an API key are not, and a
 * critical run is refused for everyone, naming that approvals are not
 * available there.
 *
 * What separates the rule from a plausible broken one: the cap read one
 * step off (Drafts letting a change through), a cap applied to people or
 * keys too, a critical run let through at Full, and a refusal that does not
 * name the level and the run's level.
 */
import { describe, expect, it } from "vitest";

import { AI_ACCESS_LEVELS } from "../../ai/ai-contract";
import { COMMAND_DOOR_CREDENTIALS, doorLevelRefusal } from "../door-level";
import { RISK_LEVELS, type RiskLevel } from "../../../operations/definition";

/** What each run level gets from an agent pass at each AI access level. */
const AGENT: Record<string, Record<RiskLevel, string | null>> = {
  off: {
    read: "AI_ACCESS_LEVEL_EXCEEDED",
    draft: "AI_ACCESS_LEVEL_EXCEEDED",
    change: "AI_ACCESS_LEVEL_EXCEEDED",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
  "read-only": {
    read: null,
    draft: "AI_ACCESS_LEVEL_EXCEEDED",
    change: "AI_ACCESS_LEVEL_EXCEEDED",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
  drafts: {
    read: null,
    draft: null,
    change: "AI_ACCESS_LEVEL_EXCEEDED",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
  full: {
    read: null,
    draft: null,
    change: null,
    critical: "APPROVALS_NOT_AVAILABLE",
  },
};

const codeOf = (error: { code: string } | null) => error?.code ?? null;

describe("doorLevelRefusal", () => {
  it("caps an agent pass at each level, and refuses every critical run", () => {
    for (const setting of AI_ACCESS_LEVELS) {
      for (const level of RISK_LEVELS) {
        const refusal = doorLevelRefusal("agent-pass", setting, {
          command: ["posts", "publish"],
          level,
        });
        expect(codeOf(refusal), `${setting} ${level}`).toBe(
          AGENT[setting][level]
        );
      }
    }
  });

  it("caps neither a person's sign-in nor an API key, at any level", () => {
    for (const credential of COMMAND_DOOR_CREDENTIALS) {
      if (credential === "agent-pass") continue;
      for (const setting of AI_ACCESS_LEVELS) {
        for (const level of RISK_LEVELS) {
          const refusal = doorLevelRefusal(credential, setting, {
            command: ["posts", "publish"],
            level,
          });
          expect(codeOf(refusal), `${credential} ${setting} ${level}`).toBe(
            level === "critical" ? "APPROVALS_NOT_AVAILABLE" : null
          );
        }
      }
    }
  });

  it("names the level, what it lets agents run, the command and the run's level, with a 403", () => {
    const refusal = doorLevelRefusal("agent-pass", "drafts", {
      command: ["posts", "publish"],
      level: "change",
    });
    expect(refusal?.statusCode).toBe(403);
    expect(refusal?.publicMessage).toBe(
      "This site's AI access is Drafts, which lets agents run reads and drafts, and this run of `nextly posts publish` is a change. Nothing was changed. Someone who manages AI access can change the level in Settings › AI › Access."
    );
  });
});
