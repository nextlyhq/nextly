/**
 * The start question offers only the starts the installer carries: no Blog,
 * and no dimmed "More templates coming soon" entry, which, picked, silently
 * made a Blank project. The schema approach question is gone too.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTemplatePromptOptions } from "../prompts/template";

import { KEYS, ui } from "./clack-recorder";
import { PINNED, run } from "./flags-harness";
import { REVIEW, drive, freshTerminal, withDriver } from "./questions-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

/** Every select the run asked, with the options it offered. */
const selects = vi.hoisted(
  () => [] as { message: string; options: { value: string }[] }[]
);
vi.mock("@clack/prompts", async () => {
  const recorder = (await import("./clack-recorder")).clack();
  return {
    ...recorder,
    select: async (question: {
      message: string;
      options: { value: string }[];
    }) => {
      selects.push(question);
      return recorder.select(question);
    },
  };
});
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// The guided setup draws on a terminal of the test's own.
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-start-question-");
  work = path.join(dir, "work");
  await mkdir(work);
  ui.reset();
  selects.length = 0;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

describe("the start question", () => {
  it("offers Blank and Plugin, and nothing that is not a start", () => {
    expect(getTemplatePromptOptions()).toMatchInlineSnapshot(`
      [
        {
          "hint": "Start fresh with an empty config",
          "label": "Blank project",
          "value": "blank",
        },
        {
          "hint": "Build a reusable Nextly plugin + embedded /dev playground",
          "label": "Plugin",
          "value": "plugin",
        },
      ]
    `);
  });

  it("is asked on a terminal as the guided start question, and no approach question follows", async () => {
    freshTerminal();
    const driver = drive([
      { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
      { on: "◆ Where will the site run?", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.enter] },
    ]);
    const result = await withDriver(
      run(
        [
          "my-site",
          "--db",
          "sqlite",
          "--agents",
          "none",
          ...PINNED,
          "--dry-run",
        ],
        { cwd: work, tty: true }
      ),
      driver
    );

    expect(result.code, result.stderr).toBe(0);
    const start = driver.screens[0] ?? "";
    const offered = start
      .slice(start.lastIndexOf("◆ How do you want to start?"))
      .split("\n")
      .filter(line => /[●○]/.test(line));
    expect(offered.map(line => line.replace(/^. [●○] (\w+).*$/, "$1"))).toEqual(
      ["Website", "Blank", "Plugin"]
    );
    // No other prompt of any kind: the database and the coding tools were given.
    expect(ui.asked).toEqual([]);
    expect(result.shown).toContain("start: blank");
    const shown = `${result.shown}\n${driver.screens.join("\n")}`;
    expect(shown).not.toMatch(/blog/i);
    expect(shown).not.toContain("coming soon");
    expect(shown).not.toContain("content schema");
  });
});
