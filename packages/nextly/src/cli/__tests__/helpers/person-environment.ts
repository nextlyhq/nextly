/**
 * An environment with no coding agent's marker in it, for a test or a check that must read as a
 * person's run however it is run itself: from an agent's terminal, the marker is set for every
 * process.
 */
import { detectAgent } from "@nextlyhq/telemetry";

/**
 * The agent `env` alone marks, or undefined for none: the marker file some agents' machines hold
 * is taken for absent, since no change to an environment clears it.
 */
function markedAgent(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  const by = detectAgent(env, { fileExists: () => false });
  return by.run_by === "agent" ? (by.agent ?? "other") : undefined;
}

/**
 * `env` without the variables that mark a coding agent. They are found by asking the product's one
 * agent list, rather than by a copy of it here, which would fall behind it: first each variable
 * that marks one alone, then, while two still mark one together, the one of them whose absence
 * leaves another answer.
 */
export function asPerson(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  let left = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => markedAgent({ [name]: value }) === undefined
    )
  );
  for (;;) {
    const agent = markedAgent(left);
    if (agent === undefined) return left;
    const names = Object.keys(left);
    const without = (name: string) =>
      Object.fromEntries(Object.entries(left).filter(([key]) => key !== name));
    const taken = names.find(name => markedAgent(without(name)) !== agent);
    // No one variable makes the answer: a marker of a kind this can't clear.
    if (taken === undefined) return left;
    left = without(taken);
  }
}
