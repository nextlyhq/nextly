/**
 * The discovery commands as a shell runs them: `nextly commands`, `nextly info` and a bare
 * `nextly`, in an empty folder and in a fixture project whose configuration declares two
 * collections, a Single and a plugin that contributes an operation through
 * `contributes.operations`.
 *
 * - In an empty folder `nextly commands` lists core's commands, says content and plugin commands
 *   appear inside a project, and exits 0; with words it shows one command in full, schemas and
 *   all, as one JSON document.
 * - In the project, the plugin's operation is listed from its declaration, and
 *   `--search publish` finds it by its summary.
 * - `nextly info` reports the versions, the configuration, the mode, the target and the counts,
 *   and with a PostgreSQL URL holding a password it never prints the password.
 * - A bare `nextly` shows the project and its target on one line, then the groups, then how to get
 *   help and JSON.
 * - None of them writes a file or opens a database: the project folder is the same after each
 *   run, and the probe that sees every SQLite database a process runs a statement on sees none.
 *
 * What would separate a correct command from a plausible broken one: a listing read from the
 * program alone (the plugin's operation would be missing); a target read from the URL as given
 * (the password would show); a bare `nextly` still answered by Commander's help (exit 1, no
 * target line); a command that opens the database the environment names to count what it holds
 * (the probe, and the SQLite file left behind, would show it).
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CommandsDocumentSchema } from "../../operations/core/discover/document";
import { createProgram } from "../program";

import { definedConfigProject } from "./helpers/defined-config-project";
import { folderSnapshot } from "./helpers/folder-snapshot";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const SOURCE = fileURLToPath(new URL("../../", import.meta.url));
const OPEN_PROBE = pathToFileURL(
  fileURLToPath(new URL("./helpers/database-open-probe.mjs", import.meta.url))
).href;

/** The fixture project's configuration: two collections, a Single and a plugin's operation. */
const CONFIG = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(join(SOURCE, "collections/config/define-config.ts"))};
import { defineCollection, defineSingle, text } from ${JSON.stringify(join(SOURCE, "config.ts"))};
import { definePlugin } from ${JSON.stringify(join(SOURCE, "plugins/define-plugin.ts"))};

const notes = definePlugin({
  name: "@acme/plugin-notes",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    operations: [
      {
        id: "notes.schedule",
        version: 1,
        command: ["notes", "schedule"],
        aliases: [],
        summary: "Schedule notes to publish later",
        description: "Lists when each note is due. Reads only the plugin's own data.",
        input: z.object({ at: z.string().optional() }),
        output: z.object({ due: z.array(z.string()) }),
        level: "read",
        effects: { destroys: false, idempotent: true, outside: false, spendsAi: false },
        doors: ["local", "site"],
        permission: { kind: "own-data", reason: "Reads only the plugin's own schedule." },
        dryRun: false,
        long: false,
        examples: [{ summary: "Every note due", input: {} }],
        exitCodes: [],
        stability: "experimental",
        run: async () => ({ due: [] }),
      },
    ],
  },
});

