/**
 * The command door's rules the approval policy does not hold: an act kept for
 * a person, no agent pass issued at Off, and an agent's key refused at Off.
 *
 * The level rule this file used to test (an agent pass capped by the AI
 * access level, and every critical run refused) moved into the one approval
 * policy, whose table states every caller, door, environment, level and
 * setting cell by cell (`domains/agent-access/policy/__tests__/decide-matrix.test.ts`),
 * and the door's contract test runs it through the door
 * (`api/__tests__/command-door-runs.integration.test.ts`).
 */
import { describe, expect, it } from "vitest";

import { AI_ACCESS_LEVELS } from "../../ai/ai-contract";
import {
  agentKeyAIAccessRefusal,
  agentPassIssuanceRefusal,
  COMMAND_DOOR_CREDENTIALS,
  personOnlyRefusal,
} from "../door-level";

const codeOf = (error: { code: string } | null) => error?.code ?? null;

// What separates the rule from a plausible broken one: refusing agent passes
// only (a key would then approve), refusing the person's own sign-in too, or
// refusing a run that is not kept for a person.
describe("personOnlyRefusal", () => {
  const approve = { command: ["entries", "approve"], personOnly: true };

  it("refuses an act kept for a person to an agent pass and an API key, an agent's or not, and runs it for a person's own sign-in", () => {
    const answers = Object.fromEntries(
      COMMAND_DOOR_CREDENTIALS.map(credential => [
        credential,
        codeOf(personOnlyRefusal(credential, approve)),
      ])
    );
    expect(answers).toEqual({
      "cli-sign-in": null,
      "agent-pass": "OPERATION_KEPT_FOR_PERSON",
      "agent-key": "OPERATION_KEPT_FOR_PERSON",
      "api-key": "OPERATION_KEPT_FOR_PERSON",
    });
  });

  it("refuses no caller a run that is not kept for a person", () => {
    for (const credential of COMMAND_DOOR_CREDENTIALS) {
      expect(
        personOnlyRefusal(credential, { ...approve, personOnly: false })
      ).toBeNull();
    }
  });

  it("says a person must do it and names the command", () => {
    const refusal = personOnlyRefusal("agent-pass", approve);
    expect(refusal?.publicMessage).toContain("`nextly entries approve`");
    expect(refusal?.publicMessage).toContain("never an agent or an API key");
  });
});

describe("agentPassIssuanceRefusal", () => {
  it("issues a pass at every level above Off", () => {
    for (const level of AI_ACCESS_LEVELS) {
      const refusal = agentPassIssuanceRefusal({ level, lockedBy: null });
      expect(codeOf(refusal), level).toBe(
        level === "off" ? "AGENT_PASS_AI_ACCESS_OFF" : null
      );
    }
  });

  it("names the setting at Off, and the lock where one holds it there, with a 403", () => {
    const off = agentPassIssuanceRefusal({ level: "off", lockedBy: null });
    expect(off?.statusCode).toBe(403);
    expect(off?.publicMessage).toContain("Settings › AI › Access");
    for (const lock of ["NEXTLY_AI=off", 'ai: "off"']) {
      const locked = agentPassIssuanceRefusal({ level: "off", lockedBy: lock });
      expect(locked?.statusCode).toBe(403);
      expect(locked?.publicMessage).toContain(`\`${lock}\``);
    }
  });

  it("refuses under a lock even if the level read is not Off", () => {
    expect(
      codeOf(
        agentPassIssuanceRefusal({ level: "full", lockedBy: "NEXTLY_AI=off" })
      )
    ).toBe("AGENT_PASS_AI_ACCESS_OFF");
  });
});

describe("agentKeyAIAccessRefusal", () => {
  // Every state the level and the lock can be read in, the lock's two
  // spellings included.
  const states = AI_ACCESS_LEVELS.flatMap(level =>
    [null, "NEXTLY_AI=off", 'ai: "off"'].map(lockedBy => ({ level, lockedBy }))
  );

  it("shuts an agent's key out exactly where no agent pass is issued", () => {
    for (const state of states) {
      const pass = agentPassIssuanceRefusal(state);
      const key = agentKeyAIAccessRefusal(state);
      expect(key === null, JSON.stringify(state)).toBe(pass === null);
      expect(codeOf(key), JSON.stringify(state)).toBe(
        pass === null ? null : "AGENT_KEY_AI_ACCESS_OFF"
      );
    }
  });

  it("names the setting at Off, and the lock where one holds it there, with a 403", () => {
    const off = agentKeyAIAccessRefusal({ level: "off", lockedBy: null });
    expect(off?.statusCode).toBe(403);
    expect(off?.publicMessage).toContain("Settings › AI › Access");
    for (const lock of ["NEXTLY_AI=off", 'ai: "off"']) {
      const locked = agentKeyAIAccessRefusal({ level: "full", lockedBy: lock });
      expect(locked?.statusCode).toBe(403);
      expect(locked?.publicMessage).toContain(`\`${lock}\``);
    }
  });
});
