/**
 * The real program run in this process, as a shell would run `nextly <args>`: what it wrote to
 * standard output and standard error, and the code it ended with. For the tests of core's
 * operations that read a built command's whole run, its text, its document and its exit code,
 * without a process of its own.
 *
 * The caller mocks what the run would otherwise reach (a database, the machine's settings);
 * `process.exit` is stopped where the run would end, and every spy is restored after.
 */
import { vi } from "vitest";

import { loadCliEnvironment } from "../../../cli/environment";
import { createProgram } from "../../../cli/program";
import type { OperationDefinition } from "../../definition";

/** `process.exit`, stopped: the run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

/** How a run ended: its code and each stream, as written. */
export interface ProgramRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** A spy's stand-in for a stream's `write`, which calls its callback as the stream would. */
function recordInto(
  into: string[]
): (chunk: unknown, ...rest: unknown[]) => boolean {
  return (chunk, ...rest) => {
    into.push(String(chunk));
    const done = rest.find(each => typeof each === "function");
    if (typeof done === "function") (done as () => void)();
    return true;
  };
}

/**
 * Runs `nextly <args>` with the real program, as a person at a terminal would not: no colour. With
 * `operations`, the program builds its commands from those instead of core's list.
 */
export async function runProgram(
  args: readonly string[],
  operations?: readonly OperationDefinition[]
): Promise<ProgramRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(recordInto(stdout));
  vi.spyOn(process.stderr, "write").mockImplementation(recordInto(stderr));
  // Through the stream's own `write`, as Node's console writes: a run that sends standard output
  // to standard error (`--json`) sends these too.
  const line = (parts: unknown[]) => `${parts.map(String).join(" ")}\n`;
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    process.stdout.write(line(parts));
  });
  vi.spyOn(console, "warn").mockImplementation((...parts: unknown[]) => {
    process.stderr.write(line(parts));
  });
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    process.stderr.write(line(parts));
  });
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Exited(typeof code === "number" ? code : 0);
  });
  const program = createProgram({
    beforeAction: () => loadCliEnvironment(undefined, process.cwd()),
    ...(operations === undefined ? {} : { operations }),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", ...args, "--no-color"]);
  } catch (error) {
    if (error instanceof Exited) code = error.code;
    else throw error;
  } finally {
    vi.restoreAllMocks();
  }
  return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}
