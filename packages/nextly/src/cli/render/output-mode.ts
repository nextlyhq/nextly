/**
 * Whether a run writes its one JSON document or text.
 *
 * JSON only when it is asked for: `--json`, or `NEXTLY_OUTPUT=json` for a caller that sets it once
 * for every command. Never because the caller looks like an agent: detection is a guess, and
 * output that changed with it would surprise a person running the CLI inside an agent's terminal
 * and make the documentation's examples differ from what they see. Agents learn `--json` from
 * their guides instead. What detection does decide (no prompts, no colour) is not this choice.
 *
 * @module cli/render/output-mode
 * @experimental
 */

/** `json`: one document on standard output, everything else on standard error. */
export type OutputMode = "json" | "text";

/** The environment variable that asks every command for JSON, as `--json` does for one. */
export const OUTPUT_ENV = "NEXTLY_OUTPUT";

/**
 * The mode a run writes in: `json` with `--json` or with `NEXTLY_OUTPUT` set to exactly `json`,
 * and `text` otherwise, whatever else the environment holds.
 */
export function outputModeOf(
  flags: { json?: boolean },
  env: Readonly<Record<string, string | undefined>>
): OutputMode {
  if (flags.json === true) return "json";
  return env[OUTPUT_ENV] === "json" ? "json" : "text";
}
