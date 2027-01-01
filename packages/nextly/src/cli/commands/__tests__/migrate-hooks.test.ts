/**
 * The plugins' `onMigrate`, as `nextly migrate` runs it once a run leaves
 * nothing pending: only an enabled, installed plugin that declares it, each
 * in a boot of its own scoped to it; nothing booted where none declares it;
 * and a hook that throws reported, the next one still run, and the command's
 * failure named. A plugin whose hook set off handlers the boot stopped at the
 * limit is named, and the command told its work is unfinished; a failure in
 * the same run still wins.
 *
 * The boot is a double here: what booting does, and its teardown, is the
 * lifecycle runner's suite's subject, through the same helper.
 */
import { Console } from "node:console";
import { Writable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { PluginLifecycleRecord } from "../../../domains/schema/ownership/plugin-lifecycle-state";
import { isLifecycleCommandBoot } from "../../../domains/schema/ownership/plugin-lifecycle-state";
import type {
  PluginContext,
  PluginDefinition,
} from "../../../plugins/plugin-context";
import { NextlyError } from "../../../errors/nextly-error";
import { createLogger } from "../../utils/logger";
import { runOnMigrateHooks, runPluginsOnMigrate } from "../migrate-hooks";
import type { withBootedPlugins } from "../plugin-hook-boot";

const INSTALLED: PluginLifecycleRecord = { state: "installed" };

function plugin(
  name: string,
  onMigrate?: PluginDefinition["onMigrate"],
  enabled?: boolean
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: "*",
    ...(onMigrate === undefined ? {} : { onMigrate }),
    ...(enabled === undefined ? {} : { enabled }),
  } as PluginDefinition;
}

/**
 * A boot that records which plugin each was scoped to, and whether the
 * install-state gate's command scope was in force while it booted. The
 * handlers of a plugin in `stopped` were still running at the limit.
 */
function bootDouble(stopped: readonly string[] = []) {
  const boots: { running: string; scoped: boolean }[] = [];
  // A generic function, as the helper is: what it answers is what `work`
  // answers, whatever that is.
  const withBoot: typeof withBootedPlugins = async (inputs, _cause, work) => {
    let scoped = false;
    const boot = async (): Promise<void> => {
      scoped = isLifecycleCommandBoot();
    };
    await (inputs.wrapBoot === undefined ? boot() : inputs.wrapBoot(boot));
    boots.push({ running: inputs.running.name, scoped });
    const value = await work(
      name => ({ pluginName: name }) as unknown as PluginContext
    );
    const plugin = inputs.running.logContext.plugin;
    return {
      value,
      handlersFinished: !stopped.some(name => name === plugin),
    };
  };
  return { boots, withBoot };
}

const BOOT = {} as Parameters<typeof runOnMigrateHooks>[0]["boot"];