export default defineConfig({
  collections: [
    defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
    defineCollection({ slug: "authors", fields: [text({ name: "name" })] }),
  ],
  singles: [defineSingle({ slug: "site-settings", fields: [text({ name: "tagline" })] })],
  plugins: [notes],
});
`;

/** The project's SQLite database, which no discovery command may create. */
const SQLITE = { DATABASE_URL: "file:./data/nextly.db", DB_DIALECT: "sqlite" };

let scratch: string;
let empty: string;
let project: string;
let runs = 0;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "nextly-discover-")));
  empty = join(scratch, "empty");
  mkdirSync(empty);
  project = definedConfigProject("{}");
  writeFileSync(join(project, "nextly.config.ts"), CONFIG);
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "fixture-site", dependencies: { nextly: "*" } })
  );
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

/**
 * `nextly <args>` in `folder`, with what it changed in the folder and every SQLite database it
 * ran a statement on.
 */
async function run(
  args: string[],
  folder: string,
  env: Record<string, string | undefined> = {}
) {
  runs += 1;
  const out = join(scratch, `open-${runs}.json`);
  const before = folderSnapshot(folder);
  const result = await runNextly(args, folder, {
    NODE_OPTIONS: `--import=${OPEN_PROBE}`,
    NEXTLY_OPEN_PROBE_OUT: out,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
    ...env,
  });
  const events = JSON.parse(readFileSync(out, "utf8")) as {
    opened?: string;
  }[];
  return {
    ...result,
    changed: folderSnapshot(folder),
    before,
    opened: events.flatMap(event => (event.opened ? [event.opened] : [])),
  };
}

/** The one JSON document a `--json` run wrote. */
function documentOf(stdout: string) {
  return JSON.parse(stdout) as {
    ok: boolean;
    operation: string;
    result: {
      scope: { kind: string };
      notes: string[];
      commands: {
        kind: string;
        id?: string;
        command: string[];
        input?: { properties?: Record<string, unknown> } | null;
        output?: unknown;
        source: { kind: string; name?: string };
      }[];
    };
  };
}

/**
 * `text` with what differs from one machine or run to the next replaced by a name, and a path in the
 * project written with `/`, where Windows prints its own `\`.
 */
function steady(text: string): string {
  return text
    .replaceAll(project, "<project>")
    .replaceAll(empty, "<empty>")
    .replace(/<project>\S*/g, path => path.replaceAll("\\", "/"))
    .replace(/\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?/g, "<version>")
    .replace(/^(OS +).*$/m, "$1<os>");
}

describe("nextly commands", () => {
  it(
    "lists core's commands in an empty folder, says what appears inside a project, and exits 0",
    async () => {
      const listed = await run(["commands"], empty);
      expect(listed.status, listed.stderr).toBe(0);
      expect(listed.stdout).toMatch(/^Core$/m);
      expect(listed.stdout).toMatch(/^ {2}info +Show versions/m);
      expect(listed.stdout).toMatch(/^ {2}sites add +Save a live site/m);
      // A command still registered by hand is listed beside the list's.
      expect(listed.stdout).toMatch(/^ {2}migrate:status +/m);
      expect(listed.stdout).toContain(
        "Content and plugin commands appear inside a project."
      );
      expect(listed.changed).toEqual(listed.before);
      expect(listed.opened).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "shows one command in full, its schemas included, as one JSON document",
    async () => {
      const shown = await run(["commands", "sites", "add", "--json"], empty);
      expect(shown.status, shown.stderr).toBe(0);
      const document = documentOf(shown.stdout);
      expect(document.operation).toBe("commands.list");
      expect(document.result.commands).toHaveLength(1);
      const [entry] = document.result.commands;
      expect(entry?.id).toBe("sites.add");
      expect(Object.keys(entry?.input?.properties ?? {}).sort()).toEqual([
        "env",
        "name",
        "url",
      ]);
      expect(entry?.output).toMatchObject({ type: "object" });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "lists a plugin's operation from its declaration inside the project, and writes nothing",
    async () => {
      const listed = await run(["commands", "--json"], project, SQLITE);
      expect(listed.status, listed.stderr).toBe(0);
      const { result } = documentOf(listed.stdout);
      expect(result.scope.kind).toBe("project");
      expect(result.notes).toEqual([]);
      expect(
        result.commands.find(entry => entry.id === "notes.schedule")?.source
      ).toEqual({ kind: "plugin", name: "@acme/plugin-notes" });
      expect(listed.changed).toEqual(listed.before);
      expect(listed.opened).toEqual([]);
      expect(existsSync(join(project, "data", "nextly.db"))).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "lists each collection's and Single's own commands, each pointing at the one operation",
    async () => {
      const site = definedConfigProject("{}");
      try {
        writeFileSync(
          join(site, "nextly.config.ts"),
          `import { defineConfig } from ${JSON.stringify(join(SOURCE, "collections/config/define-config.ts"))};
