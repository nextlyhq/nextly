/**
 * How a registration starts the site, and the mode the current one started in.
 *
 * - `full`: as the start or command it is, with every write a start of that kind makes: in
 *   development the schema lock, the code-first sync and review state brought into line with the
 *   workflows.
 * - `plan-only`: for a dry run, which must change nothing. It serves the schema as stored, as a
 *   production start does, and makes none of those writes: no migrations at start, no schema lock,
 *   no code-first sync, no workflow follow-up. A plugin's `init` still runs; it can read the mode
 *   from its context (`ctx.startMode`) to skip writes of its own.
 *
 * @module di/registration-mode
 * @experimental
 */

/**
 * How a registration starts the site (see the module comment).
 *
 * @experimental
 */
export type RegistrationMode = "full" | "plan-only";

/** The mode the current registration started in; `full` before any has. */
let current: RegistrationMode = "full";

/** Records the mode a registration starts in, as it begins. */
export function publishRegistrationMode(mode: RegistrationMode): void {
  current = mode;
}

/**
 * The mode the current registration started in.
 *
 * @experimental
 */
export function registrationMode(): RegistrationMode {
  return current;
}
