/**
 * A listed operation runs as a `nextly` command end to end, on every configured dialect: the
 * program builds the command from the list, and a run goes from the typed flags to the operation's
 * input, its check, the command line's gate (which settles the person at the first connection),
 * the run path's permission check and plan, and the operation's own code, through the Direct API
 * booted on that connection. Run through `createProgram` and `parseAsync`, as a shell runs it, on
 * a database of the test's own that only the command's own connection reaches.
 *
 * - a list, a create from field flags and from `--data`, and a change: each its one JSON
 *   document, on the local door, acting as the chosen person, and the database changed; the
 *   change writes exactly one operation-run row to the Activity log, and a dry run none;
 * - as text, where a program or a file takes standard output: a read, a change and a dry run each
 *   leave their own lines alone on it, with what the site's plugin prints as it starts on
 *   standard error; at a terminal the plugin's line stays on standard output (the control);
 * - a dry run of the change: its plan, the operation's `run` never called, and not one statement
 *   that writes, from the first connection to the last: the start is plan-only, so even with a
 *   newly configured collection and a changed workflow it creates no table and withdraws no
 *   approval; a plain read starts the same way, and writes nothing either; the change run for
 *   real, a full start in the same setup, does both (the control), and a run refused for the
 *   person's permission is refused before the site starts, so it does neither;
 * - an editor lacking `update-settings`: refused, exit 2, the permission named, the operation's
 *   code never called and nothing changed; their own permission still runs (the control);
 * - input the schema refuses: exit 1, nothing called;
 * - a dry run's database, and a plain read's, opened read-only: one that is not there is refused,
 *   exit 1, with no file or folder made for it;
 * - the command line's own gate refusing the run (no administrator yet, for work on the site's
 *   data): exit 2, its code in the one JSON document, nothing called;
 * - the default program builds its commands from core's list;
 * - once connected, a run names the environment its database is stamped with, on a line of its
 *   own and in the document, with `HELD` and `held: true` where the run's settings disagree with
 *   the stamp, as a site started with them would be held;
 * - a database stamped production, reached at a local address (127.0.0.1 for a server), refuses
 *   a critical run and one that removes data, exit 2, naming the stamp and the leave, their code
 *   never called; reads and ordinary writes still run; `--production-database` runs the critical
 *   one; a database stamped local, or with no stamp (none in its record, or no record at all),
 *   runs it as before; a stamp whose read throws is unknown, and refuses the critical run, naming
 *   that it couldn't be read.
 *
 * Core's list is empty, so the operations are the run path's fixtures, handed to the program
 * through its one test option and, for the last case, put in core's list.
 *
 * What separates a correct wiring from a plausible broken one: commands built but run outside
 * the run path (no actor in the document, no permission check, the editor's refused run goes
 * ahead), the person taken from somewhere other than the gate (the actor is not the chosen
 * person), a dry run reaching the operation's `run` or writing while it boots, flags that never
 * reach the input (the create fails its schema), and a default program wired to another list.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { recordStatements } from "../../__tests__/helpers/record-statements";
import { defineConfig } from "../../collections/config/define-config";
import { defineCollection, text } from "../../config";
import { createAdapter } from "../../database/factory";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { writeFirstStamp } from "../../domains/environments/stamp/store";
import { MetaService } from "../../domains/meta/services/meta-service";
import {
  giveRole,
  partOf,
  person,
  stateOf,
  versionOf,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
  localFixtures,
  type LocalFixtures,
} from "../../operations/__tests__/local-door-fixtures";
import { reviewWorkflow } from "../../domains/workflows/preset";
import { takeWorkflowStep } from "../../domains/workflows/steps";
import type { Workflow } from "../../domains/workflows/types";
import { writeOperation } from "../../operations/__tests__/fixtures";
import { spiesOf } from "../../operations/__tests__/run-fixtures";
import type { OperationDefinition } from "../../operations/definition";
import { definePlugin } from "../../plugins/define-plugin";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";
import { loadCliEnvironment } from "../environment";
import {
  databaseIn,
  ownerKey,
  writeOwnerChoice,
} from "../local-owner/choice-store";
import { createProgram } from "../program";
import type { JsonDocument } from "../render/json-document";

import { account, makeSuperAdmin, minute } from "./helpers/local-people";

/** The configuration the commands load, the folders they use, and core's list as a test sets it. */
const state = vi.hoisted(() => ({
  config: undefined as unknown,
  home: "",
  owners: "",
  core: [] as unknown[],
  /** The mode the commands run in (`--mode`); the environment's own unless set. */
  mode: undefined as string | undefined,
  /** How many of the next reads of the site's record throw, as a query that errors does. */
  stampReadsThatThrow: 0,
}));

