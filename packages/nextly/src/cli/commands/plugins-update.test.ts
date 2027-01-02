/**
 * `nextly plugins update`, planned in process against a fixture registry and
 * a project made in a temporary folder: what it refuses before reading
 * anything, an Official plugin that moves only with Nextly, a plugin with
 * nothing newer that fits, the plan of what changes between two versions, a
 * Labs plugin that graduated, and the approval nobody gave. The apply itself
 * is the add's, run end to end by `plugins-update.integration.test.ts`.
 */
import { shellWord } from "../../shared/lib/shell-word";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "@babel/parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readPluginCatalogue } from "../../plugins/catalogue/catalogue";
import { getCoreVersion } from "../../plugins/core-version";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import { createContext } from "../context";
import { CliError } from "../errors/cli-error";

import { fixtureRegistry } from "./__tests__/fixtures/plugins/registry";
import type { RegistryAnswer } from "./plugins-add/registry-read";
import type { DeclaredAccess } from "./plugins-add/access";
import { accessRecordOf, writeAccessRecord } from "./plugins-add/access-record";
import {
  PLUGIN_UPDATE_PLAN_SCHEMA,
  pluginUpdateChanges,
  pluginUpdatePlanText,
  type PluginUpdatePlan,
} from "./plugins-add/plan";
import {
  accessBeyond,
  runUpdate,
  runUpdateAll,
  updateInItsOwnProcess,
  type PluginUpdateEntry,
  type UpdateCommandOptions,
} from "./plugins-update";
import { movedImport } from "./plugins-update/graduation";

const prompt = vi.hoisted(() => ({ terminal: false }));

/** The folder the run's environment files were read from, or none loaded. */
const environment = vi.hoisted(() => ({
  folder: undefined as string | undefined,
}));

vi.mock("../environment", async () => ({
  ...(await vi.importActual<typeof import("../environment")>("../environment")),
  environmentFolder: () => environment.folder,
}));

/** Each command line run in a process of its own, and what the package manager does when run. */
const asked = vi.hoisted(() => ({
  ownRuns: [] as string[][],
  installs: undefined as (() => Promise<void>) | undefined,
  /** What the run in its own process does, as the add's apply would. */
  onOwnRun: undefined as ((args: string[]) => Promise<void>) | undefined,
  /** The answer the person gives at a question. */
  confirms: true,
  /** What each run in its own process was given on its standard input. */
  ownInputs: [] as (string | undefined)[],
  /** How a run in its own process ends: stopped, or not. */
  ownStopped: false,
  /** The exit code the package manager ends with, by its arguments. */
  installCode: undefined as ((args: readonly string[]) => number) | undefined,
  /** Each run of the package manager: which one, and its arguments. */
  installRuns: [] as { pm: string; args: readonly string[] }[],
}));

vi.mock("@clack/prompts", async () => ({
  ...(await vi.importActual<typeof import("@clack/prompts")>("@clack/prompts")),
  confirm: async () => asked.confirms,
}));

// The add's apply, which runs in a process of its own, is the integration
// test's; here what it is started with is read.
vi.mock("./plugins-update/own-process", () => ({
  inItsOwnProcess: async (
    args: string[],
    _json: boolean,
    how?: { input?: string }
  ) => {
    asked.ownRuns.push(args);
    asked.ownInputs.push(how?.input);
    await asked.onOwnRun?.(args);
    return asked.ownStopped
      ? { exitCode: 130, result: null, problem: undefined, stopped: true }
      : { exitCode: 0, result: null, problem: undefined, stopped: false };
  },
}));

// The package manager, which the apply's install runs, does nothing here.
vi.mock("./plugins-add/run-install", async () => ({
  ...(await vi.importActual<typeof import("./plugins-add/run-install")>(
    "./plugins-add/run-install"
  )),
  runInstall: async (pm: string, args: readonly string[]) => {
    asked.installRuns.push({ pm, args });
    await asked.installs?.();
    return { code: asked.installCode?.(args) ?? 0, stopped: false };
  },
}));

vi.mock("../../domains/schema/migrate/can-prompt", async () => ({
  ...(await vi.importActual<
    typeof import("../../domains/schema/migrate/can-prompt")
  >("../../domains/schema/migrate/can-prompt")),
  canPrompt: () => prompt.terminal,
  setNonInteractive: () => {},
}));

/** A declaration that fits any site of this checkout, with `more` over it. */
const declared = (more: Record<string, unknown> = {}) => ({
  format: 1,
  core: ">=0.0.2-alpha.0",
  databases: ["postgresql", "mysql", "sqlite"],
  plugin: { export: "notesPlugin" },
  ...more,
});

/** One version's package.json, as the registry and node_modules hold it. */
const version = (
  name: string,
  number: string,
  nextly: Record<string, unknown>
) => ({
  name,
  version: number,
  type: "module",
  exports: "./index.js",
  keywords: ["nextly-plugin"],
  nextly,
});

const V1 = version(
  "@acme/notes",
  "1.0.0",
  declared({
    tables: ["items"],
    commands: ["notes.list"],
    access: { content: { reads: ["posts"] } },
  })
);

/** The newer version: a table, an env var, a file, a command and access more. */
const V2 = version(
  "@acme/notes",
  "2.0.0",
  declared({
    tables: ["items", "tags"],
    commands: ["notes.list", "notes.tag"],
    env: [
      {
        name: "NOTES_COLOR",
        description: "The colour notes are shown in",
        required: false,
        secret: false,
      },
    ],
    files: [{ from: "templates/page.tsx", to: "app/notes/page.tsx" }],
    access: {
      content: { reads: ["posts"] },
      outbound: ["api.notes.example"],
    },
  })
);

/** A version no site of this checkout fits. */
const V3 = version("@acme/notes", "3.0.0", declared({ core: ">=99.0.0" }));

const entry = (name: string, versions: Record<string, unknown>[]) => ({
  name,
  "dist-tags": { latest: String(versions.at(-1)?.version) },
  versions: Object.fromEntries(versions.map(each => [each.version, each])),
  time: { created: "2025-06-01T00:00:00.000Z" },
});

const LABS = version("@nextly-labs/notes", "0.3.0", declared());
const OFFICIAL = version(
  "@nextlyhq/plugin-notes",
  "0.4.0",
  declared({ plugin: { export: "officialNotes" }, tables: ["items"] })
);

/** A plugin whose newer version asks for nothing more. */
const SAME_V1 = version(
  "@acme/same",
  "1.0.0",
  declared({ access: { outbound: ["a.example"] } })
);
const SAME_V2 = version(
  "@acme/same",
  "1.1.0",
  declared({ access: { outbound: ["a.example"] } })
);

/** A plugin whose newer version runs on PostgreSQL alone. */
const PG_V1 = version("@acme/pg", "1.0.0", declared());
const PG_V2 = version(
  "@acme/pg",
  "2.0.0",
  declared({ databases: ["postgresql"] })
);

