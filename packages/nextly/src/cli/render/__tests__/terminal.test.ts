/**
 * What a run's terminal and caller decide: no prompt for `--non-interactive` or a detected agent;
 * color only on a terminal that takes it; and the `--json` hint only for an agent running, as
 * text, a command that takes `--json`.
 *
 * What would separate correct defaults from plausible broken ones: an agent at a terminal still
 * asked, so a run waits for an answer no one types; color written into a pipe, so a log or a
 * script reads escape codes; the hint printed under `--json`, or to a person, or on a command that
 * has no `--json` to add.
 */
import { describe, expect, it } from "vitest";

import {
  agentDetectedIn,
  JSON_HINT,
  jsonHintFor,
  promptsOff,
  textInColor,
} from "../terminal";

const BOOLEANS = [true, false];

describe("promptsOff", () => {
  it("is off for --non-interactive or an agent, and on only for a person without the flag", () => {
    const table = BOOLEANS.flatMap(nonInteractive =>
      BOOLEANS.map(
        agentDetected =>
          `${nonInteractive ? "flag" : "no flag"}, ${agentDetected ? "agent" : "person"}: ${promptsOff({ nonInteractive, agentDetected }) ? "off" : "on"}`
      )
    );
    expect(table).toEqual([
      "flag, agent: off",
      "flag, person: off",
      "no flag, agent: off",
      "no flag, person: on",
    ]);
  });
});

describe("textInColor", () => {
  it("is in color only on a terminal that takes it", () => {
    expect(textInColor({ stdoutIsTerminal: true }, true)).toBe(true);
    expect(textInColor({ stdoutIsTerminal: true }, false)).toBe(false);
    // Piped: plain, even where the environment says color is supported (CI, FORCE_COLOR).
    expect(textInColor({ stdoutIsTerminal: false }, true)).toBe(false);
    expect(textInColor({ stdoutIsTerminal: false }, false)).toBe(false);
  });
});

describe("jsonHintFor", () => {
  it("names --json, for an agent running as text a command that takes it, and no one else", () => {
    expect(JSON_HINT).toContain("--json");
    expect(
      jsonHintFor({
        mode: "text",
        conditions: { agentDetected: true },
        takesJson: true,
      })
    ).toBe(JSON_HINT);
    expect(
      jsonHintFor({
        mode: "json",
        conditions: { agentDetected: true },
        takesJson: true,
      })
    ).toBeUndefined();
    expect(
      jsonHintFor({
        mode: "text",
        conditions: { agentDetected: false },
        takesJson: true,
      })
    ).toBeUndefined();
    expect(
      jsonHintFor({
        mode: "text",
        conditions: { agentDetected: true },
        takesJson: false,
      })
    ).toBeUndefined();
  });
});

describe("agentDetectedIn", () => {
  it("reads AI_AGENT and the agents' own markers through the product's one list", async () => {
    expect(await agentDetectedIn({ AI_AGENT: "claude" })).toBe(true);
    expect(await agentDetectedIn({ CODEX_SANDBOX: "1" })).toBe(true);
    // Read as every marker is: `0` means no agent.
    expect(await agentDetectedIn({ AI_AGENT: "0" })).toBe(false);
  });
});
