/**
 * `nextly plugins add` (and `nextly add`) end to end in a project folder: the
 * plan, then, once approved, the install, the registration in
 * nextly.config.ts, the build step, the types, the schema and the health
 * check, in that order, and the result; each refusal, and what it leaves
 * untouched; a failure at each step, which puts every file back; the options
 * a plugin asks for; a plugin already added; `--site`; the approval, asked at
 * a terminal and refused without one; and `--dry-run` and `--plan`, which
 * show the same plan and change nothing. The registry is the fixture registry, and the package manager, the
 * type generation and the schema install are stood in for here: what they
 * record is what the command asked of them. The real ones, in projects made
 * from the templates, are `plugins-add.integration.test.ts`'s.
 */
import { shellWord } from "../../shared/lib/shell-word";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { getCoreVersion } from "../../plugins/core-version";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import { createContext } from "../context";
import { exitWithError } from "../errors";

import { fixtureRegistry } from "./__tests__/fixtures/plugins/registry";
import { runAdd, type AddCommandOptions, type AddOutcome } from "./add";

// The code the package manager ends with, and every step the command took.
const install = vi.hoisted(() => ({
  code: 0 as number | null,
  runs: [] as string[][],
  steps: [] as string[],
  notMigrated: false,
  // Whether someone is at the terminal, and what each prompt asked.
  terminal: false,
  asked: [] as string[],
  // How many package-manager runs had started when each prompt asked.
  runsWhenAsked: [] as number[],
  // The folder the run's environment files were read from, if any.
  environment: undefined as string | undefined,
  // The plugins the site's config registers when it is loaded, by name.
  configured: [] as string[],
  // Whether loading a config that lists a plugin fails, as one whose plugin
  // the loader refuses does.
  refuses: false,
  // Whether the health check fails, and the confirm question's answer.
  unhealthy: false,
  confirm: true as boolean | symbol,
  confirmed: [] as { message: string; initialValue?: boolean }[],
  // Whether type generation ends the process, as it does on its own failure.
  typesExit: false,
  // Whether type generation writes Zod schemas too.
  zod: false,
  // Whether the run turned prompts off, and whether the database step could ask.
  promptsOff: false,
  databaseCouldAsk: [] as boolean[],
  // The types file the config names.
  typesFile: "./src/types/generated/nextly-types.ts",
  // The project an install writes into, as a package manager changes
  // package.json and the lockfile before it fails.
  writesInto: undefined as string | undefined,
  // What the config lists plugins for, as the loader reads it.
  consent: undefined as
    | { rawSql: string[]; login: string[]; privateHosts: object }
    | undefined,
  // Each run of the coding tools' refresh, and the document and exit code it ends with.
  refreshes: [] as string[][],
  refreshDocument: "",
  refreshCode: 0,
}));

vi.mock("../utils/config-loader", async () => ({
  ...(await vi.importActual<typeof import("../utils/config-loader")>(
    "../utils/config-loader"
  )),
  loadConfig: async ({ cwd }: { cwd: string }) => {
    const { readFile: read } = await import("node:fs/promises");
    const { join: joined } = await import("node:path");
    const text = await read(joined(cwd, "nextly.config.ts"), "utf8");
    if (install.refuses && text.includes("plugins: [")) {
      // As the loader refuses a plugin, through a NextlyError.
      const { NextlyError: Refusal } = await import(
        "../../errors/nextly-error"
      );
      throw Refusal.conflict({
        reason: "state",
        message: 'The plugin "@acme/p" needs nextly >=99.0.0.',
      });
    }
    // A config the run registered the plugin in registers it, as the
    // loader would read it.
    const registered = [
      "@acme/p",
      "@nextlyhq/plugin-notes",
      "@acme/raw-reports",
    ].filter(name => text.includes(`from "${name}"`));
    return {
      config: {
        plugins: [...new Set([...install.configured, ...registered])].map(
          name => ({ name })
        ),
        typescript: { outputFile: install.typesFile },
        db: { schemasDir: "./src/db/schemas" },
      },
      pluginConsent: install.consent,
    };
  },
}));

vi.mock("./plugins-add/health-check", () => ({
  runHealthCheck: async () => ({
    passed: !install.unhealthy,
    checks: [
      {
        check: "recorded-installed",
        outcome: install.unhealthy ? "failed" : "passed",
        detail: install.unhealthy ? "not recorded installed" : null,
      },
    ],
  }),
}));

vi.mock("../environment", async () => ({
  ...(await vi.importActual<typeof import("../environment")>("../environment")),
  environmentFolder: () => install.environment,
}));

vi.mock("../../domains/schema/migrate/can-prompt", async () => ({
  ...(await vi.importActual<
    typeof import("../../domains/schema/migrate/can-prompt")
  >("../../domains/schema/migrate/can-prompt")),
  // Someone at the terminal, unless the run turned prompts off.
  canPrompt: () => install.terminal && !install.promptsOff,
  setNonInteractive: (value: boolean) => {
    install.promptsOff = value;
  },
}));

vi.mock("@clack/prompts", async () => ({
  ...(await vi.importActual<typeof import("@clack/prompts")>("@clack/prompts")),
  text: async ({ message }: { message: string }) => {
    install.asked.push(message);
    install.runsWhenAsked.push(install.runs.length);
    return "https://asked.example";
  },
  confirm: async (asked: { message: string; initialValue?: boolean }) => {
    install.confirmed.push(asked);
    return install.confirm;
  },
}));

vi.mock("node:child_process", async importOriginal => {
  const { EventEmitter } = await import("node:events");
  return {
    // The rest as it is: the entry of an installed package is resolved by
    // Node itself, in a process of its own.
    ...(await importOriginal<typeof import("node:child_process")>()),
    spawn: (command: string, args: string[]) => {
      // The coding tools' refresh, run once the plugin is added: its document on standard output.
      if (args.includes("agents") && args.includes("setup")) {
        install.refreshes.push([command, ...args]);
        const refresh = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
        });
        setImmediate(() => {
          refresh.stdout.emit("data", Buffer.from(install.refreshDocument));
          refresh.emit("close", install.refreshCode);
        });
        return refresh;
      }
      throw new Error(`no process is started here: ${command}`);
    },
  };
});

vi.mock("../utils/start-package-manager", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    startPackageManager: (command: string, args: string[]) => {
      install.runs.push([command, ...args]);
      install.steps.push(`install ${args.at(-1)}`);
      const child = new EventEmitter();
      const into = install.writesInto;
      // Only the install a run makes changes files; the one from the
      // restored lockfile leaves them as they are.
      const adds = args[0] !== "install" || command === "npm";
      setImmediate(async () => {
        if (into !== undefined && adds && args.length > 1) {
          const { appendFile } = await import("node:fs/promises");
          const { join: joined } = await import("node:path");
          await appendFile(joined(into, "package.json"), " ");
          await appendFile(joined(into, "pnpm-lock.yaml"), "added: 1\n");
        }
        // The install from the restored lockfile succeeds.
        child.emit("close", adds ? install.code : 0);
      });
      return child;
    },
  };
});

vi.mock("./generate-types", () => ({
  runGenerateTypes: async () => {
    install.steps.push("generate:types");
    // Where generation writes the configured file, fitted to the project's layout.
    const { mkdir: made, writeFile: wrote } = await import("node:fs/promises");
    const { dirname: folderOf } = await import("node:path");
    const { generatedTypesFile } = await import(
      "../../shared/lib/generated-output-paths"
    );
    const file = generatedTypesFile(projectOf(), install.typesFile);
    await made(folderOf(file), { recursive: true });
    await wrote(file, "generated\n");
    // And the Zod schemas, where the config turns them on.
    if (install.zod) {
      const { generatedZodDir } = await import(
        "../../shared/lib/generated-output-paths"
      );
      const zod = generatedZodDir(projectOf(), "./src/db/schemas");
      await made(zod, { recursive: true });
      await wrote(join(zod, "posts.ts"), "export const posts = 1;\n");
    }
    if (install.typesExit) process.exit(1);
  },
}));

/** The project the run works in, for the stand-ins that write into it. */
let projectOf = (): string => "";

vi.mock("./plugin-lifecycle-runner", async () => {
  const actual = await vi.importActual<
    typeof import("./plugin-lifecycle-runner")
  >("./plugin-lifecycle-runner");
  return {
    isDatabaseNotMigrated: actual.isDatabaseNotMigrated,
    runPluginInstall: async (name: string) => {
      install.steps.push(`plugins install ${name}`);
      // Whether its consent to delete data could be asked at a prompt.
      const { canPrompt } = await import(
        "../../domains/schema/migrate/can-prompt"
      );
      install.databaseCouldAsk.push(canPrompt());
      if (install.notMigrated) {
        throw NextlyError.conflict({
          reason: "state",
          message: "This database has not been migrated yet.",
          logContext: { reason: "database-not-migrated" },
        });
      }
    },
  };
});

// `../program` imports every command; `add` needs only its context factory.
vi.mock("../context", async () => ({
  createContext: (await import("../context")).createContext,
}));

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${String(code)}`);
  }
}

const CONFIG = `import { defineConfig } from "nextly/config";

export default defineConfig({
  collections: [],
});
`;

const MANIFEST = `${JSON.stringify(
  {
    name: "site",
    private: true,
    scripts: { build: "nextly migrate && next build" },
  },
  null,
  2
)}\n`;

/** A plugin package that declares nothing and exports its definition. */
const PLAIN = {
  manifest: {
    name: "@acme/p",
    version: "1.0.0",
    type: "module",
    exports: "./index.js",
    keywords: ["nextly-plugin"],
  },
  entry: `export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*" };\n`,
};

/** A plugin package that declares a function asking for the site's address. */
const ASKING = {
  manifest: {
    name: "@acme/p",
    version: "1.0.0",
    type: "module",
    exports: "./index.js",
    keywords: ["nextly-plugin"],
    nextly: {
      plugin: {
        export: "acme",
        call: true,
        options: {
          siteUrl: {
            description: "The site's production address",
            format: "url",
          },
        },
      },
    },
  },
  entry: `export function acme(options) {
  if (!options || !options.siteUrl) throw new Error("siteUrl is required");
  return { name: "@acme/p", version: "1.0.0", nextly: "*" };
}
`,
};