/** The page both versions of the wrapping plugin copy into the project. */
const WRAP_PAGE = { from: "templates/page.tsx", to: "app/wrap/page.tsx" };

/** The env var both versions of the wrapping plugin read. */
const WRAP_ENV = [
  {
    name: "WRAP_KEY",
    description: "The key the wrap reads",
    required: false,
    secret: false,
  },
];

/** A plugin whose newer version wraps the Next.js config, which the older one left alone. */
const WRAP_V1 = version(
  "@acme/wrap",
  "1.0.0",
  declared({ files: [WRAP_PAGE], env: WRAP_ENV })
);
const WRAP_V2 = version(
  "@acme/wrap",
  "2.0.0",
  declared({
    env: WRAP_ENV,
    files: [
      WRAP_PAGE,
      {
        edit: "wrap",
        to: "next.config.ts",
        wrapper: { import: "@acme/wrap/next", export: "withWrap" },
      },
    ],
  })
);

/** A plugin, made by a call, whose newer version asks for an option the older one did not. */
const OPTS_V1 = version(
  "@acme/opts",
  "1.0.0",
  declared({ plugin: { export: "optsPlugin", call: true } })
);
const OPTS_V2 = version(
  "@acme/opts",
  "2.0.0",
  declared({
    plugin: {
      export: "optsPlugin",
      call: true,
      options: { color: { description: "The colour notes are shown in" } },
    },
  })
);

/** A plugin another plugin of the site needs in the 1.x range. */
const DEP = (number: string) => version("@acme/dep", number, declared());

const PACKAGES = {
  "@acme/dep": entry("@acme/dep", [DEP("1.0.0"), DEP("1.1.0"), DEP("2.0.0")]),
  "@acme/opts": entry("@acme/opts", [OPTS_V1, OPTS_V2]),
  "@acme/wrap": entry("@acme/wrap", [WRAP_V1, WRAP_V2]),
  "@acme/pg": entry("@acme/pg", [PG_V1, PG_V2]),
  "@acme/same": entry("@acme/same", [SAME_V1, SAME_V2]),
  "@acme/notes": entry("@acme/notes", [V1, V2, V3]),
  "@acme/fixed": entry("@acme/fixed", [
    version("@acme/fixed", "1.0.0", declared()),
    version("@acme/fixed", "2.0.0", declared({ core: ">=99.0.0" })),
  ]),
  "@nextly-labs/notes": entry("@nextly-labs/notes", [LABS]),
  "@nextlyhq/plugin-notes": entry("@nextlyhq/plugin-notes", [OFFICIAL]),
};

/** The catalogue a release ships once the Labs notes plugin graduated. */
const GRADUATED = readPluginCatalogue({
  format: 1,
  plugins: [
    {
      package: "@nextly-labs/notes",
      shortName: "notes",
      description: "Notes",
      graduatedTo: "@nextlyhq/plugin-notes",
    },
  ],
});

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "nextly-plugins-update-"));
  prompt.terminal = false;
  environment.folder = undefined;
  asked.ownRuns = [];
  asked.installs = undefined;
  asked.onOwnRun = undefined;
  asked.confirms = true;
  asked.ownInputs = [];
  asked.ownStopped = false;
  asked.installCode = undefined;
  asked.installRuns = [];
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

/** A project that has added `manifest`, registered in its config as `local` from its package. */
async function project(
  manifest: Record<string, unknown>,
  local = "notesPlugin"
): Promise<void> {
  const name = String(manifest.name);
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "site",
      private: true,
      scripts: {
        build: `nextly migrate && nextly plugins install ${name} && next build`,
      },
      dependencies: { [name]: String(manifest.version) },
    })
  );
  await writeFile(
    join(cwd, "nextly.config.ts"),
    `import { defineConfig } from "nextly/config";\nimport { ${local} } from "${name}";\n\nexport default defineConfig({\n  plugins: [${local}],\n});\n`
  );
  const dir = join(cwd, "node_modules", ...name.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  // The access approved when it was added, as the add records it.
  await writeAccessRecord(
    join(cwd, "nextly.plugins.json"),
    name,
    accessRecordOf(
      String(manifest.version),
      manifest.nextly as DeclaredAccess,
      APPROVER
    )
  );
}

/** Who approved the access a fixture project records. */
const APPROVER = {
  person: "Ada <ada@example.com>",
  from: "git",
  agent: null,
  how: "answered at the terminal",
} as const;

/** Every file the project holds, by path, with its content. */
async function files(): Promise<Record<string, string>> {
  const read = async (path: string) =>
    existsSync(join(cwd, path)) ? await readFile(join(cwd, path), "utf8") : "";
  return {
    "package.json": await read("package.json"),
    "nextly.config.ts": await read("nextly.config.ts"),
    ".env": await read(".env"),
    "app/notes/page.tsx": await read("app/notes/page.tsx"),
    "nextly.plugins.json": await read("nextly.plugins.json"),
  };
}

/** The site as the fit reads it: this Nextly, SQLite, and the plugins registered. */
const site =
  (plugins: Record<string, string>) => async (): Promise<PluginSiteFacts> => ({
    nextlyVersion: getCoreVersion(),
    database: "sqlite",
    plugins,
  });

/** Runs the update of `given` with `options`, against the fixture registry and `plugins` registered. */
function update(
  given: string,
  options: UpdateCommandOptions,
  plugins: Record<string, string> = { "@acme/notes": "1.0.0" },
  extra: { catalogue?: typeof GRADUATED } = {},
  notHttps?: string
) {
  const registry = fixtureRegistry({ packages: PACKAGES, notHttps });
  const run = runUpdate(
    given,
    { ...options, cwd },
    createContext({ noColor: true, quiet: true }),
    { registry, site: site(plugins), ...extra }
  );
  return { registry, run };
}

/** The options the `index`th run in its own process was given on its standard input. */
function optionsGiven(index: number): string[] {
  const input = asked.ownInputs[index];
  if (input === undefined) throw new Error("the run was given no input");
  return (JSON.parse(input) as { options: string[] }).options;
}

/** The plan of the only plugin a run updated. */
function planOf(entries: PluginUpdateEntry[]): PluginUpdatePlan {
  const [first] = entries;
  if (first === undefined || !("plan" in first)) {
    throw new Error("the run made no plan");
  }
  return first.plan;
}

