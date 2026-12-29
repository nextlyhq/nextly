/**
 * The features ticked at install reach the new project: each one that is a
 * plugin is added by the project's own `nextly plugins add`, after the
 * install. They used to be read, shown and reported, then dropped.
 */
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execa = vi.hoisted(() =>
  vi.fn(
    async (_file: string, _args: readonly string[], _options?: unknown) => ({
      stdout: "",
    })
  )
);
const said = vi.hoisted(() => ({ note: vi.fn(), cancel: vi.fn() }));
// What the install leaves in the project, as the package manager would.
const installLeaves = vi.hoisted(() => ({ files: [] as string[] }));

vi.mock("execa", () => ({ execa }));
vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  note: said.note,
  cancel: said.cancel,
  isCancel: () => false,
  spinner: () => ({ start: vi.fn(), stop: vi.fn(), message: vi.fn() }),
  log: {
    success: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    step: vi.fn(),
  },
  select: vi.fn(),
  text: vi.fn(),
  confirm: vi.fn(async () => true),
}));
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../utils/template", async importOriginal => ({
  ...(await importOriginal<typeof import("../utils/template")>()),
  copyTemplate: vi.fn(async () => {}),
}));
vi.mock("../installers/dependencies", async importOriginal => ({
  ...(await importOriginal<typeof import("../installers/dependencies")>()),
  installDependencies: vi.fn(async (project: string) => {
    const { mkdir: made, writeFile: wrote } = await import("node:fs/promises");
    const { dirname, join } = await import("node:path");
    await made(project, { recursive: true });
    for (const file of installLeaves.files) {
      await made(dirname(join(project, file)), { recursive: true });
      await wrote(join(project, file), "");
    }
    return [];
  }),
}));
// Nothing is written, so detection answers as for the fresh app pnpm made.
vi.mock("../utils/detect", async importOriginal => ({
  ...(await importOriginal<typeof import("../utils/detect")>()),
  detectProject: vi.fn(async () => ({
    isNextJs: true,
    isAppRouter: true,
    hasTypescript: true,
    packageManager: "pnpm",
    nextVersion: "16.0.0",
    srcDir: true,
    appDir: "src/app",
  })),
}));
vi.mock("../generators/env", () => ({ generateEnv: vi.fn(async () => {}) }));

import { createNextly } from "../create-nextly";

let cwd: string;

beforeEach(async () => {
  vi.clearAllMocks();
  installLeaves.files = [];
  // An exit would end the run silently; as a throw the case sees it.
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`process.exit(${String(code)})`);
  });
  cwd = await mkdtemp(path.join(tmpdir(), "nextly-features-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true });
});

/** Each `nextly plugins add` the run made, as the command line it ran. */
const adds = (): string[] =>
  execa.mock.calls
    .filter(([, args]) => args.includes("plugins"))
    .map(([file, args]) => [file, ...args].join(" "));

/** The next steps the run ended with. */
const nextSteps = (): string =>
  said.note.mock.calls.map(([text]) => String(text)).join("\n");

const site = path.join("site");