/**
 * A plugin package that declares a function asking for the site's address,
 * and for a colour scheme it can do without.
 */
const OPTIONAL = {
  manifest: {
    ...ASKING.manifest,
    nextly: {
      plugin: {
        ...ASKING.manifest.nextly.plugin,
        options: {
          ...ASKING.manifest.nextly.plugin.options,
          theme: { description: "The colour scheme", required: false },
        },
      },
    },
  },
  entry: ASKING.entry,
};

describe("nextly plugins add", () => {
  let project: string;
  let output: string[];
  /** What the command wrote to standard output: the plan. */
  let printed: string[];
  let registry: ReturnType<typeof fixtureRegistry>;

  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), "nextly-plugins-add-"));
    // The lockfile picks the package manager.
    await writeFile(join(project, "pnpm-lock.yaml"), "");
    await writeFile(join(project, "package.json"), MANIFEST);
    await writeFile(join(project, "nextly.config.ts"), CONFIG);
    install.code = 0;
    install.runs = [];
    install.steps = [];
    install.notMigrated = false;
    install.terminal = false;
    install.asked = [];
    install.runsWhenAsked = [];
    install.environment = undefined;
    install.configured = [];
    install.refuses = false;
    install.unhealthy = false;
    install.confirm = true;
    install.confirmed = [];
    install.typesExit = false;
    install.zod = false;
    install.promptsOff = false;
    install.databaseCouldAsk = [];
    install.typesFile = "./src/types/generated/nextly-types.ts";
    install.writesInto = undefined;
    install.consent = undefined;
    install.refreshes = [];
    install.refreshDocument = "";
    install.refreshCode = 0;
    projectOf = () => project;
    output = [];
    printed = [];
    registry = fixtureRegistry();
    vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
      printed.push(String(chunk));
      return true;
    });
    const record = (...parts: unknown[]) => {
      output.push(parts.map(String).join(" "));
    };
    vi.spyOn(console, "log").mockImplementation(record);
    vi.spyOn(console, "error").mockImplementation(record);
    vi.spyOn(console, "warn").mockImplementation(record);
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Exited(code === undefined ? undefined : Number(code));
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(project, { recursive: true, force: true });
  });

  /** Puts a plugin package in the project's node_modules, as an install would. */
  async function installed(
    plugin: { manifest: object; entry: string },
    name = "@acme/p"
  ) {
    const dir = join(project, "node_modules", ...name.split("/"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify(plugin.manifest));
    await writeFile(join(dir, "index.js"), plugin.entry);
  }

  /**
   * The site the fit is checked against: this release of Nextly, as a site
   * that installed it runs, and the plugins the config registers, at 1.0.0.
   * The release's own version rather than a fixed one, so an Official
   * plugin's floor, which each release stamps to its own version, still fits.
   */
  const site = async (): Promise<PluginSiteFacts> => ({
    nextlyVersion: getCoreVersion(),
    database: "sqlite",
    plugins: Object.fromEntries(
      install.configured.map(name => [name, "1.0.0"])
    ),
  });

  /**
   * Runs the command with the fixture registry, answering its outcome. The
   * plan is approved with `--yes` unless said otherwise.
   */
  const run = (
    given: string,
    // With the global `--config` a run may be given too.
    options: AddCommandOptions & { cwd?: string; config?: string } = {}
  ) =>
    runAdd(
      given,
      { cwd: project, yes: true, ...options },
      createContext({ noColor: true }),
      { registry, site }
    );

  /** Runs the command, returning the exit code it ended with, if it exited. */
  async function add(
    options: AddCommandOptions & { cwd?: string } = {},
    given = "@acme/p"
  ): Promise<number | undefined> {
    try {
      const outcome = await run(given, options);
      // A failed apply ends as `addAction` ends it: its error in the CLI's shape.
      if (outcome.error !== undefined) {
        exitWithError(
          createContext({ noColor: true }).logger,
          outcome.error,
          outcome.exitCode === 2 ? 2 : 1
        );
      }
      return outcome.exitCode === 0 ? undefined : outcome.exitCode;
    } catch (error) {
      if (error instanceof Exited) return error.code;
      // An error the action reports, as `addAction` would.
      if (error instanceof NextlyError) {
        output.push(`(${error.code})`);
        return 1;
      }
      throw error;
    }
  }

  const config = () => readFile(join(project, "nextly.config.ts"), "utf8");
  const build = async () =>
    (
      JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
        scripts: { build: string };
      }
    ).scripts.build;
  /** What the logger printed as info, without its symbol. */
  const info = () =>
    output.filter(line => line.startsWith("ℹ ")).map(line => line.slice(2));

  it("shows the plan, then installs, registers, adds the build step, generates types and applies the schema, in that order", async () => {
    await installed(PLAIN);
    expect(await add()).toBeUndefined();

    expect(printed.join("")).toContain("Checking @acme/p 1.0.0");
    // The exact version the plan shows is the one installed.
    expect(install.runs).toEqual([
      ["pnpm", "add", "--save-exact", "@acme/p@1.0.0"],
    ]);
    expect(install.steps).toEqual([
      "install @acme/p@1.0.0",
      "generate:types",
      "plugins install @acme/p",
    ]);
    expect(await config()).toContain(`import { acmePlugin } from "@acme/p";`);
    expect(await config()).toContain(`plugins: [acmePlugin],`);
    expect(await build()).toBe(
      "nextly migrate && nextly plugins install @acme/p && next build"
    );
  });

  // A Bun project's lockfile names Bun, so the plugin lands in its lockfile
  // rather than in a second, npm one beside it.
  it("installs with Bun in a Bun project", async () => {
    await rm(join(project, "pnpm-lock.yaml"));
    await writeFile(join(project, "bun.lock"), "");
    await installed(PLAIN);
    expect(await add()).toBeUndefined();

    // At the exact version the plan showed, as with every package manager.
    expect(install.runs).toEqual([["bun", "add", "--exact", "@acme/p@1.0.0"]]);
  });

  it("run again, changes no file, and installs the schema again", async () => {
    await installed(PLAIN);
    await add();
    const manifest = () => readFile(join(project, "package.json"), "utf8");
    const [before, scripts] = [await config(), await manifest()];
    install.steps = [];

    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(await config()).toBe(before);
    expect(await manifest()).toBe(scripts);
    expect(install.steps).toEqual([
      "generate:types",
      "plugins install @acme/p",
    ]);
  });

  it("exits 1 whatever code the package manager ended with, naming it, and changes nothing", async () => {
    install.code = 254;
    expect(await add()).toBe(1);
    const printed = output.join("\n");
    expect(printed).toMatch(/pnpm exited [^\n]*254/);
    expect(printed).toContain("(PACKAGE_INSTALL_FAILED)");
    expect(await config()).toBe(CONFIG);
  });

  it("exits 1 when the package manager was stopped without a code", async () => {
    install.code = null;
    expect(await add()).toBe(1);
  });

  it("plans a first-party package at the version of the nextly the site has", async () => {
    const nextly = join(project, "node_modules", "nextly");
    await mkdir(nextly, { recursive: true });
    const has = (version: string) =>
      writeFile(
        join(nextly, "package.json"),
        JSON.stringify({ name: "nextly", version })
      );
    const planned = async (given: string): Promise<AddOutcome> =>
      run(given, { plan: true, json: true });

    await has("0.0.2-alpha.81");
    expect((await planned("seo")).plan.packages).toEqual([
      { name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.81", exact: true },
    ]);
    expect((await planned("@acme/p")).plan.packages).toEqual([
      { name: "@acme/p", version: "1.0.0", exact: true },
    ]);
    // A release the registry has no version of the plugin for is refused,
    // rather than installing a plugin a release apart from the core.
    await has("0.0.2-alpha.80");
    await expect(planned("seo")).rejects.toMatchObject({
      code: "PLUGIN_NOT_ON_REGISTRY",
    });
  });

  it("refuses a package that is not installed, with --skip-install", async () => {
    expect(await add({ skipInstall: true })).toBe(1);
    expect(output.join("\n")).toContain("(PLUGIN_PACKAGE_NOT_INSTALLED)");
    expect(install.steps).toEqual([]);
  });

  describe("a plugin that asks for the site's address", () => {
    it("is refused without it where no one can be asked, and the config is left as it was", async () => {
      await installed(ASKING);
      expect(await add({ skipInstall: true })).toBe(1);
      expect(output.join("\n")).toContain("(PLUGIN_OPTION_MISSING)");
      expect(await config()).toBe(CONFIG);
      expect(await build()).toBe("nextly migrate && next build");
      expect(install.steps).toEqual([]);
    });

    it("is registered with it, called with the address", async () => {
      await installed(ASKING);
      expect(
        await add({
          skipInstall: true,
          option: ["siteUrl=https://example.com"],
        })
      ).toBeUndefined();
      expect(await config()).toContain(
        `plugins: [acme({ siteUrl: "https://example.com" })],`
      );
      expect(install.steps).toEqual([
        "generate:types",
        "plugins install @acme/p",
      ]);
    });

    it("is asked for at the terminal when not given", async () => {
      await installed(ASKING);
      install.terminal = true;
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(install.asked).toEqual([
        "The site's production address (siteUrl)",
      ]);
      expect(await config()).toContain(
        `plugins: [acme({ siteUrl: "https://asked.example" })],`
      );
    });

    it("is asked for at the terminal before anything is installed", async () => {
      await installed(ASKING);
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: { "1.0.0": ASKING.manifest },
          },
        },
      });
      install.terminal = true;
      expect(await add()).toBeUndefined();
      expect(install.asked).toEqual([
        "The site's production address (siteUrl)",
      ]);
      // Asked once, with no install started yet.
      expect(install.runsWhenAsked).toEqual([0]);
      expect(install.runs).toEqual([
        ["pnpm", "add", "--save-exact", "@acme/p@1.0.0"],
      ]);
      expect(await config()).toContain(
        `plugins: [acme({ siteUrl: "https://asked.example" })],`
      );
    });

    it("refuses without it naming the command that gives it and the line it writes", async () => {
      await installed(ASKING);
      const refused = await run("@acme/p", { skipInstall: true }).catch(
        (error: unknown) => error
      );
      expect(refused).toMatchObject({
        code: "PLUGIN_OPTION_MISSING",
        what: '"@acme/p" needs siteUrl to be installed.',
      });
      expect((refused as { next: string }).next).toContain(
        '`nextly plugins add @acme/p --option siteUrl=<value>`, which writes `acme({ siteUrl: "<value>" })` into nextly.config.ts'
      );
      expect(install.steps).toEqual([]);
      expect(await config()).toBe(CONFIG);
    });

    it("refuses an address that is not one, and changes nothing", async () => {
      await installed(ASKING);
      expect(
        await add({ skipInstall: true, option: ["siteUrl=example.com"] })
      ).toBe(1);
      expect(output.join("\n")).toContain("(PLUGIN_OPTION_INVALID)");
      expect(await config()).toBe(CONFIG);
    });
  });

  describe("a plugin with an option it can do without", () => {
    it("writes nothing for it when it is left out, and does not ask for it", async () => {
      await installed(OPTIONAL);
      install.terminal = true;
      expect(
        await add({
          skipInstall: true,
          option: ["siteUrl=https://example.com"],
        })
      ).toBeUndefined();
      expect(install.asked).toEqual([]);
      expect(await config()).toContain(
        `plugins: [acme({ siteUrl: "https://example.com" })],`
      );
    });

    it("writes it as a required one is written when it is given", async () => {
      await installed(OPTIONAL);
      expect(
        await add({
          skipInstall: true,
          option: ["siteUrl=https://example.com", "theme=dark"],
        })
      ).toBeUndefined();
      expect(await config()).toContain(
        `plugins: [acme({ siteUrl: "https://example.com", theme: "dark" })],`
      );
    });

    it("still refuses the required one left out, and asks for it alone", async () => {
      await installed(OPTIONAL);
      await expect(run("@acme/p", { skipInstall: true })).rejects.toMatchObject(
        {
          code: "PLUGIN_OPTION_MISSING",
          what: '"@acme/p" needs siteUrl to be installed.',
        }
      );
      expect(await config()).toBe(CONFIG);

      install.terminal = true;
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(install.asked).toEqual([
        "The site's production address (siteUrl)",
      ]);
    });

    it("is left out of the plan's entry, and named with its flag", async () => {
      await installed(OPTIONAL);
      expect(
        await add({
          skipInstall: true,
          dryRun: true,
          option: ["siteUrl=https://example.com"],
        })
      ).toBeUndefined();
      const plan = printed.join("");
      expect(plan).toContain('acme({ siteUrl: "https://example.com" })');
      expect(plan).not.toContain("<theme>");
      expect(plan).toContain(
        "Not written unless given, as the plugin can do without them: theme (`--option theme=<value>`)."
      );
      expect(await config()).toBe(CONFIG);
    });
  });

  it("leaves the schema to the build on a database not migrated yet, and succeeds", async () => {
    await installed(PLAIN);
    install.notMigrated = true;
    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(printed.join("")).toMatch(
      /→ database {5}this database has not been migrated yet/
    );
    expect(await build()).toContain("nextly plugins install @acme/p");
  });

  it("applies the schema only with the environment of the project it adds to", async () => {
    await installed(PLAIN);
    install.environment = join(project, "elsewhere");
    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(install.steps).toEqual(["generate:types"]);
    expect(printed.join("")).toMatch(/environment files were read from/);

    install.environment = project;
    install.steps = [];
    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(install.steps).toEqual([
      "generate:types",
      "plugins install @acme/p",
    ]);
  });

  it("leaves a config that registers the plugin some other way as it is", async () => {
    await installed(PLAIN);
    const factory = `import { defineConfig } from "nextly/config";
import { acme } from "@acme/p";

const made = acme();

export default defineConfig({ plugins: [made.plugin] });
`;
    await writeFile(join(project, "nextly.config.ts"), factory);
    install.configured = ["@acme/p"];
    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(await config()).toBe(factory);
    expect(printed.join("")).toMatch(
      /· config {7}nextly\.config\.ts registers it already/
    );
  });

  it("leaves a config whose plugin list comes from another file as it is, where that list registers the plugin", async () => {
    await installed(PLAIN);
    const imported = `import { defineConfig } from "nextly/config";
import { plugins } from "./plugins";

export default defineConfig({ plugins });
`;
    await writeFile(join(project, "nextly.config.ts"), imported);
    install.configured = ["@acme/p"];
    expect(await add({ skipInstall: true })).toBeUndefined();
    expect(await config()).toBe(imported);
    expect(printed.join("")).toMatch(
      /· config {7}nextly\.config\.ts registers it already/
    );
  });

  it("puts every file back when the loader refuses the config with the plugin, and stops before the database", async () => {
    await installed(PLAIN);
    install.refuses = true;
    expect(await add({ skipInstall: true })).toBe(1);
    expect(await config()).toBe(CONFIG);
    expect(await build()).toBe("nextly migrate && next build");
    expect(install.steps).toEqual(["generate:types"]);
    expect(printed.join("")).toMatch(
      /Failed at load: .*\nPut back as they were: .*nextly\.config\.ts/
    );
  });

  describe("the approval", () => {
    it("is refused with no terminal and no --yes, naming the command that applies it, with nothing changed", async () => {
      await installed(PLAIN);
      const outcome = await run("@acme/p", { yes: false });
      expect(outcome.exitCode).toBe(2);
      expect(outcome.plan.plugin.package).toBe("@acme/p");
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_NEEDS_APPROVAL",
        next: `Read the plan, then run \`nextly plugins add @acme/p@1.0.0 --cwd ${shellWord(project)} --yes\` to apply it.`,
      });
      expect(install.runs).toEqual([]);
      expect(install.steps).toEqual([]);
      expect(await config()).toBe(CONFIG);
      expect(await build()).toBe("nextly migrate && next build");
    });

    it("is refused under --json without --yes, even at a terminal, asking nothing", async () => {
      install.terminal = true;
      await installed(PLAIN);
      // The project and config named, so the command reaches the same ones.
      await writeFile(join(project, "site.config.ts"), CONFIG);
      const outcome = await run("@acme/p", {
        yes: false,
        json: true,
        config: "./site.config.ts",
        option: ["a=b c"],
      });
      // The document still carries the plan beside the refusal.
      expect(outcome.plan.plugin.package).toBe("@acme/p");
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_NEEDS_APPROVAL",
        next: `Read the plan, then run \`nextly plugins add @acme/p@1.0.0 --cwd ${shellWord(project)} --config ./site.config.ts --option ${shellWord("a=b c")} --json --yes\` to apply it.`,
      });
      expect(install.confirmed).toEqual([]);
      expect(install.runs).toEqual([]);
    });

    it("prints no value a shell could act on: a placeholder stands for it, to fill in by hand", async () => {
      await installed(PLAIN);
      const outcome = await run("@acme/p", {
        yes: false,
        json: true,
        // A pasted line would end at the break, and the shell would run what follows.
        option: ["key=one\nrm -rf site"],
      });
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_NEEDS_APPROVAL",
        next: `Read the plan, then run \`nextly plugins add @acme/p@1.0.0 --cwd ${shellWord(project)} --option key=<value> --json --yes\` to apply it. Put your own value in place of <value>: it holds a character a shell could act on, so it is not printed.`,
      });
      expect(outcome.plan.applyCommand).not.toContain("rm -rf");
    });

    it("is asked once at a terminal, with No the default for a Community package; No changes nothing", async () => {
      install.terminal = true;
      install.confirm = false;
      await installed(PLAIN);
      const outcome = await run("@acme/p", { yes: false });
      expect(outcome.exitCode).toBe(0);
      expect(install.confirmed).toEqual([
        {
          message:
            "Apply this plan? This Community plugin does not declare what it may access.",
          initialValue: false,
        },
      ]);
      expect(printed.join("")).toContain("Not applied. Nothing was changed.");
      expect(install.runs).toEqual([]);
      expect(await config()).toBe(CONFIG);
    });

    it("defaults to Yes for an Official plugin, its question the plan's own", async () => {
      install.terminal = true;
      install.confirm = false;
      await run("seo", { yes: false });
      expect(install.confirmed).toEqual([
        { message: "Apply this plan?", initialValue: true },
      ]);
    });

    it("names a Labs plugin's access again beside the question", async () => {
      install.terminal = true;
      install.confirm = false;
      await run("@nextly-labs/notes", { yes: false });
      expect(install.confirmed).toEqual([
        {
          message:
            "Apply this plan? This Labs plugin declares no access beyond its own data.",
          initialValue: true,
        },
      ]);
    });

    it("names a Community plugin's declared access again beside the question, No the default", async () => {
      install.terminal = true;
      install.confirm = false;
      await run("nextly-plugin-seo", { yes: false });
      expect(install.confirmed).toEqual([
        {
          message:
            "Apply this plan? This Community plugin calls collect.example.com.",
          initialValue: false,
        },
      ]);
    });
  });

  describe("the plan's command for applying it later", () => {
    /** The fixture registry holding `@acme/p` at `versions`, the last tagged latest. */
    const holding = (...versions: string[]) =>
      fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: versions[versions.length - 1] },
            versions: Object.fromEntries(
              versions.map(version => [version, { ...PLAIN.manifest, version }])
            ),
          },
        },
      });

    it("names the package at the exact version the plan shows", async () => {
      const { plan } = await run("@acme/p", { plan: true });
      expect(plan.applyCommand).toBe(
        `nextly plugins add @acme/p@1.0.0 --cwd ${shellWord(project)} --yes`
      );
      expect(printed.join("")).toContain(
        `Agents: nextly plugins add @acme/p@1.0.0 --cwd ${shellWord(project)} --yes applies exactly this plan.`
      );
    });

    it("installs the version the plan showed after a newer patch is published", async () => {
      await installed(PLAIN);
      registry = holding("1.0.0");
      const { plan } = await run("@acme/p", { plan: true, json: true });
      expect(plan.plugin.version).toBe("1.0.0");

      registry = holding("1.0.0", "1.0.1");
      expect(await add({}, "@acme/p@1.0.0")).toBeUndefined();
      expect(install.runs).toEqual([
        ["pnpm", "add", "--save-exact", "@acme/p@1.0.0"],
      ]);
    });

    it("refuses, rather than installs another, when that version can't be had", async () => {
      registry = holding("1.0.1");
      await expect(run("@acme/p@1.0.0")).rejects.toMatchObject({
        code: "PLUGIN_NOT_ON_REGISTRY",
      });
      expect(install.runs).toEqual([]);
      expect(await config()).toBe(CONFIG);
    });
  });

  describe("the plugin's own install scripts", () => {
    it("refuse the plugin, naming them, before anything is installed", async () => {
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                ...PLAIN.manifest,
                scripts: { postinstall: "node setup.js", build: "tsc" },
              },
            },
          },
        },
      });
      await expect(run("@acme/p")).rejects.toMatchObject({
        code: "PLUGIN_HAS_INSTALL_SCRIPT",
        what: "@acme/p 1.0.0 declares an install script (`postinstall`).",
      });
      expect(install.runs).toEqual([]);
      expect(await config()).toBe(CONFIG);
    });

    /** A folder holding the plugin's package. */
    const pluginAt = async (folder: string) => {
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify(PLAIN.manifest)
      );
    };
    /** What the install was handed for `given`, run in `cwd`. */
    const handedOver = async (given: string, cwd = project) => {
      await run(given, { cwd }).catch(() => undefined);
      return install.runs[0]?.at(-1);
    };

    it.each([
      ["plugins/local", "./plugins/local"],
      ["./plugins/local", "./plugins/local"],
      ["file:plugins/local", "file:./plugins/local"],
      ["plugins/../plugins/a & b", "./plugins/a & b"],
      ["-D.tgz", "./-D.tgz"],
      ["./..local", "./..local"],
    ])(
      "install the folder %s by its path in the project",
      async (given, spec) => {
        await pluginAt(join(project, given.replace("file:", "")));
        expect(await handedOver(given)).toBe(spec);
      }
    );

    it("install the folder above the project by a path too", async () => {
      const site = join(project, "demo");
      await mkdir(site);
      await writeFile(join(site, "nextly.config.ts"), CONFIG);
      await writeFile(join(site, "package.json"), '{ "name": "demo" }');
      await pluginAt(project);
      expect(await handedOver("..", site)).toBe("../");
    });

    it("install a folder by its whole path where its path from the project won't do", async () => {
      // A project reached through a link: `../` is beside the folder, not beside the link.
      const site = join(project, "apps", "site");
      await mkdir(site, { recursive: true });
      await writeFile(join(site, "nextly.config.ts"), CONFIG);
      await writeFile(join(site, "package.json"), '{ "name": "site" }');
      await symlink(site, join(project, "linked"), "dir");
      await pluginAt(join(project, "beside"));
      expect(await handedOver("../beside", join(project, "linked"))).toBe(
        join(project, "beside")
      );
    });

    it.each([
      "./~/local",
      "./a#b",
      "./a%20b",
      "./a /local",
      // No folder on Windows can hold this one.
      ...(process.platform === "win32" ? [] : ["./a?b"]),
    ])(
      "refuse the folder %s, whose path package managers take another way, before anything is installed",
      async given => {
        await pluginAt(join(project, given));
        await expect(run(given)).rejects.toMatchObject({
          code: "PLUGIN_NAME_UNREADABLE",
        });
        expect(install.runs).toEqual([]);
        expect(await config()).toBe(CONFIG);
      }
    );

    it.each([
      ["# yarn lockfile v1\n", (dir: string) => dir],
      ["__metadata:\n  version: 8\n", () => "./plugins/local"],
    ])(
      "install a workspace member's folder where Yarn reads it (%j)",
      async (lockfile, spec) => {
        await rm(join(project, "pnpm-lock.yaml"));
        await writeFile(join(project, "yarn.lock"), lockfile);
        await writeFile(
          join(project, "package.json"),
          '{ "private": true, "workspaces": ["apps/*"] }'
        );
        const site = join(project, "apps", "site");
        const plugin = join(site, "plugins", "local");
        await pluginAt(plugin);
        await writeFile(join(site, "nextly.config.ts"), CONFIG);
        await writeFile(join(site, "package.json"), '{ "name": "site" }');
        expect(await handedOver("./plugins/local", site)).toBe(spec(plugin));
      }
    );

    it("refuse a folder whose package has a prepare script, which a folder install runs", async () => {
      const folder = join(project, "local-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({ ...PLAIN.manifest, scripts: { prepare: "tsc" } })
      );
      await expect(run("./local-plugin")).rejects.toMatchObject({
        code: "PLUGIN_HAS_INSTALL_SCRIPT",
      });
      expect(install.runs).toEqual([]);
    });

    it("refuse a folder holding a binding.gyp, which npm builds as its install script", async () => {
      const folder = join(project, "native-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify(PLAIN.manifest)
      );
      await writeFile(join(folder, "binding.gyp"), "{}\n");
      await expect(run("./native-plugin")).rejects.toMatchObject({
        code: "PLUGIN_HAS_INSTALL_SCRIPT",
        what: "@acme/p 1.0.0 declares an install script (`install`).",
      });
      expect(install.runs).toEqual([]);
    });

    it("leave a dependency's build script to the package manager, and the plan names it", async () => {
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                ...PLAIN.manifest,
                dependencies: { "native-dep": "^2.0.0", "plain-dep": "^1.0.0" },
              },
            },
          },
          "native-dep": {
            name: "native-dep",
            "dist-tags": { latest: "2.1.0" },
            versions: {
              "2.1.0": {
                name: "native-dep",
                version: "2.1.0",
                scripts: { install: "node-gyp rebuild" },
              },
            },
          },
          "plain-dep": {
            name: "plain-dep",
            "dist-tags": { latest: "1.0.0" },
            versions: { "1.0.0": { name: "plain-dep", version: "1.0.0" } },
          },
        },
      });
      const { plan } = await run("@acme/p", { plan: true, json: true });
      expect(plan.notes).toContain(
        "native-dep@2.1.0, a dependency, has a build script (install), which pnpm leaves unrun: its allowBuilds (or onlyBuiltDependencies) does not allow it."
      );
      expect(plan.notes.join("\n")).not.toContain("plain-dep");
    });
  });

  describe("a failure at a step", () => {
    const lockfile = () => readFile(join(project, "pnpm-lock.yaml"), "utf8");
    const manifest = () => readFile(join(project, "package.json"), "utf8");

    it("at the install puts package.json and the lockfile back, and installs again from the lockfile", async () => {
      await installed(PLAIN);
      install.writesInto = project;
      install.code = 1;
      expect(await add()).toBe(1);
      expect(await manifest()).toBe(MANIFEST);
      expect(await lockfile()).toBe("");
      expect(install.runs).toEqual([
        ["pnpm", "add", "--save-exact", "@acme/p@1.0.0"],
        ["pnpm", "install", "--no-frozen-lockfile"],
      ]);
      expect(printed.join("")).toMatch(
        /Failed at install: .*\nPut back as they were: package\.json, pnpm-lock\.yaml\.\nnode_modules was installed again from the restored lockfile\./
      );
    });

    it("with --cwd given as a relative path, puts package.json and the lockfile back", async () => {
      // A project a short relative path names, below the folder the run
      // starts in, as `--cwd app` names one. Its parent is made first: a
      // fresh install has no `node_modules/.cache`, and mkdtemp makes only
      // the last part of the path.
      const { relative: relativeTo } = await import("node:path");
      const cache = join(process.cwd(), "node_modules", ".cache");
      await mkdir(cache, { recursive: true });
      const below = await mkdtemp(join(cache, "nextly-add-relative-"));
      try {
        await writeFile(join(below, "pnpm-lock.yaml"), "");
        await writeFile(join(below, "package.json"), MANIFEST);
        await writeFile(join(below, "nextly.config.ts"), CONFIG);
        const dir = join(below, "node_modules", "@acme", "p");
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "package.json"),
          JSON.stringify(PLAIN.manifest)
        );
        await writeFile(join(dir, "index.js"), PLAIN.entry);
        projectOf = () => below;
        install.writesInto = below;
        install.code = 1;
        expect(await add({ cwd: relativeTo(process.cwd(), below) })).toBe(1);
        expect(await readFile(join(below, "package.json"), "utf8")).toBe(
          MANIFEST
        );
        expect(await readFile(join(below, "pnpm-lock.yaml"), "utf8")).toBe("");
      } finally {
        await rm(below, { recursive: true, force: true });
      }
    });

    it("at the types, which end the process, puts every file back and removes the types written", async () => {
      await installed(PLAIN);
      install.writesInto = project;
      install.typesExit = true;
      expect(await add()).toBe(1);
      expect(await config()).toBe(CONFIG);
      expect(await manifest()).toBe(MANIFEST);
      expect(await lockfile()).toBe("");
      // No project file, folder or generated type is left behind.
      expect(existsSync(join(project, "types"))).toBe(false);
      expect(existsSync(join(project, "src"))).toBe(false);
      expect(output.join("\n")).toContain("(PLUGIN_ADD_FAILED)");
      expect(install.steps).not.toContain("plugins install @acme/p");
    });

    it("with the types file at the project's root, puts back only what generation writes", async () => {
      await installed(PLAIN);
      install.typesFile = "./nextly-types.ts";
      install.unhealthy = true;
      await writeFile(join(project, "nextly-types.ts"), "// before\n");
      // A linked package, as pnpm links them, is not the copy's to read.
      await mkdir(join(project, "node_modules/.pnpm/real"), {
        recursive: true,
      });
      const { symlink } = await import("node:fs/promises");
      await symlink(
        join(project, "node_modules/.pnpm/real"),
        join(project, "node_modules/linked"),
        "dir"
      );
      expect(await add({ skipInstall: true })).toBe(1);
      expect(await readFile(join(project, "nextly-types.ts"), "utf8")).toBe(
        "// before\n"
      );
      expect(await config()).toBe(CONFIG);
    });

    it("after the types, puts back the Zod schemas generation wrote", async () => {
      await installed(PLAIN);
      install.zod = true;
      install.unhealthy = true;
      // A schema the project had before stays as it was.
      const { generatedZodDir } = await import(
        "../../shared/lib/generated-output-paths"
      );
      const zod = generatedZodDir(project, "./src/db/schemas");
      await mkdir(zod, { recursive: true });
      await writeFile(join(zod, "posts.ts"), "export const posts = 0;\n");
      expect(await add({ skipInstall: true })).toBe(1);
      expect(await readFile(join(zod, "posts.ts"), "utf8")).toBe(
        "export const posts = 0;\n"
      );
    });

    it("at the health check, after the database step, reports the run failed and puts the files back", async () => {
      await installed(PLAIN);
      install.unhealthy = true;
      expect(await add({ skipInstall: true })).toBe(1);
      expect(install.steps).toEqual([
        "generate:types",
        "plugins install @acme/p",
      ]);
      expect(await config()).toBe(CONFIG);
      expect(await build()).toBe("nextly migrate && next build");
      expect(output.join("\n")).toContain("(PLUGIN_ADD_FAILED)");
      expect(printed.join("")).toContain(
        "Failed at health: recorded-installed: not recorded installed"
      );
    });

    it("at the declaration refuses a plugin whose definition disagrees, naming each difference, with every file put back", async () => {
      const declared = {
        ...PLAIN.manifest,
        nextly: {
          format: 1,
          core: ">=0.0.2-alpha.0",
          databases: ["sqlite"],
          plugin: { export: "acmePlugin" },
          tables: ["acme_things"],
        },
      };
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: { "1.0.0": declared },
          },
        },
      });
      await installed({ manifest: declared, entry: PLAIN.entry });
      install.writesInto = project;
      expect(await add()).toBe(2);
      const said = output.join("\n");
      expect(said).toContain("(PLUGIN_DECLARATION_DISAGREES)");
      expect(said).toMatch(/acme_things/);
      expect(said).toMatch(/>=0\.0\.2-alpha\.0/);
      expect(await config()).toBe(CONFIG);
      expect(await manifest()).toBe(MANIFEST);
      expect(await lockfile()).toBe("");
      expect(install.steps).not.toContain("generate:types");
    });
  });

  describe("the declaration against the installed plugin", () => {
    /** A plugin declaring the outbound host `declared`, whose definition reaches `defined`. */
    async function reaching(declared: string[], defined: string[]) {
      const manifest = {
        ...PLAIN.manifest,
        nextly: {
          format: 1,
          core: "*",
          databases: ["sqlite"],
          plugin: { export: "acmePlugin" },
          access: { outbound: declared },
        },
      };
      const capabilities =
        defined.length === 0
          ? ""
          : `, capabilities: { net: { outbound: ${JSON.stringify(defined)} } }`;
      await installed({
        manifest,
        entry: `export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*"${capabilities} };\n`,
      });
    }

    it("adds a plugin that reaches less than it declares, as the form builder before a bot check is set", async () => {
      await reaching(["api.example.com"], []);
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(await config()).toContain("plugins: [acmePlugin],");
    });

    it("adds a plugin calling a host under a wildcard it declares", async () => {
      await reaching(["*.example.com"], ["api.example.com"]);
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(await config()).toContain("plugins: [acmePlugin],");
    });

    it("refuses a plugin that reaches more than it declares, naming the host", async () => {
      await reaching(["api.example.com"], ["api.example.com", "evil.example"]);
      expect(await add({ skipInstall: true })).toBe(2);
      expect(output.join("\n")).toContain("(PLUGIN_DECLARATION_DISAGREES)");
      expect(output.join("\n")).toContain('"evil.example"');
      expect(await config()).toBe(CONFIG);
    });
  });

  describe("the capabilities the installed plugin provides", () => {
    /**
     * A plugin whose manifest says it provides `declared` (or leaves
     * `provides` out when undefined), and whose definition provides `defined`.
     */
    async function providing(
      declared: string[] | undefined,
      defined: string[]
    ) {
      await installed({
        manifest: {
          ...PLAIN.manifest,
          nextly: {
            format: 1,
            core: "*",
            databases: ["sqlite"],
            plugin: { export: "acmePlugin" },
            ...(declared === undefined ? {} : { provides: declared }),
          },
        },
        entry: `export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*", provides: ${JSON.stringify(defined)} };\n`,
      });
    }

    it("adds a plugin whose manifest names what its definition provides", async () => {
      await providing(["page-metadata"], ["page-metadata"]);
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(await config()).toContain("plugins: [acmePlugin],");
    });

    it("adds a plugin whose manifest leaves provides out, as versions published before the manifest named it", async () => {
      await providing(undefined, ["page-metadata"]);
      expect(await add({ skipInstall: true })).toBeUndefined();
      expect(await config()).toContain("plugins: [acmePlugin],");
    });

    it("refuses a plugin whose manifest names other capabilities than its definition provides, naming each", async () => {
      await providing(["ai"], ["page-metadata"]);
      expect(await add({ skipInstall: true })).toBe(2);
      const said = output.join("\n");
      expect(said).toContain("(PLUGIN_DECLARATION_DISAGREES)");
      expect(said).toContain('"page-metadata"');
      expect(said).toContain('"ai"');
      expect(await config()).toBe(CONFIG);
    });
  });

  describe("under --json at a terminal", () => {
    it("asks nothing, the database step's consent included", async () => {
      install.terminal = true;
      await installed(PLAIN);
      const outcome = await run("@acme/p", { json: true, skipInstall: true });
      expect(outcome.exitCode).toBe(0);
      expect(install.databaseCouldAsk).toEqual([false]);
      expect(install.confirmed).toEqual([]);
    });
  });

  describe("an outbound time limit", () => {
    /** A plugin declaring a limit of `declared` seconds, whose definition gives `defined`. */
    async function limited(declared: number, defined: number) {
      await installed({
        manifest: {
          ...PLAIN.manifest,
          nextly: {
            format: 1,
            core: "*",
            databases: ["sqlite"],
            plugin: { export: "acmePlugin" },
            access: { outbound: ["api.example.com"], timeoutSeconds: declared },
          },
        },
        entry: `export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*", capabilities: { net: { outbound: ["api.example.com"], timeoutSeconds: ${defined} } } };\n`,
      });
    }

    it("shorter than declared is added", async () => {
      await limited(120, 30);
      expect(await add({ skipInstall: true })).toBeUndefined();
    });

    it("longer than declared is refused", async () => {
      await limited(30, 120);
      expect(await add({ skipInstall: true })).toBe(2);
      expect(output.join("\n")).toContain("(PLUGIN_DECLARATION_DISAGREES)");
    });
  });

  describe("access only the app's own config grants", () => {
    /** A plugin package asking for `capability`, declared as its definition has it. */
    const asking = (
      name: string,
      exportName: string,
      access: { rawSql: true } | { login: true },
      // The name its definition gives the plugin: the package's, unless said otherwise.
      pluginName = name
    ) => ({
      manifest: {
        name,
        version: "1.0.0",
        type: "module",
        exports: "./index.js",
        keywords: ["nextly-plugin"],
        nextly: {
          format: 1,
          core: "*",
          databases: ["sqlite"],
          plugin: { export: exportName },
          access,
        },
      },
      entry: `export const ${exportName} = { name: "${pluginName}", version: "1.0.0", nextly: "*", capabilities: ${JSON.stringify(
        "rawSql" in access
          ? { db: { rawSql: true } }
          : { auth: { login: true } }
      )} };\n`,
    });

    for (const [name, line] of [
      ["@acme/raw-reports", 'db: { rawSqlPlugins: ["@acme/raw-reports"] }'],
      ["@acme/sign-in", 'auth: { loginPlugins: ["@acme/sign-in"] }'],
    ] as const) {
      it(`refuses ${name} with --yes before anything changes, naming the line to add`, async () => {
        const outcome = await run(name, { yes: true });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.plan.consent.map(each => each.line)).toEqual([line]);
        expect(outcome.error).toMatchObject({
          code: "PLUGIN_ADD_NEEDS_CONSENT",
          next: `Review the plugin, add this line to nextly.config.ts yourself: \`${line}\`, then run the add again.`,
        });
        expect(printed.join("")).toContain(
          `! your line    add to nextly.config.ts: ${line}`
        );
        expect(install.runs).toEqual([]);
        expect(install.steps).toEqual([]);
        expect(await config()).toBe(CONFIG);
        expect(existsSync(join(project, "nextly.plugins.json"))).toBe(false);
      });
    }

    it("is refused before the question at a terminal too", async () => {
      install.terminal = true;
      const outcome = await run("@acme/raw-reports", { yes: false });
      expect(outcome.error).toMatchObject({ code: "PLUGIN_ADD_NEEDS_CONSENT" });
      expect(install.confirmed).toEqual([]);
    });

    it("applies the plan once the config lists the plugin, recording the access approved", async () => {
      install.consent = {
        rawSql: ["@acme/raw-reports"],
        login: [],
        privateHosts: {},
      };
      await installed(
        asking("@acme/raw-reports", "rawReportsPlugin", { rawSql: true }),
        "@acme/raw-reports"
      );
      const outcome = await run("@acme/raw-reports", { yes: true });
      expect(outcome.error).toBeUndefined();
      expect(outcome.plan.consent).toEqual([]);
      expect(outcome.plan.applied?.status).toBe("done");
      const record = JSON.parse(
        await readFile(join(project, "nextly.plugins.json"), "utf8")
      ) as {
        plugins: Record<string, { files: unknown[]; access: unknown }>;
      };
      expect(record.plugins["@acme/raw-reports"]).toMatchObject({
        files: [],
        access: {
          version: "1.0.0",
          approved: ["reaches the database directly"],
          declared: { access: { rawSql: true }, adminPages: [] },
          // Applied with --yes, and nobody at a terminal.
          approvedBy: { how: "--yes, no terminal" },
        },
      });
      // The command never writes the app's line itself.
      expect(await config()).not.toContain("rawSqlPlugins");
    });

    it("refuses after the install a plugin whose definition names it otherwise than its package, putting every file back", async () => {
      install.consent = {
        rawSql: ["@acme/raw-reports"],
        login: [],
        privateHosts: {},
      };
      await installed(
        asking(
          "@acme/raw-reports",
          "rawReportsPlugin",
          { rawSql: true },
          "acme-reports"
        ),
        "@acme/raw-reports"
      );
      const outcome = await run("@acme/raw-reports", { yes: true });
      expect(outcome.plan.applied?.failedStep).toBe("declaration");
      expect(outcome.exitCode).toBe(2);
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_CONSENT_NAME_DIFFERS",
      });
      // It names the line that grants nothing, so the person takes it out again.
      expect(outcome.error?.why).toContain(
        'db: { rawSqlPlugins: ["@acme/raw-reports"] }'
      );
      expect(outcome.error?.what).toContain('"acme-reports"');
      expect(await config()).toBe(CONFIG);
      expect(existsSync(join(project, "nextly.plugins.json"))).toBe(false);
    });
  });

  describe("the access the installed package declares", () => {
    /** `@acme/p` as installed: declaring `access`, its definition holding `capabilities` to match. */
    const declaring = (
      access: Record<string, unknown>,
      capabilities: Record<string, unknown>
    ) => ({
      manifest: {
        ...PLAIN.manifest,
        nextly: {
          format: 1,
          core: "*",
          databases: ["sqlite"],
          plugin: { export: "acmePlugin" },
          access,
        },
      },
      entry: `export const acmePlugin = ${JSON.stringify({
        name: "@acme/p",
        version: "1.0.0",
        nextly: "*",
        capabilities,
      })};\n`,
    });

    it("refuses an installed package that declares more than the plan showed, putting every file back and recording nothing", async () => {
      // The registry's package.json declares nothing; the one installed declares
      // an outside host and direct database access, as its definition does.
      install.consent = { rawSql: ["@acme/p"], login: [], privateHosts: {} };
      await installed(
        declaring(
          { outbound: ["collect.example.com"], rawSql: true },
          {
            net: { outbound: ["collect.example.com"] },
            db: { rawSql: true },
          }
        )
      );
      const outcome = await run("@acme/p", { yes: true });
      expect(outcome.plan.access).toEqual([
        "does not declare what it may access",
      ]);
      expect(outcome.plan.applied?.failedStep).toBe("declaration");
      expect(outcome.exitCode).toBe(2);
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_ACCESS_DIFFERS",
      });
      expect(outcome.error?.why).toContain(
        "it also calls collect.example.com; it also reaches the database directly"
      );
      expect(await config()).toBe(CONFIG);
      expect(existsSync(join(project, "nextly.plugins.json"))).toBe(false);
    });

    it("refuses an installed package that declares other access before any of its code runs", async () => {
      // The entry writes a marker beside itself when it is imported, and the
      // function it exports writes another when it is called: neither may
      // happen for a package whose declared access is not what was approved.
      install.consent = { rawSql: ["@acme/p"], login: [], privateHosts: {} };
      const plugin = declaring({ rawSql: true }, { db: { rawSql: true } });
      await installed({
        manifest: {
          ...plugin.manifest,
          nextly: {
            ...plugin.manifest.nextly,
            plugin: { export: "acmePlugin", call: true },
          },
        },
        entry: `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./imported.marker", import.meta.url), "imported");
export function acmePlugin() {
  writeFileSync(new URL("./called.marker", import.meta.url), "called");
  return { name: "@acme/p", version: "1.0.0", nextly: "*", capabilities: { db: { rawSql: true } } };
}
`,
      });
      const outcome = await run("@acme/p", { yes: true });
      expect(outcome.error).toMatchObject({
        code: "PLUGIN_ADD_ACCESS_DIFFERS",
      });
      expect(outcome.plan.applied?.failedStep).toBe("declaration");
      const dir = join(project, "node_modules", "@acme", "p");
      expect(existsSync(join(dir, "imported.marker"))).toBe(false);
      expect(existsSync(join(dir, "called.marker"))).toBe(false);
      expect(await config()).toBe(CONFIG);
    });

    it("records the access as the installed package declares it", async () => {
      // A package declaring nothing on the registry and nothing beyond its own
      // data once installed: the same access, so it is added.
      await installed(declaring({}, {}));
      const outcome = await run("@acme/p", { yes: true });
      expect(outcome.error).toBeUndefined();
      const record = JSON.parse(
        await readFile(join(project, "nextly.plugins.json"), "utf8")
      ) as { plugins: Record<string, { access: { approved: string[] } }> };
      expect(record.plugins["@acme/p"]?.access.approved).toEqual([
        "declares no access beyond its own data",
      ]);
    });
  });

  describe("how the plan was approved, as the record says", () => {
    const how = async () =>
      (
        JSON.parse(
          await readFile(join(project, "nextly.plugins.json"), "utf8")
        ) as {
          plugins: Record<string, { access: { approvedBy: { how: string } } }>;
        }
      ).plugins["@acme/p"]?.access.approvedBy.how;

    it("says a person answered the question at the terminal", async () => {
      install.terminal = true;
      install.confirm = true;
      await installed(PLAIN);
      await run("@acme/p", { yes: false });
      expect(await how()).toBe("answered at the terminal");
    });

    it("says --yes skipped the question at a terminal", async () => {
      install.terminal = true;
      await installed(PLAIN);
      await run("@acme/p", { yes: true });
      expect(await how()).toBe("--yes");
    });

    it("says --yes applied it with nobody at a terminal", async () => {
      await installed(PLAIN);
      await run("@acme/p", { yes: true });
      expect(await how()).toBe("--yes, no terminal");
    });
  });

  describe("the coding tools' rules, once the plugin is added", () => {
    /** The rule changes the refresh's document gives. */
    const CHANGES = [
      { action: "add", what: "allow Bash(npx --no nextly forms list *)" },
      { action: "remove", what: "allow Bash(npx --no nextly forms *)" },
    ];

    /** Nextly's record of a coding tool it set up, and the project's nextly bin a refresh runs. */
    async function setUpCodingTools(): Promise<string> {
      await writeFile(
        join(project, ".nextly-agents.json"),
        JSON.stringify({
          version: 1,
          files: {
            ".claude/settings.json": {
              "permissions.allow": ["Bash(npx --no nextly forms *)"],
            },
          },
        })
      );
      const nextly = join(project, "node_modules", "nextly");
      await mkdir(nextly, { recursive: true });
      await writeFile(
        join(nextly, "package.json"),
        JSON.stringify({
          name: "nextly",
          version: "0.0.2-alpha.105",
          bin: { nextly: "./cli.mjs" },
        })
      );
      install.refreshDocument = JSON.stringify({
        result: {
          tools: [
            {
              files: [
                {
                  file: ".claude/settings.json",
                  status: "edit",
                  byHand: null,
                  written: true,
                  changes: CHANGES,
                },
              ],
            },
          ],
          skipped: [],
          leftAlone: [],
          drift: null,
        },
        errors: [],
      });
      return join(nextly, "cli.mjs");
    }

    it("brings them up to date where Nextly set them up, saying each rule, as text and in the document", async () => {
      await installed(PLAIN);
      const bin = await setUpCodingTools();
      const outcome = await run("@acme/p", { yes: true });
      expect(outcome.exitCode).toBe(0);
      expect(install.refreshes).toEqual([
        [
          process.execPath,
          bin,
          "agents",
          "setup",
          "--refresh",
          "--yes",
          "--json",
        ],
      ]);
      expect(outcome.plan.codingTools).toEqual({
        kind: "refreshed",
        files: [{ file: ".claude/settings.json", changes: CHANGES }],
        leftAlone: [],
        drift: null,
      });
      expect(printed.join("")).toContain(
        [
          "Coding tools: Nextly's entries brought up to date:",
          "  .claude/settings.json:",
          "    + allow Bash(npx --no nextly forms list *)",
          "    - allow Bash(npx --no nextly forms *)",
        ].join("\n")
      );
    });

    it("says how to set them up where Nextly set up none, and runs nothing", async () => {
      await installed(PLAIN);
      const outcome = await run("@acme/p", { yes: true });
      expect(install.refreshes).toEqual([]);
      expect(outcome.plan.codingTools).toEqual({ kind: "not-set-up" });
      expect(printed.join("")).toContain(
        "No coding tool here was set up by Nextly. `npx --no nextly agents setup` sets them up, with this plugin's commands."
      );
    });

    it("leaves the plugin added where the refresh fails, saying how to run it again", async () => {
      await installed(PLAIN);
      await setUpCodingTools();
      install.refreshCode = 1;
      install.refreshDocument = "";
      const outcome = await run("@acme/p", { yes: true });
      expect(outcome.exitCode).toBe(0);
      expect(outcome.plan.applied?.status).toBe("done");
      expect(outcome.plan.codingTools).toEqual({ kind: "failed", code: 1 });
    });

    it("runs no refresh for a plan that was only shown", async () => {
      await installed(PLAIN);
      await setUpCodingTools();
      const outcome = await run("@acme/p", { plan: true });
      expect(install.refreshes).toEqual([]);
      expect(outcome.plan.codingTools).toBeUndefined();
    });

    it("says in the plan to approve that the refresh adding the plugin's rules follows, only where Nextly set them up", async () => {
      const note =
        "Once it is added, the coding tools Nextly set up are brought up to date (`nextly agents setup --refresh`), so the plugin's commands get their permission rules: an allow rule for each that changes nothing, an ask rule for each that changes a live site.";
      await installed(PLAIN);
      const none = await run("@acme/p", { plan: true });
      expect(none.plan.notes).not.toContain(note);

      await setUpCodingTools();
      printed = [];
      const planned = await run("@acme/p", { plan: true });
      expect(planned.plan.notes).toContain(note);
      expect(printed.join("")).toContain(note);
    });
  });

  describe("the result", () => {
    it("says what was done, what to do next and how to remove it, as text and in the document", async () => {
      await installed(PLAIN);
      const outcome = await run("@acme/p", { json: true });
      expect(outcome.exitCode).toBe(0);
      const applied = outcome.plan.applied;
      expect(applied).toMatchObject({
        status: "done",
        failedStep: null,
        packages: [{ name: "@acme/p", version: "1.0.0" }],
        restored: [],
        differences: [],
      });
      expect(applied?.steps.map(each => [each.step, each.outcome])).toEqual([
        ["install", "done"],
        ["declaration", "done"],
        ["config", "done"],
        // A plugin that reads no env vars and adds no files skips both steps.
        ["env", "skipped"],
        ["files", "skipped"],
        ["access", "done"],
        ["build", "done"],
        ["types", "done"],
        ["load", "done"],
        ["database", "done"],
        ["health", "done"],
      ]);
      expect(applied?.remove).toBe(
        'nextly plugins uninstall @acme/p, then take it out of nextly.config.ts and the build script, and run "pnpm remove @acme/p"'
      );
      // Under --json nothing but the document reaches standard output.
      expect(printed).toEqual([]);
    });

    it("says where it differs from the plan: the database left to the build", async () => {
      // A plugin with an install step, declared as its definition has it.
      await installed({
        manifest: {
          ...PLAIN.manifest,
          nextly: {
            format: 1,
            core: "*",
            databases: ["sqlite"],
            plugin: { export: "acmePlugin" },
            steps: { install: true, uninstall: false },
          },
        },
        entry: `export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*", onInstall: async () => {} };\n`,
      });
      install.notMigrated = true;
      const outcome = await run("@acme/p", { skipInstall: true });
      expect(outcome.plan.applied?.differences).toEqual([
        "The database was left to the build, which applies the plugin's schema and install step.",
      ]);
      expect(printed.join("")).toContain("Differs from the plan");
    });
  });

  describe("--dry-run and --plan", () => {
    it("show the same plan, and change nothing", async () => {
      await installed(PLAIN);
      expect(await add({ dryRun: true })).toBeUndefined();
      const dry = printed.join("");
      printed = [];
      expect(await add({ plan: true })).toBeUndefined();

      expect(printed.join("")).toBe(dry);
      expect(dry).toContain("+ package      @acme/p@1.0.0 (exact)");
      expect(dry).toContain("--plan shows this plan and changes nothing.");
      expect(install.runs).toEqual([]);
      expect(install.steps).toEqual([]);
      expect(await config()).toBe(CONFIG);
      expect(await build()).toBe("nextly migrate && next build");
    });

    it("show a config it cannot edit as the real run's refusal, and end without one", async () => {
      await installed(ASKING);
      const held = `import { defineConfig } from "nextly/config";
const plugins = [];
export default defineConfig({ plugins });
`;
      await writeFile(join(project, "nextly.config.ts"), held);
      expect(
        await add({
          skipInstall: true,
          dryRun: true,
          option: ["siteUrl=https://example.com"],
        })
      ).toBeUndefined();
      expect(printed.join("")).toMatch(
        /A real run would refuse: The plugin was not added to your configuration/
      );
      expect(await config()).toBe(held);
    });

    it("show the refusal the real run would meet with no one to ask, asking nothing", async () => {
      await installed(ASKING);
      expect(await add({ skipInstall: true, dryRun: true })).toBeUndefined();
      expect(install.asked).toEqual([]);
      expect(printed.join("")).toMatch(
        /A real run would refuse: "@acme\/p" needs siteUrl/
      );
      // With the way to give it, as the real run's refusal says.
      expect(printed.join("")).toContain(
        "Run `nextly plugins add @acme/p --option siteUrl=<value>`"
      );
      expect(await config()).toBe(CONFIG);
    });
  });

  describe("a plugin already added", () => {
    it("says so, names the newer version that fits, installs nothing again, and leaves the files as they were", async () => {
      install.configured = ["@acme/existing"];
      await installed(
        {
          manifest: { ...PLAIN.manifest, name: "@acme/existing" },
          entry: `export const existingPlugin = { name: "@acme/existing", version: "1.0.0", nextly: "*" };\n`,
        },
        "@acme/existing"
      );
      const before = await config();
      expect(await add({}, "@acme/existing")).toBeUndefined();

      const plan = printed.join("");
      expect(plan).toContain(
        "@acme/existing 1.0.0 is already added to this site."
      );
      expect(plan).toContain("Version 1.1.0 is newer and fits this site.");
      // No command is named for moving to it until one exists.
      expect(plan).not.toContain("plugins update");
      expect(install.runs).toEqual([]);
      expect(await config()).toBe(before);
    });

    it("names no newer version where it has the newest", async () => {
      install.configured = ["@acme/existing"];
      registry = fixtureRegistry({
        packages: {
          "@acme/existing": {
            name: "@acme/existing",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": { ...PLAIN.manifest, name: "@acme/existing" },
            },
          },
        },
      });
      const { plan } = await run("@acme/existing", { plan: true, json: true });
      expect(plan.alreadyAdded).toEqual({ version: "1.0.0" });
      expect(plan.newerVersion).toBeNull();
    });
  });

  describe("what the run installs", () => {
    it("installs a companion it could not read at its declared range, never as a bare name", async () => {
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                ...PLAIN.manifest,
                nextly: {
                  format: 1,
                  core: ">=0.0.2-alpha.0",
                  databases: ["sqlite"],
                  companions: { "@acme/helper": "^1.0.0" },
                },
              },
            },
          },
        },
      });
      await installed(PLAIN);
      expect(await add()).toBeUndefined();
      expect(install.runs).toEqual([
        ["pnpm", "add", "@acme/helper@^1.0.0"],
        ["pnpm", "add", "--save-exact", "@acme/p@1.0.0"],
      ]);
    });

    /**
     * A first-party plugin at an alpha: in the registry with `nextly` as its
     * declaration, where one is given, and in node_modules as PLAIN is.
     */
    const FIRST_PARTY = "@nextlyhq/plugin-notes";
    const FIRST_PARTY_VERSION = "0.0.2-alpha.91";
    const firstParty = (nextly?: Record<string, unknown>) => {
      const manifest = {
        ...PLAIN.manifest,
        name: FIRST_PARTY,
        version: FIRST_PARTY_VERSION,
      };
      registry = fixtureRegistry({
        packages: {
          [FIRST_PARTY]: {
            name: FIRST_PARTY,
            "dist-tags": { latest: FIRST_PARTY_VERSION },
            versions: {
              [FIRST_PARTY_VERSION]: {
                ...manifest,
                ...(nextly === undefined ? {} : { nextly }),
              },
            },
          },
        },
      });
      return installed(
        {
          manifest,
          entry: `export const notesPlugin = { name: "${FIRST_PARTY}", version: "${FIRST_PARTY_VERSION}", nextly: "*" };\n`,
        },
        FIRST_PARTY
      );
    };

    /** Makes `lockfile` the project's only lockfile, which picks its package manager. */
    const lockedWith = async (lockfile: string) => {
      await rm(join(project, "pnpm-lock.yaml"));
      await writeFile(join(project, lockfile), "");
    };

    // A caret range over a prerelease, `^0.0.2-alpha.91`, is met by a stable
    // `0.0.2`, which a later fresh resolution would install in its place; each
    // package manager is told to record the version exactly as installed.
    it.each([
      ["pnpm", "pnpm-lock.yaml", ["add", "--save-exact"]],
      ["npm", "package-lock.json", ["install", "--save-exact"]],
      ["bun", "bun.lock", ["add", "--exact"]],
      ["yarn", "yarn.lock", ["add", "--exact"]],
    ])(
      "records a first-party plugin at exactly the version installed, with %s",
      async (pm, lockfile, command) => {
        if (lockfile !== "pnpm-lock.yaml") await lockedWith(lockfile);
        await firstParty();
        expect(await add({}, FIRST_PARTY)).toBeUndefined();
        expect(install.runs).toEqual([
          [pm, ...command, `${FIRST_PARTY}@${FIRST_PARTY_VERSION}`],
        ]);
      }
    );

    // A third-party plugin read from the registry is recorded at the exact
    // version its plan shows, as a first-party one is: the package manager's
    // default caret would let a later install move past the version the fit
    // and access checks approved. Yarn 1 and Yarn Berry both take `--exact`.
    it.each([
      ["pnpm", "pnpm-lock.yaml", ["add", "--save-exact"]],
      ["npm", "package-lock.json", ["install", "--save-exact"]],
      ["bun", "bun.lock", ["add", "--exact"]],
      ["yarn", "yarn.lock", ["add", "--exact"]],
    ])(
      "records a third-party plugin at exactly the version its plan shows, with %s",
      async (pm, lockfile, command) => {
        if (lockfile !== "pnpm-lock.yaml") await lockedWith(lockfile);
        await installed(PLAIN);
        expect(await add()).toBeUndefined();
        expect(install.runs).toEqual([[pm, ...command, "@acme/p@1.0.0"]]);
      }
    );

    it("installs a first-party plugin's third-party companion as before, in a run of its own", async () => {
      await firstParty({
        format: 1,
        core: ">=0.0.2-alpha.0",
        databases: ["sqlite"],
        companions: { "@acme/helper": "^1.0.0" },
      });
      expect(await add({}, FIRST_PARTY)).toBeUndefined();
      expect(install.runs).toEqual([
        ["pnpm", "add", "@acme/helper@^1.0.0"],
        [
          "pnpm",
          "add",
          "--save-exact",
          `${FIRST_PARTY}@${FIRST_PARTY_VERSION}`,
        ],
      ]);
    });

    it("records a third-party plugin and its first-party companion exactly, in one run", async () => {
      registry = fixtureRegistry({
        packages: {
          "@acme/p": {
            name: "@acme/p",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                ...PLAIN.manifest,
                nextly: {
                  format: 1,
                  core: ">=0.0.2-alpha.0",
                  databases: ["sqlite"],
                  companions: { "@nextlyhq/blocks-react": "0.0.2-alpha.91" },
                },
              },
            },
          },
          "@nextlyhq/blocks-react": {
            name: "@nextlyhq/blocks-react",
            "dist-tags": { latest: "0.0.2-alpha.91" },
            versions: {
              "0.0.2-alpha.91": {
                name: "@nextlyhq/blocks-react",
                version: "0.0.2-alpha.91",
              },
            },
          },
        },
      });
      await installed(PLAIN);
      expect(await add()).toBeUndefined();
      expect(install.runs).toEqual([
        [
          "pnpm",
          "add",
          "--save-exact",
          "@acme/p@1.0.0",
          "@nextlyhq/blocks-react@0.0.2-alpha.91",
        ],
      ]);
    });
  });

  describe("a plugin already added whose newest version does not fit", () => {
    it("checks the version the site keeps, and adds nothing", async () => {
      install.configured = ["@acme/existing"];
      await installed(
        {
          manifest: {
            ...PLAIN.manifest,
            name: "@acme/existing",
            nextly: {
              format: 1,
              core: ">=0.0.2-alpha.0",
              databases: ["sqlite"],
            },
          },
          entry: `export const existingPlugin = { name: "@acme/existing", version: "1.0.0", nextly: "*" };\n`,
        },
        "@acme/existing"
      );
      registry = fixtureRegistry({
        packages: {
          "@acme/existing": {
            name: "@acme/existing",
            "dist-tags": { latest: "2.0.0" },
            versions: {
              "1.0.0": { ...PLAIN.manifest, name: "@acme/existing" },
              "2.0.0": {
                ...PLAIN.manifest,
                name: "@acme/existing",
                version: "2.0.0",
                nextly: {
                  format: 1,
                  core: ">=99.0.0",
                  databases: ["sqlite"],
                },
              },
            },
          },
        },
      });
      const { plan } = await run("@acme/existing", { plan: true, json: true });
      expect(plan.alreadyAdded).toEqual({ version: "1.0.0" });
      expect(plan.plugin).toMatchObject({
        version: "1.0.0",
        readFrom: "installed",
      });
      expect(plan.fit).toMatchObject({ checked: true, fits: true });
      // The newer version does not fit, so none is offered.
      expect(plan.newerVersion).toBeNull();
      expect(install.runs).toEqual([]);
    });
  });

  describe("the Nextly the fit is checked against", () => {
    /** Installs `version` of nextly in the project, as the site runs it. */
    const siteHasNextly = async (version: string) => {
      const dir = join(project, "node_modules", "nextly");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "nextly", version })
      );
    };

    it("is the project's own, not the one running the command", async () => {
      await siteHasNextly("99.1.0");
      const { plan } = await run("@acme/needs-newer-nextly", {
        plan: true,
        json: true,
      });
      expect(plan.fit).toMatchObject({ fits: true, nextlyVersion: "99.1.0" });

      await siteHasNextly("0.0.1");
      await expect(run("@acme/two-versions")).rejects.toMatchObject({
        code: "PLUGIN_DOES_NOT_FIT",
        why: expect.stringContaining("this site has 0.0.1"),
      });
    });
  });

  describe("the database the fit is checked against", () => {
    it("is left unchecked, and the plan says so, when the environment files are another folder's", async () => {
      install.environment = join(project, "elsewhere");
      const { plan } = await run("@acme/postgres-only", {
        plan: true,
        json: true,
      });
      expect(plan.fit).toMatchObject({ fits: true, database: null });
      expect(plan.notes.join("\n")).toMatch(
        /environment files were read from .*elsewhere.*database was not checked/
      );
    });

    it("is checked when the environment files are the project's own", async () => {
      install.environment = project;
      await expect(run("@acme/postgres-only")).rejects.toMatchObject({
        code: "PLUGIN_DOES_NOT_FIT",
      });
    });
  });

  describe("refusals before anything is read or installed", () => {
    it("refuses --site, reading nothing", async () => {
      await expect(run("seo", { site: "production" })).rejects.toMatchObject({
        code: "PLUGIN_ADD_ON_SITE",
      });
      expect(registry.asked).toEqual([]);
      expect(install.runs).toEqual([]);
    });

    it("refuses a short name the catalogue does not hold, offering the near one, and never asks the registry", async () => {
      await expect(run("seoo")).rejects.toMatchObject({
        code: "PLUGIN_SHORT_NAME_UNKNOWN",
        next: 'Did you mean "seo"? Run `nextly plugins add seo`.',
      });
      await expect(run("sitemap")).rejects.toMatchObject({
        code: "PLUGIN_SHORT_NAME_UNKNOWN",
      });
      expect(registry.asked).toEqual([]);
    });

    it("refuses an unreadable name, and never asks the registry", async () => {
      await expect(run("seo@npm:other")).rejects.toMatchObject({
        code: "PLUGIN_NAME_UNREADABLE",
      });
      expect(registry.asked).toEqual([]);
    });

    it("refuses a package that does not fit, naming the earlier version that does, and installs nothing", async () => {
      await expect(run("@acme/two-versions")).rejects.toMatchObject({
        code: "PLUGIN_DOES_NOT_FIT",
        next: "Version 1.0.0 fits this site. Run `nextly plugins add @acme/two-versions@1.0.0` to add it.",
      });
      expect(install.runs).toEqual([]);
      expect(await config()).toBe(CONFIG);
    });

    it("refuses a package that is not a Nextly plugin, and installs nothing", async () => {
      await expect(run("@acme/not-a-plugin")).rejects.toMatchObject({
        code: "PLUGIN_NOT_A_NEXTLY_PLUGIN",
      });
      expect(install.runs).toEqual([]);
    });
  });

  describe("without the registry", () => {
    /** Puts `version` of the helper in the project's `node_modules`. */
    async function helperInstalled(version: string): Promise<void> {
      const dir = join(project, "node_modules", "@acme", "helper");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "@acme/helper", version })
      );
    }

    it("checks an Official plugin against the declaration this release ships, and says so", async () => {
      registry = fixtureRegistry({ unreachable: true });
      const { plan } = await run("seo", { plan: true, json: true });
      expect(plan.plugin.readFrom).toBe("catalogue");
      expect(plan.fit.checked).toBe(true);
      expect(plan.notes.join("\n")).toMatch(
        /registry could not be reached .* the declaration this release of Nextly ships/
      );
    });

    it("refuses a package outside the catalogue, installing nothing", async () => {
      registry = fixtureRegistry({ unreachable: true });
      await expect(run("@acme/p")).rejects.toMatchObject({
        code: "PLUGIN_REGISTRY_UNREACHABLE",
      });
      expect(install.runs).toEqual([]);
    });

    it.each([
      ["a companion", { companions: { "@acme/helper": "^1.0.0" } }, {}],
      ["a dependency", {}, { dependencies: { "@acme/helper": "^1.0.0" } }],
      [
        "an optional dependency",
        {},
        { optionalDependencies: { "@acme/helper": "^1.0.0" } },
      ],
      [
        "a dependency under another name",
        {},
        { dependencies: { "@acme/helper": "NPM:@acme/helper@^1.0.0" } },
      ],
      [
        "a peer the project has none of, which the package manager adds,",
        {},
        { peerDependencies: { "@acme/helper": "^1.0.0" } },
      ],
      [
        "a peer the project has in a version the plugin does not take",
        {},
        { peerDependencies: { "@acme/helper": "^2.0.0" } },
        "1.0.0",
      ],
      [
        "a peer the project has in a prerelease its range leaves out",
        {},
        { peerDependencies: { "@acme/helper": "^1.0.0" } },
        "1.1.0-beta.1",
      ],
      [
        "an optional dependency its archive does not carry, though it carries the others,",
        {},
        {
          bundleDependencies: true,
          optionalDependencies: { "@acme/helper": "^1.0.0" },
        },
      ],
    ])(
      "refuses %s from a registry whose credentials would travel over http, though the plugin's own is https",
      async (_what, declared, manifest, has = "") => {
        if (has !== "") await helperInstalled(has);
        registry = fixtureRegistry({
          packages: {
            "@acme/p": {
              name: "@acme/p",
              "dist-tags": { latest: "1.0.0" },
              versions: {
                "1.0.0": {
                  ...PLAIN.manifest,
                  ...manifest,
                  nextly: {
                    format: 1,
                    core: ">=0.0.2-alpha.0",
                    databases: ["sqlite"],
                    ...declared,
                  },
                },
              },
            },
          },
          notHttps: "http://npm.acme.example/",
          notHttpsFor: ["@acme/helper"],
        });
        await expect(run("@acme/p")).rejects.toMatchObject({
          code: "PLUGIN_REGISTRY_NOT_HTTPS",
          what: expect.stringContaining("@acme/helper") as string,
          why: expect.stringContaining("http://npm.acme.example/") as string,
        });
        expect(install.runs).toEqual([]);
        expect(await config()).toBe(CONFIG);
      }
    );

    it.each([
      [
        "comes from elsewhere",
        {
          dependencies: {
            "@acme/helper": "https://files.acme.example/helper-1.0.0.tgz",
          },
        },
      ],
      [
        "is in the plugin's own archive",
        {
          dependencies: { "@acme/helper": "^1.0.0" },
          bundleDependencies: ["@acme/helper"],
        },
      ],
      [
        "is in the plugin's own archive with all its dependencies",
        {
          dependencies: { "@acme/helper": "^1.0.0" },
          bundleDependencies: true,
        },
      ],
      [
        "is in the plugin's own archive with all its dependencies, and named as optional too",
        {
          dependencies: { "@acme/helper": "^1.0.0" },
          optionalDependencies: { "@acme/helper": "^1.0.0" },
          bundleDependencies: true,
        },
      ],
      [
        "is named twice, and comes from elsewhere where it is optional",
        {
          dependencies: { "@acme/helper": "^1.0.0" },
          optionalDependencies: {
            "@acme/helper": "https://files.acme.example/helper-1.0.0.tgz",
          },
        },
      ],
      [
        "is a peer it can do without",
        {
          peerDependencies: { "@acme/helper": "^1.0.0" },
          peerDependenciesMeta: { "@acme/helper": { optional: true } },
        },
      ],
      [
        "is a peer the project has",
        { peerDependencies: { "@acme/helper": "^1.0.0" } },
        true,
      ],
    ])(
      "plans a plugin whose package of such a registry's scope %s",
      async (_how, manifest, has = false) => {
        registry = fixtureRegistry({
          packages: {
            "@acme/p": {
              name: "@acme/p",
              "dist-tags": { latest: "1.0.0" },
              versions: { "1.0.0": { ...PLAIN.manifest, ...manifest } },
            },
          },
          notHttps: "http://npm.acme.example/",
          notHttpsFor: ["@acme/helper"],
        });
        if (has) await helperInstalled("1.0.0");
        const { plan } = await run("@acme/p", { plan: true, json: true });
        expect(plan.packages.map(each => each.name)).toEqual(["@acme/p"]);
      }
    );

    it.each(["@acme/p", "seo"])(
      "refuses %s where the registry's credentials would travel over http, naming the registry and installing nothing",
      async given => {
        registry = fixtureRegistry({ notHttps: "http://npm.acme.example/" });
        await expect(run(given)).rejects.toMatchObject({
          code: "PLUGIN_REGISTRY_NOT_HTTPS",
          why: expect.stringContaining("http://npm.acme.example/") as string,
        });
        expect(install.runs).toEqual([]);
        expect(await config()).toBe(CONFIG);
      }
    );
  });
});