describe("what is refused or left before a plan", () => {
  it("refuses --site before it reads anything", async () => {
    await project(V1);
    const before = await files();
    const { registry, run } = update("@acme/notes", { site: "production" });
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_ADD_ON_SITE",
      what: 'A plugin can\'t be updated on the site "production".',
    });
    await expect(run).rejects.toMatchObject({
      next: "Run `nextly plugins update` without `--site` on your machine, commit the change, and deploy it.",
    });
    expect(registry.asked).toEqual([]);
    expect(await files()).toEqual(before);
  });

  it("refuses where the registry's credentials would travel over http, naming the registry", async () => {
    await project(V1);
    const before = await files();
    const { run } = update(
      "@acme/notes",
      {},
      undefined,
      undefined,
      "http://npm.acme.example/"
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_REGISTRY_NOT_HTTPS",
      why: expect.stringContaining("http://npm.acme.example/") as string,
    });
    expect(await files()).toEqual(before);
  });

  it("says an Official plugin moves with Nextly, gives nextly upgrade, and asks the registry nothing", async () => {
    const { registry, run } = update("seo", {});
    const outcome = await run;
    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.plugins).toEqual([
      {
        package: "@nextlyhq/plugin-seo",
        outcome: "moves-with-nextly",
        upgrade: "nextly upgrade",
      },
    ]);
    expect(registry.asked).toEqual([]);
  });

  it("refuses a plugin the project has not added", async () => {
    await project(V1);
    const { run } = update("@acme/other", {});
    await expect(run).rejects.toMatchObject({ code: "PLUGIN_NOT_ADDED" });
  });

  it("leaves a plugin at its newest fitting version, naming a newer one that doesn't fit", async () => {
    await project(version("@acme/fixed", "1.0.0", declared()));
    const { run } = update("@acme/fixed", {}, { "@acme/fixed": "1.0.0" });
    const outcome = await run;
    expect(outcome.exitCode).toBe(0);
    const [first] = outcome.result.plugins;
    expect(first).toMatchObject({
      outcome: "up-to-date",
      version: "1.0.0",
      newer: { version: "2.0.0" },
    });
    expect(
      first?.outcome === "up-to-date" ? first.newer?.reasons.join(" ") : ""
    ).toContain(">=99.0.0");
  });
});

describe("the plan of what changes", () => {
  it("moves to the newest version that fits, skipping one that doesn't, and shows only what changes", async () => {
    await project(V1);
    const before = await files();
    const { run } = update("@acme/notes", { plan: true });
    const outcome = await run;
    expect(outcome.exitCode).toBe(0);
    const plan = planOf(outcome.result.plugins);
    expect(plan.update).toMatchObject({
      kind: "version",
      from: { package: "@acme/notes", version: "1.0.0" },
      to: { package: "@acme/notes", version: "2.0.0" },
      tables: { added: ["tags"], removed: [] },
      commands: { added: ["notes.tag"], removed: [] },
      access: { added: ["calls api.notes.example"], removed: [] },
      env: ["NOTES_COLOR"],
      files: ["app/notes/page.tsx"],
    });
    expect(plan.config.change).toBe("listed");
    // The document reads as the schema says, its update section included.
    expect(PLUGIN_UPDATE_PLAN_SCHEMA.parse(plan)).toEqual(plan);
    expect(plan.applyCommand).toBe(
      `nextly plugins update @acme/notes@2.0.0 --cwd ${shellWord(cwd)} --yes`
    );
    const text = pluginUpdatePlanText(plan);
    expect(text).toContain("Updating @acme/notes 1.0.0 → @acme/notes 2.0.0");
    expect(text).toContain(
      "  ~ package      @acme/notes 1.0.0 → 2.0.0 (exact)"
    );
    expect(text).toContain(
      "  + tables       tags → migrations; back up your database first"
    );
    expect(text).toContain("  + commands     notes.tag");
    expect(text).toContain("  + access       new: calls api.notes.example");
    expect(text.some(line => line.includes("NOTES_COLOR="))).toBe(true);
    expect(text.some(line => line.includes("app/notes/page.tsx"))).toBe(true);
    // A plan changes nothing.
    expect(await files()).toEqual(before);
  });

  it("shows, and would put back, a file the newer version changes under another name than it declares", async () => {
    await project(WRAP_V1);
    // The page the older version added, which the newer one leaves as it is.
    await mkdir(join(cwd, "app", "wrap"), { recursive: true });
    await writeFile(join(cwd, "app/wrap/page.tsx"), "export default 1;\n");
    // The project's Next.js config is the .mjs one; the declaration names the .ts one.
    await writeFile(
      join(cwd, "next.config.mjs"),
      "const nextConfig = {};\n\nexport default nextConfig;\n"
    );
    const { run } = update(
      "@acme/wrap",
      { plan: true },
      { "@acme/wrap": "1.0.0" }
    );
    const plan = planOf((await run).result.plugins);
    expect(plan.files).toEqual([
      expect.objectContaining({ path: "next.config.mjs", change: "wrap" }),
    ]);
    expect(pluginUpdatePlanText(plan)).toContain(
      "  ~ file         next.config.mjs wrapped in withWrap"
    );
  });

  it("shows an env var the older version read where the apply adds it again, and not one that has a value", async () => {
    await project(WRAP_V1);
    const planned = async () =>
      planOf(
        (
          await update("@acme/wrap", { plan: true }, { "@acme/wrap": "1.0.0" })
            .run
        ).result.plugins
      ).env;
    // Taken out of the env files since it was added: the apply adds it again.
    expect(await planned()).toEqual([
      expect.objectContaining({ name: "WRAP_KEY", change: "add" }),
    ]);
    await writeFile(join(cwd, ".env"), "WRAP_KEY=set\n");
    expect(await planned()).toEqual([]);
  });

  it("plans the version asked for", async () => {
    await project(V1);
    const { run } = update("@acme/notes@2.0.0", { plan: true });
    expect(planOf((await run).result.plugins).update.to.version).toBe("2.0.0");
  });

  it("refuses a version asked for that doesn't fit, before anything changes", async () => {
    await project(V1);
    const before = await files();
    const { run } = update("@acme/notes@3.0.0", { plan: true });
    await expect(run).rejects.toMatchObject({ code: "PLUGIN_DOES_NOT_FIT" });
    expect(await files()).toEqual(before);
  });

  it("leaves the database unchecked, and the plan says so, when the environment files are another folder's", async () => {
    await project(PG_V1);
    environment.folder = join(cwd, "elsewhere");
    const { run } = update("@acme/pg", { plan: true }, { "@acme/pg": "1.0.0" });
    const plan = planOf((await run).result.plugins);
    // The site's database is SQLite, which the newer version does not run on,
    // but it was named by another folder's files, so it is not this project's.
    expect(plan.update.to.version).toBe("2.0.0");
    expect(plan.fit).toMatchObject({ fits: true, database: null });
    expect(plan.notes.join("\n")).toMatch(
      /environment files were read from .*elsewhere.*database was not checked/
    );
  });

  it("checks the database when the environment files are the project's own", async () => {
    await project(PG_V1);
    environment.folder = cwd;
    const { run } = update("@acme/pg", { plan: true }, { "@acme/pg": "1.0.0" });
    expect((await run).result.plugins[0]).toMatchObject({
      outcome: "up-to-date",
      version: "1.0.0",
      newer: { version: "2.0.0" },
    });
  });

  it("without --yes and with no terminal, refuses with the command that applies it, changing nothing", async () => {
    await project(SAME_V1);
    const before = await files();
    const { run } = update("@acme/same", {}, { "@acme/same": "1.0.0" });
    const outcome = await run;
    expect(outcome.exitCode).toBe(2);
    expect(outcome.result.plugins[0]?.outcome).toBe("refused");
    expect(outcome.error).toBeInstanceOf(CliError);
    expect(outcome.error).toMatchObject({
      code: "PLUGIN_UPDATE_NEEDS_APPROVAL",
      next: `Read the plan, then run \`nextly plugins update @acme/same@1.1.0 --cwd ${shellWord(cwd)} --yes\` to apply it.`,
    });
    expect(await files()).toEqual(before);
  });

  it("refuses access the record does not hold with --yes and no terminal, naming it, changing nothing", async () => {
    await project(V1);
    const before = await files();
    const { run } = update("@acme/notes", { yes: true });
    const outcome = await run;
    expect(outcome.exitCode).toBe(2);
    expect(outcome.result.plugins[0]?.outcome).toBe("refused");
    expect(outcome.error).toMatchObject({
      code: "PLUGIN_UPDATE_NEW_ACCESS",
      what: "@acme/notes 2.0.0 asks for access that was not approved before: it calls api.notes.example.",
    });
    expect(await files()).toEqual(before);
  });

  it("refuses it under --json too, where nothing is asked", async () => {
    await project(V1);
    prompt.terminal = true;
    const { run } = update("@acme/notes", { yes: true, json: true });
    const outcome = await run;
    expect(outcome.exitCode).toBe(2);
    expect(outcome.error?.code).toBe("PLUGIN_UPDATE_NEW_ACCESS");
  });
});

