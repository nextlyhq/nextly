/**
 * The start question offers only the starts the installer carries: no Blog,
 * and no dimmed "More templates coming soon" entry, which, picked, silently
 * made a Blank project. The schema approach question is gone too.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTemplatePromptOptions } from "../prompts/template";

import { ui } from "./clack-recorder";
import { PINNED, run } from "./flags-harness";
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

  it("is asked with those choices on a terminal, and no approach question follows", async () => {
    ui.answers.select = "blank";
    const result = await run(
      ["my-site", "--db", "sqlite", "--agents", "none", ...PINNED, "--dry-run"],
      { cwd: work, tty: true }
    );

    expect(result.code, result.stderr).toBe(0);
    const start = selects.find(q => q.message === "Pick a starting template:");
    expect(start?.options.map(option => option.value)).toEqual([
      "blank",
      "plugin",
    ]);
    // The only question asked: the database and the coding tools were given.
    expect(ui.asked).toEqual(["select: Pick a starting template:"]);
    const shown = `${result.shown}\n${JSON.stringify(selects)}`;
    expect(shown).not.toMatch(/blog/i);
    expect(shown).not.toContain("coming soon");
    expect(shown).not.toContain("content schema");
  });
});
