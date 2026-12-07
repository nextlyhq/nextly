/**
 * Whether usage data is sent for this run, for the review's "Usage data"
 * row. Read from the usage-data client's own state, so the row never says
 * "on" for a run that sends nothing (a dry run, `DO_NOT_TRACK`, turned off
 * on this machine). A client that can't say is read as on, the default.
 */
import * as telemetry from "@nextlyhq/telemetry";

export function usageDataOn(): boolean {
  try {
    return !telemetry.getStatus().disabled;
  } catch {
    return true;
  }
}