describe("an option the newer version asks for", () => {
  /** A project that has added the plugin, listed in its config as `entry`. */
  async function listedAs(entry: string): Promise<void> {
    await project(OPTS_V1, "optsPlugin");
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { optsPlugin } from "@acme/opts";\n\nexport default defineConfig({\n  plugins: [${entry}],\n});\n`
    );
  }

  it("is checked with the value the plugin's entry in the config gives, and passed to the add's apply", async () => {
    await listedAs('optsPlugin({ color: "blue" })');
    const before = await files();
    const { run } = update(
      "@acme/opts",
      { yes: true },
      { "@acme/opts": "1.0.0" }
    );
    const outcome = await run;
    expect(outcome.error).toBeUndefined();
    expect(asked.ownRuns).toHaveLength(1);
    const [args] = asked.ownRuns;
    expect(args?.slice(0, 3)).toEqual(["plugins", "add", "@acme/opts"]);
    expect(optionsGiven(0)).toEqual(["color=blue"]);
    // The entry is the person's: the update never edits it.
    expect((await files())["nextly.config.ts"]).toBe(
      before["nextly.config.ts"]
    );
  });

  for (const [what, entry] of [
    ["from the environment", "optsPlugin({ color: process.env.COLOR })"],
    ["from a variable", "optsPlugin({ color: theColor })"],
    ["through an object built elsewhere", "optsPlugin(settings)"],
  ] as const) {
    it(`counts an option the entry sets ${what} as set, and updates`, async () => {
      await listedAs(entry);
      const before = await files();
      const { run } = update(
        "@acme/opts",
        { yes: true },
        { "@acme/opts": "1.0.0" }
      );
      const outcome = await run;
      expect(outcome.error).toBeUndefined();
      expect(outcome.result.plugins[0]?.outcome).toBe("applied");
      // The add's apply gets a stand-in of the option's format for its
      // declaration check; the config keeps the expression it loads with.
      expect(optionsGiven(0)).toEqual([expect.stringMatching(/^color=/)]);
      expect((await files())["nextly.config.ts"]).toBe(
        before["nextly.config.ts"]
      );
    });
  }

  it("checks an option set from the environment with the environment's value", async () => {
    await listedAs("optsPlugin({ color: process.env.OPTS_TEST_COLOR })");
    process.env.OPTS_TEST_COLOR = "teal";
    try {
      const outcome = await update(
        "@acme/opts",
        { yes: true },
        { "@acme/opts": "1.0.0" }
      ).run;
      expect(outcome.error).toBeUndefined();
      // The value reaches the add's apply, and no part of it is on its
      // command line, where any process on the machine could read it.
      expect(optionsGiven(0)).toEqual(["color=teal"]);
      const line = asked.ownRuns[0]?.join(" ") ?? "";
      expect(line).not.toContain("teal");
      expect(line).not.toContain("--option");
    } finally {
      delete process.env.OPTS_TEST_COLOR;
    }
  });

  it("refuses, before anything changes, where the entry does not set a newly required option", async () => {
    await listedAs("optsPlugin()");
    const before = await files();
    const { run } = update(
      "@acme/opts",
      { yes: true },
      { "@acme/opts": "1.0.0" }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UPDATE_OPTION_NOT_SET",
      what: "@acme/opts 2.0.0 needs color, which the optsPlugin(...) entry in nextly.config.ts does not set.",
      next: "Add `color` to the optsPlugin(...) entry in nextly.config.ts, then run `nextly plugins update @acme/opts` again.",
    });
    expect(asked.ownRuns).toEqual([]);
    expect(await files()).toEqual(before);
  });
});

describe("the access record of an applied update", () => {
  it("says the person answered at the terminal, though the add's apply ran with --yes", async () => {
    await project(V1);
    prompt.terminal = true;
    const dir = join(cwd, "node_modules", "@acme", "notes");
    asked.installs = async () => {
      await writeFile(join(dir, "package.json"), JSON.stringify(V2));
    };
    // The add's apply writes the record as a run with --yes and no terminal does.
    asked.onOwnRun = async () => {
      await writeAccessRecord(
        join(cwd, "nextly.plugins.json"),
        "@acme/notes",
        accessRecordOf("2.0.0", V2.nextly as DeclaredAccess, {
          ...APPROVER,
          how: "--yes, no terminal",
        })
      );
    };
    const outcome = await update("@acme/notes", {}).run;
    expect(outcome.error).toBeUndefined();
    expect(outcome.result.plugins[0]?.outcome).toBe("applied");
    const record = JSON.parse(
      await readFile(join(cwd, "nextly.plugins.json"), "utf8")
    ) as {
      plugins: Record<string, { access: { approvedBy: { how: string } } }>;
    };
    expect(record.plugins["@acme/notes"]?.access.approvedBy.how).toBe(
      "answered at the terminal"
    );
  });
});

describe("a newer version installed with a declaration that can't be read", () => {
  it("is refused at the install, before the add's apply loads any of its code", async () => {
    await project(SAME_V1);
    const dir = join(cwd, "node_modules", "@acme", "same");
    // The package manager installs a package.json in a format this Nextly does not read.
    asked.installs = async () => {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          ...SAME_V2,
          nextly: { ...SAME_V2.nextly, format: 99 },
        })
      );
    };
    const { run } = update(
      "@acme/same",
      { yes: true },
      { "@acme/same": "1.0.0" }
    );
    const outcome = await run;
    expect(outcome.result.plugins[0]?.outcome).toBe("failed");
    expect(planOf(outcome.result.plugins).applied?.failedStep).toBe("install");
    expect(outcome.error?.code).toBe("PLUGIN_DECLARATION_FORMAT_NEWER");
    expect(asked.ownRuns).toEqual([]);
  });
});

describe("a plugin another plugin of the site needs", () => {
  /** The site's other plugin, installed, needing @acme/dep ^1.0.0. */
  async function withUser(): Promise<void> {
    await project(DEP("1.0.0"));
    const dir = join(cwd, "node_modules", "@acme", "user");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify(
        version(
          "@acme/user",
          "1.0.0",
          declared({ plugins: { requires: { "@acme/dep": "^1.0.0" } } })
        )
      )
    );
  }
  const plugins = { "@acme/dep": "1.0.0", "@acme/user": "1.0.0" };

  it("moves to the newest version the other plugin accepts", async () => {
    await withUser();
    const { run } = update("@acme/dep", { plan: true }, plugins);
    expect(planOf((await run).result.plugins).update.to.version).toBe("1.1.0");
  });

  it("refuses a tag asked for that points to a version the other plugin does not accept", async () => {
    await withUser();
    const { run } = update("@acme/dep@latest", { plan: true }, plugins);
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_DOES_NOT_FIT",
      why: expect.stringContaining("this would be 2.0.0"),
    });
  });

  it("refuses a version asked for that the other plugin does not accept, before anything changes", async () => {
    await withUser();
    const before = await files();
    const { run } = update("@acme/dep@2.0.0", { plan: true }, plugins);
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_DOES_NOT_FIT",
      why: expect.stringContaining("@acme/user needs @acme/dep ^1.0.0"),
    });
    expect(await files()).toEqual(before);
  });
});

describe("a plugin listed under optionalDependencies", () => {
  /** The project with its plugin moved from dependencies to optionalDependencies. */
  async function optional(): Promise<void> {
    await project(V1);
    const manifest = JSON.parse(
      await readFile(join(cwd, "package.json"), "utf8")
    ) as Record<string, unknown>;
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        ...manifest,
        dependencies: {},
        optionalDependencies: { "@acme/notes": "1.0.0" },
      })
    );
  }

  it("is updated by name, as nextly upgrade finds it", async () => {
    await optional();
    const { run } = update("@acme/notes", { plan: true });
    expect(planOf((await run).result.plugins).update.to.version).toBe("2.0.0");
  });

  it("is one of the plugins --all updates", async () => {
    await optional();
    const names: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        names.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(names).toEqual(["@acme/notes"]);
  });
});

describe("the version an update installs", () => {
  // Each package manager, by the lockfile that names it, and its flag for
  // recording a dependency at exactly the version installed.
  const MANAGERS = [
    ["npm", "package-lock.json", "--save-exact"],
    ["pnpm", "pnpm-lock.yaml", "--save-exact"],
    ["yarn", "yarn.lock", "--exact"],
    ["bun", "bun.lock", "--exact"],
  ] as const;

  for (const [pm, lockfile, flag] of MANAGERS) {
    it(`is recorded exactly as the plan approved it, with ${pm}`, async () => {
      await project(SAME_V1);
      await writeFile(join(cwd, lockfile), "");
      const outcome = await update(
        "@acme/same",
        { yes: true },
        { "@acme/same": "1.0.0" }
      ).run;
      expect(outcome.error).toBeUndefined();
      const install = asked.installRuns.find(each =>
        each.args.includes("@acme/same@1.1.0")
      );
      expect(install?.pm).toBe(pm);
      expect(install?.args).toContain(flag);
    });
  }
});

describe("an update stopped part-way that can't install node_modules again", () => {
  it("says to run the package manager's install, and ends as stopped", async () => {
    await project(SAME_V1);
    asked.ownStopped = true;
    // The install of the newer version runs; the one from the restored
    // lockfile, which names no package, fails.
    asked.installCode = args =>
      args.some(arg => arg.startsWith("@acme/")) ? 0 : 1;
    const written: string[] = [];
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(chunk => {
        written.push(String(chunk));
        return true;
      });
    try {
      const outcome = await update(
        "@acme/same",
        { yes: true },
        { "@acme/same": "1.0.0" }
      ).run;
      expect(outcome.exitCode).toBe(130);
    } finally {
      write.mockRestore();
    }
    const text = written.join("");
    expect(text).toContain("Stopped at");
    expect(text).toContain(
      "node_modules could not be installed again from the restored lockfile: run your package manager's install."
    );
  });
});

describe("a version asked for by a tag", () => {
  it("plans the exact version the other plugins were checked against, though the tag moves", async () => {
    await project(DEP("1.0.0"));
    const base = fixtureRegistry({ packages: PACKAGES });
    let reads = 0;
    // The first read sees latest at 1.1.0; any later one sees it moved to 2.0.0.
    const registry = {
      ...base,
      async read(name: string): Promise<RegistryAnswer> {
        reads += 1;
        const answer = await base.read(name);
        if (answer.kind !== "found") return answer;
        const latest = reads === 1 ? "1.1.0" : "2.0.0";
        return {
          ...answer,
          found: { ...answer.found, tags: { ...answer.found.tags, latest } },
        };
      },
    };
    const outcome = await runUpdate(
      "@acme/dep@latest",
      { plan: true, cwd },
      createContext({ noColor: true, quiet: true }),
      { registry, site: site({ "@acme/dep": "1.0.0" }) }
    );
    expect(reads).toBeGreaterThan(1);
    expect(planOf(outcome.result.plugins).update.to.version).toBe("1.1.0");
  });
});

describe("a Labs plugin that graduated", () => {
  it("plans the move to its Official package in one plan, the import moved and the Labs package taken out", async () => {
    await project(LABS);
    const before = await files();
    const { run } = update(
      "@nextly-labs/notes",
      { plan: true },
      { "@nextly-labs/notes": "0.3.0" },
      { catalogue: GRADUATED }
    );
    const plan = planOf((await run).result.plugins);
    expect(plan.update).toMatchObject({
      kind: "graduation",
      from: { package: "@nextly-labs/notes", version: "0.3.0" },
      to: { package: "@nextlyhq/plugin-notes", version: "0.4.0" },
      tables: { added: ["items"] },
    });
    expect(plan.config).toMatchObject({
      change: "move",
      diff: [
        '- import { notesPlugin } from "@nextly-labs/notes";',
        '+ import { officialNotes as notesPlugin } from "@nextlyhq/plugin-notes";',
      ],
    });
    expect(plan.applyCommand).toBe(
      `nextly plugins update @nextly-labs/notes --cwd ${shellWord(cwd)} --yes`
    );
    const text = pluginUpdatePlanText(plan);
    expect(text).toContain(
      "@nextly-labs/notes has graduated: it is now the Official plugin @nextlyhq/plugin-notes. This update moves the site to it, keeping the plugin's data."
    );
    expect(text).toContain("  - package      @nextly-labs/notes@0.3.0");
    expect(text).toContain(
      "  + package      @nextlyhq/plugin-notes@0.4.0 (exact)"
    );
    expect(await files()).toEqual(before);
  });

  // Each way a next.config file can load the Labs package: a static import,
  // a CommonJS require and a dynamic import, the last two read by the walk
  // over calls rather than by the import declarations.
  const LABS_NEXT_CONFIGS: [name: string, how: string, text: string][] = [
    [
      "next.config.mjs",
      "an import",
      `import { withNotes } from "@nextly-labs/notes/next";\n\nexport default withNotes({});\n`,
    ],
    [
      "next.config.ts",
      "an import",
      `import { withNotes } from "@nextly-labs/notes/next";\n\nexport default withNotes({});\n`,
    ],
    [
      "next.config.js",
      "a require",
      `const { withNotes } = require("@nextly-labs/notes/next");\n\nmodule.exports = withNotes({});\n`,
    ],
    [
      "next.config.mjs",
      "a dynamic import",
      `const { withNotes } = await import("@nextly-labs/notes/next");\n\nexport default withNotes({});\n`,
    ],
  ];
  for (const [name, how, configText] of LABS_NEXT_CONFIGS) {
    it(`is refused before anything changes where ${name} loads the Labs package with ${how}`, async () => {
      await project(LABS);
      await writeFile(join(cwd, name), configText);
      const before = await files();
      const nextConfig = await readFile(join(cwd, name), "utf8");
      const { registry, run } = update(
        "@nextly-labs/notes",
        { yes: true },
        { "@nextly-labs/notes": "0.3.0" },
        { catalogue: GRADUATED }
      );
      await expect(run).rejects.toMatchObject({
        code: "PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS",
        what: `@nextly-labs/notes can't move to @nextlyhq/plugin-notes yet: ${name} imports from @nextly-labs/notes.`,
        next: `Change ${name} to import from @nextlyhq/plugin-notes instead of @nextly-labs/notes, then run \`nextly plugins update @nextly-labs/notes\` again.`,
      });
      expect(registry.asked).toEqual([]);
      expect(asked.ownRuns).toEqual([]);
      expect(await files()).toEqual(before);
      expect(await readFile(join(cwd, name), "utf8")).toBe(nextConfig);
    });
  }
});

