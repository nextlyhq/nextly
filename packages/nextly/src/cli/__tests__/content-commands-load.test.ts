/**
 * The commands of a project's own collections and Singles as a shell finds them, each run in a
 * process of its own with the project's real configuration file, which notes each time it runs.
 *
 * - `nextly posts --help` and `nextly posts list --help` answer with the collection's own help,
 *   under either form, with nothing else on standard output; the configuration runs once, after
 *   the environment files, so a slug it takes from `.env` is a command.
 * - A word core or a plugin leads with is theirs, and the collection of that name is reached under
 *   `content`. A command core has runs nothing of the project's.
 * - What the configuration and a plugin's setup print while they load goes where a run of one of
 *   core's own content commands sends it: to standard error where one JSON document is asked for,
 *   by the flag or by the variable, and to standard output as text.
 * - `NEXTLY_SITE` set only in the project's `.env` names no site for these commands either.
 * - Where the configuration can't be loaded, or `--config` names a file that isn't there, the
 *   message is the one any command that loads it prints, with no stack trace, and the word is
 *   still refused as unknown.
 *
 * What separates a correct program from a plausible broken one: a configuration run before the
 * environment files are read, or for a command that needs none of it; environment files read a
 * second time for the command itself, after which a variable they set passes for one of the
 * process environment's, and may name a live site; a collection that hides core's command; and a
 * failed load told as its own kind of error, or as the unknown word alone.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  configRuns,
  contentProject,
  writeContentConfig,
} from "./helpers/content-project";
import { startFixtureSite } from "./helpers/fixture-site";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

/** `jobs` is a word of core's, and `notes` one the plugin's command leads with. */
const BODY = `{
  collections: [
    defineCollection({ slug: "posts", fields }),
    defineCollection({ slug: "jobs", fields }),
    defineCollection({ slug: "notes", fields }),
    defineCollection({ slug: process.env.FEED_SLUG ?? "no-feed", fields }),
  ],
  singles: [defineSingle({ slug: "footer", fields })],
  plugins: [
    definePlugin({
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
            summary: "List when each note is due",
            description: "Lists when each note is due. Reads only the plugin's own data.",
            input: z.object({}),
            output: z.object({ due: z.array(z.string()) }),
            level: "read",
            effects: { destroys: false, idempotent: true, outside: false, spendsAi: false },
            doors: ["local"],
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
    }),
  ],
}`;

let project: string;

