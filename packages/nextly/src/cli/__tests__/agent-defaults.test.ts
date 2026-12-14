/**
 * A coding agent detected at a terminal: the program asks it nothing, and on a command that takes
 * `--json` it says so in one line on standard error, while the output stays text. JSON only comes
 * from `--json` or `NEXTLY_OUTPUT=json`.
 *
 * The program is the real one, with a stand-in command added that reports whether a prompt may be
 * shown and which output mode the run is in, so the test reads the decisions the program made
 * before any command's own code. Standard input and output are made terminals, as for a person.
 *
 * What would separate correct defaults from plausible broken ones: an agent at a terminal still
 * asked; output switched to JSON because an agent was guessed; the hint under `--json`, to a
 * person, under `--quiet`, or on a command with no `--json`; and a person at a terminal no longer
 * asked (the control).
 */
import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { createProgram } from "../program";
import { outputModeOf } from "../render/output-mode";
import { JSON_HINT } from "../render/terminal";

import { withoutAgentMarkers } from "./helpers/agent-markers";

const originalTty = {
  stdin: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
  stdout: Object.getOwnPropertyDescriptor(process.stdout, "isTTY"),
};

function restoreTty(
  stream: NodeJS.ReadStream | NodeJS.WriteStream,
  was?: PropertyDescriptor
): void {
  if (was) Object.defineProperty(stream, "isTTY", was);
  else delete (stream as { isTTY?: boolean }).isTTY;
}

interface Ran {
  /** What the command saw: whether it may ask, and its output mode. */
  mayAsk: boolean;
  mode: string;
  stdout: string;
  stderr: string;
}

/** `nextly <args>` on the real program with the stand-in commands, at a terminal. */
async function run(args: string[]): Promise<Ran> {
  const program = createProgram();
  const seen: { mayAsk?: boolean; mode?: string } = {};
  const probe = (command: Command) => () => {
    seen.mayAsk = canPrompt();
    seen.mode = outputModeOf(command.opts<{ json?: boolean }>(), process.env);
    process.stdout.write(`ran as ${seen.mode}\n`);
  };
  const withJson = program.command("probe").option("--json", "JSON");
  withJson.action(probe(withJson));
  const plain = program.command("probe-plain");
  plain.action(probe(plain));
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    stderr.push(String(chunk));
    return true;
  });
  try {
    await program.parseAsync(args, { from: "user" });
  } finally {
    vi.mocked(process.stdout.write).mockRestore();
    vi.mocked(process.stderr.write).mockRestore();
  }
  return {
    mayAsk: seen.mayAsk ?? false,
    mode: seen.mode ?? "not run",
    stdout: stdout.join(""),
    stderr: stderr.join(""),
  };
}

const hintLines = (stderr: string) =>
  stderr.split("\n").filter(line => line === JSON_HINT);

beforeEach(() => {
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
  vi.stubEnv("CI", "");
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  withoutAgentMarkers();
  for (const stream of [process.stdin, process.stdout]) {
    Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  restoreTty(process.stdin, originalTty.stdin);
  restoreTty(process.stdout, originalTty.stdout);
});

describe("a person at a terminal (the control)", () => {
  it("may be asked, gets text, and no hint", async () => {
    const ran = await run(["probe"]);
    expect(ran.mayAsk).toBe(true);
    expect(ran.mode).toBe("text");
    expect(hintLines(ran.stderr)).toEqual([]);
  });

  it("with --non-interactive is not asked", async () => {
    expect((await run(["--non-interactive", "probe"])).mayAsk).toBe(false);
  });
});

describe("an agent at a terminal (AI_AGENT)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_AGENT", "claude");
  });

  it("is never asked, gets plain text, and one line on standard error naming --json", async () => {
    const ran = await run(["probe"]);
    expect(ran.mayAsk).toBe(false);
    expect(ran.mode).toBe("text");
    expect(ran.stdout).toBe("ran as text\n");
    expect(hintLines(ran.stderr)).toEqual([JSON_HINT]);
    expect(JSON_HINT).toContain("--json");
  });

  it("with --json gets JSON and no hint", async () => {
    const ran = await run(["probe", "--json"]);
    expect(ran.mode).toBe("json");
    expect(hintLines(ran.stderr)).toEqual([]);
  });

  it("with NEXTLY_OUTPUT=json gets JSON and no hint", async () => {
    vi.stubEnv("NEXTLY_OUTPUT", "json");
    const ran = await run(["probe"]);
    expect(ran.mode).toBe("json");
    expect(hintLines(ran.stderr)).toEqual([]);
  });

  it("on a command with no --json gets no hint, and is still not asked", async () => {
    const ran = await run(["probe-plain"]);
    expect(ran.mayAsk).toBe(false);
    expect(hintLines(ran.stderr)).toEqual([]);
  });

  it("with --quiet gets no hint", async () => {
    expect(hintLines((await run(["--quiet", "probe"])).stderr)).toEqual([]);
  });
});