describe("a graduation and next.config's own files imported as .js", () => {
  /** A TypeScript next.config that imports `./next-settings.js`, backed by `next-settings.ts`. */
  async function withSettings(settings: string): Promise<void> {
    await project(LABS);
    await writeFile(
      join(cwd, "next.config.ts"),
      `import settings from "./next-settings.js";\n\nexport default settings;\n`
    );
    await writeFile(join(cwd, "next-settings.ts"), settings);
  }

  it("goes ahead where the .ts file behind the .js path loads nothing of the Labs package", async () => {
    await withSettings("export default {};\n");
    const { run } = update(
      "@nextly-labs/notes",
      { plan: true },
      { "@nextly-labs/notes": "0.3.0" },
      { catalogue: GRADUATED }
    );
    expect(planOf((await run).result.plugins).update.kind).toBe("graduation");
  });

  it("is refused where the .ts file behind the .js path loads the Labs package", async () => {
    await withSettings(
      `import { withNotes } from "@nextly-labs/notes/next";\n\nexport default withNotes({});\n`
    );
    const { run } = update(
      "@nextly-labs/notes",
      { plan: true },
      { "@nextly-labs/notes": "0.3.0" },
      { catalogue: GRADUATED }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS",
      // Found in the file, not refused as a file it could not read.
      what: "@nextly-labs/notes can't move to @nextlyhq/plugin-notes yet: next.config.ts imports from @nextly-labs/notes.",
    });
  });
});

