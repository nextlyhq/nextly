/**
 * An environment with no coding agent's marker in it, for a test or a check that must read as a
 * person's run however it is run itself: from an agent's terminal, the marker is set for every
 * process.
 */
import { detectAgent } from "@nextlyhq/telemetry";

/**
 * `env` without the variables that mark a coding agent. They are found by asking the product's one
 * agent list, rather than by a copy of it here, which would fall behind it: first each variable
 * that marks one alone, then, where two mark one together, the first whose absence leaves a
 * person's run.
 */
export function asPerson(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  const left = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => detectAgent({ [name]: value }).run_by !== "agent"
    )
  );
  if (detectAgent(left).run_by !== "agent") return left;
  for (const name of Object.keys(left)) {
    const { [name]: _taken, ...rest } = left;
    if (detectAgent(rest).run_by !== "agent") return rest;
  }
  return left;
}
