/**
 * Clears the coding-agent markers from a test's environment, so a run reads as a person's however
 * the test itself is run (from a coding agent's terminal, the marker is set for every process).
 *
 * The markers are found by asking the product's one agent list (`@nextlyhq/telemetry`'s
 * `detectAgent`) which of this process's variables alone make it say "agent", rather than by a
 * copy of that list here, which would fall behind it.
 */
import { detectAgent } from "@nextlyhq/telemetry";
import { vi } from "vitest";

/** Stubs out, for the test, each variable that alone marks an agent. Undone by `vi.unstubAllEnvs`. */
export function withoutAgentMarkers(): void {
  for (const [name, value] of Object.entries(process.env)) {
    if (detectAgent({ [name]: value }).run_by === "agent") {
      vi.stubEnv(name, undefined);
    }
  }
}
