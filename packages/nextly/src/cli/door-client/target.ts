/**
 * Where a command runs: on the local project, or on a saved site through its
 * command door. The one answer every part of a run reads: its first line,
 * the run path and `nextly whoami`.
 *
 * A command reaches a saved site only when it names one, with
 * `--site <name>`, or when `NEXTLY_SITE` is set in the process environment.
 * `NEXTLY_SITE` from an environment file is never read: a project's `.env`
 * must not be able to point every command at a live site. There is no
 * remembered "current" site: otherwise every command works on the local
 * project.
 *
 * @module cli/door-client/target
 * @experimental
 */
import type { Command } from "commander";

import { fromProcessEnvironment } from "../environment";

/**
 * The environment variable that names a saved site for every command run
 * where it is set, read from the process environment alone.
 *
 * @experimental
 */
const SITE_VARIABLE = "NEXTLY_SITE";

/**
 * Where a run works: the local project, or the saved site `name`, chosen by
 * `--site` or by `NEXTLY_SITE`.
 *
 * @experimental
 */
export type RunTarget =
  | { readonly kind: "local" }
  | {
      readonly kind: "site";
      readonly name: string;
      readonly from: "--site" | typeof SITE_VARIABLE;
    };

/**
 * Whether a run of `words` (those typed after `nextly`) asks for a saved site, read before any
 * command is found for them: `--site` among them, or `NEXTLY_SITE` in the process environment.
 *
 * @experimental
 */
export function wordsNameSite(words: readonly string[]): boolean {
  return (
    words.some(word => word === "--site" || word.startsWith("--site=")) ||
    fromProcessEnvironment(SITE_VARIABLE) !== undefined
  );
}

/**
 * Where a run of `command` works: the site its `--site` names, else the one
 * `NEXTLY_SITE` names in the process environment, else the local project.
 *
 * @experimental
 */
export function runTargetOf(command: Command): RunTarget {
  const flag = command.opts<{ site?: unknown }>().site;
  if (typeof flag === "string" && flag.trim() !== "") {
    return { kind: "site", name: flag.trim(), from: "--site" };
  }
  const variable = fromProcessEnvironment(SITE_VARIABLE);
  return variable === undefined
    ? { kind: "local" }
    : { kind: "site", name: variable, from: SITE_VARIABLE };
}
