/**
 * The CLI's notice about usage data: shown once on each machine for each
 * notice version, before the first event that version allows, on standard
 * error so a command's `--json` document stays whole. A machine that saw an
 * earlier version sees it again once, which is how it learns what changed.
 *
 * The never-sent sentence is the docs page's own (`docs/telemetry.mdx`),
 * wrapped for a terminal; a test holds the two together.
 *
 * @module cli/usage-data/notice
 */

/** The notice's lines, as printed. */
export const NOTICE_LINES: readonly string[] = Object.freeze([
  "",
  "Anonymous usage data",
  "",
  "Nextly sends anonymous usage data about each nextly command: its name, how",
  "it ended and how long it took, whether a person or a coding agent ran it,",
  "the environment of the site it acted on (local, staging or production), and",
  "the operating system, processor type, package manager and Node.js and",
  "Nextly versions.",
  "",
  "Never sent: your name or email, file paths or folder names, project or site",
  "names, URLs or host names, the names you give collections, fields or plugins,",
  "content of any kind, environment values, connection strings, keys, or error",
  "messages and stack traces.",
  "",
  "Earlier releases also sent the first word typed after nextly when a command",
  "failed. This release does not.",
  "",
  "What is sent: https://nextlyhq.com/docs/telemetry",
  "Turn it off: nextly telemetry disable (or set NEXTLY_TELEMETRY_DISABLED=1)",
  "",
  "This notice shows once, and again when Nextly sends more.",
  "",
]);

/** What showing the notice reads and writes: the machine's store, and standard error. */
export interface NoticeMachine {
  /** The highest notice version this machine has shown. */
  shown: number;
  /** Records that `version` was shown. */
  markShown(version: number): void;
  write(text: string): void;
}

/**
 * Shows the notice of `version` where this machine has not shown it yet, and
 * records it as shown; answers whether it was shown now.
 */
export function showNoticeOnce(
  version: number,
  machine: NoticeMachine
): boolean {
  if (machine.shown >= version) return false;
  machine.write(`${NOTICE_LINES.join("\n")}\n`);
  machine.markShown(version);
  return true;
}
