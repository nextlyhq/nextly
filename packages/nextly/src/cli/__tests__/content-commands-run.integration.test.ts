/**
 * A collection's own commands as a shell runs them, on every configured dialect: `nextly posts
 * list`, `nextly content posts list`, `nextly posts get <id>` and `nextly site-settings get`,
 * from the typed words to what is printed, on a database only the command's own connection
 * reaches, as the person the command line acts as.
 *
 * - each prints one JSON document under `--json`, naming the operation it is a view of, its page
 *   and who it ran as; a table with its count and the command for the next page at a terminal;
 *   and the same words with no escape code into a pipe;
 * - a stored title that holds an escape sequence is printed as words;
 * - an ID that isn't there and one the person may not read end alike, exit code and JSON;
 * - `--fields` returns the fields named, and is refused for none and for one that isn't there;
 * - an entry is created and changed as a draft, and each way a change ends has its exit code: 0 for
 *   one that is saved or only planned, 1 for wrong values, 2 for one that something named would
 *   put right;
 * - a field given as a flag and a rich text given as a Markdown file are saved as those in `--data`
 *   are;
 * - a person at the terminal is shown which text would go for good, and asked: only a yes writes, and
 *   `--yes` is none;
 * - a read changes nothing at its start either: with a collection newly in the configuration and
 *   a Single nobody has opened, no definition changes and no statement that writes is sent.
 *
 * What separates correct wiring from a plausible broken one: a view that runs outside the run
 * path (no actor, the withheld field printed), one whose collection never reaches the input, a
 * next-page line that names another command than the one typed, and a start that applies the
 * configuration.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { recordStatements } from "../../__tests__/helpers/record-statements";
import { defineConfig } from "../../collections/config/define-config";
import { defineCollection, defineSingle, richText, text } from "../../config";
import { createAdapter } from "../../database/factory";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { CORE_OPERATIONS } from "../../operations/core";
import { richTextOf } from "../../operations/core/content/__tests__/content-site";
import { takenNouns } from "../../operations/core/content/taken-nouns";
import {
  contentEntities,
  contentViews,
} from "../../operations/core/content/views";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { loadCliEnvironment } from "../environment";
import {
  databaseIn,
  ownerKey,
  writeOwnerChoice,
} from "../local-owner/choice-store";
import { createProgram } from "../program";
import type { JsonDocument } from "../render/json-document";
import { INTERRUPTED } from "../site-questions";

import { account, makeSuperAdmin, minute } from "./helpers/local-people";

const state = vi.hoisted(() => ({
  config: undefined as unknown,
  home: "",
  owners: "",
  /** What the person at the terminal was asked, and what they type. */
  asked: [] as string[],
  types: null as unknown,
  runBy: "person",
}));

// The project's configuration is the test's own; a real load reads it from a file.
vi.mock("../utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<typeof import("../utils/config-loader")>();
  return {
    ...original,
    loadConfig: async () => ({
      config: state.config,
      appConfig: state.config,
      pluginConsent: undefined,
      projectRoot: state.home,
      configPath: null,
      dependencies: [],
    }),
    getCachedConfig: () => ({ config: state.config }),
  };
});

vi.mock("../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../local-owner/choice-store")>()),
  localOwnersFolder: () => state.owners,
}));

// The person at the terminal: what they are asked, and what they type.
vi.mock("../site-questions/terminal-answer", () => ({
  answerAtTerminal: (question: string) => {
    state.asked.push(question);
    return Promise.resolve(state.types);
  },
}));

// A run reaches the program's telemetry hook; nothing here is reported. Every run is a person's but
// where a test says that a coding tool makes it.
vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: state.runBy }),
}));

// Not in a deploy pipeline, whatever machine runs the test.
vi.mock("@nextlyhq/telemetry/ci", () => ({ detectIsCi: () => false }));

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {}

