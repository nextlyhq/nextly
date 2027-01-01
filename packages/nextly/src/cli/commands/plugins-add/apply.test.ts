/**
 * The apply's order and its way back. Each step here writes a file a real
 * step writes; a failure forced at each one, a step that ends the process as
 * the commands the steps reuse do, and a stop signal, each leave every file
 * as it was before, with `node_modules` installed again once the install had
 * run, and name the step and why.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { CliError } from "../../errors/cli-error";
import { reportCliError } from "../../errors/report";

import {
  ApplyStopped,
  HealthCheckFailed,
  applyPlan,
  runAccessStep,
  wasPrintedByStep,
  type ApplyStep,
} from "./apply";
import { PLUGIN_ADD_APPLY_STEPS, type PluginAddApplyStep } from "./plan";

/** Each file the steps write, and what they write. */
const WRITES: Partial<Record<PluginAddApplyStep, [string, string]>> = {
  install: ["pnpm-lock.yaml", "lockfile with the plugin\n"],
  config: ["nextly.config.ts", "config with the plugin\n"],
  build: ["package.json", '{"scripts":{"build":"with the step"}}\n'],
  types: ["src/types/generated/nextly-types.ts", "types with the plugin\n"],
};

const BEFORE: Record<string, string> = {
  "pnpm-lock.yaml": "lockfile\n",
  "nextly.config.ts": "config\n",
  "package.json": '{"scripts":{"build":"next build"}}\n',
  "src/types/generated/nextly-types.ts": "types\n",
};

