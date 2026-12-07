/**
 * Why usage data is off for an installer run, and the one rule the new
 * project's "Share anonymous usage data" switch starts from: off when a
 * person said no, on when the run was off only because of where it ran.
 *
 * @experimental
 */
import type { ToolsOffReason } from "@nextlyhq/telemetry";

/**
 * Why a run sends nothing: a rule of the usage-data guard, `--no-telemetry`,
 * the review's usage row turned off, a dry run, which sends nothing, or a
 * setup called directly, with no run to send from.
 */
export type UsageOffReason =
  | ToolsOffReason
  | "no-telemetry"
  | "review"
  | "dry-run"
  | "not-started";

/** Whether usage data is sent for a run, and if not, why not. */
export type UsageState =
  | { on: true }
  | { on: false; reason: UsageOffReason; personSaidNo: boolean };

/**
 * Whether the new project's first-admin switch starts off. A person's "no"
 * counts however it was said: `--no-telemetry`, the review's row, the
 * machine's own setting, `DO_NOT_TRACK` or `NEXTLY_TELEMETRY_DISABLED`. A
 * run that was off only because it ran in CI or a deploy build is no one's
 * "no", so its site's switch starts on.
 */
export function switchStartsOff(state: UsageState): boolean {
  return !state.on && state.personSaidNo;
}
