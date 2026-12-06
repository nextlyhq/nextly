/**
 * Marks a run's usage data for Nextly's test PostHog project.
 *
 * The usage-data sender reads `NEXTLY_TELEMETRY_PROJECT`: `test` sends a run's
 * events to the test project instead of production. Every script in this
 * repository that starts the playground, or runs the `nextly` CLI or
 * `create-nextly-app`, passes its children this mark, so the team's own runs
 * never count as real installs. The mark only chooses where events go; it
 * never turns usage data on, so a run that switches it off stays off.
 *
 * Its own module, free of side effects, so the launchers and their test can
 * import it without starting anything. `as-test-project.mjs` is the command
 * line form for package.json scripts.
 *
 * @module usage-data-test-project
 */

/** The variable the sender reads, and the value that means the test project. */
const TEST_PROJECT_VARIABLE = "NEXTLY_TELEMETRY_PROJECT";
const TEST_PROJECT_VALUE = "test";

/**
 * `env` with the test-project mark set, whatever it said before: a script in
 * this repository never sends to production, even when the shell names it.
 *
 * @param {Record<string, string|undefined>} env - the environment a child is about to get.
 * @returns {Record<string, string|undefined>} a copy carrying the mark.
 */
export function withTestProject(env) {
  return { ...env, [TEST_PROJECT_VARIABLE]: TEST_PROJECT_VALUE };
}
