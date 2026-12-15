/**
 * The environment mark's words: the environment's name as the admin says it
 * (production is "Live"), the mark's name ("No environment" where
 * `NEXTLY_ENV` holds a value that isn't one), and the accessible names of the
 * mark and its tag, each in words, so the colour never carries the meaning
 * alone.
 *
 * Kept out of the shell every page shares: they load with the mark as drawn,
 * System health and Settings › Environments.
 *
 * @module components/features/environments/environment-mark-words
 */

import type {
  EnvironmentMark,
  HeldEnvironment,
} from "./environment-mark-model";

/** The environment's name in the admin: production is "Live". */
export function environmentName(environment: HeldEnvironment): string {
  return environment === "production"
    ? "Live"
    : environment === "staging"
      ? "Staging"
      : "Local";
}

/** The mark's name in words: the environment's, or "No environment". */
export function markName(mark: EnvironmentMark): string {
  return mark.environment === null
    ? "No environment"
    : environmentName(mark.environment);
}

/**
 * The mark's accessible name: the environment, its label and whether it is
 * held, in words, and that it opens the details.
 */
export function markAccessibleName(mark: EnvironmentMark): string {
  const label = mark.label === null ? "" : `, labelled ${mark.label}`;
  const held = mark.held ? ". Held: nothing is sent" : "";
  return `Environment: ${markName(mark)}${label}${held}. Open details`;
}

/** The inline tag's accessible name, as System health and Settings show it. */
export function tagAccessibleName(
  mark: EnvironmentMark,
  withLabel: boolean
): string {
  const label =
    withLabel && mark.label !== null ? `, labelled ${mark.label}` : "";
  return `Environment: ${markName(mark)}${label}${mark.held ? ", held" : ""}`;
}