/** The signals a case sends on this process, as the apply listens for them. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

describe("applyPlan", () => {
  let root: string;
  let ran: string[];
  let reinstalls: number;
  /**
   * What else listens in this worker, which other files run in too: taken off,
   * so a signal a case sends reaches the apply alone. One that hands the signal
   * on once the apply has let go would end the worker.
   */
  let others: [(typeof STOP_SIGNALS)[number], NodeJS.SignalsListener[]][];

  beforeEach(async () => {
    others = STOP_SIGNALS.map(signal => [signal, process.listeners(signal)]);
    for (const signal of STOP_SIGNALS) process.removeAllListeners(signal);
    root = await mkdtemp(join(tmpdir(), "nextly-apply-"));
    await mkdir(join(root, "src/types/generated"), { recursive: true });
    for (const [path, text] of Object.entries(BEFORE)) {
      await writeFile(join(root, path), text);
    }
    ran = [];
    reinstalls = 0;
  });

  afterEach(async () => {
    for (const [signal, listeners] of others) {
      for (const listener of listeners) process.on(signal, listener);
    }
    await rm(root, { recursive: true, force: true });
  });

  /** Every step, each writing its file, `fail` failing as it says. */
  function steps(
    fail?: PluginAddApplyStep,
    how: () => never = () => {
      throw new Error("forced");
    }
  ): ApplyStep[] {
    return PLUGIN_ADD_APPLY_STEPS.map(step => ({
      step,
      run: async () => {
        ran.push(step);
        const write = WRITES[step];
        if (write) await writeFile(join(root, write[0]), write[1]);
        // A generated file the step adds beside the one kept.
        if (step === "types") {
          await writeFile(join(root, "src/types/generated/extra.ts"), "x\n");
        }
        if (step === fail) how();
        return { outcome: "done" as const };
      },
    }));
  }

  const apply = (list: ApplyStep[]) =>
    applyPlan({
      cwd: root,
      touches: {
        files: ["package.json", "pnpm-lock.yaml", "nextly.config.ts"],
        folders: ["src/types/generated"],
      },
      steps: list,
      reinstall: async () => {
        reinstalls += 1;
        return "ran";
      },
      installedPackages: async () => [{ name: "@acme/p", version: "1.0.0" }],
    });

  /** Every file's content now. */
  async function files(): Promise<Record<string, string>> {
    const now: Record<string, string> = {};
    for (const path of Object.keys(BEFORE)) {
      now[path] = await readFile(join(root, path), "utf8");
    }
    return now;
  }

  it("runs the steps in order and keeps what they did", async () => {
    const { applied, exitCode } = await apply(steps());
    expect(exitCode).toBe(0);
    expect(ran).toEqual([...PLUGIN_ADD_APPLY_STEPS]);
    expect(applied.status).toBe("done");
    expect(applied.packages).toEqual([{ name: "@acme/p", version: "1.0.0" }]);
    expect(await readFile(join(root, "nextly.config.ts"), "utf8")).toBe(
      "config with the plugin\n"
    );
    expect(reinstalls).toBe(0);
  });

  for (const step of PLUGIN_ADD_APPLY_STEPS) {
    it(`puts every file back when the ${step} step fails, and names it`, async () => {
      const { applied, exitCode } = await apply(steps(step));
      expect(exitCode).toBe(1);
      expect(applied.status).toBe("failed");
      expect(applied.failedStep).toBe(step);
      expect(applied.reason).toBe("forced");
      expect(await files()).toEqual(BEFORE);
      // The steps after it never ran.
      expect(ran.at(-1)).toBe(step);
      expect(
        applied.steps
          .filter(each => each.step !== step)
          .filter(each => each.outcome === "failed")
      ).toEqual([]);
      expect(reinstalls).toBe(1);
    });
  }

  it("puts every file back when a step ends the process, and ends with its code", async () => {
    const { applied, exitCode } = await apply(
      steps("types", () => process.exit(2))
    );
    expect(exitCode).toBe(2);
    expect(applied.failedStep).toBe("types");
    expect(await files()).toEqual(BEFORE);
  });

  it("ends with the error a step printed before it ended the process, redacted", async () => {
    // As a reused command does: it prints its error, then exits. The address and the folder
    // stand for what a configuration error can quote.
    const folder = join(homedir(), "sites", "demo");
    const { applied, exitCode, error } = await apply(
      steps("types", () => {
        reportCliError(
          NextlyError.configuration({
            logMessage: `the database at postgres://site:hunter2@db.internal:5432/site could not be read from ${folder}`,
          })
        );
        return process.exit(1);
      })
    );
    expect(exitCode).toBe(1);
    expect(applied.failedStep).toBe("types");
    // The code, so a reader of the result alone can look the error up.
    expect(applied.reason).toMatch(/\(UNEXPECTED_ERROR\)$/);
    expect(applied.reason).toContain("postgres://[redacted]@db.internal");
    expect(applied.reason).toContain(join("~", "sites", "demo"));
    expect(applied.reason).not.toContain("hunter2");
    expect(applied.reason).not.toContain(homedir());
    // The run ends on that error, its code kept, its words redacted the same way.
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("UNEXPECTED_ERROR");
    expect((error as CliError).why).not.toContain("hunter2");
    expect(wasPrintedByStep(error)).toBe(true);
    expect(await files()).toEqual(BEFORE);
  });

  it("does not take an error an earlier step printed for a later step's exit", async () => {
    const list = steps("types", () => process.exit(1));
    const config = list.find(each => each.step === "config");
    if (config === undefined) throw new Error("no config step");
    const run = config.run;
    config.run = async () => {
      reportCliError(new Error("printed by the config step and recovered"));
      return run();
    };
    const { applied, error } = await apply(list);
    expect(applied.reason).toBe("It ended with exit code 1.");
    expect(error).not.toBeInstanceOf(CliError);
  });

  it("puts every file back when the run is stopped, and ends as interrupted", async () => {
    const list = steps();
    // The signal comes while the config step runs; the step finishes, and
    // nothing after it runs.
    list[2] = {
      step: "config",
      run: async () => {
        ran.push("config");
        await writeFile(join(root, "nextly.config.ts"), "changed\n");
        process.emit("SIGTERM", "SIGTERM");
        return { outcome: "done" };
      },
    };
    const { applied, exitCode } = await apply(list);
    expect(exitCode).toBe(130);
    expect(applied.status).toBe("stopped");
    expect(applied.failedStep).toBe("config");
    expect(ran).toEqual(["install", "declaration", "config"]);
    expect(await files()).toEqual(BEFORE);
  });

  it("puts every file back when a step waiting at a prompt is cancelled and the run is ended from a timer", async () => {
    const list = steps();
    // As a cancelled prompt does: it never settles, and a timer ends the run.
    list[1] = {
      step: "declaration",
      run: () => {
        ran.push("declaration");
        setTimeout(() => process.exit(130), 20);
        return new Promise(() => {});
      },
    };
    const { applied, exitCode } = await apply(list);
    expect(exitCode).toBe(130);
    expect(applied.status).toBe("stopped");
    expect(applied.failedStep).toBe("declaration");
    expect(await files()).toEqual(BEFORE);
    expect(reinstalls).toBe(1);
  });

  it("ends a step that stops at once when the run is stopped while it waits", async () => {
    const list = steps();
    list[1] = {
      step: "declaration",
      stopsAtOnce: true,
      run: () => {
        ran.push("declaration");
        setTimeout(() => process.emit("SIGINT", "SIGINT"), 20);
        return new Promise(() => {});
      },
    };
    const { applied, exitCode } = await apply(list);
    expect(exitCode).toBe(130);
    expect(applied.failedStep).toBe("declaration");
    expect(await files()).toEqual(BEFORE);
  });

  it("ends as interrupted when the install was stopped", async () => {
    const { applied, exitCode } = await apply(
      steps("install", () => {
        throw new ApplyStopped();
      })
    );
    expect(exitCode).toBe(130);
    expect(applied.status).toBe("stopped");
    expect(await files()).toEqual(BEFORE);
  });

  it("keeps the health check's items when it fails", async () => {
    const items = [
      {
        check: "config-loads" as const,
        outcome: "passed" as const,
        detail: null,
      },
      {
        check: "recorded-installed" as const,
        outcome: "failed" as const,
        detail: "not recorded",
      },
    ];
    const { applied } = await apply(
      steps("health", () => {
        throw new HealthCheckFailed("recorded-installed: not recorded", items);
      })
    );
    expect(applied.health).toEqual(items);
    expect(applied.reason).toBe("recorded-installed: not recorded");
  });

  it("puts the copy back again after the install from the restored lockfile writes a file", async () => {
    const { applied } = await applyPlan({
      cwd: root,
      touches: { files: ["package.json", "package-lock.json"] },
      steps: steps("config"),
      // As npm does: an install writes a lockfile where there was none.
      reinstall: async () => {
        await writeFile(join(root, "package-lock.json"), "{}\n");
        return "ran";
      },
      installedPackages: async () => [],
    });
    expect(existsSync(join(root, "package-lock.json"))).toBe(false);
    expect(applied.restored).toContain("package-lock.json");
  });

  it("says when node_modules could not be installed again", async () => {
    const { applied } = await applyPlan({
      cwd: root,
      touches: { files: ["package.json"] },
      steps: steps("config"),
      reinstall: async () => "failed",
      installedPackages: async () => [],
    });
    expect(applied.reinstalled).toBe(false);
    expect(applied.reason).toContain(
      "node_modules could not be installed again from the restored lockfile"
    );
  });
});

