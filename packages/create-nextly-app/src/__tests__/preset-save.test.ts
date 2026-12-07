/**
 * Saving a preset: every answer of the plan but the project name, in the
 * person's Nextly settings folder, in the format `--preset` reads, and never
 * a connection string. The folder is a temporary one.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolvePlan, type PlanEnvironment } from "../plan";
import { readPreset } from "../plan/preset";
import {
  presetAnswersOf,
  presetExists,
  presetNameFor,
  presetSavedMessage,
  savePreset,
} from "../plan/preset-save";

import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

const ENV: PlanEnvironment = {
  detectedCodingTools: ["claude-code"],
  detectedPackageManager: "pnpm",
  gitAvailable: true,
  insideGitRepository: false,
};

let dir: string;
beforeEach(async () => {
  dir = await makeWorkdir("nextly-preset-save-");
});
afterEach(async () => {
  await removeWorkdir(dir);
});

const settingsFolder = () => path.join(dir, "settings");

describe("the answers a preset keeps", () => {
  it("keeps every answer the plan holds, the package manager and git when chosen", () => {
    const plan = resolvePlan(
      {
        start: "blank",
        host: "vercel",
        db: "postgres",
        features: ["seo", "languages"],
        languages: ["en", "fr"],
        images: "s3",
        agents: ["cursor"],
        agentRules: "no",
        packageManager: "bun",
        git: false,
      },
      ENV
    );
    expect(presetAnswersOf(plan, ["packageManager", "git"])).toEqual({
      start: "blank",
      host: "vercel",
      db: "postgres",
      features: ["seo", "languages"],
      languages: ["en", "fr"],
      images: "s3",
      agents: ["cursor"],
      agentRules: "no",
      packageManager: "bun",
      git: false,
    });
  });

  it("leaves out what the plan doesn't ask: a Plugin's database, unticked languages", () => {
    expect(presetAnswersOf(resolvePlan({ start: "plugin" }, ENV))).toEqual({
      start: "plugin",
      agents: ["claude-code"],
      agentRules: "yes",
    });
    expect(presetAnswersOf(resolvePlan({}, ENV))).not.toHaveProperty(
      "languages"
    );
  });
});

describe("what was detected on this machine", () => {
  it("is not kept: a teammate's machine detects its own", () => {
    const plan = resolvePlan(
      { start: "blank" },
      {
        ...ENV,
        insideGitRepository: true,
      }
    );
    const answers = presetAnswersOf(plan);
    expect(answers).not.toHaveProperty("packageManager");
    expect(answers).not.toHaveProperty("git");
    expect(presetAnswersOf(plan, ["git"])).toMatchObject({ git: false });
  });
});

describe("savePreset", () => {
  it("writes presets/<name>.json in the settings folder, making the folders", async () => {
    const plan = resolvePlan({ start: "blank", db: "mysql" }, ENV);
    const file = await savePreset("acme-site", plan, {
      settingsFolder: settingsFolder(),
    });
    expect(file).toBe(path.join(settingsFolder(), "presets", "acme-site.json"));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 1,
      answers: presetAnswersOf(plan),
    });
    // No temporary file is left beside it.
    expect(await readdir(path.dirname(file))).toEqual(["acme-site.json"]);
  });

  it("is read back by --preset as the same plan", async () => {
    const plan = resolvePlan(
      { start: "website", host: "server", images: "uploadthing", git: false },
      ENV
    );
    await savePreset("team", plan, {
      settingsFolder: settingsFolder(),
      chosen: ["git"],
    });
    const answers = await readPreset("team", {
      cwd: dir,
      settingsFolder: settingsFolder(),
    });
    expect(resolvePlan(answers, ENV)).toEqual(plan);
  });

  it("replaces a preset of the same name", async () => {
    const options = { settingsFolder: settingsFolder() };
    await savePreset("acme", resolvePlan({ start: "blank" }, ENV), options);
    const file = await savePreset(
      "acme",
      resolvePlan({ start: "plugin" }, ENV),
      options
    );
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.answers.start).toBe("plugin");
  });

  it("holds no project name and no connection string, whatever the plan came from", async () => {
    const plan = resolvePlan({ start: "blank", db: "postgres" }, ENV);
    const file = await savePreset("secret-site", plan, {
      settingsFolder: settingsFolder(),
    });
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("secret-site");
    expect(text).not.toMatch(/postgres(ql)?:\/\//);
    expect(Object.keys(JSON.parse(text))).toEqual(["version", "answers"]);
  });
});

describe("a project name that reads as a file", () => {
  it("is saved under a name --preset reads as a saved preset", async () => {
    const name = presetNameFor("my-site.json");
    expect(name).toBe("my-site-json");
    const plan = resolvePlan({ start: "blank" }, ENV);
    await savePreset(name, plan, { settingsFolder: settingsFolder() });
    const answers = await readPreset(name, {
      cwd: dir,
      settingsFolder: settingsFolder(),
    });
    expect(resolvePlan(answers, ENV)).toEqual(plan);
    expect(presetSavedMessage(name)).toContain("--preset my-site-json");
  });

  it("keeps any other name as it is", () => {
    expect(presetNameFor("acme-site")).toBe("acme-site");
    expect(presetNameFor("my.site")).toBe("my.site");
  });
});

describe("the preset's name", () => {
  it("is refused when it is not one file name, writing nothing", async () => {
    const plan = resolvePlan({ start: "blank" }, ENV);
    for (const name of ["../escape", "a/b", "a\\b", "..", ".", ""]) {
      await expect(
        savePreset(name, plan, { settingsFolder: settingsFolder() })
      ).rejects.toThrow(/preset name/);
    }
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("whether a preset is saved already", () => {
  it("is no with no presets folder, and yes once one of that name is saved", async () => {
    const options = { settingsFolder: settingsFolder() };
    expect(await presetExists("acme", options)).toBe(false);
    await savePreset("acme", resolvePlan({ start: "blank" }, ENV), options);
    expect(await presetExists("acme", options)).toBe(true);
    expect(await presetExists("other", options)).toBe(false);
  });

  it("refuses a name that is not one file name", async () => {
    await expect(
      presetExists("../escape", { settingsFolder: settingsFolder() })
    ).rejects.toThrow(/preset name/);
  });
});

describe("two saves of one name at once", () => {
  it("both finish, leaving one whole preset and no temporary file", async () => {
    const options = { settingsFolder: settingsFolder() };
    const [first, second] = await Promise.all([
      savePreset("acme", resolvePlan({ start: "blank" }, ENV), options),
      savePreset("acme", resolvePlan({ start: "plugin" }, ENV), options),
    ]);
    expect(first).toBe(second);
    const saved = JSON.parse(await readFile(first, "utf8"));
    expect(["blank", "plugin"]).toContain(saved.answers.start);
    expect(await readdir(path.dirname(first))).toEqual(["acme.json"]);
  });
});

describe("the message", () => {
  it("says how to use the preset, as the prototype does", () => {
    expect(presetSavedMessage("my-nextly-site")).toBe(
      'Saved as preset "my-nextly-site". Next time: npx create-nextly-app --preset my-nextly-site'
    );
  });
});
