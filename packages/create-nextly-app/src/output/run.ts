/**
 * What one run of the installer writes, and where. Text goes to the screen
 * as it always has; with `--json` (or `NEXTLY_OUTPUT=json`) standard output
 * carries one JSON document and nothing else, and everything said along the
 * way goes to standard error. Without a terminal, neither stream carries a
 * cursor or colour code, whatever `CI` or `FORCE_COLOR` say.
 *
 * The document is written once, however the run ends: when the program
 * returns, and from `process.exit`, which a stop part-way calls. Both lead
 * here, so every way out writes the same document.
 *
 * @experimental
 */
import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";

import type { SetupPlan } from "../plan";

/** `json`: one document on standard output, everything else on standard error. */
export type OutputMode = "json" | "text";

/**
 * JSON with `--json`, or `NEXTLY_OUTPUT=json` for a caller that sets it once
 * for every Nextly command, as the `nextly` CLI reads it.
 */
export function outputModeOf(
  flags: { json?: boolean },
  env: Readonly<Record<string, string | undefined>>
): OutputMode {
  if (flags.json === true) return "json";
  return env.NEXTLY_OUTPUT === "json" ? "json" : "text";
}

/** Whether `args` (or the environment) ask for the JSON document. */
export function asksForJson(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): boolean {
  return outputModeOf({ json: args.includes("--json") }, env) === "json";
}

/** An error or a warning, in the shape the `nextly` CLI's document has. */
export interface Problem {
  code: string;
  /** What happened, in plain words. */
  message: string;
  cause: string | null;
  next: string | null;
  docs: string | null;
}

/** A problem with only its code and message known. */
export function problem(code: string, message: string): Problem {
  return { code, message, cause: null, next: null, docs: null };
}

/** The installer's result: where the project is and what it was made from. */
export interface ProjectResult {
  /** The project's folder, absolute. */
  path: string;
  plan: SetupPlan;
  /** The command that makes the same plan; not printed by this release. */
  recreate: string | null;
  /** What was created, as data; not reported by this release. */
  created: null;
  /** The next steps, one line each. */
  next: string[];
  /**
   * Whether anonymous usage data was sent for this run: "off" for a dry run,
   * which sends nothing, and for a run told not to.
   *
   * @experimental
   */
  usageData: "on" | "off";
}

/**
 * The document `--json` writes: the `nextly` CLI's envelope, every key
 * always present and an absent fact null. The installer is not an operation
 * of a project, so it names no target, actor, run plan, approval, job or
 * page; its setup plan is in `result.plan`.
 *
 * @experimental
 */
export interface InstallerDocument {
  schema: "nextly.project.create/1";
  command: string;
  nextlyVersion: string;
  operation: "project.create";
  ok: boolean;
  exitCode: number;
  target: null;
  actor: null;
  result: ProjectResult | null;
  plan: null;
  approval: null;
  job: null;
  page: null;
  errors: Problem[];
  warnings: Problem[];
}

/** The document for a run that ended with `exitCode`. */
export function installerDocument(args: {
  command: string;
  version: string;
  exitCode: number;
  result: ProjectResult | undefined;
  errors: readonly Problem[];
  warnings: readonly Problem[];
}): InstallerDocument {
  const ok = args.exitCode === 0;
  return {
    schema: "nextly.project.create/1",
    command: args.command,
    nextlyVersion: args.version,
    operation: "project.create",
    ok,
    exitCode: args.exitCode,
    target: null,
    actor: null,
    result: ok ? (args.result ?? null) : null,
    plan: null,
    approval: null,
    job: null,
    page: null,
    errors: [...args.errors],
    warnings: [...args.warnings],
  };
}

/**
 * Writes `text` to standard output now, whole, before anything else can
 * run: the process may be about to exit, and a pipe's own writes finish
 * later. A pipe that is full for a moment is waited out.
 */
export function writeStdoutNow(text: string): void {
  const bytes = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    try {
      offset += fs.writeSync(1, bytes, offset);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
  }
}

type Done = (error?: Error | null) => void;
type WriteArgs = [
  chunk: Uint8Array | string,
  encodingOrDone?: BufferEncoding | Done,
  done?: Done,
];

/** A chunk with every escape sequence taken out. */
function plain(chunk: Uint8Array | string): string {
  const text =
    typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  return stripVTControlCharacters(text);
}

