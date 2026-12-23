/**
 * "Save as preset" on the review, through the real program, with the
 * person's settings folder pointed at a temporary one: the file, the
 * message, no project name in it, no part of a connection string with a
 * password, and `--preset` making the same plan from it.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { documentOf, run } from "./flags-harness";
import {
  REVIEW,
  drive,
  freshTerminal,
  type Step,
  withDriver,
} from "./questions-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
const settings = vi.hoisted(() => ({ folder: "" }));
vi.mock("@nextlyhq/telemetry/settings-folder", () => ({
  nextlySettingsFolder: () => settings.folder,
}));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  freshTerminal();
  dir = await makeWorkdir("nextly-preset-save-cli-");
  work = path.join(dir, "work");
  await mkdir(work);
  settings.folder = path.join(dir, "settings");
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

/** From Create project, Save as preset is two to the right. */
const save: Step = { on: REVIEW, keys: [KEYS.down, KEYS.down, KEYS.enter] };
const MESSAGE =
  'Saved as preset "my-nextly-site". Next time: npx create-nextly-app --preset my-nextly-site';

async function guidedRun(args: string[], steps: Step[]) {
  const driver = drive(steps);
  const result = await withDriver(
    run([...args, "--dry-run"], { cwd: work, tty: true }),
    driver
  );
  return { result, screens: driver.screens };
}

const presetFile = () =>
  path.join(settings.folder, "presets", "my-nextly-site.json");

