/**
 * Which of an operation's doors the command line is, and so whether it has a command: the one
 * rule, read where the CLI builds its commands and runs them, where the commands document lists
 * them, and where `nextly agents setup` writes the coding tools' rules for them.
 *
 * @module operations/doors
 * @experimental
 */
import type { Door } from "./definition";

/**
 * The doors the command line is: on the person's machine, in a deploy pipeline, and in front of a
 * saved site with `--site`.
 */
const COMMAND_LINE_DOORS: ReadonlySet<Door> = new Set<Door>([
  "local",
  "deploy",
  "site",
]);

/** The doors `operation` runs on from the command line: never a chat app's. */
export function commandLineDoors(operation: {
  readonly doors: readonly Door[];
}): Door[] {
  return operation.doors.filter(door => COMMAND_LINE_DOORS.has(door));
}

/**
 * Whether the command line reaches `operation`. One on none of its doors (one only chat apps
 * reach) gets no command, since every run of it would be refused.
 */
export function onCommandLine(operation: {
  readonly doors: readonly Door[];
}): boolean {
  return commandLineDoors(operation).length > 0;
}
