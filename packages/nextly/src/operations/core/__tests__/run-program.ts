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
class Exited extends Error {}

/** How a run ended: its code and each stream, as written. */
export interface ProgramRun {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * A spy's stand-in for a stream's `write`, which calls its callback as the stream would. Records
 * nothing once `ended`: a real process writes nothing after its exit, while here the stopped exit
 * is still thrown through the code around it.
 */
function recordInto(
  into: string[],
  ended: () => boolean
): (chunk: unknown, ...rest: unknown[]) => boolean {
  return (chunk, ...rest) => {
    if (!ended()) into.push(String(chunk));
    const done = rest.find(each => typeof each === "function");
    if (typeof done === "function") (done as () => void)();
    return true;
  };
}

/**
 * What `run` wrote and the code it ended with: the first `process.exit` it reached, as a real
 * process has no second, or 0 where it returned.
 */
export async function captureRun(
  run: () => Promise<unknown>
): Promise<ProgramRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exited: number | undefined;
  const ended = () => exited !== undefined;
  vi.spyOn(process.stdout, "write").mockImplementation(
    recordInto(stdout, ended)
  );
  vi.spyOn(process.stderr, "write").mockImplementation(
    recordInto(stderr, ended)
  );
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
    exited ??= typeof code === "number" ? code : 0;
    throw new Exited(`process.exit(${exited})`);
  });
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
  } finally {
    vi.restoreAllMocks();
  }
  return {
    code: exited ?? 0,
    stdout: stdout.join(""),
    stderr: stderr.join(""),
  };
}

/**
 * Runs `nextly <args>` with the real program, as a person at a terminal would not: no colour. With
 * `operations`, the program builds its commands from those instead of core's list.
 */
export function runProgram(
  args: readonly string[],
  operations?: readonly OperationDefinition[]
): Promise<ProgramRun> {
  return captureRun(async () => {
    const program = createProgram({
      beforeAction: () => loadCliEnvironment(undefined, process.cwd()),
      ...(operations === undefined ? {} : { operations }),
    });
    program.exitOverride();
    await program.parseAsync(["node", "nextly", ...args, "--no-color"]);
  });
}