describe("a graduation and the project's other files", () => {
  /** Runs the graduation of the Labs notes plugin, applying it. */
  const graduate = (
    plugins: Record<string, string> = { "@nextly-labs/notes": "0.3.0" }
  ) =>
    update("@nextly-labs/notes", { yes: true }, plugins, {
      catalogue: GRADUATED,
    });

  it("is refused where next.config loads the Labs package through a file of its own", async () => {
    await project(LABS);
    await writeFile(
      join(cwd, "next.config.mjs"),
      `import { withNotes } from "./next-wrappers.mjs";\n\nexport default withNotes({});\n`
    );
    await writeFile(
      join(cwd, "next-wrappers.mjs"),
      `export { withNotes } from "@nextly-labs/notes/next";\n`
    );
    const before = await files();
    const { registry, run } = graduate();
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS",
    });
    expect(registry.asked).toEqual([]);
    expect(await files()).toEqual(before);
  });

  it("is refused where a file next.config loads can't be read, as a doubt", async () => {
    await project(LABS);
    await writeFile(
      join(cwd, "next.config.mjs"),
      `import settings from "./next-settings.mjs";\n\nexport default settings;\n`
    );
    await writeFile(join(cwd, "next-settings.mjs"), "export default {{{;\n");
    const { registry, run } = graduate();
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS",
    });
    expect(registry.asked).toEqual([]);
  });

  it("goes ahead where next.config's own files load nothing of the Labs package", async () => {
    await project(LABS);
    await writeFile(
      join(cwd, "next.config.mjs"),
      `import settings from "./next-settings.mjs";\n\nexport default settings;\n`
    );
    await writeFile(join(cwd, "next-settings.mjs"), "export default {};\n");
    const { run } = update(
      "@nextly-labs/notes",
      { plan: true },
      { "@nextly-labs/notes": "0.3.0" },
      { catalogue: GRADUATED }
    );
    expect(planOf((await run).result.plugins).update.kind).toBe("graduation");
  });

  it("is refused where another plugin of the site requires the Labs package, naming it", async () => {
    await project(LABS);
    const dir = join(cwd, "node_modules", "@acme", "user");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify(
        version(
          "@acme/user",
          "1.0.0",
          declared({
            plugins: { requires: { "@nextly-labs/notes": "^0.3.0" } },
          })
        )
      )
    );
    const before = await files();
    const { registry, run } = graduate({
      "@nextly-labs/notes": "0.3.0",
      "@acme/user": "1.0.0",
    });
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UPDATE_LABS_STILL_REQUIRED",
      what: expect.stringContaining("@acme/user"),
    });
    expect(registry.asked).toEqual([]);
    expect(asked.ownRuns).toEqual([]);
    expect(await files()).toEqual(before);
  });
});

