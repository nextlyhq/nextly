/**
 * Reading one answer at the person's terminal: the question on standard error, so `--json` keeps
 * standard output one document, and the line typed back on standard input.
 *
 * @module cli/site-questions/terminal-answer
 * @experimental
 */

/**
 * Asks `question` on standard error and answers with the line typed, without its line break, or
 * null where the person pressed Ctrl-C or ended the input (Ctrl-D, a closed pipe): neither is an
 * answer, and the caller takes both as no. Loads `node:readline` here, on the one path that asks.
 *
 * @experimental
 */
export async function answerAtTerminal(
  question: string
): Promise<string | null> {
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
    const settle = (answer: string | null): void => {
      if (settled) return;
      settled = true;
      lines.close();
      resolve(answer);
    };
    lines.on("SIGINT", () => {
      process.stderr.write("\n");
      settle(null);
    });
    lines.on("close", () => settle(null));
    lines.question(`${question} `, answer => settle(answer));
  });
}
