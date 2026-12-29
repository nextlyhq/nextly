/**
 * An environment made to read as a person's: no marker left in it, whether one variable marks the
 * agent or two do together, and everything else kept. A helper that dropped only variables which
 * mark an agent alone would leave the pair, and a test run from that agent would read as its run.
 */
import { detectAgent } from "@nextlyhq/telemetry";
import { describe, expect, it } from "vitest";

import { asPerson } from "./person-environment";

const OWN = { HOME: "/home/ada", TERM: "xterm-256color" };

describe("asPerson", () => {
  it.each([
    ["none", {}],
    ["one", { CLAUDECODE: "1" }],
    ["two agents'", { CLAUDECODE: "1", CODEX_CI: "1" }],
    ["a pair", { CURSOR_TRACE_ID: "3f0c", PAGER: "head -n 10000 | cat" }],
    [
      "one and a pair",
      {
        CLAUDECODE: "1",
        CURSOR_TRACE_ID: "3f0c",
        PAGER: "head -n 10000 | cat",
      },
    ],
  ])("leaves no marker where the environment holds %s", (_which, marks) => {
    const person = asPerson({ ...OWN, ...marks });
    expect(detectAgent(person)).toEqual({ run_by: "person" });
    expect(person).toMatchObject(OWN);
  });
});