describe("moving a config's import to another package", () => {
  const text = [
    'import type { Thing } from "@nextly-labs/notes";',
    "import { notesPlugin, helper } from '@nextly-labs/notes';",
    'import { other } from "@acme/other";',
    "export default defineConfig({ plugins: [notesPlugin] });",
  ].join("\n");

  it("moves value and type imports, renames the export keeping the local name, and leaves others", () => {
    expect(
      movedImport({
        text,
        parser: parse,
        from: "@nextly-labs/notes",
        to: "@nextlyhq/plugin-notes",
        fromExport: "notesPlugin",
        toExport: "officialNotes",
      })
    ).toBe(
      [
        // The Labs package is taken out, so its types move with it.
        'import type { Thing } from "@nextlyhq/plugin-notes";',
        "import { officialNotes as notesPlugin, helper } from '@nextlyhq/plugin-notes';",
        'import { other } from "@acme/other";',
        "export default defineConfig({ plugins: [notesPlugin] });",
      ].join("\n")
    );
  });

  it("binds the Official package's named export where the Labs one was the default, keeping the local name", () => {
    expect(
      movedImport({
        text: 'import notes from "@nextly-labs/notes";\nexport default defineConfig({ plugins: [notes] });',
        parser: parse,
        from: "@nextly-labs/notes",
        to: "@nextlyhq/plugin-notes",
        fromExport: "default",
        toExport: "officialNotes",
      })
    ).toBe(
      'import { officialNotes as notes } from "@nextlyhq/plugin-notes";\nexport default defineConfig({ plugins: [notes] });'
    );
  });

  it("binds the Official package's default export where the Labs one was named, keeping other imports", () => {
    expect(
      movedImport({
        text: "import { notesPlugin, helper } from '@nextly-labs/notes';\nexport default defineConfig({ plugins: [notesPlugin] });",
        parser: parse,
        from: "@nextly-labs/notes",
        to: "@nextlyhq/plugin-notes",
        fromExport: "notesPlugin",
        toExport: "default",
      })
    ).toBe(
      "import notesPlugin, { helper } from '@nextlyhq/plugin-notes';\nexport default defineConfig({ plugins: [notesPlugin] });"
    );
  });

  it("moves a side-effect import by its source alone", () => {
    expect(
      movedImport({
        text: 'import "@nextly-labs/notes";\nimport notes from "@nextly-labs/notes";',
        parser: parse,
        from: "@nextly-labs/notes",
        to: "@nextlyhq/plugin-notes",
        fromExport: "default",
        toExport: "officialNotes",
      })
    ).toBe(
      'import "@nextlyhq/plugin-notes";\nimport { officialNotes as notes } from "@nextlyhq/plugin-notes";'
    );
  });

  it("answers nothing for a config that imports nothing from the package", () => {
    expect(
      movedImport({
        text,
        parser: parse,
        from: "@acme/missing",
        to: "@acme/elsewhere",
        fromExport: undefined,
        toExport: undefined,
      })
    ).toBeUndefined();
  });
});

describe("what changes between two declarations", () => {
  it("counts no access as new against a version that declared none", () => {
    const changes = pluginUpdateChanges({
      kind: "version",
      from: { package: "@acme/notes", version: "1.0.0" },
      to: { package: "@acme/notes", version: "2.0.0" },
      before: undefined,
      after: undefined,
      newAccess: [],
    });
    expect(changes.access).toEqual({ added: [], removed: [] });
  });

  it("names what the newer version no longer declares", () => {
    const changes = pluginUpdateChanges({
      kind: "version",
      from: { package: "@acme/notes", version: "1.0.0" },
      to: { package: "@acme/notes", version: "2.0.0" },
      before: V2.nextly as never,
      after: V1.nextly as never,
      newAccess: [],
    });
    expect(changes.tables).toEqual({ added: [], removed: ["tags"] });
    expect(changes.access).toEqual({
      added: [],
      removed: ["calls api.notes.example"],
    });
  });
});

describe("what access is new since the approved record", () => {
  const record = (nextly: Record<string, unknown>) =>
    accessRecordOf("1.0.0", nextly as DeclaredAccess, APPROVER).declared;

  it("names a longer time limit, though the newer version also no longer calls a host", () => {
    expect(
      accessBeyond(
        record({
          access: { outbound: ["a.example", "b.example"], timeoutSeconds: 30 },
        }),
        declared({
          access: { outbound: ["a.example"], timeoutSeconds: 120 },
        }) as never
      )
    ).toEqual(["may run for up to 120 seconds"]);
  });

  it("names the default time limit where the newer version drops a shorter one it declared", () => {
    expect(
      accessBeyond(
        record({ access: { outbound: ["a.example"], timeoutSeconds: 5 } }),
        declared({ access: { outbound: ["a.example"] } }) as never
      )
    ).toEqual(["may run for up to 30 seconds"]);
  });

  it("finds nothing new in a shorter time limit", () => {
    expect(
      accessBeyond(
        record({ access: { outbound: ["a.example"], timeoutSeconds: 120 } }),
        declared({
          access: { outbound: ["a.example"], timeoutSeconds: 30 },
        }) as never
      )
    ).toEqual([]);
  });

  it("names only the values the record does not hold, kind by kind", () => {
    expect(
      accessBeyond(
        record({
          access: { outbound: ["a.example"], content: { reads: ["posts"] } },
        }),
        declared({
          access: {
            outbound: ["a.example", "b.example"],
            content: { reads: ["posts", "pages"] },
            rawSql: true,
          },
          admin: { pages: [{ path: "/notes", title: "Notes" }] },
        }) as never
      )
    ).toEqual([
      "reads pages",
      "adds the admin screen /notes",
      "calls b.example",
      "reaches the database directly",
    ]);
  });

  it("finds nothing new when the newer version asks for the same or less", () => {
    expect(
      accessBeyond(
        record({ access: { outbound: ["a.example", "b.example"] } }),
        declared({ access: { outbound: ["b.example"] } }) as never
      )
    ).toEqual([]);
  });

  it("counts everything as new where no access was recorded", () => {
    expect(
      accessBeyond(
        undefined,
        declared({ access: { outbound: ["a.example"] } }) as never
      )
    ).toEqual(["calls a.example"]);
  });

  it("counts no access as new where the newer version stops declaring any, as the add compares them", () => {
    expect(
      accessBeyond(record({ access: { outbound: ["a.example"] } }), undefined)
    ).toEqual([]);
  });
});