describe("the features ticked at install", () => {
  it("are each added by the project's own nextly plugins add, in order, in the project", async () => {
    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      features: ["page-builder", "seo", "forms"],
    });

    // Each add carries --yes: ticking the feature at install is the person's
    // approval of its plan, and the run has no terminal to ask at.
    expect(adds()).toEqual([
      "pnpm exec nextly plugins add @nextlyhq/plugin-page-builder --yes",
      "pnpm exec nextly plugins add @nextlyhq/plugin-seo --yes",
      "pnpm exec nextly plugins add @nextlyhq/plugin-form-builder --yes",
    ]);
    const where = execa.mock.calls
      .filter(([, args]) => args.includes("plugins"))
      .map(([, , options]) => (options as { cwd: string }).cwd);
    expect(where).toEqual(Array(3).fill(path.join(cwd, site)));
    expect(nextSteps()).not.toContain("Add the features you chose");
  });

  it("leave a new project one route for /: the Page Builder's, not the Blank start's welcome page", async () => {
    // The welcome page the start copies, which serves / as the Page Builder's
    // pages route does.
    installLeaves.files = ["src/app/(frontend)/page.tsx"];
    const app = path.join(cwd, site, "src", "app", "(frontend)");
    const welcome = path.join(app, "page.tsx");
    let thereAtTheAdd: boolean | undefined;
    execa.mockImplementation(async (_file, args) => {
      if (args.includes("@nextlyhq/plugin-page-builder")) {
        thereAtTheAdd = await access(welcome).then(
          () => true,
          () => false
        );
        // What the add writes in its place.
        await mkdir(path.join(app, "[[...slug]]"), { recursive: true });
        await writeFile(path.join(app, "[[...slug]]", "page.tsx"), "");
      }
      return { stdout: "" };
    });

    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      features: ["page-builder"],
    });

    // Out of the add's way, so it copies its route, and not put back.
    expect(thereAtTheAdd).toBe(false);
    await expect(access(welcome)).rejects.toThrow();
  });

  it("run with the project's own database settings, not a DATABASE_URL left in the shell", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://elsewhere/other");
    vi.stubEnv("DATABASE_URL_UNPOOLED", "postgres://elsewhere/other-direct");
    vi.stubEnv("DB_DIALECT", "postgresql");
    vi.stubEnv("KEPT_FOR_THE_COMMAND", "yes");

    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      features: ["seo"],
    });

    const call = execa.mock.calls.find(([, args]) => args.includes("plugins"));
    const options = call?.[2] as {
      env: Record<string, string | undefined>;
      extendEnv: boolean;
    };
    expect(options.extendEnv).toBe(false);
    expect(options.env.DATABASE_URL).toBeUndefined();
    expect(options.env.DATABASE_URL_UNPOOLED).toBeUndefined();
    expect(options.env.DB_DIALECT).toBeUndefined();
    // The rest of the environment, PATH with it, reaches the command.
    expect(options.env.KEPT_FOR_THE_COMMAND).toBe("yes");
    expect(options.env.PATH).toBe(process.env.PATH);
  });

  it("are named in the next steps, not run, in a Yarn Plug'n'Play project", async () => {
    const { detectProject } = await import("../utils/detect");
    vi.mocked(detectProject).mockResolvedValueOnce({
      isNextJs: true,
      isAppRouter: true,
      hasTypescript: true,
      packageManager: "yarn",
      nextVersion: "16.0.0",
      srcDir: true,
      appDir: "src/app",
    } as never);
    installLeaves.files = [".pnp.cjs"];

    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      features: ["seo"],
    });

    expect(adds()).toEqual([]);
    expect(nextSteps()).toContain("nodeLinker: node-modules");
    expect(nextSteps()).toContain(
      "yarn nextly plugins add @nextlyhq/plugin-seo"
    );
  });

  it("stop the run at the first that fails, naming it and the command that adds it again", async () => {
    execa.mockImplementation(async (_file, args) => {
      if (args.includes("@nextlyhq/plugin-form-builder")) {
        throw Object.assign(new Error("failed"), {
          shortMessage: "Command failed with exit code 1",
          stdout: "Reading @nextlyhq/plugin-form-builder...",
          stderr:
            "✖ The plugin needs a newer Nextly.\n  Run nextly upgrade, then add it again.",
        });
      }
      return { stdout: "" };
    });

    await expect(
      createNextly({
        cwd,
        projectType: "blank",
        projectNameFromArg: site,
        database: "sqlite",
        defaults: true,
        skills: false,
        features: ["seo", "forms"],
      })
    ).rejects.toThrow("process.exit(1)");

    // SEO was added before Forms failed, and stays.
    expect(adds()).toEqual([
      "pnpm exec nextly plugins add @nextlyhq/plugin-seo --yes",
      "pnpm exec nextly plugins add @nextlyhq/plugin-form-builder --yes",
    ]);
    const message = String(said.cancel.mock.calls[0]?.[0]);
    expect(message).toContain(
      "Adding Forms failed: Command failed with exit code 1"
    );
    // The command's own words, which name the cause, not the exit alone.
    expect(message).toContain(
      "✖ The plugin needs a newer Nextly.\n  Run nextly upgrade, then add it again."
    );
    expect(message).toContain(
      "pnpm exec nextly plugins add @nextlyhq/plugin-form-builder"
    );
  });

  it("are named in the next steps, not run, on a server database with only the example address", async () => {
    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "postgresql",
      defaults: true,
      skills: false,
      features: ["seo"],
    });

    expect(adds()).toEqual([]);
    expect(nextSteps()).toContain("Add the features you chose once");
    expect(nextSteps()).toContain(
      "pnpm exec nextly plugins add @nextlyhq/plugin-seo"
    );
  });

  it("are named in the next steps, not run, with --skip-install", async () => {
    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      skipInstall: true,
      features: ["seo"],
    });

    expect(adds()).toEqual([]);
    // Named with the install before them and the steps after them, in order.
    const steps = nextSteps();
    const order = [
      "Install the dependencies, then finish the project, in order:",
      "pnpm install",
      "pnpm exec nextly plugins add @nextlyhq/plugin-seo",
      "pnpm exec nextly generate:types",
    ].map(line => steps.indexOf(line));
    expect(order.every(at => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("add no plugin to a plugin project", async () => {
    await createNextly({
      cwd,
      projectType: "plugin",
      projectNameFromArg: "my-plugin",
      skills: false,
      features: ["seo"],
    });

    expect(adds()).toEqual([]);
  });
});

describe("the languages chosen at install", () => {
  it("are named with where to add them, since nothing here writes them yet", async () => {
    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      features: ["languages"],
      languages: ["en", "fr", "de"],
    });

    expect(adds()).toEqual([]);
    expect(nextSteps()).toContain(
      "Languages (fr, de): add them under Settings › Languages"
    );
  });

  it("say nothing when only the main language was chosen", async () => {
    await createNextly({
      cwd,
      projectType: "blank",
      projectNameFromArg: site,
      database: "sqlite",
      defaults: true,
      skills: false,
      languages: ["en"],
    });

    expect(nextSteps()).not.toContain("Languages (");
  });
});
