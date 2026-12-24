/**
 * The gates a shell script runs, read from its text: `.husky/pre-push` and the
 * scripts of CI's jobs that mirror it.
 *
 * A gate is read as a line that runs `pnpm`, after any environment assignments
 * or a leading `if !`, and is named by what it runs: the script for
 * `pnpm <script>` and `pnpm run <script>`, the task for `pnpm turbo <task>`.
 * Its options are not compared, since the hook narrows `turbo test` to what a
 * push affects and a CI job runs every workspace. A gate written another way,
 * such as `node scripts/…`, is not read here.
 *
 * Its own module because two tests ask the same question of the hook: the
 * Windows jobs' match with it, and the list of CI's checks that says which of
 * them the hook runs. Two readings of one hook would drift, and the drift
 * would pass both.
 *
 * @module hook-gates
 */

/** Installing dependencies prepares a job; it is not a gate. */
const NOT_GATES = new Set(["install"]);

const PNPM_LINE = /^\s*(?:if\s+!\s+)?(?:[A-Z_]+=\S+\s+)*pnpm\s+(.+)$/;

/**
 * The gates the lines of a script run, by name.
 *
 * @param {string} text a shell script
 * @returns {Set<string>} each gate's name
 */
export function gatesIn(text) {
  const gates = new Set();
  for (const line of text.split("\n")) {
    const match = PNPM_LINE.exec(line);
    if (!match) continue;
    const [first, second] = match[1].trim().split(/\s+/);
    const name =
      first === "turbo" ? `turbo ${second}` : first === "run" ? second : first;
    if (!NOT_GATES.has(name)) gates.add(name);
  }
  return gates;
}
