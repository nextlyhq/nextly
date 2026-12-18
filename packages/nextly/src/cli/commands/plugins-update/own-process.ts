/**
 * A `nextly` command line run again in a process of its own, for
 * `nextly plugins update`: the add's apply of a newer version, and each
 * plugin of `--all`. A process keeps the code of a plugin it has loaded, so
 * a step that must run a newer version's code runs where none was loaded
 * yet.
 *
 * The process is stopped with the command: a request to end, a closed
 * terminal or a Ctrl+C that reaches only this one is passed on, and its end
 * is waited for, so it changes nothing after the command has put its files
 * back or ended. One the command puts back after (the add's apply) is ended
 * if it has not stopped in time; one that puts its own work back and has
 * nothing after it to do so (an update of `--all`) is waited for however
 * long that takes, each signal passed on for it to answer.
 *
 * @module cli/commands/plugins-update/own-process
 */
import { spawn, type ChildProcess } from "node:child_process";

import { stopWithCommand } from "../../utils/stop-with-command";

/** A problem as a `--json` document carries it. */
export interface DocumentProblem {
  code: string;
  message: string;
  cause: string | null;
  next: string | null;
}

/** What a run in a process of its own ended with, and its document where it wrote one. */
export interface OwnRun<Result> {
  exitCode: number;
  result: Result | null | undefined;
  problem: DocumentProblem | undefined;
  /** Whether this command was asked to stop while the run went on. */
  stopped: boolean;
}

/** The signals that stop a run. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Passes each stop signal to `child`, which shares this process's group, and
 * says whether one came; it never ends the child itself. A Ctrl+C at a
 * terminal reaches the child by itself, so that one is not passed again.
 */
function passStops(child: ChildProcess): { ended(): Promise<boolean> } {
  let stopped = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    stopped = true;
    if (signal === "SIGINT" && process.stdin.isTTY) return;
    child.kill(signal);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  return {
    ended() {
      for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
      return Promise.resolve(stopped);
    },
  };
}

/** How this process was started, before its own arguments: node's flags and the CLI's entry. */
const THIS_COMMAND: readonly string[] = [
  ...process.execArgv,
  process.argv[1] ?? "",
];

/**
 * Runs this command line again, as `nextly <args>`, in a process of its own,
 * started as this one was (or as `command` says, for a test). With `json`,
 * the run asks nothing, writes its progress to standard error and its
 * document is read back; otherwise it shares the terminal. `patient` waits
 * for a stopped run however long it takes, for one that puts its own work
 * back.
 */
export function inItsOwnProcess<Result>(
  args: readonly string[],
  json: boolean,
  how: {
    command?: readonly string[];
    patient?: boolean;
    /** What the run reads on its standard input, which nothing else on the machine can see. */
    input?: string;
    /** Variables set for the run beside this process's own. */
    env?: Readonly<Record<string, string>>;
  } = {}
): Promise<OwnRun<Result>> {
  return new Promise((done, failed) => {
    // Its own input where it is given one; else, as text, this terminal,
    // so it can ask its question there.
    const stdin =
      how.input !== undefined ? "pipe" : json ? "ignore" : "inherit";
    const child = spawn(
      process.execPath,
      [...(how.command ?? THIS_COMMAND), ...args],
      {
        stdio: json
          ? [stdin, "pipe", "inherit"]
          : [stdin, "inherit", "inherit"],
        env: { ...process.env, ...how.env },
      }
    );
    child.stdin?.end(how.input);
    // It shares this process's group, so a signal is passed to it alone.
    const watched =
      how.patient === true
        ? passStops(child)
        : stopWithCommand(child, {
            name: "the run in its own process",
            group: false,
          });
    let output = "";
    child.stdout?.on("data", chunk => (output += String(chunk)));
    child.on("error", error => {
      watched.ended().then(() => failed(error), failed);
    });
    child.on("close", code => {
      let document:
        | { result: Result | null; errors: DocumentProblem[] }
        | undefined;
      try {
        document = json ? (JSON.parse(output) as typeof document) : undefined;
      } catch {
        // A run that wrote no document ended before it could say why.
        document = undefined;
      }
      watched.ended().then(
        stopped =>
          done({
            exitCode: code ?? 1,
            result: document?.result,
            problem: document?.errors[0],
            stopped,
          }),
        failed
      );
    });
  });
}
