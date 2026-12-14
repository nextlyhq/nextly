/**
 * `nextly trash list`, `restore` and `empty`, dry runs included, given
 * `--cwd` naming another project than the folder they were run in: the
 * database settings were read in that folder, so the other project's
 * configuration would work on this folder's database. Each is refused before
 * anything is read, with the run path's own refusal
 * (`OPERATION_OUTSIDE_PROJECT`), and ends with exit 2.
 *
 * What would separate this from a plausible broken guard: a command that
 * reads the configuration or opens the database before refusing (both are
 * counted), and one that refuses a run in its own project (the control).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const reached = vi.hoisted(() => ({ config: 0, adapter: 0 }));

/** A run whose database is one on this machine, so only `--cwd` refuses it. */
vi.mock("../../environment", async importOriginal => ({
  ...(await importOriginal<typeof import("../../environment")>()),
  runDatabaseTarget: () => ({
    kind: "sqlite",
    target: "./data/nextly.db",
    dialect: "SQLite",
    place: "local",
  }),
}));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => {
    reached.config += 1;
    throw new Error("the configuration was read");
  },
}));

vi.mock("../../utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/adapter")>()),
  createCliAdapter: async () => {
    reached.adapter += 1;
    throw new Error("the database was opened");
  },
}));

import { commandAt } from "../../__tests__/helpers/answer-only-invocations";
import { createProgram } from "../../program";
import {
  trashEmptyAction,
  trashListAction,
  trashRestoreAction,
} from "../trash";

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** How `action` ended: its exit code and what it printed. */
async function ending(
  action: () => Promise<void>
): Promise<{ code: number | undefined; printed: string }> {
  const printed: string[] = [];
  const keep = (...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  try {
    await action();
    return { code: undefined, printed: printed.join("\n") };
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    return { code: error.code, printed: printed.join("\n") };
  }
}

/** `nextly trash <verb>` as declared, with the program's `--cwd` set to `cwd`. */
function at(verb: string, cwd: string) {
  const program = createProgram();
  program.setOptionValue("cwd", cwd);
  return commandAt(program, ["trash", verb]);
}

const elsewhere = mkdtempSync(join(tmpdir(), "nextly-trash-elsewhere-"));

afterEach(() => {
  vi.restoreAllMocks();
  reached.config = 0;
  reached.adapter = 0;
});

describe("the trash commands given --cwd naming another project", () => {
  it.each([
    ["list", () => trashListAction({}, at("list", elsewhere))],
    ["restore", () => trashRestoreAction("e1", {}, at("restore", elsewhere))],
    [
      "restore --dry-run",
      () =>
        trashRestoreAction("e1", { dryRun: true }, at("restore", elsewhere)),
    ],
    ["empty", () => trashEmptyAction({}, at("empty", elsewhere))],
    [
      "empty --dry-run",
      () => trashEmptyAction({ dryRun: true }, at("empty", elsewhere)),
    ],
  ])(
    "refuses `trash %s` with exit 2 before reading anything",
    async (_, action) => {
      const ended = await ending(action);

      expect(ended.code).toBe(2);
      expect(ended.printed).toContain("OPERATION_OUTSIDE_PROJECT");
      expect(reached).toEqual({ config: 0, adapter: 0 });
    }
  );

  it("goes on to read the project where --cwd names the folder it was run in", async () => {
    const ended = await ending(() =>
      trashListAction({}, at("list", process.cwd()))
    );

    // Past the guard: the configuration is read, and its failure ends the run.
    expect(ended.printed).not.toContain("OPERATION_OUTSIDE_PROJECT");
    expect(reached.config).toBe(1);
  });
});

process.on("exit", () => rmSync(elsewhere, { recursive: true, force: true }));