import { defineCollection, defineSingle, text } from ${JSON.stringify(join(SOURCE, "config.ts"))};
export default defineConfig({
  collections: [
    defineCollection({ slug: "menu-items", fields: [text({ name: "dish" })] }),
    defineCollection({ slug: "jobs", fields: [text({ name: "title" })] }),
  ],
  singles: [defineSingle({ slug: "footer", fields: [text({ name: "note" })] })],
});
`
        );
        const listed = await run(["commands", "--json"], site, SQLITE);
        expect(listed.status, listed.stdout).toBe(0);
        const document = CommandsDocumentSchema.parse(
          documentOf(listed.stdout).result
        );
        const content = document.commands.flatMap(entry =>
          entry.kind === "operation" && entry.content !== null ? [entry] : []
        );
        // `jobs` leads core's own commands, so the collection is under `content` alone.
        expect(
          content.map(({ command, id }) => [command.join(" "), id])
        ).toEqual([
          ["content create", "content.create"],
          ["content footer get", "content.get"],
          ["content footer update", "content.update"],
          ["content get", "content.get"],
          ["content jobs create", "content.create"],
          ["content jobs get", "content.get"],
          ["content jobs list", "content.list"],
          ["content jobs update", "content.update"],
          ["content list", "content.list"],
          ["content menu-items create", "content.create"],
          ["content menu-items get", "content.get"],
          ["content menu-items list", "content.list"],
          ["content menu-items update", "content.update"],
          ["content update", "content.update"],
          ["footer get", "content.get"],
          ["footer update", "content.update"],
          ["menu-items create", "content.create"],
          ["menu-items get", "content.get"],
          ["menu-items list", "content.list"],
          ["menu-items update", "content.update"],
        ]);
        const entry = (words: string) =>
          content.find(each => each.command.join(" ") === words);
        const list = entry("menu-items list");
        expect(list).toMatchObject({
          schema: "nextly.content.list/1",
          permission: { kind: "permission", name: "read-menu-items" },
          toolName: "find_entries",
          arguments: [],
        });
        // Its own fields, and no collection to name.
        expect(JSON.stringify(list?.input)).toContain("dish");
        expect(list?.input?.properties).not.toHaveProperty("collection");
        expect(entry("menu-items get")).toMatchObject({
          arguments: ["id"],
          input: { required: ["id"] },
        });
        expect(entry("footer get")?.arguments).toEqual([]);
        expect(entry("footer get")?.input?.properties).not.toHaveProperty("id");
        // The operation itself is listed once, judged on what a run names.
        expect(entry("content list")?.permission).toMatchObject({
          kind: "entity",
          action: "read",
        });
        expect(listed.changed).toEqual(listed.before);
        expect(listed.opened).toEqual([]);
      } finally {
        rmSync(site, { recursive: true, force: true });
      }
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "finds a command by the singular its group also answers to",
    async () => {
      const shown = await run(["commands", "site", "add", "--json"], empty);
      expect(shown.status, shown.stderr).toBe(0);
      expect(
        documentOf(shown.stdout).result.commands.map(entry => entry.id)
      ).toEqual(["sites.add"]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "finds commands by words, best first",
    async () => {
      const found = await run(
        ["commands", "--search", "publish"],
        project,
        SQLITE
      );
      expect(found.status, found.stderr).toBe(0);
      const lines = found.stdout.split("\n");
      expect(lines[0]).toMatch(
        /^\d+ (command matches|commands match) "publish", best first:$/
      );
      expect(lines[1]).toMatch(
        /^ {2}notes schedule +Schedule notes to publish later$/
      );
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("nextly info", () => {
  it(
    "reads the environment of the project --cwd names, from another folder",
    async () => {
      // A project whose own .env names its SQLite database; the run starts in an empty folder.
      const elsewhere = definedConfigProject("{}");
      try {
        writeFileSync(
          join(elsewhere, ".env"),
          "DATABASE_URL=file:./data/from-env.db\nDB_DIALECT=sqlite\n"
        );
        const info = await run(["info", "--cwd", elsewhere, "--json"], empty);
        expect(info.status, info.stderr).toBe(0);
        const { result } = JSON.parse(info.stdout) as {
          result: { config: string | null; target: unknown };
        };
        expect(result.config).toBe("nextly.config.ts");
        expect(result.target).toMatchObject({
          database: join(elsewhere, "data", "from-env.db"),
          dialect: "SQLite",
          place: "local",
        });
        expect(info.opened).toEqual([]);
        expect(existsSync(join(elsewhere, "data"))).toBe(false);
      } finally {
        rmSync(elsewhere, { recursive: true, force: true });
      }
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "reports versions, configuration, mode, target and counts on SQLite, and writes nothing",
    async () => {
      const info = await run(["info"], project, SQLITE);
      expect(info.status, info.stderr).toBe(0);
      expect(steady(info.stdout)).toMatchInlineSnapshot(`
        "Nextly           <version>
        Packages         nextly (not installed)
        Node             <version>
        Package manager  pnpm
        OS               <os>
        Folder           <project>
        Config           nextly.config.ts
        Mode             test
        Target           ● local · <project>/data/nextly.db · SQLite (test; DATABASE_URL from the process environment)
        Plugins          @acme/plugin-notes
        Content          2 collections, 1 Single
        Coding tools     none set up by Nextly
        "
      `);
      expect(info.changed).toEqual(info.before);
      expect(info.opened).toEqual([]);
      expect(existsSync(join(project, "data", "nextly.db"))).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "reports the version the coding tools' Nextly server starts, and says when it isn't the project's",
    async () => {
      const record = join(project, ".nextly-agents.json");
      const pinning = (version: string) =>
        writeFileSync(
          record,
          JSON.stringify({
            version: 1,
            pinned: { ".mcp.json": version },
            files: { ".mcp.json": { mcpServers: ["nextly"] } },
          })
        );
      try {
        pinning("0.0.0-older");
        const text = await run(["info"], project, SQLITE);
        const json = await run(["info", "--json"], project, SQLITE);
        expect(text.status, text.stderr).toBe(0);
        const { result } = JSON.parse(json.stdout) as {
          result: {
            nextly: { version: string };
            codingTools: unknown;
          };
        };
        expect(result.codingTools).toEqual({
          server: "0.0.0-older",
          matches: false,
        });
        expect(text.stdout).toContain(
          `Coding tools     Your coding tools' Nextly server is set to 0.0.0-older, but this project has ${result.nextly.version}. Run \`npx --no nextly agents setup --refresh\`.`
        );

        // Set to the project's own version: its version, and nothing more to say.
        pinning(result.nextly.version);
        const matched = await run(["info"], project, SQLITE);
        expect(matched.stdout).toMatch(
          new RegExp(
            `^Coding tools +Nextly server ${result.nextly.version.replace(/\./g, "\\.")}$`,
            "m"
          )
        );
        expect(matched.stdout).not.toContain("is set to");
      } finally {
        rmSync(record, { force: true });
      }
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "never prints the password of a PostgreSQL URL",
    async () => {
      const env = {
        DATABASE_URL: "postgres://ada:hunter2secret@localhost:5432/shop",
      };
      const text = await run(["info"], project, env);
      const json = await run(["info", "--json"], project, env);
      for (const each of [text, json]) {
        expect(each.status, each.stderr).toBe(0);
        expect(`${each.stdout}${each.stderr}`).not.toContain("hunter2secret");
        expect(`${each.stdout}${each.stderr}`).not.toContain("ada:");
      }
      // The control: the target is there, without its credential.
      expect(text.stdout).toMatch(
        /^Target +● local · localhost:5432\/shop · PostgreSQL /m
      );
      expect(
        (JSON.parse(json.stdout) as { result: { target: unknown } }).result
          .target
      ).toMatchObject({
        database: "localhost:5432/shop",
        dialect: "PostgreSQL",
      });
    },
    NEXTLY_RUN_TIMEOUT
  );
});

