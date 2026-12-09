/**
 * One `nextly` run's usage data, from the words typed to the last exit: the
 * one `command_run` the run sends, whichever way it ends.
 *
 * The run's own endings come through `end`, which sends and waits (at most 2
 * seconds, saying nothing whatever the network does) before the process
 * exits: success, a failure thrown out of a command, and Commander refusing
 * the words typed, which `throwRefusals` turns into an error the entry point
 * catches. A run that ends any other way (a command's own `process.exit`, a
 * refusal that exits at once, Ctrl+C) passes the `exit` listener the open run
 * installs, which sends before the process is gone, within the same 2 seconds.
 * `exitRun` is the way out for code that must end the run itself.
 *
 * This module is light: what decides and sends (`./open-run`) is loaded only
 * once a command's action is about to run, or once Commander has refused the
 * words, so `--help`, `--version` and an unknown command's help load nothing.
 *
 * @module cli/usage-data/run
 */
import { CommanderError, type Command } from "commander";

import { setRunEnding } from "./exit";
import type { OpenRun } from "./open-run";

/**
 * Commander's answers that are help or a version rather than a run: they
 * send nothing, and load nothing to decide so.
 */
const ANSWERS: ReadonlySet<string> = new Set([
  "commander.help",
  "commander.helpDisplayed",
  "commander.version",
]);

/** Whether `command` is `nextly telemetry` or one under it: those send nothing. */
function isTelemetryCommand(command: Command): boolean {
  for (let at: Command | null = command; at !== null; at = at.parent) {
    if (at.name() === "telemetry" && at.parent?.parent === null) return true;
  }
  return false;
}

/** The usage data of one run of the CLI. */
export class CommandRunUsage {
  private readonly startedAt = performance.now();
  private program: Command | undefined;
  private actionStarted = false;
  /** Set for a run that sends nothing at all (`nextly telemetry …`). */
  private silent = false;
  private opened: OpenRun | undefined;

  /**
   * `argv` as the entry point was given it: node, the script, then the words.
   * The run becomes the one `exitRun` ends.
   */
  constructor(private readonly argv: readonly string[]) {
    setRunEnding(exitCode => this.end(exitCode));
  }

  /** The words typed after `nextly`. */
  private get words(): readonly string[] {
    return this.argv.slice(2);
  }

  /**
   * Makes Commander throw its refusal of the words typed (an unknown command,
   * option or argument) and its help or version answer, rather than exit, so
   * the entry point ends the run and the refusal's event is sent. Once a
   * command's action has started, Commander exits as it always has, and the
   * `exit` listener sends.
   */
  throwRefusals(program: Command): void {
    this.program = program;
    const visit = (command: Command): void => {
      command.exitOverride(error => {
        if (!this.actionStarted) throw error;
      });
      for (const child of command.commands) visit(child);
    };
    visit(program);
  }

  /**
   * Opens the run's usage data as `action` is about to run, once the
   * environment files are read: decides whether it is on, shows the notice
   * where owed, and for a command that runs until stopped sends its event now.
   */
  async actionStarting(program: Command, action: Command): Promise<void> {
    this.program = program;
    this.actionStarted = true;
    if (isTelemetryCommand(action)) {
      this.silent = true;
      return;
    }
    const { openCommandRun, nameOfAction } = await import("./open-run");
    this.opened = openCommandRun({
      name: nameOfAction(program, action, this.words),
      startedAt: this.startedAt,
      action,
    });
  }

  /**
   * Ends the run's usage data with `exitCode`: its closing event, then the
   * wait for it. `failure` is what the run ended on, where it failed; one
   * Commander threw before any action is the refusal of the words typed, and
   * its help or version answer sends nothing.
   */
  async end(exitCode: number, failure?: unknown): Promise<void> {
    if (this.silent) return;
    if (failure instanceof CommanderError && ANSWERS.has(failure.code)) return;
    if (this.opened === undefined) {
      const program = this.program;
      if (program === undefined) return;
      const { openRefusedRun } = await import("./open-run");
      this.opened = openRefusedRun({
        program,
        words: this.words,
        failure,
        startedAt: this.startedAt,
      });
    }
    await this.opened?.close(exitCode);
  }
}
