/**
 * What the installer says about usage data, in one place: the line before
 * the first question, its form for a run with no terminal, the line said
 * when usage data is turned off, the review row's words, and the done
 * screen's line. Each names only a way to turn usage data off that works at
 * that moment: `--no-telemetry` (and the variable) before anything is
 * asked, the review's row during the questions, and the project's own
 * `nextly telemetry disable` once the project exists.
 *
 * @experimental
 */
import type { UsageOffReason, UsageState } from "./start-switch";

/** Where the page that says what is collected lives. */
const USAGE_DATA_DOCS = "https://nextlyhq.com/docs/telemetry";

/** Said before the first question to a person at a terminal. */
export const START_LINE =
  "Nextly sends anonymous usage data. Turn it off: --no-telemetry";

/** Said on standard error before the first event when no terminal is there. */
export const START_LINE_NO_TERMINAL =
  "Nextly sends anonymous usage data. Turn it off: --no-telemetry or NEXTLY_TELEMETRY_DISABLED=1";

/** How usage data is turned back on, once it was turned off on this machine. */
const TURN_BACK_ON = "npx nextly telemetry enable";

/** Said once when `--no-telemetry` or the review's row turns usage data off. */
export const OFF_LINE: string = `Usage data is off, and saved off on this machine. Turn it back on in your project: ${TURN_BACK_ON}`;

/** Said above the review once its row turned usage data off. */
export const REVIEW_OFF_LINE =
  "Usage data is off for the rest of this run, and saved off on this machine.";

/** What usage data is, under the review's row while it is on. */
const REVIEW_SENTENCE: string = `Anonymous: never your name, code, file paths or secrets. ${USAGE_DATA_DOCS}`;

/** The review's row while usage data is on. */
const REVIEW_ROW_ON = "Usage data: on · change";

/** The done screen's line for a debug run, which printed its events instead. */
export const DONE_LINE_DEBUG =
  "Usage data was printed, not sent (NEXTLY_TELEMETRY_DEBUG is set).";

/** The done screen's line, for a run that sent usage data. */
export const DONE_LINE =
  "Anonymous usage data is on. Turn it off: npx nextly telemetry disable";

/** The review's row while usage data is off, saying why. */
const REVIEW_ROW_OFF: Readonly<Record<UsageOffReason, string>> = {
  "no-telemetry": `Usage data: off, saved on this machine. Turn it back on: ${TURN_BACK_ON}`,
  review: `Usage data: off, saved on this machine. Turn it back on: ${TURN_BACK_ON}`,
  "machine-setting": `Usage data: off on this machine. Turn it back on: ${TURN_BACK_ON}`,
  DO_NOT_TRACK: "Usage data: off (DO_NOT_TRACK is set)",
  NEXTLY_TELEMETRY_DISABLED:
    "Usage data: off (NEXTLY_TELEMETRY_DISABLED is set)",
  ci: "Usage data: off in CI",
  "deploy-build": "Usage data: off in a deploy build",
  "dry-run": "Usage data: off for a dry run",
  "not-started": "Usage data: off",
};

/** The review's usage row as text: its line, and the sentence under it when on. */
export function reviewRowText(state: UsageState): {
  line: string;
  sentence?: string;
} {
  if (state.on) return { line: REVIEW_ROW_ON, sentence: REVIEW_SENTENCE };
  return { line: REVIEW_ROW_OFF[state.reason] };
}
