/**
 * What `scripts/check-cli-startup.mjs` reads from the source, as one module:
 * the program, the helpers that list and judge its invocations, and the
 * start-up probe's variable and line. One module because the script loads
 * TypeScript through a loader that gives each load a graph of its own, and the
 * first-line declarations live in a module both the program and the judge use:
 * loaded apart, the judge would read a registry the program never wrote to.
 */
import { detectAgent } from "@nextlyhq/telemetry";

export { createProgram } from "../../program";
// The variable that stops a run at a named point, and the line it writes there.
export {
  STARTUP_PROBE_ENV,
  STARTUP_PROBE_EXIT,
  STARTUP_PROBE_LINES,
} from "../../startup-probe";

export { answerOnlyInvocations, wrongAnswer } from "./answer-only-invocations";
export {
  codeLoadInvocations,
  commandPathOf,
  connectInvocations,
  firstLineInvocations,
  firstNonBlankLine,
  wrongFirstLine,
} from "./first-line-invocations";

/**
 * `env` without each variable that alone marks a coding agent, by the
 * product's one agent list, so a timed run reads as a person's however the
 * check is run: from an agent's terminal, a command that takes `--json` would
 * otherwise print the agent's JSON hint before its own first line.
 */
export function asPerson(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => detectAgent({ [name]: value }).run_by !== "agent"
    )
  );
}
