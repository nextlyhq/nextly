/**
 * The page label is never shown or kept: a scaffold with `--from quickstart`
 * has the word in neither output stream, not in `--json`'s document (its
 * `command` and `recreate` included), in no file of the project and in no
 * file of the settings folder; a refused run's document leaves it out too;
 * and a preset saved on the review holds no trace of it. Each run also
 * shows the label did reach the run, so an absence is not a run that never
 * read it.
 */
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { documentOf, run, type Run } from "./flags-harness";
import { REVIEW, drive, freshTerminal, withDriver } from "./questions-harness";
import {
  HERMETIC,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
} from "./scaffold-harness";
import {
  recordingFetch,
  settingsIn,
  usageDeps,
  type RecordingFetch,
} from "./usage-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
// Where "Save as preset" writes: the test's own folder, never the person's.
const presets = vi.hoisted(() => ({ folder: "" }));
vi.mock("@nextlyhq/telemetry/settings-folder", () => ({
  nextlySettingsFolder: () => presets.folder,
}));

let dir: string;
let work: string;
let settings: string;
let network: RecordingFetch;

beforeEach(async () => {
  ui.reset();
  freshTerminal();
  dir = await makeWorkdir("nextly-page-label-scaffold-");
  work = path.join(dir, "work");
  execFileSync("mkdir", ["-p", work]);
  settings = await settingsIn(dir);
  presets.folder = settings;
  network = recordingFetch();
  await installFakeManagers(dir);
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv(
    "npm_config_user_agent",
    "pnpm/10.18.0 npm/? node/v24.21.0 linux x64"
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** Runs the installer, its usage data sent to the recording fetch. */
function runWith(args: string[]): Promise<Run> {
  return run(args, {
    cwd: work,
    usage: usageDeps({ settingsFolder: settings, fetch: network.fetch }),
  });
}

/** Every file under `folder`, each as its path and its text. */
async function filesIn(
  folder: string
): Promise<{ file: string; text: string }[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return Promise.all(
    entries
      .filter(entry => entry.isFile())
      .map(async entry => {
        const file = path.join(entry.parentPath, entry.name);
        return { file, text: await readFile(file, "utf8") };
      })
  );
}

/** Fails, naming the place, if `word` is anywhere in the run's output. */
function expectNotShown(result: Run, word: string): void {
  expect(result.stdout, "standard output").not.toContain(word);
  expect(result.stderr, "standard error").not.toContain(word);
  expect(result.shown, "the prompts").not.toContain(word);
}

/** The label `install_started` carried: proof the run read the flag. */
function sentLabel(): unknown {
  return network.events().find(sent => sent.event === "install_started")
    ?.properties.from;
}

const YES = ["my-site", "--yes", "--start", "blank", ...HERMETIC];

describe("a scaffold with --from quickstart", () => {
  it("shows the label on neither stream, and writes it into no file", async () => {
    const result = await runWith([...YES, "--from", "quickstart"]);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel()).toBe("quickstart");
    expectNotShown(result, "quickstart");

    const files = await filesIn(path.join(work, "my-site"));
    expect(files.map(({ file }) => path.basename(file))).toContain(".env");
    for (const { file, text } of files) {
      expect(text, file).not.toContain("quickstart");
    }
    const kept = await filesIn(settings);
    expect(kept.length).toBeGreaterThan(0);
    for (const { file, text } of kept) {
      expect(text, file).not.toContain("quickstart");
    }
  });

  it("keeps it out of --json's document: the command and the recreate command included", async () => {
    const result = await runWith([...YES, "--json", "--from=quickstart"]);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel()).toBe("quickstart");
    expectNotShown(result, "quickstart");
    const document = documentOf(result);
    expect(document.command).not.toContain("--from");
    // The command is otherwise the one typed.
    expect(document.command).toContain("create-nextly-app my-site --yes");
    expect(document.command).toContain("--json");
    expect(String(document.result?.recreate)).not.toContain("quickstart");
  });
});

describe("a run refused with an email address as the label", () => {
  it("leaves it out of the document a misspelt flag writes", async () => {
    const result = await runWith([
      "my-site",
      "--from",
      "someone@example.com",
      "--bogus",
      "--json",
    ]);
    expect(result.code).toBe(1);
    expect(documentOf(result).errors[0]?.message).toContain("--bogus");
    expectNotShown(result, "someone@example.com");
    expectNotShown(result, "example.com");
    expect(network.bodies).toEqual([]);
  });

  it("leaves it out of the document a refused answer writes", async () => {
    const result = await runWith([
      "my-site",
      "--start",
      "nonsense",
      "--from=someone@example.com",
      "--json",
    ]);
    expect(result.code).toBe(1);
    expect(documentOf(result).command).toContain("--start nonsense");
    expectNotShown(result, "example.com");
    expect(network.bodies).toEqual([]);
  });
});

describe("Save as preset on a run given --from", () => {
  it("saves no trace of the label, and shows none on the review", async () => {
    const driver = drive([
      { on: "◆ Project name", keys: [KEYS.tab] },
      // From Create project, Save as preset is two to the right.
      { on: REVIEW, keys: [KEYS.down, KEYS.down, KEYS.enter] },
      { on: "Saved as preset", keys: [KEYS.enter] },
    ]);
    const result = await withDriver(
      run(["--from", "quickstart", "--dry-run"], { cwd: work, tty: true }),
      driver
    );
    expect(result.code, result.stderr).toBe(0);
    expectNotShown(result, "quickstart");
    expect(driver.screens.join("\n")).not.toContain("quickstart");
    const saved = await filesIn(path.join(settings, "presets"));
    expect(saved).toHaveLength(1);
    for (const { file, text } of saved) {
      expect(text, file).not.toContain("quickstart");
      expect(text, file).not.toContain("from");
    }
  });
});
