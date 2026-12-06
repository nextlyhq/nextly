/**
 * Marks this process's usage data, and every child it starts, for Nextly's
 * test PostHog project.
 *
 * The usage-data sender reads `NEXTLY_TELEMETRY_PROJECT`: `test` sends a run's
 * events to the test project instead of production. Every script in this
 * repository that starts the playground, or runs the `nextly` CLI or
 * `create-nextly-app`, calls `markTestProject()` before it starts anything, so
 * the team's own runs never count as real installs.
 *
 * The mark goes on this process's own environment rather than on each spawn's
 * options: children inherit it however their spawn is written, so a launcher
 * cannot compute a marked environment and then pass a different one. The mark
 * only chooses where events go; it never turns usage data on, so a run that
 * switches it off stays off.
 *
 * Its own module, free of side effects until called, so launchers and tests
 * can import it. `as-test-project.mjs` is the command-line form for
 * package.json scripts.
 *
 * @module usage-data-test-project
 */

/**
 * Sets the mark on `env` (this process's environment by default), over any
 * value it had: a script in this repository never sends to production, even
 * when the shell names it.
 *
 * @param {Record<string, string|undefined>} [env] - the environment to mark.
 */
export function markTestProject(env = process.env) {
  env.NEXTLY_TELEMETRY_PROJECT = "test";
}