// The site's record as stored, but for a read a test makes throw: the first read a run makes is
// the runner's own, of its database's stamp.
vi.mock("../../domains/environments/stamp/store", async importOriginal => {
  const original =
    await importOriginal<
      typeof import("../../domains/environments/stamp/store")
    >();
  return {
    ...original,
    readSiteRecord: (...args: Parameters<typeof original.readSiteRecord>) => {
      if (state.stampReadsThatThrow > 0) {
        state.stampReadsThatThrow -= 1;
        return Promise.reject(new Error("the stamp's query failed"));
      }
      return original.readSiteRecord(...args);
    },
  };
});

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

// Core's list, as the default program reads it: empty unless a test puts operations in it.
vi.mock("../../operations/core", () => ({
  get CORE_OPERATIONS() {
    return state.core;
  },
}));

// A run reaches the program's telemetry hook; nothing here is reported. Every run is a person's.
vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: "person" }),
}));

// Not in a deploy pipeline, whatever machine runs the test.
vi.mock("@nextlyhq/telemetry/ci", () => ({ detectIsCi: () => false }));

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A statement that changes something, as its caller wrote it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

/** Whether a statement was sent while the operation's plan ran, as the recorder reads it. */
const planning = new AsyncLocalStorage<true>();

let dropDatabase: (() => Promise<void>) | undefined;

beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), "nextly-operation-command-"));
  state.owners = join(state.home, "settings", "local-owners");
  state.config = defineConfig({ collections: FIXTURE_COLLECTIONS });
  state.core = [];
  state.mode = undefined;
  state.stampReadsThatThrow = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  _resetEnvCache();
  await dropDatabase?.();
  dropDatabase = undefined;
  rmSync(state.home, { recursive: true, force: true });
});

/** The database the commands reach: a new one of the test's own, as a URL. */
async function databaseFor(dialect: TestDialect): Promise<string> {
  if (dialect === "sqlite") return `file:${join(state.home, "site.db")}`;
  const scratch = await createScratchDatabase(dialect, "nextly_op_command");
  dropDatabase = scratch.drop;
  return scratch.url;
}

/**
 * The site on `dialect`: migrated, with Ada, a super-admin; Ed, an editor who may read and
 * update the posts and nothing more; and one post, "Spring menu", as a draft. Set up through a
 * boot of its own, then shut down, so the commands boot the site themselves on their own
 * connection. Answers the post's ID.
 */
async function install(
  dialect: TestDialect,
  {
    people = true,
    also = [],
    seed,
  }: {
    people?: boolean;
    /** Collections the site was set up with beside the fixtures'. */
    also?: readonly ReturnType<typeof defineCollection>[];
    /** More set up on the booted site, before it is shut down. */
    seed?: (n: TestNextly) => Promise<void>;
  } = {}
): Promise<{ postId: string }> {
  const url = await databaseFor(dialect);
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv(
    "NEXTLY_SECRET",
    process.env.NEXTLY_SECRET ??
      "test-secret-must-be-at-least-32-characters-long!!"
  );
  _resetEnvCache();
  const n = await createTestNextly({
    collections: [...FIXTURE_COLLECTIONS, ...also],
    adapter: await createAdapter({ type: dialect, url } as Parameters<
      typeof createAdapter
    >[0]),
  });
  try {
    if (!people) {
      const post = await n.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title: "Spring menu", state: "draft" },
      });
      return { postId: String((post.item as { id: unknown }).id) };
    }
    await account(n, "ada", "Ada", minute(1));
    await makeSuperAdmin(n, "ada");
    await account(n, "ed", "Ed", minute(2));
    await giveRole(
      n,
      "ed",
      await role(n, "editor", [
        ["read", FIXTURE_POSTS],
        ["update", FIXTURE_POSTS],
      ])
    );
    const post = await n.nextly.create({
      collection: FIXTURE_POSTS,
      data: { title: "Spring menu", state: "draft" },
    });
    await seed?.(n);
    return { postId: String((post.item as { id: unknown }).id) };
  } finally {
    await n.destroy();
    // The harness puts back the environment it found; the commands read this one.
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
  }
}

/** Chooses `userId` as the person the command line acts as here, as `nextly whoami --set` does. */
async function choose(userId: "ada" | "ed"): Promise<void> {
  const folder = process.cwd();
  await writeOwnerChoice(
    state.owners,
    await ownerKey(folder, databaseIn(folder)),
    { userId, email: `${userId}@example.test` }
  );
}

/** What a run printed, and how it ended. */
interface Ran {
  code: number;
  out: string;
  /** What reached standard output, alone. */
  stdout: string;
  /** The one JSON document on standard output, under `--json`. */
  document: JsonDocument<unknown> | undefined;
}

/**
 * `nextly <args>` through `program` (the program with `operations` built onto it, or the
 * default one): its exit code, what it printed and its JSON document.
 */