type Write = NodeJS.WriteStream["write"];

/**
 * A write to `target`, through `write` (its own, bound), with escape codes
 * taken out when `target` is not a terminal.
 */
function writer(
  target: NodeJS.WriteStream,
  write: Write
): (...args: WriteArgs) => boolean {
  const strip = !target.isTTY;
  return (...[chunk, ...rest]: WriteArgs): boolean =>
    Reflect.apply(write, undefined, [strip ? plain(chunk) : chunk, ...rest]);
}

/**
 * Replaces `key` on `owner` for the run, and returns how to put back exactly
 * what was there: its own property, or none, where it came from the
 * prototype.
 */
function replace<T extends object, K extends keyof T>(
  owner: T,
  key: K,
  value: T[K]
): () => void {
  const before = Object.getOwnPropertyDescriptor(owner, key);
  Object.defineProperty(owner, key, {
    value,
    writable: true,
    configurable: true,
  });
  return () => {
    if (before) Object.defineProperty(owner, key, before);
    else Reflect.deleteProperty(owner, key);
  };
}

/** The run in progress, which the prompt layer and the colours read. */
let active: RunOutput | undefined;

/** The output of the run in progress, if one has started. */
export function activeRun(): RunOutput | undefined {
  return active;
}

/**
 * Starts a run's output: from here until `end`, the streams and
 * `process.exit` go through it, and the prompt layer reads it.
 *
 * @experimental
 */
export function startRun(args: {
  mode: OutputMode;
  command: string;
  version: string;
}): RunOutput {
  const run = new RunOutput(args, () => {
    if (active === run) active = undefined;
  });
  active = run;
  return run;
}

/**
 * One run's output: the stream routing, the stops and warnings it gathers,
 * and the document it ends with under `--json`. Started by the program
 * (`startRun`) before it reads anything, and ended by it whatever happens.
 *
 * @experimental
 */
export class RunOutput {
  readonly mode: OutputMode;
  private readonly command: string;
  private readonly version: string;
  private readonly errors: Problem[] = [];
  private readonly warnings: Problem[] = [];
  private result: ProjectResult | undefined;
  private written = false;
  private readonly restore: () => void;

  constructor(
    args: { mode: OutputMode; command: string; version: string },
    ended: () => void
  ) {
    this.mode = args.mode;
    this.command = args.command;
    this.version = args.version;
    const { stdout, stderr } = process;
    const outWrite: Write = stdout.write.bind(stdout);
    const errWrite: Write = stderr.write.bind(stderr);
    const exit = process.exit.bind(process);
    const restores = [
      // Under --json, anything written for the screen goes to standard
      // error, the prompt layer's lines and every other module's alike, so
      // standard output holds only the document.
      replace(
        stdout,
        "write",
        this.mode === "json"
          ? writer(stderr, errWrite)
          : writer(stdout, outWrite)
      ),
      replace(stderr, "write", writer(stderr, errWrite)),
      // A stop part-way exits the process where it stands: the document is
      // written first, with the code it exits with.
      replace(process, "exit", (code?: number | string | null) => {
        this.finish(Number(code ?? process.exitCode ?? 0));
        return exit(code);
      }),
    ];
    this.restore = () => {
      for (const undo of restores.reverse()) undo();
      ended();
    };
  }

  /** Records why the run stopped; the document carries it. */
  stop(code: string, message: string): void {
    this.errors.push(problem(code, message));
  }

  /** Records a warning for the document; the caller says it on screen. */
  warn(warning: Problem): void {
    this.warnings.push(warning);
  }

  /** Records what the run made, or would make on a dry run. */
  succeed(result: ProjectResult): void {
    this.result = result;
  }

  /**
   * Writes the document once, under `--json`, for a run ending with
   * `exitCode`. Later calls change nothing.
   */
  finish(exitCode: number): void {
    if (this.written) return;
    this.written = true;
    if (this.mode !== "json") return;
    const document = installerDocument({
      command: this.command,
      version: this.version,
      exitCode,
      result: this.result,
      errors: this.errors,
      warnings: this.warnings,
    });
    writeStdoutNow(`${JSON.stringify(document, null, 2)}\n`);
  }

  /** Puts the streams and `process.exit` back. */
  end(): void {
    this.restore();
  }
}