beforeEach(() => {
  project = contentProject(BODY);
  writeFileSync(join(project, ".env"), "FEED_SLUG=news\n");
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** `nextly <args>` in the project, with no database and no site named. */
const nextly = (...args: string[]) =>
  runNextly(args, project, {
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
    FEED_SLUG: undefined,
    NEXTLY_SITE: undefined,
    CI: undefined,
  });

describe("a collection's own help", () => {
  it.each([
    [["posts"], "nextly posts", ["list", "get"]],
    [["posts", "list"], "nextly posts list", ["--where", "--limit"]],
    [
      ["content", "posts", "list"],
      "nextly content posts list",
      ["--where", "--limit"],
    ],
    [["footer", "get"], "nextly footer get", ["--fields"]],
    // Its slug is read from the project's `.env`.
    [["news", "list"], "nextly news list", ["--where"]],
  ])(
    "is what nextly %j --help prints, the configuration run once",
    async (words, usage, holds) => {
      const run = await nextly(...words, "--help");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.startsWith(`Usage: ${usage} `)).toBe(true);
      for (const each of holds) expect(run.stdout).toContain(each);
      expect(run.stderr).toBe("");
      expect(configRuns(project)).toBe(1);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("the help command", () => {
  it(
    "answers for a collection as its --help does",
    async () => {
      const asked = await nextly("help", "posts");
      expect(asked.status, asked.stderr).toBe(0);
      expect(configRuns(project)).toBe(1);
      const flagged = await nextly("posts", "--help");
      expect(asked.stdout).toBe(flagged.stdout);
      expect(asked.stdout.startsWith("Usage: nextly posts ")).toBe(true);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it.each([[["help"]], [["help", "migrate:status"]]])(
    "runs nothing of the project's for nextly %j",
    async words => {
      const run = await nextly(...words);
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("Usage: nextly ");
      expect(configRuns(project)).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a word that already leads a command", () => {
  it(
    "stays core's, whose command runs nothing of the project's",
    async () => {
      const run = await nextly("jobs", "--help");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("resume");
      expect(run.stdout).not.toContain("collection jobs");
      expect(configRuns(project)).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "stays a plugin's, so the collection of that name has none of its own",
    async () => {
      const run = await nextly("notes", "list");
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("error: unknown command 'notes'");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each(["jobs", "notes"])(
    "leaves the collection %s its commands under content",
    async slug => {
      const run = await nextly("content", slug, "list", "--help");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(`Usage: nextly content ${slug} list `);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("what a project prints as it loads", () => {
  const PRINTED = ["from the configuration", "from a plugin's setup"];

  beforeEach(() => {
    writeContentConfig(
      project,
      `(console.log(${JSON.stringify(PRINTED[0])}), {
  collections: [defineCollection({ slug: "posts", fields })],
  plugins: [
    definePlugin({
      name: "@acme/plugin-talks",
      version: "1.0.0",
      nextly: ">=0.0.0",
      setup: config => {
        process.stdout.write(${JSON.stringify(`${PRINTED[1]}\n`)});
        return config;
      },
    }),
  ],
})`
    );
  });

  /** `nextly <args>`, with \`NEXTLY_OUTPUT\` as given and no database, run in \`folder\`. */
  const run = (args: string[], output?: string, folder = project) =>
    runNextly(args, folder, {
      DATABASE_URL: undefined,
      DB_DIALECT: undefined,
      NEXTLY_SITE: undefined,
      NEXTLY_OUTPUT: output,
      CI: undefined,
    });

  /** Standard output is one document of `nextly posts list`, and what was printed is on the other. */
  function expectOneDocument(ran: Awaited<ReturnType<typeof run>>): void {
    expect(JSON.parse(ran.stdout)).toMatchObject({
      operation: "content.list",
      command: "posts list",
    });
    for (const line of PRINTED) expect(ran.stderr).toContain(line);
  }

  it.each<[string, string[], string | undefined]>([
    ["--json", ["posts", "list", "--json"], undefined],
    ["NEXTLY_OUTPUT=json", ["posts", "list"], "json"],
  ])(
    "leaves standard output to the one document %s asks for",
    async (_how, args, output) => {
      expectOneDocument(await run(args, output));
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "leaves it to the document the .env of the folder --cwd names asks for",
    async () => {
      const elsewhere = mkdtempSync(join(tmpdir(), "nextly-elsewhere-"));
      try {
        writeFileSync(join(project, ".env"), "NEXTLY_OUTPUT=json\n");
        expectOneDocument(
          await run(["--cwd", project, "posts", "list"], undefined, elsewhere)
        );
      } finally {
        rmSync(elsewhere, { recursive: true, force: true });
      }
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "goes to standard output as text, as with core's own command",
    async () => {
      const own = await run(["posts", "list"]);
      const cores = await run(["content", "list", "--collection", "posts"]);
      for (const line of PRINTED) {
        expect(cores.stdout).toContain(line);
        expect(own.stdout).toContain(line);
        expect(own.stderr).not.toContain(line);
      }
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "comes before a collection's help as text, and stays out of it where JSON is asked for",
    async () => {
      const text = await run(["posts", "--help"]);
      const [help] = text.stdout.split("Usage: nextly posts ").reverse();
      expect(text.stdout.startsWith(PRINTED[0])).toBe(true);
      const json = await run(["posts", "--help"], "json");
      expect(json.stdout).toBe(`Usage: nextly posts ${help}`);
      for (const line of PRINTED) expect(json.stderr).toContain(line);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );
});

describe("a site named only in the project's .env", () => {
  it(
    "is not reached by a collection's command, and keeps no name from a suggestion",
    async () => {
      const site = await startFixtureSite();
      try {
        writeFileSync(
          join(project, "nextly.sites.json"),
          JSON.stringify({
            sites: { live: { url: site.url, issuer: site.url } },
          })
        );
        writeFileSync(join(project, ".env"), "NEXTLY_SITE=live\n");
        // No database is set, so the run on this machine ends there.
        const run = await nextly("posts", "list");
        expect(run.status).toBe(1);
        expect(run.stderr).not.toContain("unknown command");
        expect(run.stderr).not.toContain("saved site");
        const misspelt = await nextly("post", "list");
        expect(misspelt.stderr).toContain("(Did you mean posts?)");
        expect(site.requests).toEqual([]);

        // The control: exported, the variable reaches the site.
        await runNextly(["posts", "list"], project, {
          DATABASE_URL: undefined,
          DB_DIALECT: undefined,
          NEXTLY_SITE: "live",
        });
        expect(site.requests.map(request => request.path)).toContain(
          "/admin/api/command/discovery"
        );
      } finally {
        await site.close();
      }
    },
    3 * NEXTLY_RUN_TIMEOUT
  );
});

describe("a configuration that can't be loaded", () => {
  it.each([
    ["does not parse", "export default {{{ ;\n", [], "CONFIG_SYNTAX_ERROR"],
    [
      "throws",
      'throw new Error("no FEED_URL set");\n',
      [],
      "CONFIG_LOAD_FAILED",
    ],
    [
      "is not where --config says",
      "export default {};\n",
      ["--config", "nowhere.config.ts"],
      "CONFIG_NOT_FOUND",
    ],
  ])(
    "that %s is told as `nextly generate:types` tells it, and the word is still unknown",
    async (_how, source, flags, code) => {
      writeFileSync(join(project, "nextly.config.ts"), source);
      const reference = await nextly(...flags, "generate:types");
      expect(reference.status).toBe(1);
      const told = reference.stderr.slice(reference.stderr.indexOf("✗")).trim();
      expect(told).toContain(`(${code})`);

      const run = await nextly(...flags, "posts", "list");
      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr.startsWith(told)).toBe(true);
      expect(run.stderr).toContain("error: unknown command 'posts'");
      expect(run.stderr).not.toMatch(/^\s+at /m);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );
});