describe("Save as preset", () => {
  it("saves every answer but the project name, says how to use it, and stays on the review", async () => {
    const { result, screens } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        {
          on: "◆ How do you want to start?",
          keys: [KEYS.down, KEYS.enter],
        },
        { on: "◆ Where will the site run?", keys: [KEYS.tab] },
        save,
        { on: MESSAGE, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    // The message stays on screen above the review, which opens again.
    expect(screens[4]).toContain(MESSAGE);
    expect(screens[4]).toContain(
      "◆ Check your answers before anything is created"
    );
    expect(await readdir(path.join(settings.folder, "presets"))).toEqual([
      "my-nextly-site.json",
    ]);
    const text = await readFile(presetFile(), "utf8");
    expect(text).not.toContain("my-nextly-site");
    expect(JSON.parse(text)).toEqual({
      version: 1,
      answers: {
        start: "blank",
        host: "unsure",
        db: "sqlite",
        features: [],
        images: "local",
        agents: ["claude-code", "cursor", "codex"],
        agentRules: "yes",
      },
    });
    // Nothing of the project was written.
    expect(await readdir(work)).toEqual([]);
    // No preset of that name yet, and no presets folder: nothing is asked.
    expect(screens.join("\n")).not.toContain("already exists");
  });

  it("is read back by --preset as the same plan", async () => {
    const { result } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        {
          on: "◆ Where will the site run?",
          keys: [KEYS.down, KEYS.down, KEYS.enter],
        },
        { on: "◆ Database", keys: [KEYS.tab] },
        save,
        { on: MESSAGE, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.shown).toContain("host: server");
    const again = await run(
      ["other-site", "--preset", "my-nextly-site", "--json", "--dry-run"],
      { cwd: work }
    );
    expect(again.code, again.stderr).toBe(0);
    expect(documentOf(again).result?.plan).toEqual({
      version: 1,
      start: "website",
      host: "server",
      db: "sqlite",
      features: ["page-builder", "seo", "forms"],
      languages: ["en"],
      images: "local",
      agents: ["claude-code", "cursor", "codex"],
      agentRules: "yes",
      packageManager: "pnpm",
      git: true,
    });
  });

  it("never holds any part of a PostgreSQL string with a password", async () => {
    const url =
      "postgresql://site_admin:s3cr3t-pw@db.internal:5432/acme?password=p4ss-q";
    const { result, screens } = await guidedRun(
      ["--db", "postgres", "--database-url", url],
      [
        { on: "◆ Project name", keys: [KEYS.tab] },
        save,
        { on: MESSAGE, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    const text = await readFile(presetFile(), "utf8");
    for (const part of [
      "site_admin",
      "s3cr3t-pw",
      "db.internal",
      "acme",
      "p4ss-q",
      "postgres://",
      "postgresql://",
    ]) {
      expect(text).not.toContain(part);
    }
    // The review shows the string masked: no login or secret value.
    for (const part of ["site_admin", "s3cr3t-pw", "p4ss-q"]) {
      expect(screens.join("\n")).not.toContain(part);
    }
    expect(JSON.parse(text).answers.db).toBe("postgres");
  });
});

describe("Save as preset over a preset of the same name", () => {
  const QUESTION =
    'A preset named "my-nextly-site" already exists. Replace it?';
  const OLD = `${JSON.stringify({ version: 1, answers: { start: "website" } })}\n`;

  beforeEach(async () => {
    await mkdir(path.join(settings.folder, "presets"), { recursive: true });
    await writeFile(presetFile(), OLD);
  });

  it("asks first, on Go back, and Replace saves over it", async () => {
    const { result, screens } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.tab] },
        save,
        { on: QUESTION, keys: [KEYS.up, KEYS.enter] },
        { on: MESSAGE, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    // Go back is the answer it starts on, under Replace.
    const asked = screens[2] as string;
    const question = asked.slice(asked.lastIndexOf(QUESTION));
    expect(question).toContain("○ Replace");
    expect(question).toContain("● Go back");
    expect(screens[3]).toContain(REVIEW);
    expect(JSON.parse(await readFile(presetFile(), "utf8"))).toEqual({
      version: 1,
      answers: {
        start: "website",
        host: "unsure",
        db: "sqlite",
        features: ["page-builder", "seo", "forms"],
        images: "local",
        agents: ["claude-code", "cursor", "codex"],
        agentRules: "yes",
      },
    });
  });

  for (const [how, keys] of [
    ["Go back", [KEYS.enter]],
    ["Esc", [KEYS.esc]],
  ] as const) {
    it(`${how} returns to the review with nothing written`, async () => {
      const { result, screens } = await guidedRun(
        [],
        [
          { on: "◆ Project name", keys: [KEYS.tab] },
          save,
          { on: QUESTION, keys },
          // Back on the review: Create project, a dry run.
          { on: REVIEW, keys: [KEYS.enter] },
        ]
      );
      expect(result.code, result.stderr).toBe(0);
      const after = screens[3] as string;
      expect(after.lastIndexOf(REVIEW)).toBeGreaterThan(
        after.lastIndexOf(QUESTION)
      );
      expect(screens.join("\n")).not.toContain(MESSAGE);
      expect(await readFile(presetFile(), "utf8")).toBe(OLD);
      expect(await readdir(path.join(settings.folder, "presets"))).toEqual([
        "my-nextly-site.json",
      ]);
      // Nothing was saved, so the run never says a preset stays saved.
      expect(ui.out.join("\n")).not.toContain("stays saved");
    });
  }

  it("Ctrl+C cancels the run with nothing written", async () => {
    const { result } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.tab] },
        save,
        { on: QUESTION, keys: [KEYS.ctrlC] },
      ]
    );
    expect(result.code).toBe(130);
    expect(await readFile(presetFile(), "utf8")).toBe(OLD);
    expect(ui.out.join("\n")).not.toContain("stays saved");
  });
});

describe("cancelling after Save as preset", () => {
  it("says the run was cancelled and the preset stays saved", async () => {
    const { result } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.tab] },
        save,
        { on: MESSAGE, keys: [KEYS.ctrlC] },
      ]
    );
    expect(result.code).toBe(130);
    const said = ui.out.join("\n");
    expect(said).toContain(
      'Cancelled. Nothing was created; the preset "my-nextly-site" stays saved.'
    );
    expect(said).not.toContain("No changes were made");
    expect(await readdir(path.join(settings.folder, "presets"))).toEqual([
      "my-nextly-site.json",
    ]);
  });
});

describe("the package manager and git on a preset", () => {
  it("are kept when the person changed them on the review", async () => {
    const { result } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.tab] },
        // Git, one up from Create project: No.
        { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Git repository", keys: [KEYS.down, KEYS.enter] },
        save,
        { on: MESSAGE, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    const saved = JSON.parse(await readFile(presetFile(), "utf8"));
    expect(saved.answers.git).toBe(false);
    expect(saved.answers).not.toHaveProperty("packageManager");
  });
});
