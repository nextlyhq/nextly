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
 * back or ended.
 *
 * @module cli/commands/plugins-update/own-process
 */
import { spawn } from "node:child_process";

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

/** How this process was started, before its own arguments: node's flags and the CLI's entry. */
const THIS_COMMAND: readonly string[] = [
  ...process.execArgv,
  process.argv[1] ?? "",
];

/**
 * Runs this command line again, as `nextly <args>`, in a process of its own,
 * started as this one was (or as `command` says, for a test). With `json`,
 * the run asks nothing, writes its progress to standard error and its
 * document is read back; otherwise it shares the terminal.
 */
export function inItsOwnProcess<Result>(
  args: readonly string[],
  json: boolean,
  command: readonly string[] = THIS_COMMAND
): Promise<OwnRun<Result>> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [...command, ...args], {
      stdio: json ? ["ignore", "pipe", "inherit"] : "inherit",
    });
    // It shares this process's group, so a signal is passed to it alone.
    const watched = stopWithCommand(child, {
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
