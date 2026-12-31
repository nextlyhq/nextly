/**
 * Reading one answer at the person's terminal: the question on standard error, so `--json` keeps
 * standard output one document, and the line typed back on standard input.
 *
 * @module cli/site-questions/terminal-answer
 * @experimental
 */
import { INTERRUPTED, type TerminalAnswer } from "./index";

/**
 * Asks `question` on standard error and answers with the line typed, without its line break; null
 * where the person ended the input (Ctrl-D, a closed pipe), which the caller takes as no; or
 * `INTERRUPTED` where they pressed Ctrl-C, which is no answer at all: the caller stops the run as
 * interrupted. At a prompt the terminal is in raw mode, so Ctrl-C reaches readline as a key and
 * comes back as its `SIGINT` event, never as the process's signal. Loads `node:readline` here, on
 * the one path that asks.
 *
 * @experimental
 */
export async function answerAtTerminal(
  question: string
): Promise<TerminalAnswer> {
  const { createInterface } = await import("node:readline");
  return new Promise(resolve => {
    const lines = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });
    let settled = false;
    // The first of an answer, Ctrl-C and the end of input decides; closing the reader after it
    // reports a close, which must not answer again.
    const settle = (answer: TerminalAnswer): void => {
      if (settled) return;
      settled = true;
      lines.close();
      resolve(answer);
    };
    lines.on("SIGINT", () => {
      process.stderr.write("\n");
      settle(INTERRUPTED);
    });
    lines.on("close", () => settle(null));
    lines.question(`${question} `, answer => settle(answer));
  });
}