/** A statement that changes something, as its caller wrote it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

const ESCAPE = "\u001b";

const POSTS = defineCollection({
  slug: "posts",
  dbName: "ccr_posts",
  status: true,
  access: {
    // Everyone's but the locked one, which Ada alone reads.
    read: ({ user }) =>
      user?.id === "ada" ? true : { title: { not_equals: "Locked" } },
  },
  fields: [
    text({ name: "title" }),
    text({
      name: "secret",
      access: { read: ({ user }) => user?.id === "ada" },
    }),
  ],
});
/** Drafts of it are made and changed from the command line. */
const PAPERS = defineCollection({
  slug: "papers",
  dbName: "ccr_papers",
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    text({ name: "short", maxLength: 5 }),
    richText({ name: "body" }),
  ],
});
/** One version alone is kept, so a draft left waiting stands nowhere else. */
const NOTES = defineCollection({
  slug: "notes",
  dbName: "ccr_notes",
  status: true,
  versions: { drafts: true, maxPerDoc: 1 },
  fields: [text({ name: "title" }), richText({ name: "body" })],
});
const SINGLES = [
  defineSingle({ slug: "site-settings", fields: [text({ name: "tagline" })] }),
  defineSingle({ slug: "footer", fields: [text({ name: "note" })] }),
];
/** In the configuration the commands load, and not yet on the site. */
const NEW = defineCollection({
  slug: "new-notes",
  dbName: "ccr_new_notes",
  fields: [text({ name: "title" })],
});