async function nextly(
  args: string[],
  operations?: readonly OperationDefinition[]
): Promise<Ran> {
  const printed: string[] = [];
  const stdout: string[] = [];
  const keep = (...parts: unknown[]) => {
    printed.push(parts.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(process.stdout, "write").mockImplementation(
    (chunk: unknown, ...rest: unknown[]) => {
      stdout.push(String(chunk));
      // A write waited on is told it is done.
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    }
  );
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    keep(chunk);
    return true;
  });
  // The first exit ends a real process, whatever a command's own catch would do with the throw
  // that stands in for it here.
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    beforeAction: () => loadCliEnvironment(state.mode, state.home),
    ...(operations === undefined ? {} : { operations }),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", ...args]);
    code = typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = exits[0] ?? 0;
  } finally {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  }
  const written = stdout.join("").trim();
  return {
    code,
    out: [...printed, written].join("\n"),
    stdout: written,
    document:
      args.includes("--json") && written.length > 0
        ? (JSON.parse(written) as JsonDocument<unknown>)
        : undefined,
  };
}

/**
 * Stamps the commands' database `environment`, or takes its stamp away (`null`), whatever the
 * set-up's boot wrote: the site's record written directly, under the stamp store's own key,
 * since the store itself never changes a stamp that is there.
 */
async function stampAs(
  dialect: TestDialect,
  environment: SiteEnvironment | null
): Promise<void> {
  const adapter = await ownConnection(dialect);
  try {
    await new MetaService(adapter, consoleLogger).upsert("site.stamp", {
      v: 1,
      stamp:
        environment === null
          ? null
          : {
              environment,
              environmentSource: "config",
              siteId: null,
              stampedAt: "2026-12-01T00:00:00.000Z",
              stampedBy: "start",
              hostProject: null,
              storageFingerprint: null,
              databaseFingerprint: null,
              adoptedFrom: null,
            },
      developmentMark: null,
    });
  } finally {
    await adapter.disconnect();
  }
}

/** Takes the site's record away from the commands' database: no stamp, as a new database has. */
async function withoutRecord(dialect: TestDialect): Promise<void> {
  const adapter = await ownConnection(dialect);
  try {
    await new MetaService(adapter, consoleLogger).delete("site.stamp");
  } finally {
    await adapter.disconnect();
  }
}