describe("runAccessStep", () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "nextly-access-step-"));
    project = join(root, "project");
    await mkdir(join(project, "node_modules"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Runs the step for a plugin with no project files, a person approving it. */
  const record = () =>
    runAccessStep({
      cwd: project,
      packageName: "@acme/p",
      declaration: { access: { outbound: ["api.example.com"] } },
      how: "--yes",
      recordFile: join(project, "nextly.plugins.json"),
      sources: {
        localOwner: async () => ({ name: "Ada", email: "ada@example.com" }),
        gitUser: async () => undefined,
        agent: async () => null,
      },
    });

  it("records the access in the record file beside the config", async () => {
    const done = await record();
    expect(done.detail).toBe(
      "recorded in nextly.plugins.json, approved by Ada <ada@example.com> (--yes)"
    );
    expect(
      JSON.parse(await readFile(join(project, "nextly.plugins.json"), "utf8"))
    ).toMatchObject({ plugins: { "@acme/p": { files: [] } } });
  });

  it("refuses a record file that is a link out of the project, and leaves its target as it was", async () => {
    const outside = join(root, "outside.json");
    await writeFile(outside, "theirs\n");
    await symlink(outside, join(project, "nextly.plugins.json"));
    await expect(record()).rejects.toThrow(
      /nextly\.plugins\.json can't be written/
    );
    expect(await readFile(outside, "utf8")).toBe("theirs\n");
  });

  it("refuses a record file that is a link into node_modules", async () => {
    const inside = join(project, "node_modules", "record.json");
    await writeFile(inside, "theirs\n");
    await symlink(inside, join(project, "nextly.plugins.json"));
    await expect(record()).rejects.toThrow(
      /nextly\.plugins\.json can't be written/
    );
    expect(await readFile(inside, "utf8")).toBe("theirs\n");
  });
});