describe.each(getConfiguredTestDialects())(
  "a collection's own commands (%s)",
  dialect => {
    const ids: Record<string, string> = {};
    let drop: (() => Promise<void>) | undefined;
    let url = "";

    const useDatabase = (of: TestDialect) => {
      vi.stubEnv("DB_DIALECT", of);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv(
        "NEXTLY_SECRET",
        process.env.NEXTLY_SECRET ??
          "test-secret-must-be-at-least-32-characters-long!!"
      );
      _resetEnvCache();
    };

    const connect = async () =>
      (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;

    beforeAll(async () => {
      state.home = mkdtempSync(join(tmpdir(), "nextly-content-commands-"));
      state.owners = join(state.home, "settings", "local-owners");
      if (dialect === "sqlite") url = `file:${join(state.home, "site.db")}`;
      else {
        const scratch = await createScratchDatabase(dialect, "nextly_content");
        url = scratch.url;
        drop = scratch.drop;
      }
      useDatabase(dialect);
      const n = await createTestNextly({
        collections: [POSTS, PAPERS, NOTES],
        singles: SINGLES,
        adapter: (await connect()) as never,
      });
      try {
        await account(n, "ada", "Ada", minute(1));
        await makeSuperAdmin(n, "ada");
        await account(n, "vi", "Vi", minute(2));
        await giveRole(
          n,
          "vi",
          await role(n, "viewer", [
            ["read", "posts"],
            ["read", "site-settings"],
            ["read", "footer"],
            ["read", "papers"],
            ["create", "papers"],
            ["update", "papers"],
            ["read", "notes"],
            ["update", "notes"],
          ])
        );
        for (const title of [
          "Locked",
          "Autumn",
          `Spring${ESCAPE}[2J\nid: forged`,
        ]) {
          const { item } = await n.nextly.create({
            collection: "posts",
            data: {
              title,
              slug: title.slice(0, 6).toLowerCase(),
              secret: "the recipe",
              status: "published",
            },
          });
          ids[title.slice(0, 6)] = String((item as { id: unknown }).id);
        }
        const { item } = await n.nextly.create({
          collection: "notes",
          data: {
            title: "N",
            body: richTextOf("Old", "Live."),
            status: "published",
          },
        });
        ids.Note = String((item as { id: unknown }).id);
        await n.nextly.update({
          collection: "notes",
          id: ids.Note,
          data: {
            body: richTextOf(
              "Old",
              `Left waiting with a ${ESCAPE}[31mred\u0007 bell.`
            ),
            _overwrite: true,
          },
        });
        await n.nextly.updateSingle({
          slug: "site-settings",
          data: { tagline: "Good soup", _overwrite: true },
        });
      } finally {
        await n.destroy();
      }
      state.config = defineConfig({
        collections: [POSTS, PAPERS, NOTES, NEW],
        singles: SINGLES,
      });
    }, 180_000);

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    afterAll(async () => {
      await drop?.();
      rmSync(state.home, { recursive: true, force: true });
    });

    /** `nextly <args>` as Vi, at a terminal or into a pipe: its exit code and what it printed. */
    async function nextly(args: string[], terminal = false) {
      useDatabase(dialect);
      const folder = process.cwd();
      await writeOwnerChoice(
        state.owners,
        await ownerKey(folder, databaseIn(folder)),
        { userId: "vi", email: "vi@example.test" }
      );
      const stdout: string[] = [];
      const stderr: string[] = [];
      const say = (...parts: unknown[]) => {
        stderr.push(parts.map(String).join(" "));
      };
      vi.spyOn(console, "log").mockImplementation(say);
      vi.spyOn(console, "error").mockImplementation(say);
      vi.spyOn(console, "warn").mockImplementation(say);
      vi.spyOn(process.stdout, "write").mockImplementation(
        (chunk: unknown, ...rest: unknown[]) => {
          stdout.push(String(chunk));
          const done = rest.find(each => typeof each === "function");
          if (typeof done === "function") (done as () => void)();
          return true;
        }
      );
      vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
        say(chunk);
        return true;
      });
      const exits: unknown[] = [];
      vi.spyOn(process, "exit").mockImplementation(code => {
        exits.push(code);
        throw new Exited();
      });
      const wasTerminal = [process.stdin.isTTY, process.stdout.isTTY] as const;
      process.stdin.isTTY = terminal;
      process.stdout.isTTY = terminal;
      // A machine that runs tests may say it is one; a person's terminal doesn't.
      const { CI: ci } = process.env;
      if (terminal) delete process.env.CI;
      const program = createProgram({
        beforeAction: () => loadCliEnvironment(undefined, state.home),
        views: contentViews(
          contentEntities({
            collections: [POSTS, PAPERS, NOTES, NEW],
            singles: SINGLES,
          }),
          CORE_OPERATIONS,
          takenNouns(CORE_OPERATIONS)
        ),
      });
      program.exitOverride();
      try {
        await program.parseAsync(["node", "nextly", ...args]);
      } catch (error) {
        if (!(error instanceof Exited)) throw error;
      } finally {
        [process.stdin.isTTY, process.stdout.isTTY] = wasTerminal;
        if (ci !== undefined) process.env.CI = ci;
        process.exitCode = undefined;
        vi.restoreAllMocks();
      }
      const out = stdout.join("");
      return {
        code: exits[0],
        out,
        errors: stderr.join("\n"),
        document: args.includes("--json")
          ? (JSON.parse(out) as JsonDocument<unknown>)
          : undefined,
      };
    }

    it("lists as one JSON document, under either form, as the person", async () => {
      for (const words of [["posts"], ["content", "posts"]]) {
        const { code, document } = await nextly([
          ...words,
          "list",
          "--limit",
          "1",
          "--sort",
          "title",
          "--json",
        ]);
        expect(code).toBe(0);
        expect(document).toMatchObject({
          schema: "nextly.content.list/1",
          command: [...words, "list"].join(" "),
          operation: "content.list",
          ok: true,
          exitCode: 0,
          actor: { person: "Vi" },
          result: { items: [{ id: ids.Autumn, title: "Autumn" }] },
          // Two of the three: the locked one is neither listed nor counted.
          page: { limit: 1, total: 2, truncated: false },
        });
        expect(document?.page?.next).toEqual(expect.any(String));
        expect(JSON.stringify(document)).not.toContain("the recipe");
      }
    });

    it("is a table at a terminal, with the count and the command for the next page", async () => {
      const args = ["posts", "list", "--limit", "1", "--sort", "title"];
      const { code, out } = await nextly(args, true);
      expect(code).toBe(0);
      const lines = out
        // Its colors aside, which depend on the terminal.
        .replace(/\u001b\[\d+m/g, "")
        .trimEnd()
        .split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0].split(/\s+/)).toEqual([
        "id",
        "title",
        "slug",
        "status",
        "createdAt",
      ]);
      expect(lines[2]).toMatch(
        new RegExp(`^${ids.Autumn}\\s+Autumn\\s+autumn\\s+published\\s+20`)
      );
      expect(lines[3]).toMatch(
        /^1 of 2\. Next page: nextly posts list --limit 1 --sort title --after \S+$/
      );
      // The command it names gives the rest, and says it is the last.
      const next = lines[3].split("nextly ")[1].split(" ");
      const rest = await nextly([...next, "--json"]);
      expect(rest.document).toMatchObject({
        result: { items: [{ id: ids.Spring }] },
        page: { total: 2, next: null },
      });
    });

    it("prints no escape code into a pipe, and a hostile title as words in either", async () => {
      const piped = await nextly(["posts", "list"]);
      expect(piped.out).not.toContain(ESCAPE);
      const shown = await nextly(["posts", "list"], true);
      expect(shown.out).not.toContain(`${ESCAPE}[2J`);
      const one = await nextly(["posts", "get", ids.Spring], true);
      expect(one.out).not.toContain(ESCAPE);
      for (const { out } of [piped, shown]) {
        expect(out).toContain("Spring [2J id: forged");
        expect(out).toContain("2 of 2.");
      }
      expect(
        one.out.split("\n").filter(line => line.startsWith("id:"))
      ).toEqual([`id: ${ids.Spring}`]);
    });

    it("shows one entry by its ID, and a Single by its name", async () => {
      const entry = await nextly(["posts", "get", ids.Autumn, "--json"]);
      expect(entry.document).toMatchObject({
        schema: "nextly.content.get/1",
        command: "posts get",
        operation: "content.get",
        result: { id: ids.Autumn, title: "Autumn", status: "published" },
        page: null,
      });
      expect(entry.document?.result).not.toHaveProperty("secret");
      const single = await nextly(["site-settings", "get", "--json"]);
      expect(single.document).toMatchObject({
        command: "site-settings get",
        result: { tagline: "Good soup" },
      });
      const text = await nextly([
        "site-settings",
        "get",
        "--fields",
        "tagline",
      ]);
      expect(text.out).toBe("tagline: Good soup\n");
    });

    it("shows a collection's and a Single's fields, and no field kept from the person", async () => {
      const { code, document } = await nextly(["posts", "describe", "--json"]);
      expect(code).toBe(0);
      expect(document).toMatchObject({
        schema: "nextly.content.describe/1",
        command: "posts describe",
        operation: "content.describe",
        actor: { person: "Vi" },
        result: { kind: "collection", slug: "posts", publishes: true },
      });
      expect(JSON.stringify(document)).not.toContain("secret");
      const shown = await nextly(["posts", "describe"]);
      expect(shown.out).toMatch(/^Collection posts: /);
      expect(shown.out).toMatch(/^title +text .*filter; sort$/m);
      expect(shown.out).toContain("may be missing");
      // One field, by the word after the command.
      const one = await nextly(["posts", "describe", "title", "--json"]);
      expect(one.document).toMatchObject({
        result: { field: "title", fields: [{ name: "title" }] },
      });
      const kept = await nextly(["posts", "describe", "secret"]);
      expect(kept.code).not.toBe(0);
      const single = await nextly(["site-settings", "describe"]);
      expect(single.out).toMatch(/^tagline +text/m);
    });

    it("creates an entry as a draft and changes it, each ending with its exit code", async () => {
      const typed = (...words: string[]) =>
        nextly(["papers", ...words, "--json"]);
      const made = await typed(
        "create",
        "--data",
        JSON.stringify({ fields: { title: "Soup", body: "On **Munday**." } })
      );
      expect(made.code).toBe(0);
      expect(made.document).toMatchObject({
        schema: "nextly.content.create/1",
        command: "papers create",
        operation: "content.create",
        actor: { person: "Vi" },
        result: { collection: "papers", saved: "draft" },
      });
      const { id, _rev: rev } = made.document?.result as {
        id: string;
        _rev: string;
      };
      const richTextChange = JSON.stringify({
        richText: { body: { edits: [{ find: "Munday", replace: "Monday" }] } },
      });
      const change = ["update", id, "--data", richTextChange];

      // Which revision it was made from isn't said.
      const blind = await typed(...change);
      expect(blind.code).toBe(2);
      expect(blind.document).toMatchObject({
        ok: false,
        exitCode: 2,
        errors: [{ code: "VERSION_REQUIRED" }],
      });
      const wrong = await typed(
        "update",
        id,
        "--rev",
        rev,
        "--data",
        '{"fields":{"short":"too long","nosuch":1}}'
      );
      expect(wrong.code).toBe(1);
      expect(wrong.document?.errors).toMatchObject([
        {
          code: "CONTENT_INPUT_NOT_VALID",
          problems: [{ path: "fields.nosuch" }, { path: "fields.short" }],
        },
      ]);

      const dry = await typed(...change, "--rev", rev, "--dry-run");
      expect(dry.code).toBe(0);
      expect(dry.document).toMatchObject({
        plan: { level: "draft" },
        result: { id, saved: "not yet", changed: ["body"], lost: [] },
      });
      const saved = await typed(...change, "--rev", rev);
      expect(saved.code).toBe(0);
      expect(saved.document).toMatchObject({
        result: { id, saved: "draft", changed: ["body"], lost: [] },
      });
      const now = await typed("get", id, "--draft", "--rich-text", "markdown");
      expect(now.document).toMatchObject({
        result: { title: "Soup", body: "On **Monday**." },
      });
      // From the revision before, it is out of date now.
      const late = await nextly(["papers", ...change, "--rev", rev]);
      expect(late.code).toBe(2);
      expect(late.errors).toContain(
        `This change was made from revision ${rev}`
      );
      const shown = await nextly([
        "papers",
        "create",
        "--data",
        '{"fields":{"title":"Shown"}}',
      ]);
      expect(shown.out).toMatch(
        /^Saved \S+ as a draft\. Visitors don't see it/
      );
    });

    it("saves a field given as a flag, and a rich text from a Markdown file", async () => {
      // In the folder the command runs in: a file of another place isn't read.
      const folder = mkdtempSync(join(process.cwd(), "content-commands-"));
      const file = join(folder, "soup.md");
      writeFileSync(
        file,
        "## Soup\n\n- hot\n- [the menu](https://example.com/menu)\n"
      );
      const typed = (...words: string[]) =>
        nextly(["papers", ...words, "--json"]);
      const made = await typed(
        "create",
        "--title",
        "From flags",
        "--body-file",
        file
      ).finally(() => rmSync(folder, { recursive: true, force: true }));
      expect(made.code, made.errors).toBe(0);
      const { id, _rev: rev } = made.document?.result as {
        id: string;
        _rev: string;
      };
      const read = async () =>
        (await typed("get", id, "--draft", "--rich-text", "markdown")).document
          ?.result as { title: string; body: string; status: string };
      const first = await read();
      expect(first).toMatchObject({ title: "From flags", status: "draft" });
      expect(first.body).toContain("## Soup");
      expect(first.body).toContain("[the menu](https://example.com/menu)");

      // The same flag is the same field in a change, which leaves the rest as it was.
      const changed = await typed("update", id, "--rev", rev, "--title", "Two");
      expect(changed.code, changed.errors).toBe(0);
      expect(changed.document?.result).toMatchObject({
        saved: "draft",
        changed: ["title"],
      });
      expect(await read()).toEqual({
        ...first,
        title: "Two",
        _rev: (changed.document?.result as { _rev: string })._rev,
        updatedAt: expect.anything() as unknown,
      });

      // A status is no field: nothing is saved, as a draft or otherwise.
      const live = await typed(
        "create",
        "--title",
        "Live",
        "--data",
        '{"fields":{"status":"published"}}'
      );
      expect(live.code).toBe(1);
      expect(live.document?.errors).toMatchObject([
        {
          code: "CONTENT_INPUT_NOT_VALID",
          problems: [{ path: "fields.status" }],
        },
      ]);
      const titled = await typed(
        ...["list", "--status", "all", "--where"],
        '{"title":{"equals":"Live"}}'
      );
      expect(titled.document?.page).toMatchObject({ total: 0 });
    });

    it("shows a person at the terminal which text would go for good, and asks", async () => {
      const get = async () =>
        (await nextly(["notes", "get", ids.Note, "--draft", "--json"], true))
          .document?.result as { body: unknown; _rev: string };
      const before = await get();
      const whole = [
        ...["notes", "update", ids.Note, "--rev", before._rev, "--json"],
        ...["--data", '{"fields":{"body":"New."}}', "--replace-for-good"],
      ];
      // The field, and enough of the text to know it by, with nothing in it that acts on a terminal.
      const OLD =
        /fields\.body: A draft somebody left waiting .* It says now: ## Old Left waiting with a .*red.* bell\./;
      state.asked = [];

      // Into a pipe there is nobody to ask.
      const piped = await nextly(whole);
      expect(piped.code).toBe(2);
      expect(piped.document?.errors).toMatchObject([
        { code: "CONTENT_FOR_GOOD_NEEDS_PERSON" },
      ]);
      const dry = await nextly([...whole, "--dry-run"], true);
      expect(dry.code).toBe(0);
      expect(dry.document?.plan?.steps.join("\n")).toMatch(OLD);
      // `--yes` answers no question here, this one least of all: the run ends before it.
      state.types = "y";
      // Nor is a coding tool that says it runs the command asked, whatever terminal it has.
      state.runBy = "agent";
      const agents = await nextly(whole, true);
      state.runBy = "person";
      expect(agents.code).toBe(2);
      expect(agents.document?.errors).toMatchObject([
        { code: "CONTENT_FOR_GOOD_NEEDS_PERSON" },
      ]);
      const ended = await nextly([...whole, "--yes"], true);
      expect(ended.code).toBe(2);
      expect(JSON.stringify(ended.document?.errors)).toContain(
        "is answered at the terminal alone, never by --yes"
      );
      expect(state.asked).toEqual([]);

      for (const [types, code, codes] of [
        ["n", 2, ["OPERATION_NOT_CONFIRMED"]],
        ["", 2, ["OPERATION_NOT_CONFIRMED"]],
        [null, 2, ["OPERATION_NOT_CONFIRMED"]],
        [INTERRUPTED, 130, []],
      ] as const) {
        state.types = types;
        state.asked = [];
        const answered = await nextly(whole, true);
        const { document, errors } = answered;
        expect(answered.code, String(types)).toBe(code);
        expect(document?.errors.map(error => error.code)).toEqual(codes);
        expect(document?.declined).toBe(code === 2);
        expect(state.asked).toEqual(["Write over this text for good? [y/N]"]);
        expect(errors).toMatch(OLD);
        expect(errors).not.toContain(`${ESCAPE}[31m`);
        expect(errors).not.toContain("\u0007");
      }
      expect(await get()).toEqual(before);

      state.types = "y";
      state.asked = [];
      expect((await nextly(whole, true)).code).toBe(0);
      expect(state.asked).toHaveLength(1);
      expect(JSON.stringify((await get()).body)).toContain("New.");
    });

    it("ends alike for an entry that isn't there and one the person may not read", async () => {
      const ends = [];
      for (const id of [ids.Locked, "no-such-entry"]) {
        const { code, document } = await nextly(["posts", "get", id, "--json"]);
        const text = await nextly(["posts", "get", id]);
        ends.push(
          JSON.stringify({ code, document, text: text.code, out: text.out })
        );
      }
      expect(ends[0]).toBe(ends[1]);
      expect(JSON.parse(ends[0])).toMatchObject({
        code: 1,
        text: 1,
        out: "",
        document: {
          ok: false,
          result: null,
          errors: [
            {
              code: "INPUT_REFUSED",
              message: "`posts` has no entry with this ID that you may read.",
            },
          ],
        },
      });
    });

    it("returns the fields named, and refuses none and one that is no field", async () => {
      const known = await nextly([
        "posts",
        "list",
        "--fields",
        "title",
        "--sort",
        "title",
        "--json",
      ]);
      expect(known.document?.result).toMatchObject({
        items: [{ title: "Autumn" }, { title: expect.stringContaining("Spr") }],
      });
      expect(
        (known.document?.result as { items: object[] }).items.map(Object.keys)
      ).toEqual([["title"], ["title"]]);

      const none = await nextly(["posts", "list", "--fields", "", "--json"]);
      expect(none.code).toBe(1);
      expect(none.document?.errors[0].message).toContain("fields");

      const messages = [];
      for (const name of ["nosuch", "secret"]) {
        const refused = await nextly([
          "posts",
          "list",
          "--fields",
          `title,${name}`,
          "--json",
        ]);
        expect(refused.code).toBe(1);
        messages.push(
          JSON.stringify(refused.document?.errors).replaceAll(name, "<name>")
        );
      }
      expect(messages[0]).toBe(messages[1]);
      expect(messages[0]).toContain("`<name>` is not a field of `posts`");
    });

    it("changes nothing, a new collection in the configuration and an unopened Single included", async () => {
      useDatabase(dialect);
      const stored = async () => {
        const adapter = await connect();
        try {
          return JSON.stringify([
            await adapter.executeQuery(
              "SELECT * FROM dynamic_collections ORDER BY slug"
            ),
            await adapter.executeQuery(
              "SELECT * FROM dynamic_singles ORDER BY slug"
            ),
          ]);
        } finally {
          await adapter.disconnect();
        }
      };
      const before = await stored();
      const probe = await connect();
      const recorder = await recordStatements(probe, dialect);
      await probe.disconnect();
      try {
        expect((await nextly(["posts", "list", "--status", "all"])).code).toBe(
          0
        );
        expect((await nextly(["posts", "get", ids.Autumn])).code).toBe(0);
        expect((await nextly(["footer", "get"])).code).toBe(1);
        // The instrument saw the reads.
        expect(
          recorder.statements.some(each => each.includes("ccr_posts"))
        ).toBe(true);
        expect(recorder.statements.filter(each => WRITES.test(each))).toEqual(
          []
        );
      } finally {
        recorder.uninstall();
      }
      expect(await stored()).toBe(before);
    });
  }
);
