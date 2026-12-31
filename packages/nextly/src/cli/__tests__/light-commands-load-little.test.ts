/**
 * The commands that work on this machine alone load a small part of the package: not the services,
 * the database layer or the configuration loader, which take a second or more and which none of
 * them uses. Each is run as a process from source, with a loader hook that lists the modules it
 * resolved, so what is held is what the run loads, dynamic imports included, not what a file
 * imports by reading it.
 *
 * What separates this from a budget nobody answers for: a run that loads one of the heavy parts
 * fails naming it, whatever the total, and the total is held near what the commands need now, so
 * an import at the top of a shared module shows on the change that adds it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENTRY_ENV, NEXTLY_RUN_TIMEOUT, entryArgs } from "./helpers/run-nextly";

const ENTRY = fileURLToPath(new URL("../nextly.ts", import.meta.url));
const SOURCE = pathToFileURL(
  fileURLToPath(new URL("../../", import.meta.url))
).href;

/** Parts of the package that only a run on a site's data, or of its configuration, needs. */
const HEAVY = [
  "cli/utils/config-loader.ts",
  "cli/utils/adapter.ts",
  "operations/run/cli-this-machine.ts",
  "operations/run/cli-saved-site.ts",
  "direct-api/nextly.ts",
  "direct-api/namespaces/helpers.ts",
  "services/index.ts",
];

/**
 * The most modules of this package a light command may load: up to 265 at the end of December
 * 2026. Every command declares its operations when the program is made, a few small modules for
 * each group of commands, so a new group adds to it.
 */
const MOST = 290;

/** Writes each module of a run, one to a line, as the process ends. */
const HOOK = `
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
const seen = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    seen.add(resolved.url.split("?")[0]);
    return resolved;
  },
});
process.on("exit", () =>
  writeFileSync(process.env.NEXTLY_TEST_MODULES, [...seen].join("\\n"))
);
`;

let folder: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-light-commands-"));
  writeFileSync(join(folder, "hook.mjs"), HOOK);
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** The package's own modules `nextly <args>` loads, by their paths in the source folder. */
function modulesOf(args: readonly string[]): string[] {
  const list = join(folder, "modules.txt");
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(join(folder, "hook.mjs")).href,
      ...entryArgs(ENTRY),
      ...args,
    ],
    {
      cwd: folder,
      encoding: "utf8",
      timeout: NEXTLY_RUN_TIMEOUT,
      env: {
        ...process.env,
        ...ENTRY_ENV,
        NEXTLY_TELEMETRY_DISABLED: "1",
        NEXTLY_TEST_MODULES: list,
        XDG_CONFIG_HOME: join(folder, "config"),
        DATABASE_URL: undefined,
        DB_DIALECT: undefined,
      },
    }
  );
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  return readFileSync(list, "utf8")
    .split("\n")
    .filter(url => url.startsWith(SOURCE))
    .map(url => url.slice(SOURCE.length));
}

describe("a command that works on this machine alone", () => {
  it.each([
    "info",
    "commands",
    "completion zsh",
    "sites list",
    "telemetry status",
  ])(
    "loads little: nextly %s",
    command => {
      const loaded = modulesOf(command.split(" "));
      // The run was read: its own path is among them.
      expect(loaded).toContain("operations/run/cli.ts");
      expect(HEAVY.filter(module => loaded.includes(module))).toEqual([]);
      expect(loaded.length).toBeLessThanOrEqual(MOST);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "is told apart from one that reads the project's configuration (the control)",
    () => {
      const loaded = modulesOf(["plugins", "list"]);
      expect(loaded).toContain("cli/utils/config-loader.ts");
      expect(loaded.length).toBeGreaterThan(MOST);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