/** A connection of the test's own to the commands' database. */
async function ownConnection(dialect: TestDialect): Promise<DrizzleAdapter> {
  return (await createAdapter({
    type: dialect,
    url: process.env.DATABASE_URL,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
}

/** The posts as stored, read through a connection of the test's own. */
async function posts(
  dialect: TestDialect
): Promise<{ title: unknown; state: unknown }[]> {
  const adapter = await ownConnection(dialect);
  try {
    const rows = await adapter.executeQuery<{ title: unknown; state: unknown }>(
      "SELECT title, state FROM dc_opld_fixture_posts"
    );
    return rows
      .map(row => ({ title: row.title, state: row.state }))
      .sort((a, b) => String(a.title).localeCompare(String(b.title)));
  } finally {
    await adapter.disconnect();
  }
}

/** How many operation-run rows the Activity log holds, read through a connection of the test's own. */
async function operationRunRows(dialect: TestDialect): Promise<number> {
  const adapter = await ownConnection(dialect);
  try {
    const rows = await adapter.executeQuery<{ id: unknown }>(
      "SELECT id FROM activity_log WHERE collection = 'operation-runs'"
    );
    return rows.length;
  } finally {
    await adapter.disconnect();
  }
}

/**
 * A recorder of every statement the dialect's driver is handed, by any connection: installed on
 * the driver through a connection of the test's own, which is closed at once, so what it records
 * is the command's.
 */
async function recorderFor(dialect: TestDialect) {
  const probe = await ownConnection(dialect);
  try {
    return await recordStatements(probe, dialect, {
      context: () => planning.getStore() === true,
    });
  } finally {
    await probe.disconnect();
  }
}

/** A collection under review by `workflow`, this file's own table. */
const reviewed = (workflow: Workflow) =>
  defineCollection({
    slug: "opc-reviewed",
    dbName: "opc_reviewed",
    status: true,
    versions: { drafts: true },
    workflow,
    fields: [text({ name: "title" })],
  });

/** A collection the site was never set up with: the next full start creates its table. */
const NOTES = defineCollection({
  slug: "opc-notes",
  dbName: "opc_notes",
  fields: [text({ name: "title" })],
});

/** The workflows: `echo` has `desk`'s definition under another slug, which withdraws approvals. */
const DESK = reviewWorkflow({ slug: "desk" });
const ECHO = reviewWorkflow({ slug: "echo" });

/** A draft of the reviewed collection, submitted and approved by Rita; its ID. */
async function approvedDraft(n: TestNextly): Promise<string> {
  const rita = await person(n, "rita", [["approve", "opc-reviewed"]]);
  const created = await n.nextly.create({
    collection: "opc-reviewed",
    data: { title: "Draft" },
    overrideAccess: true,
  });
  const id = String((created.item as { id: unknown }).id);
  for (const [step, caller] of [
    ["submit", { kind: "system" }],
    ["approve", rita],
  ] as const) {
    const current = await stateOf(n, partOf("opc-reviewed", id, null));
    await takeWorkflowStep(n.adapter, {
      document: {
        scopeKind: "collection",
        scopeSlug: "opc-reviewed",
        entryId: id,
      },
      step,
      parts: [null],
      seen: [
        {
          part: null,
          revision: current?.revision ?? 0,
          version: await versionOf(n, "opc-reviewed", id, null),
        },
      ],
      caller,
    });
  }
  return id;
}

/** The review state of the approved draft, and whether the new collection's table exists. */
async function startEffects(
  dialect: TestDialect,
  id: string
): Promise<{ approved: boolean; notesTable: boolean }> {
  const adapter = await ownConnection(dialect);
  try {
    const states = await adapter.executeQuery<{ approved_by: unknown }>(
      `SELECT approved_by FROM nextly_review_states WHERE scope_slug = 'opc-reviewed' AND entry_id = '${id}'`
    );
    return {
      approved: states.length === 1 && states[0]?.approved_by !== null,
      notesTable: await adapter.tableExists("dc_opc_notes"),
    };
  } finally {
    await adapter.disconnect();
  }
}

describe.each(getConfiguredTestDialects())(
  "a listed operation run as a command (%s)",
  (dialect: TestDialect) => {
    let fixtures: LocalFixtures;
    let operations: OperationDefinition[];

    beforeEach(() => {
      fixtures = localFixtures();
      operations = Object.values(fixtures);
    });

    it("runs a list, a create from its flags and a change, as the chosen person on the local door", async () => {
      const { postId } = await install(dialect);
      await choose("ada");

      const listed = await nextly(
        ["fixture-posts", "list", "--json"],
        operations
      );
      expect(listed.code, listed.out).toBe(0);
      expect(listed.document).toMatchObject({
        schema: "nextly.fixture-posts.list/1",
        command: "fixture-posts list",
        operation: "fixture-posts.list",
        ok: true,
        exitCode: 0,
        target: { door: "local", place: "local" },
        actor: { person: "Ada" },
        result: { items: [{ title: "Spring menu", state: "draft" }] },
        errors: [],
      });

      const created = await nextly(
        ["fixture-posts", "create", "--title", "Summer", "--json"],
        operations
      );
      expect(created.code, created.out).toBe(0);
      expect(created.document).toMatchObject({
        operation: "fixture-posts.create",
        actor: { person: "Ada" },
        result: { title: "Summer" },
        plan: { level: "draft", steps: ['Create "Summer"'] },
      });

      const fromData = await nextly(
        ["fixture-posts", "create", "--data", '{"title":"Autumn"}', "--json"],
        operations
      );
      expect(fromData.code, fromData.out).toBe(0);
      expect(fromData.document).toMatchObject({ result: { title: "Autumn" } });

      // The list (a read) and the drafts before it record no run; the change is the first.
      const runsBefore = await operationRunRows(dialect);
      const featured = await nextly(
        ["fixture-posts", "feature", "--id", postId, "--json"],
        operations
      );
      // The change records exactly one run in the Activity log.
      expect((await operationRunRows(dialect)) - runsBefore).toBe(1);
      expect(featured.code, featured.out).toBe(0);
      expect(featured.document).toMatchObject({
        result: { state: "featured" },
        plan: { level: "change" },
      });

      expect(await posts(dialect)).toEqual([
        { title: "Autumn", state: null },
        { title: "Spring menu", state: "featured" },
        { title: "Summer", state: null },
      ]);
    });

    it("leaves its text alone on standard output a program takes, whatever the starting site prints", async () => {
      const { postId } = await install(dialect);
      await choose("ada");
      const LOUD = "LOUD PLUGIN STARTED";
      state.config = defineConfig({
        collections: FIXTURE_COLLECTIONS,
        plugins: [
          definePlugin({
            name: "loud",
            version: "1.0.0",
            nextly: "*",
            init: async () => {
              process.stdout.write(`${LOUD}\n`);
            },
          }),
        ],
      });
      const was = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
      const onTerminal = (isTerminal: boolean) =>
        Object.defineProperty(process.stdout, "isTTY", {
          value: isTerminal,
          configurable: true,
        });
      onTestFinished(() => {
        if (was === undefined) Reflect.deleteProperty(process.stdout, "isTTY");
        else Object.defineProperty(process.stdout, "isTTY", was);
      });

      const read = ["fixture-posts", "list"];
      const change = ["fixture-posts", "feature", "--id", postId];
      onTerminal(true);
      const shown = await nextly(read, operations);
      expect(shown.code, shown.out).toBe(0);
      expect(shown.stdout).toContain(LOUD);

      onTerminal(false);
      const listed = JSON.stringify(
        { items: [{ title: "Spring menu", state: "draft" }] },
        null,
        2
      );
      const featured = JSON.stringify(
        { title: "Spring menu", state: "featured" },
        null,
        2
      );
      for (const { args, lines } of [
        { args: read, lines: listed },
        {
          args: [...change, "--dry-run"],
          lines: expect.stringMatching(
            /^Dry run: nothing was changed\.\nPlan \S+ · level change\n {2}- Feature "Spring menu"$/
          ) as unknown,
        },
        { args: change, lines: featured },
      ]) {
        const ran = await nextly(args, operations);
        expect(ran.code, ran.out).toBe(0);
        // The site did start and print: its line is on standard error.
        expect(ran.out, args.join(" ")).toContain(LOUD);
        expect(ran.stdout, args.join(" ")).toEqual(lines);
      }
    });

    it("names the environment its database is stamped with, HELD where its settings disagree", async () => {
      await install(dialect);
      await choose("ada");
      // The stamp the boot wrote, or a staging one where it wrote none.
      const adapter = await ownConnection(dialect);
      let stamped: SiteEnvironment;
      try {
        const found = await writeFirstStamp(
          new MetaService(adapter, consoleLogger),
          {
            environment: "staging",
            environmentSource: "config",
            siteId: null,
            stampedAt: "2026-12-01T00:00:00.000Z",
            stampedBy: "start",
            hostProject: null,
            storageFingerprint: null,
            databaseFingerprint: null,
            adoptedFrom: null,
          }
        );
        if (found.kind !== "present" || found.record.stamp === null) {
          throw new Error("no stamp stored");
        }
        stamped = found.record.stamp.environment;
      } finally {
        await adapter.disconnect();
      }
      const other: SiteEnvironment =
        stamped === "staging" ? "production" : "staging";
      const line = `● ${stamped.toUpperCase()} · this database's environment stamp`;

      vi.stubEnv("NEXTLY_ENV", stamped);
      const agrees = await nextly(
        ["fixture-posts", "list", "--json"],
        operations
      );
      expect(agrees.code, agrees.out).toBe(0);
      expect(agrees.out.split("\n")).toContain(line);
      expect(agrees.document).toMatchObject({
        environment: stamped,
        held: false,
      });

      vi.stubEnv("NEXTLY_ENV", other);
      const differs = await nextly(
        ["fixture-posts", "list", "--json"],
        operations
      );
      expect(differs.code, differs.out).toBe(0);
      expect(differs.out.split("\n")).toContain(
        `● ${stamped.toUpperCase()} HELD · this database's environment stamp`
      );
      expect(differs.document).toMatchObject({
        environment: stamped,
        held: true,
      });
    });

    it("refuses a critical or data-losing run on a database stamped production at a local address, without the run's leave", async () => {
      const { postId } = await install(dialect);
      await choose("ada");
      // A server's database reached at 127.0.0.1, as a tunnel or a proxy reaches production's.
      if (dialect !== "sqlite") {
        vi.stubEnv(
          "DATABASE_URL",
          (process.env.DATABASE_URL ?? "").replace("@localhost:", "@127.0.0.1:")
        );
        _resetEnvCache();
        expect(process.env.DATABASE_URL).toContain("@127.0.0.1:");
      }
      const purge = writeOperation({
        id: `${FIXTURE_POSTS}.purge`,
        command: [FIXTURE_POSTS, "purge"],
        summary: "Purge the posts",
        level: "critical",
        permission: { kind: "permission", name: `delete-${FIXTURE_POSTS}` },
        run: vi.fn(() => Promise.resolve({ id: "purged" })),
      });
      const wipe = writeOperation({
        id: `${FIXTURE_POSTS}.wipe`,
        command: [FIXTURE_POSTS, "wipe"],
        summary: "Wipe a post",
        level: "change",
        effects: {
          destroys: true,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
        permission: { kind: "permission", name: `delete-${FIXTURE_POSTS}` },
        run: vi.fn(() => Promise.resolve({ id: "wiped" })),
      });
      const withRisky = [...operations, purge, wipe];
      const run = (args: string[]) => nextly([...args, "--json"], withRisky);

      await stampAs(dialect, "production");
      for (const words of [
        [FIXTURE_POSTS, "purge", "--id", postId],
        [FIXTURE_POSTS, "wipe", "--id", postId],
      ]) {
        const refused = await run(words);
        expect(refused.code, refused.out).toBe(2);
        expect(refused.document?.errors).toMatchObject([
          { code: "PRODUCTION_DATABASE_REFUSED" },
        ]);
        expect(refused.out).toContain("This database is stamped production");
        expect(refused.out).toContain("--production-database");
      }
      expect(purge.run).not.toHaveBeenCalled();
      expect(wipe.run).not.toHaveBeenCalled();

      // A read and an ordinary write still run on it.
      const listed = await run([FIXTURE_POSTS, "list"]);
      expect(listed.code, listed.out).toBe(0);
      const featured = await run([FIXTURE_POSTS, "feature", "--id", postId]);
      expect(featured.code, featured.out).toBe(0);

      // This one run's leave runs the critical one.
      const leave = await run([
        FIXTURE_POSTS,
        "purge",
        "--id",
        postId,
        "--production-database",
      ]);
      expect(leave.code, leave.out).toBe(0);
      expect(purge.run).toHaveBeenCalledTimes(1);

      // Stamped local, or carrying no stamp, it runs as before.
      for (const stamp of ["local", null] as const) {
        await stampAs(dialect, stamp);
        const ran = await run([FIXTURE_POSTS, "purge", "--id", postId]);
        expect(ran.code, `${String(stamp)}: ${ran.out}`).toBe(0);
      }
      // No record of the site at all: no stamp, so it runs as before.
      await withoutRecord(dialect);
      const unrecorded = await run([FIXTURE_POSTS, "purge", "--id", postId]);
      expect(unrecorded.code, unrecorded.out).toBe(0);
      expect(purge.run).toHaveBeenCalledTimes(4);

      // A read of the stamp that throws: unknown, never taken for none, so it refuses.
      state.stampReadsThatThrow = 1;
      const unread = await run([FIXTURE_POSTS, "purge", "--id", postId]);
      expect(state.stampReadsThatThrow).toBe(0);
      expect(unread.code, unread.out).toBe(2);
      expect(unread.document?.errors).toMatchObject([
        { code: "PRODUCTION_DATABASE_REFUSED" },
      ]);
      expect(unread.out).toContain("environment stamp couldn't be read");
      expect(purge.run).toHaveBeenCalledTimes(4);
    });

    it("answers a dry run with the plan, writing nothing from its first connection to its last", async () => {
      const { postId } = await install(dialect);
      await choose("ada");

      // The operation's plan, run as the recorder's "planning": the spy still sees every call.
      const plan = fixtures.feature.plan;
      const withPlanning = operations.map(op =>
        op === fixtures.feature && plan !== undefined
          ? {
              ...op,
              plan: (...args: Parameters<typeof plan>) =>
                planning.run(true, () => plan(...args)),
            }
          : op
      );
      const recorder = await recorderFor(dialect);
      let dry: Ran;
      try {
        dry = await nextly(
          ["fixture-posts", "feature", "--id", postId, "--dry-run", "--json"],
          withPlanning
        );
      } finally {
        recorder.uninstall();
      }

      expect(dry.code, dry.out).toBe(0);
      // A dry run records no run in the Activity log.
      expect(await operationRunRows(dialect)).toBe(0);
      expect(dry.document).toMatchObject({
        operation: "fixture-posts.feature",
        ok: true,
        actor: { person: "Ada" },
        result: null,
        plan: { level: "change", steps: ['Feature "Spring menu"'] },
      });
      expect(dry.document?.plan?.fingerprint).toMatch(/^sha256:/);
      expect(spiesOf(fixtures.feature).plan).toHaveBeenCalledTimes(1);
      expect(spiesOf(fixtures.feature).run).not.toHaveBeenCalled();
      const writes = recorder.calls.filter(call => WRITES.test(call.text));
      // The instrument saw the plan: its read of the post was recorded as the plan's.
      expect(
        recorder.calls.some(
          call => /opld_fixture_posts/.test(call.text) && call.context === true
        )
      ).toBe(true);
      // Nothing the operation reads or plans on is written, by anything in the run.
      expect(
        writes
          .filter(call => /opld_fixture_posts/.test(call.text))
          .map(call => call.text)
      ).toEqual([]);
      // And nothing is written at all: the plan reads only, and the start before it is
      // plan-only, so it takes no lock and syncs nothing.
      expect(writes.map(call => call.text)).toEqual([]);
      expect(await posts(dialect)).toEqual([
        { title: "Spring menu", state: "draft" },
      ]);
    });

    /**
     * The site as it was set up, with a draft approved under `desk`; the configuration the
     * commands load now attaches the reviewed collection to `echo`, which withdraws the approval
     * at a full start, and adds a collection whose table a full start creates.
     */
    async function changedSince(): Promise<{
      postId: string;
      reviewedId: string;
    }> {
      let reviewedId = "";
      const { postId } = await install(dialect, {
        also: [reviewed(DESK)],
        seed: async n => {
          reviewedId = await approvedDraft(n);
        },
      });
      await choose("ada");
      state.config = defineConfig({
        collections: [...FIXTURE_COLLECTIONS, reviewed(ECHO), NOTES],
      });
      // In development, where a full start syncs the schema and applies it.
      state.mode = "development";
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: true,
        notesTable: false,
      });
      return { postId, reviewedId };
    }

    it("starts a dry run plan-only: a new collection and a changed workflow, and not one write", async () => {
      const { postId, reviewedId } = await changedSince();

      const recorder = await recorderFor(dialect);
      let dry: Ran;
      try {
        dry = await nextly(
          ["fixture-posts", "feature", "--id", postId, "--dry-run", "--json"],
          operations
        );
      } finally {
        recorder.uninstall();
      }

      expect(dry.code, dry.out).toBe(0);
      expect(dry.document).toMatchObject({
        ok: true,
        plan: { level: "change", steps: ['Feature "Spring menu"'] },
      });
      // Run in development, as the run's own line says.
      expect(dry.out).toMatch(/\(development;/);
      // The instrument saw the run: the start's reads and the plan's.
      expect(
        recorder.statements.some(text => /opld_fixture_posts/.test(text))
      ).toBe(true);
      expect(recorder.statements.filter(text => WRITES.test(text))).toEqual([]);
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: true,
        notesTable: false,
      });
    });

    it("starts a run the production stamp may refuse plan-only: refused, it syncs no schema and follows up no workflow", async () => {
      const { postId, reviewedId } = await changedSince();
      await stampAs(dialect, "production");
      const purge = writeOperation({
        id: `${FIXTURE_POSTS}.purge`,
        command: [FIXTURE_POSTS, "purge"],
        summary: "Purge the posts",
        level: "critical",
        permission: { kind: "permission", name: `delete-${FIXTURE_POSTS}` },
        run: vi.fn(() => Promise.resolve({ id: "purged" })),
      });
      const withPurge = [...operations, purge];

      const refused = await nextly(
        [FIXTURE_POSTS, "purge", "--id", postId, "--json"],
        withPurge
      );
      expect(refused.code, refused.out).toBe(2);
      expect(refused.document?.errors).toMatchObject([
        { code: "PRODUCTION_DATABASE_REFUSED" },
      ]);
      expect(purge.run).not.toHaveBeenCalled();
      // The local configuration's new collection got no table, and the changed workflow withdrew
      // no approval: the start made none of its writes before the refusal.
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: true,
        notesTable: false,
      });

      // The control: with this run's leave, the run goes ahead from a full start, which syncs the
      // schema and follows up the workflows.
      const leave = await nextly(
        [
          FIXTURE_POSTS,
          "purge",
          "--id",
          postId,
          "--production-database",
          "--json",
        ],
        withPurge
      );
      expect(leave.code, leave.out).toBe(0);
      expect(purge.run).toHaveBeenCalledTimes(1);
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: false,
        notesTable: true,
      });
    });

    it("refuses an editor before the site starts: the refused run syncs nothing", async () => {
      const { reviewedId } = await changedSince();
      await choose("ed");

      const refused = await nextly(
        ["fixture-settings", "set", "--title", "Corner", "--json"],
        operations
      );

      expect(refused.code, refused.out).toBe(2);
      expect(refused.document).toMatchObject({
        errors: [{ code: "ACTING_PERSON_NOT_PERMITTED" }],
      });
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: true,
        notesTable: false,
      });
    });

    it("starts a plain read plan-only: it changes nothing, its start included", async () => {
      const { reviewedId } = await changedSince();

      const recorder = await recorderFor(dialect);
      let listed: Ran;
      try {
        listed = await nextly(["fixture-posts", "list", "--json"], operations);
      } finally {
        recorder.uninstall();
      }

      expect(listed.code, listed.out).toBe(0);
      expect(listed.out).toMatch(/\(development;/);
      // The instrument saw the run: the start's reads and the list's.
      expect(
        recorder.statements.some(text => /opld_fixture_posts/.test(text))
      ).toBe(true);
      expect(recorder.statements.filter(text => WRITES.test(text))).toEqual([]);
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: true,
        notesTable: false,
      });
    });

    it("still syncs at a full start in the same setup (the control)", async () => {
      const { postId, reviewedId } = await changedSince();

      // The change the dry run above plans, run for real: a run that may write starts in full.
      const recorder = await recorderFor(dialect);
      let featured: Ran;
      try {
        featured = await nextly(
          ["fixture-posts", "feature", "--id", postId, "--json"],
          operations
        );
      } finally {
        recorder.uninstall();
      }

      expect(featured.code, featured.out).toBe(0);
      expect(featured.out).toMatch(/\(development;/);
      // The same instrument the dry run is judged by sees this start's writes: the new table,
      // and the review state the changed workflow withdraws.
      const writes = recorder.statements.filter(text => WRITES.test(text));
      expect(writes.some(text => /^\s*create\b.*opc_notes/is.test(text))).toBe(
        true
      );
      expect(writes.some(text => /nextly_review_states/.test(text))).toBe(true);
      expect(await startEffects(dialect, reviewedId)).toEqual({
        approved: false,
        notesTable: true,
      });
    });

    it("refuses an editor what they lack, exit 2, naming the permission, with nothing changed", async () => {
      await install(dialect);
      await choose("ed");

      const refused = await nextly(
        ["fixture-settings", "set", "--title", "Corner", "--json"],
        operations
      );

      expect(refused.code, refused.out).toBe(2);
      expect(refused.document).toMatchObject({
        operation: "fixture-settings.set",
        ok: false,
        exitCode: 2,
        actor: { person: "Ed" },
        plan: null,
        result: null,
        errors: [{ code: "ACTING_PERSON_NOT_PERMITTED" }],
      });
      expect(refused.document?.errors[0]?.message).toContain(
        "`update-settings`"
      );
      expect(spiesOf(fixtures.settings).plan).not.toHaveBeenCalled();
      expect(spiesOf(fixtures.settings).run).not.toHaveBeenCalled();
      expect(await posts(dialect)).toEqual([
        { title: "Spring menu", state: "draft" },
      ]);

      // The control: what the editor holds runs, through the same gate.
      const read = await nextly(
        ["fixture-posts", "list", "--json"],
        operations
      );
      expect(read.code, read.out).toBe(0);
      expect(read.document).toMatchObject({ actor: { person: "Ed" } });
    });

    it("refuses input the operation's schema does not take, exit 1, calling nothing", async () => {
      await install(dialect);
      await choose("ada");

      const missing = await nextly(
        ["fixture-posts", "create", "--json"],
        operations
      );

      expect(missing.code, missing.out).toBe(1);
      expect(missing.document).toMatchObject({
        ok: false,
        exitCode: 1,
        errors: [{ code: "INPUT_REFUSED" }],
      });
      expect(missing.document?.errors[0]?.message).toContain("title");
      expect(spiesOf(fixtures.create).plan).not.toHaveBeenCalled();
      expect(spiesOf(fixtures.create).run).not.toHaveBeenCalled();
    });

    it("writes the gate's refusal in the one document, exit 2, before any administrator exists", async () => {
      await install(dialect, { people: false });

      const refused = await nextly(
        ["fixture-posts", "list", "--json"],
        operations
      );

      expect(refused.code, refused.out).toBe(2);
      expect(refused.document).toMatchObject({
        operation: "fixture-posts.list",
        ok: false,
        exitCode: 2,
        errors: [{ code: "FIRST_ADMIN_MISSING" }],
      });
      expect(spiesOf(fixtures.list).run).not.toHaveBeenCalled();
    });

    it.skipIf(dialect !== "sqlite")(
      "opens a dry run's database read-only: a missing file is refused, exit 1, and nothing is created",
      async () => {
        await install(dialect);
        await choose("ada");
        const folder = join(state.home, "not-made");
        vi.stubEnv("DATABASE_URL", `file:${join(folder, "site.db")}`);
        _resetEnvCache();

        const dry = await nextly(
          ["fixture-posts", "create", "--title", "X", "--dry-run", "--json"],
          operations
        );

        expect(dry.code, dry.out).toBe(1);
        expect(dry.document).toMatchObject({ ok: false, exitCode: 1 });
        expect(existsSync(folder)).toBe(false);
        expect(spiesOf(fixtures.create).plan).not.toHaveBeenCalled();
      }
    );

    it.skipIf(dialect !== "sqlite")(
      "opens a plain read's database read-only too: a missing file is refused, exit 1, and nothing is created",
      async () => {
        await install(dialect);
        await choose("ada");
        const folder = join(state.home, "not-made");
        vi.stubEnv("DATABASE_URL", `file:${join(folder, "site.db")}`);
        _resetEnvCache();

        // A read changes nothing, so its database opens as a dry run's does: a full open would
        // make the file and its folder.
        const listed = await nextly(
          ["fixture-posts", "list", "--json"],
          operations
        );

        expect(listed.code, listed.out).toBe(1);
        expect(listed.document).toMatchObject({ ok: false, exitCode: 1 });
        expect(existsSync(folder)).toBe(false);
        expect(spiesOf(fixtures.list).run).not.toHaveBeenCalled();
      }
    );

    it("builds the default program's commands from core's list", async () => {
      await install(dialect);
      await choose("ada");
      state.core = operations;

      const listed = await nextly(["fixture-posts", "list", "--json"]);

      expect(listed.code, listed.out).toBe(0);
      expect(listed.document).toMatchObject({
        operation: "fixture-posts.list",
        actor: { person: "Ada" },
        result: { items: [{ title: "Spring menu", state: "draft" }] },
      });
      expect(spiesOf(fixtures.list).run).toHaveBeenCalledTimes(1);
    });
  }
);
