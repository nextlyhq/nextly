/**
 * Clears the coding-agent markers from a test's environment, so a run reads as a person's however
 * the test itself is run (`asPerson`).
 */
import { vi } from "vitest";

import { asPerson } from "./person-environment";

/** Stubs out, for the test, each variable that marks an agent. Undone by `vi.unstubAllEnvs`. */
export function withoutAgentMarkers(): void {
  const person = asPerson(process.env);
  for (const name of Object.keys(process.env)) {
    if (!(name in person)) vi.stubEnv(name, undefined);
  }
}
