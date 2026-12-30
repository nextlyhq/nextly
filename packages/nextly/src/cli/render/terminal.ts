/**
 * What a run's terminal and caller decide about how the CLI talks to them: whether it may wait for
 * an answer, whether its text is in color, and whether a caller that looks like a coding agent is
 * told about `--json`.
 *
 * Agent detection reads the product's one list of agent markers (`@nextlyhq/telemetry`'s
 * `detectAgent`, `AI_AGENT` first). It chooses these defaults: never JSON, which only `--json` or
 * `NEXTLY_OUTPUT=json` asks for (`output-mode.ts`). Who a run acts for is the run path's question,
 * answered from the acting identity, and no marker gives a run anything it wouldn't have without
 * one. A marker can only take away: a run on this machine that a known tool makes isn't taken for
 * one at a terminal, so what is kept for a terminal is refused it, and it isn't told the revision an
 * out-of-date change would need (`operations/run/cli-this-machine.ts`). A tool that sets no marker
 * is not told apart from a person.
 *
 * @module cli/render/terminal
 * @experimental
 */
import type { OutputMode } from "./output-mode";

/** The facts a run's defaults are chosen from. */
export interface RunConditions {
  /** Standard output is a terminal, not a pipe or a file. */
  stdoutIsTerminal: boolean;
  /** `--non-interactive` was given. */
  nonInteractive: boolean;
  /** A known coding agent runs the CLI, by its environment's markers. */
  agentDetected: boolean;
}

/** The one line an agent is told when it runs a command that takes `--json` without it. */
export const JSON_HINT =
  "Running for an agent? Add --json for one JSON document on standard output.";

/**
 * The coding agent `env` shows running the CLI, by its environment's markers, or null where none
 * does: "other" for one marked as an agent but not known by name. Loaded with the run, not with
 * the program, so `--help` and `--version` load nothing for it.
 */
export async function agentIn(
  env: Readonly<Record<string, string | undefined>>
): Promise<string | null> {
  const { detectAgent } = await import("@nextlyhq/telemetry");
  const found = detectAgent(env);
  return found.run_by === "agent" ? (found.agent ?? "other") : null;
}

/** Whether `env` shows a known coding agent running the CLI (`agentIn`). */
export async function agentDetectedIn(
  env: Readonly<Record<string, string | undefined>>
): Promise<boolean> {
  return (await agentIn(env)) !== null;
}

/**
 * Whether a run asks nothing: `--non-interactive`, or an agent, which has no one at the keyboard
 * to answer even where a terminal is attached. A missing terminal and `CI` are `canPrompt`'s own
 * checks, made on top of this.
 */
export function promptsOff(
  conditions: Pick<RunConditions, "nonInteractive" | "agentDetected">
): boolean {
  return conditions.nonInteractive || conditions.agentDetected;
}

/**
 * Whether a run's text is in color: only on a terminal that takes it (`colorSupported`, which
 * honours `NO_COLOR`). Piped or written to a file, text is plain, with no escape codes.
 */
export function textInColor(
  conditions: Pick<RunConditions, "stdoutIsTerminal">,
  colorSupported: boolean
): boolean {
  return conditions.stdoutIsTerminal && colorSupported;
}

/**
 * The hint an agent is given: only when it runs, as text, a command that takes `--json`. Never
 * a change of output: the run still writes text.
 */
export function jsonHintFor(args: {
  mode: OutputMode;
  conditions: Pick<RunConditions, "agentDetected">;
  takesJson: boolean;
}): string | undefined {
  return args.mode === "text" && args.conditions.agentDetected && args.takesJson
    ? JSON_HINT
    : undefined;
}
