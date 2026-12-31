/**
 * A plugin's start-up writes, recorded as one row for that plugin.
 *
 * Whatever a plugin's `init` and `onReady` write (sample entries, a settings
 * default, a role) is counted into one run of the plugin's own, and the run's
 * row names the plugin as its actor with the counts, rather than a row per
 * write or none at all. A start-up that wrote nothing gets no row: every boot
 * runs it, and a row saying a plugin started and changed nothing would only
 * bury the rows that matter. A start-up that throws is recorded as failed.
 *
 * Each run keeps its marker from its first write, so a process that dies
 * part-way through a plugin's start-up is recorded as stopped at the next
 * start, and a start-up that writes nothing costs the database nothing.
 *
 * @module plugins/plugin-startup-run
 */
import { failureCode } from "../domains/audit/failure-code";
import {
  appSystemRunTarget,
  finishSystemRun,
  openSystemRun,
  runInSystemRun,
  type SystemRun,
} from "../domains/audit/system-run";

/**
 * The start-up runs of one boot's plugins: each plugin's `init` and `onReady`
 * run inside its one run, and every run ends once the last `onReady` has.
 */
export class PluginStartupRuns {
  private readonly runs = new Map<string, Promise<SystemRun | undefined>>();

  /**
   * Run one of `plugin`'s start-up hooks inside its run, opening the run with
   * its first hook. Where the app has no database registered, the hook runs
   * as it always has, unrecorded.
   *
   * A hook that throws ends the boot: its plugin's run is recorded as failed,
   * every other run as it stands, and the error rethrown.
   */
  async run(plugin: string, hook: () => unknown): Promise<void> {
    const run = await this.runOf(plugin);
    if (run === undefined) {
      await hook();
      return;
    }
    try {
      await runInSystemRun(run, async () => {
        await hook();
      });
    } catch (error) {
      await finishSystemRun(run, "failed", {
        facts: { failedReason: failureCode(error) },
      });
      await this.finishAll();
      throw error;
    }
  }

  /** End every plugin's run: a row for each one that wrote something. */
  async finishAll(): Promise<void> {
    for (const opened of this.runs.values()) {
      const run = await opened;
      if (run !== undefined) {
        await finishSystemRun(run, "finished", { record: "if-changed" });
      }
    }
  }

  private runOf(plugin: string): Promise<SystemRun | undefined> {
    const known = this.runs.get(plugin);
    if (known !== undefined) return known;
    const target = appSystemRunTarget();
    const opened =
      target === undefined
        ? Promise.resolve(undefined)
        : openSystemRun(
            {
              kind: "plugin-start",
              title: plugin,
              actor: { kind: "plugin", plugin },
            },
            target,
            { marker: "first-write" }
          );
    this.runs.set(plugin, opened);
    return opened;
  }
}