describe("running the plugins' onMigrate", () => {
  it("boots nothing, and reads no state, where no plugin declares it", async () => {
    const { boots, withBoot } = bootDouble();
    const lifecycle = vi.fn(async () => new Map());
    const outcome = await runOnMigrateHooks({
      plugins: [plugin("@acme/a"), plugin("@acme/b")],
      applied: 3,
      boot: BOOT,
      lifecycle,
      withBoot,
    });
    expect(outcome.ran).toEqual([]);
    expect(boots).toEqual([]);
    expect(lifecycle).not.toHaveBeenCalled();
  });

  it("runs each installed plugin's hook in a boot scoped to it, with what the run applied", async () => {
    const { boots, withBoot } = bootDouble();
    const first = vi.fn();
    const second = vi.fn();
    const outcome = await runOnMigrateHooks({
      plugins: [plugin("@acme/a", first), plugin("@acme/b", second)],
      applied: 2,
      boot: BOOT,
      lifecycle: async () =>
        new Map([
          ["@acme/a", INSTALLED],
          ["@acme/b", INSTALLED],
        ]),
      withBoot,
    });
    expect(outcome.ran).toEqual(["@acme/a", "@acme/b"]);
    expect(first).toHaveBeenCalledWith(
      { pluginName: "@acme/a" },
      { applied: 2 }
    );
    expect(second).toHaveBeenCalledWith(
      { pluginName: "@acme/b" },
      { applied: 2 }
    );
    // One boot each, scoped so only that plugin initialises and the
    // install-state gate does not refuse a sibling not installed yet.
    expect(boots).toEqual([
      { running: "@acme/a's onMigrate", scoped: true },
      { running: "@acme/b's onMigrate", scoped: true },
    ]);
  });

  it("skips a plugin not installed on this database, and a disabled one, without booting for them", async () => {
    const { boots, withBoot } = bootDouble();
    const notInstalled = vi.fn();
    const disabled = vi.fn();
    const installed = vi.fn();
    const outcome = await runOnMigrateHooks({
      plugins: [
        plugin("@acme/new", notInstalled),
        plugin("@acme/off", disabled, false),
        plugin("@acme/on", installed),
      ],
      applied: 0,
      boot: BOOT,
      lifecycle: async () =>
        new Map<string, PluginLifecycleRecord>([
          ["@acme/off", INSTALLED],
          ["@acme/on", INSTALLED],
          ["@acme/gone", { state: "uninstalled" }],
        ]),
      withBoot,
    });
    expect(outcome.ran).toEqual(["@acme/on"]);
    expect(outcome.notInstalled).toEqual(["@acme/new"]);
    expect(notInstalled).not.toHaveBeenCalled();
    expect(disabled).not.toHaveBeenCalled();
    expect(boots).toHaveLength(1);
  });

  it("reports a hook that throws, still runs the next, and names the failure the command ends with", async () => {
    const { withBoot } = bootDouble();
    const next = vi.fn();
    const logged: string[] = [];
    const logger = {
      success: (line: string) => logged.push(`ok ${line}`),
      info: (line: string) => logged.push(`info ${line}`),
      error: (line: string) => logged.push(`error ${line}`),
    } as unknown as Parameters<typeof runPluginsOnMigrate>[0]["logger"];
    const ending = await runPluginsOnMigrate({
      plugins: [
        plugin("@acme/broken", () => {
          throw new Error("the index is unreachable");
        }),
        plugin("@acme/next", next),
      ],
      applied: 1,
      boot: BOOT,
      lifecycle: async () =>
        new Map([
          ["@acme/broken", INSTALLED],
          ["@acme/next", INSTALLED],
        ]),
      logger,
      withBoot,
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(logged).toContain(
      "error @acme/broken: onMigrate failed: the index is unreachable"
    );
    expect(logged).toContain("ok @acme/next: onMigrate done.");
    expect(ending.kind).toBe("failed");
    expect(ending.kind === "failed" && ending.error.publicMessage).toBe(
      "The schema was applied, but the after-migrate step of @acme/broken failed. Run nextly migrate again to finish it."
    );
  });

  it("says what a configuration error asks the operator to change, with no credential", async () => {
    // A boot refused over a Next.js outside nextly's range: its public message is only "Server
    // configuration error.", and the version to install is in its log message.
    const { withBoot } = bootDouble();
    const logged: string[] = [];
    const logger = {
      success: (line: string) => logged.push(`ok ${line}`),
      info: (line: string) => logged.push(`info ${line}`),
      error: (line: string) => logged.push(`error ${line}`),
    } as unknown as Parameters<typeof runPluginsOnMigrate>[0]["logger"];
    await runPluginsOnMigrate({
      plugins: [
        plugin("@acme/pages", () => {
          throw NextlyError.configuration({
            logMessage:
              "nextly cannot start: this app installs next@16.4.6 (supported: ^16.5.1). Install versions inside those ranges.",
            cause: new Error(
              "connect ECONNREFUSED postgres://site:hunter2@db.internal:5432/site"
            ),
          });
        }),
      ],
      applied: 1,
      boot: BOOT,
      lifecycle: async () => new Map([["@acme/pages", INSTALLED]]),
      logger,
      withBoot,
    });
    expect(logged).toContain(
      "error @acme/pages: onMigrate failed: nextly cannot start: this app installs next@16.4.6 (supported: ^16.5.1). Install versions inside those ranges. connect ECONNREFUSED postgres://[redacted]@db.internal:5432/site"
    );
  });

  it("answers no failure when every hook ran", async () => {
    const { withBoot } = bootDouble();
    const logger = {
      success: () => undefined,
      info: () => undefined,
      error: () => undefined,
    } as unknown as Parameters<typeof runPluginsOnMigrate>[0]["logger"];
    expect(
      await runPluginsOnMigrate({
        plugins: [plugin("@acme/a", vi.fn())],
        applied: 0,
        boot: BOOT,
        lifecycle: async () => new Map([["@acme/a", INSTALLED]]),
        logger,
        withBoot,
      })
    ).toEqual({ kind: "done" });
  });

  /** A logger that keeps each line with its level. */
  function loggedLines(): {
    logged: string[];
    logger: Parameters<typeof runPluginsOnMigrate>[0]["logger"];
  } {
    const logged: string[] = [];
    const logger = {
      success: (line: string) => logged.push(`ok ${line}`),
      info: (line: string) => logged.push(`info ${line}`),
      warn: (line: string) => logged.push(`warn ${line}`),
      error: (line: string) => logged.push(`error ${line}`),
    } as unknown as Parameters<typeof runPluginsOnMigrate>[0]["logger"];
    return { logged, logger };
  }

  it("names each plugin whose handlers were stopped at the limit, and answers its work unfinished", async () => {
    const { withBoot } = bootDouble(["@acme/slow"]);
    const { logged, logger } = loggedLines();
    const ending = await runPluginsOnMigrate({
      plugins: [plugin("@acme/slow", vi.fn()), plugin("@acme/quick", vi.fn())],
      applied: 1,
      boot: BOOT,
      lifecycle: async () =>
        new Map([
          ["@acme/slow", INSTALLED],
          ["@acme/quick", INSTALLED],
        ]),
      logger,
      withBoot,
    });
    expect(ending).toEqual({ kind: "unfinished", plugins: ["@acme/slow"] });
    // Each hook ran to its end; only the slow one's handlers were stopped.
    expect(logged).toEqual([
      "ok @acme/slow: onMigrate done.",
      "ok @acme/quick: onMigrate done.",
      "error @acme/slow: event handlers its onMigrate set off were still running after 30s and were stopped.",
      "error The schema is applied, but this after-migrate work is unfinished: run nextly migrate again to finish it.",
    ]);
  });

  describe("where a real logger writes the unfinished work", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** A stream that keeps what is written to it. */
    function kept(): { stream: Writable; text: () => string } {
      const chunks: string[] = [];
      const stream = new Writable({
        write(chunk, _encoding, done) {
          chunks.push(String(chunk));
          done();
        },
      });
      return { stream, text: () => chunks.join("") };
    }

    it.each([
      { mode: "under --quiet", quiet: true },
      { mode: "without --quiet", quiet: false },
    ])("says both lines on standard error $mode", async ({ quiet }) => {
      // The console the logger writes through, over streams of the test's own:
      // what each holds is what that stream of a real run is given.
      const out = kept();
      const err = kept();
      vi.stubGlobal(
        "console",
        new Console({ stdout: out.stream, stderr: err.stream })
      );
      const { withBoot } = bootDouble(["@acme/slow"]);
      await runPluginsOnMigrate({
        plugins: [plugin("@acme/slow", vi.fn())],
        applied: 1,
        boot: BOOT,
        lifecycle: async () => new Map([["@acme/slow", INSTALLED]]),
        logger: createLogger({ quiet }),
        withBoot,
      });

      for (const line of [
        "@acme/slow: event handlers its onMigrate set off were still running after 30s and were stopped.",
        "The schema is applied, but this after-migrate work is unfinished: run nextly migrate again to finish it.",
      ]) {
        expect(err.text()).toContain(line);
        expect(out.text()).not.toContain(line);
      }
      // CONTROL: the logger is the one the flag gives, which keeps back the
      // hook's other line under --quiet alone.
      expect(out.text().includes("@acme/slow: onMigrate done.")).toBe(!quiet);
    });
  });

  it("answers a hook's failure over another's unfinished work, and says both", async () => {
    const { withBoot } = bootDouble(["@acme/slow"]);
    const { logged, logger } = loggedLines();
    const ending = await runPluginsOnMigrate({
      plugins: [
        plugin("@acme/slow", vi.fn()),
        plugin("@acme/broken", () => {
          throw new Error("the index is unreachable");
        }),
      ],
      applied: 1,
      boot: BOOT,
      lifecycle: async () =>
        new Map([
          ["@acme/slow", INSTALLED],
          ["@acme/broken", INSTALLED],
        ]),
      logger,
      withBoot,
    });
    expect(ending.kind).toBe("failed");
    expect(logged).toContain(
      "error @acme/broken: onMigrate failed: the index is unreachable"
    );
    expect(logged).toContain(
      "error @acme/slow: event handlers its onMigrate set off were still running after 30s and were stopped."
    );
  });
});