describe("--all", () => {
  it("updates each added plugin in turn through its own run, and stops at the first that fails", async () => {
    const asked: string[] = [];
    const outcome = await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return name === "@acme/b"
          ? {
              result: {
                plugins: [
                  {
                    package: name,
                    outcome: "up-to-date",
                    version: "1.0.0",
                    newer: null,
                  },
                ],
              },
              exitCode: 2,
              error: new CliError("PLUGIN_NOT_ADDED", {
                what: "x",
                why: "y",
                next: "z",
              }),
            }
          : {
              result: {
                plugins: [
                  {
                    package: name,
                    outcome: "up-to-date",
                    version: "1.0.0",
                    newer: null,
                  },
                ],
              },
              exitCode: 0,
            };
      },
      {
        site: site({
          "@acme/a": "1.0.0",
          "@acme/b": "1.0.0",
          "@acme/c": "1.0.0",
        }),
      }
    );
    expect(asked).toEqual(["@acme/a", "@acme/b"]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.error?.code).toBe("PLUGIN_NOT_ADDED");
    expect(outcome.result.plugins.map(each => each.package)).toEqual([
      "@acme/a",
      "@acme/b",
    ]);
  });

  it("refuses --site before it runs any update", async () => {
    const asked: string[] = [];
    await expect(
      runUpdateAll(
        { cwd, site: "production" },
        createContext({ noColor: true, quiet: true }),
        async name => {
          asked.push(name);
          return { result: { plugins: [] }, exitCode: 0 };
        },
        { site: site({ "@acme/a": "1.0.0" }) }
      )
    ).rejects.toMatchObject({ code: "PLUGIN_ADD_ON_SITE" });
    expect(asked).toEqual([]);
  });

  it("updates only the plugins the config imports, not every package that names nextly as a peer", async () => {
    await project(V1);
    // A package the site lists that is not a plugin, as the admin is.
    const admin = join(cwd, "node_modules", "@nextlyhq", "admin");
    await mkdir(admin, { recursive: true });
    await writeFile(
      join(admin, "package.json"),
      JSON.stringify({
        name: "@nextlyhq/admin",
        version: "1.0.0",
        peerDependencies: { nextly: "*" },
      })
    );
    const manifest = JSON.parse(
      await readFile(join(cwd, "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    manifest.dependencies["@nextlyhq/admin"] = "1.0.0";
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("keeps a plugin that declares itself, though the config imports it through a file of its own", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { plugins } from "./plugins";\n\nexport default defineConfig({ plugins });\n`
    );
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("follows the config's own files to the plugins they import, and leaves out a declared plugin nothing imports", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { plugins } from "./plugins";\n\nexport default defineConfig({ plugins });\n`
    );
    await writeFile(
      join(cwd, "plugins.ts"),
      `import { notesPlugin } from "@acme/notes";\nimport { declaredOnly } from "@acme/declared-only";\n\nexport const plugins = [notesPlugin, declaredOnly];\n`
    );
    // Two packages that declare a plugin by their nextly block alone: one
    // the config's own file imports, and one nothing imports.
    const manifest = JSON.parse(
      await readFile(join(cwd, "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    for (const name of ["@acme/declared-only", "@acme/unused"]) {
      const dir = join(cwd, "node_modules", ...name.split("/"));
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name, version: "1.0.0", nextly: declared() })
      );
      manifest.dependencies[name] = "1.0.0";
    }
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked.sort()).toEqual(["@acme/declared-only", "@acme/notes"]);
  });

  it("follows a file of the project's own the config imports by its absolute path", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { plugins } from ${JSON.stringify(join(cwd, "plugins.ts"))};\n\nexport default defineConfig({ plugins });\n`
    );
    await writeFile(
      join(cwd, "plugins.ts"),
      `import { notesPlugin } from "@acme/notes";\n\nexport const plugins = [notesPlugin];\n`
    );
    // Declares itself only through its nextly block, so only the walk finds it.
    const manifest = JSON.parse(
      await readFile(
        join(cwd, "node_modules", "@acme", "notes", "package.json"),
        "utf8"
      )
    ) as Record<string, unknown>;
    await writeFile(
      join(cwd, "node_modules", "@acme", "notes", "package.json"),
      JSON.stringify({ ...manifest, keywords: [] })
    );
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("keeps a declared plugin where the config imports something at run time", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\n\nconst { notesPlugin } = await import("@acme/notes");\n\nexport default defineConfig({ plugins: [notesPlugin] });\n`
    );
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("keeps a declared plugin where the config imports a file with TypeScript's import-equals", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport plugins = require("./plugins");\n\nexport default defineConfig({ plugins: plugins.list });\n`
    );
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("leaves out a package the config imports only types from, and keeps one it imports values from too", async () => {
    await project(V1);
    // Two packages that only name nextly as a peer, as the admin does.
    const manifest = JSON.parse(
      await readFile(join(cwd, "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    for (const name of ["@acme/types-only", "@acme/mixed"]) {
      const dir = join(cwd, "node_modules", ...name.split("/"));
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          peerDependencies: { nextly: "*" },
        })
      );
      manifest.dependencies[name] = "1.0.0";
    }
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
    await writeFile(
      join(cwd, "nextly.config.ts"),
      [
        `import { defineConfig } from "nextly/config";`,
        `import { notesPlugin } from "@acme/notes";`,
        `import { type TypesOnly } from "@acme/types-only";`,
        `export { type AlsoTypes } from "@acme/types-only";`,
        `import { type MixedType, mixed } from "@acme/mixed";`,
        ``,
        `export default defineConfig({ plugins: [notesPlugin, mixed] });`,
        ``,
      ].join("\n")
    );
    const names: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        names.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(names.sort()).toEqual(["@acme/mixed", "@acme/notes"]);
  });

  it("reads a run-time import in a comment as no import at all", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { notesPlugin } from "@acme/notes";\n\n// await import("@acme/unused") once it is ready.\nexport default defineConfig({ plugins: [notesPlugin] });\n`
    );
    const dir = join(cwd, "node_modules", "@acme", "unused");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@acme/unused",
        version: "1.0.0",
        nextly: declared(),
      })
    );
    const manifest = JSON.parse(
      await readFile(join(cwd, "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    manifest.dependencies["@acme/unused"] = "1.0.0";
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("counts a plugin the config imports through one of its package's subpaths", async () => {
    await project(V1);
    await writeFile(
      join(cwd, "nextly.config.ts"),
      `import { defineConfig } from "nextly/config";\nimport { notesPlugin } from "@acme/notes/server";\n\nexport default defineConfig({ plugins: [notesPlugin] });\n`
    );
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    expect(asked).toEqual(["@acme/notes"]);
  });

  it("passes no question on to each plugin's run where this one may ask none", async () => {
    await project(V1);
    await updateInItsOwnProcess({ cwd }, "text")("@acme/notes");
    expect(asked.ownRuns[0]?.slice(0, 4)).toEqual([
      "--non-interactive",
      "plugins",
      "update",
      "@acme/notes",
    ]);
  });

  it("reads the plugins from the project's packages, never by loading its config", async () => {
    await project(V1);
    const asked: string[] = [];
    await runUpdateAll(
      { cwd },
      createContext({ noColor: true, quiet: true }),
      async name => {
        asked.push(name);
        return { result: { plugins: [] }, exitCode: 0 };
      }
    );
    // The config imports nextly/config, which this folder does not have:
    // loading it would have failed the run.
    expect(asked).toEqual(["@acme/notes"]);
  });
});