/**
 * The groups of core's that come from the operation list, kept whole in a snapshot: the commands
 * still registered by hand move onto the list one by one, and each would change a snapshot that
 * held their lines, so those are counted instead.
 */
const LISTED_CORE_GROUPS = new Set(["commands", "info", "sites", "telemetry"]);

/** The words of the core groups a bare run's output shows, in its order. */
function coreGroupsShown(stdout: string): string[] {
  let section = "";
  const words: string[] = [];
  for (const line of stdout.split("\n")) {
    if (/^\S/.test(line)) section = line;
    else if (section === "Core" && line.startsWith("  ")) {
      words.push(line.trim().split(/\s+/)[0] ?? "");
    }
  }
  return words;
}

/**
 * A bare run's output as its snapshot holds it: steady, with each core group registered by hand
 * left out (`coreGroupsShown` counts every one).
 */
function overviewShape(stdout: string): string {
  let section = "";
  return steady(stdout)
    .split("\n")
    .filter(line => {
      if (/^\S/.test(line)) section = line;
      if (section !== "Core" || !line.startsWith("  ")) return true;
      return LISTED_CORE_GROUPS.has(line.trim().split(/\s+/)[0] ?? "");
    })
    .join("\n");
}

/**
 * The words `nextly` answers to first, as the help of the program a person runs shows them, but
 * `content`, which a listing shows with the project's content rather than with core's.
 */
