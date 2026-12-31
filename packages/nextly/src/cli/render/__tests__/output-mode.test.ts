/**
 * Whether a run writes the JSON document or text: JSON only when it is asked for, with `--json` or
 * `NEXTLY_OUTPUT=json`, never because the caller looks like an agent. Output that changed with a
 * guess would surprise a person running the CLI inside an agent's terminal.
 */
import { describe, expect, it } from "vitest";

import { outputModeOf } from "../output-mode";

describe("outputModeOf", () => {
  it("is json with --json", () => {
    expect(outputModeOf({ json: true }, {})).toBe("json");
  });

  it("is json with NEXTLY_OUTPUT=json and no flag", () => {
    expect(outputModeOf({}, { NEXTLY_OUTPUT: "json" })).toBe("json");
  });

  it("is text with neither", () => {
    expect(outputModeOf({}, {})).toBe("text");
    expect(outputModeOf({ json: false }, {})).toBe("text");
  });

  it("is text with NEXTLY_OUTPUT set to anything else", () => {
    expect(outputModeOf({}, { NEXTLY_OUTPUT: "text" })).toBe("text");
    expect(outputModeOf({}, { NEXTLY_OUTPUT: "" })).toBe("text");
    expect(outputModeOf({}, { NEXTLY_OUTPUT: "yaml" })).toBe("text");
  });

  it("is text for an agent that did not ask for json", () => {
    expect(
      outputModeOf(
        {},
        {
          AI_AGENT: "1",
          CLAUDECODE: "1",
          CODEX_SANDBOX: "seatbelt",
          CI: "true",
        }
      )
    ).toBe("text");
  });

  it("is json with --json whatever NEXTLY_OUTPUT says", () => {
    expect(outputModeOf({ json: true }, { NEXTLY_OUTPUT: "text" })).toBe(
      "json"
    );
  });
});
