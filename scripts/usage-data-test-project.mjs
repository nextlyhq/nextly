/**
 * Marks this process's usage data, and every child it starts, for Nextly's
 * test PostHog project.
 *
 * The usage-data sender reads `NEXTLY_TELEMETRY_PROJECT`: `test` sends a run's
 * events to the test project instead of production. Only a published release
 * sends to production at all: a build from this repository carries no
 * release stamp, so it sends to the test project however it is started. The
 * mark is a second layer for the scripts under `scripts/` that start the
 * playground, or run the `nextly` CLI or `create-nextly-app`: each calls
 * `markTestProject()` before it starts anything, which also covers a build
 * left stamped by a publish that stopped before restoring it.
 *
 * The mark goes on this process's own environment rather than on each spawn's
 * options: children inherit it however their spawn is written, so a launcher
 * cannot compute a marked environment and then pass a different one. The mark
 * only chooses where events go; it never turns usage data on, so a run that
 * switches it off stays off.
 *
 * Its own module, free of side effects until called, so launchers and tests
 * can import it.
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