const PROGRAM_GROUPS = (() => {
  const program = createProgram();
  return program
    .createHelp()
    .visibleCommands(program)
    .map(command => command.name())
    .filter(name => name !== "help" && name !== "content")
    .sort();
})();

describe("a bare nextly", () => {
  it(
    "shows the project and its target, the groups, and how to get help and JSON",
    async () => {
      const bare = await run([], project, SQLITE);
      expect(bare.status, bare.stderr).toBe(0);
      expect(overviewShape(bare.stdout)).toMatchInlineSnapshot(`
        "fixture-site · <project>/data/nextly.db · SQLite (on this machine)

        Content
          authors                          create | get | list | update | describe
          content                          Read entries and Singles, see their fields, and save changes as drafts (experimental)
          posts                            create | get | list | update | describe
          site-settings                    get | update | describe

        Core
          commands                         List every command, show one in full, or find commands by words
          info                             Show versions, config, mode, database target and counts, for bug reports
          sites                            Save live sites by name, and list and remove them (experimental)
          telemetry                        Manage anonymous CLI telemetry

        Plugins
          notes                            schedule (@acme/plugin-notes)

        Help for one: nextly <command> --help · Every command: nextly commands · As JSON: nextly commands --json · Versions and target: nextly info
        "
      `);
      // Every group the program shows, core's registered by hand among them, in order.
      expect(coreGroupsShown(bare.stdout)).toEqual(PROGRAM_GROUPS);
      expect(bare.changed).toEqual(bare.before);
      expect(bare.opened).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "says there is no project in an empty folder, and shows core's groups",
    async () => {
      const bare = await run([], empty);
      expect(bare.status, bare.stderr).toBe(0);
      expect(overviewShape(bare.stdout)).toMatchInlineSnapshot(`
        "No Nextly project in <empty>: core's commands only. Content and plugin commands appear inside a project.

        Content
          content                          Read entries and Singles, see their fields, and save changes as drafts (experimental)

        Core
          commands                         List every command, show one in full, or find commands by words
          info                             Show versions, config, mode, database target and counts, for bug reports
          sites                            Save live sites by name, and list and remove them (experimental)
          telemetry                        Manage anonymous CLI telemetry

        Help for one: nextly <command> --help · Every command: nextly commands · As JSON: nextly commands --json · Versions and target: nextly info
        "
      `);
      // Every group the program shows, core's registered by hand among them, in order.
      expect(coreGroupsShown(bare.stdout)).toEqual(PROGRAM_GROUPS);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
