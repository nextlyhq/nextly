/**
 * The commands that run until they are stopped, such as a watcher, whose
 * `command_run` is sent when they start, without an exit code: their end is
 * a person stopping them, which says nothing about how the run went.
 *
 * Declared beside the command, as its first line is, and imports nothing, so
 * declaring it loads no usage data.
 *
 * @module cli/usage-data/runs-until-stopped
 */
import type { Command } from "commander";

/** When a declared command runs until stopped, from the options it was given. */
type When = (options: Record<string, unknown>) => boolean;

const DECLARED = new WeakMap<Command, When>();

/**
 * Records that `command` runs until it is stopped: always, or only with the
 * options `when` names (`--watch`). Returns it, for a declaration's chain.
 */
export function declareRunsUntilStopped<C extends Command>(
  command: C,
  when: When = () => true
): C {
  DECLARED.set(command, when);
  return command;
}

/** Whether this run of `command`, with the options it was given, runs until stopped. */
export function runsUntilStopped(command: Command): boolean {
  return DECLARED.get(command)?.(command.opts()) === true;
}
