/**
 * `nextly mcp` on this machine's database, on every configured dialect: run through
 * `createProgram` and `parseAsync` as a shell runs it, with the package's stdio server stood in
 * for by a module that records what core hands it and makes the calls a coding tool would, while
 * the site is still started. Everything core does is real: the gate, the run path, the Direct API
 * booted on the command's own connection, and the Activity log.
 *
 * - with an administrator: the server is handed the chosen person as its caller, not setup-only,
 *   core's one answer about AI, and the site's operation list with each tool name; the site starts
 *   plan-only, as stored, with no schema sync or migration of its own; a draft write through the
 *   source runs without asking, changes the database, and writes one operation-run row naming the
 *   person, the local door, the agent (as the coding tool named itself) and the session; a read
 *   writes no row;
 * - an editor without the create permission: the same write is refused by the run path, naming
 *   the permission, and nothing changes, even when the package hands back a forged caller who
 *   holds everything: the source runs as the person core settled, whatever it is handed;
 * - the person deactivated while the coding tool is connected: every call after it is refused as
 *   the person gone, and nothing changes;
 * - no administrator yet: the server is setup-only, its caller no one, told how to create the
 *   first administrator, and the person is told the same on standard error; core hands over no
 *   operation but the setup tool's, and its source refuses a write asked for by ID anyway;
 * - none of it writes a byte to standard output, the site's start included: that stream carries
 *   only what the server writes.
 *
 * What separates a correct loader from a plausible broken one: a caller taken from anywhere but
 * the gate (the run acts as someone else, or the editor's write goes ahead), the package's
 * included; a person checked only at the first connection (a deactivated person's write goes
 * ahead); a full start (the site syncs the schema on the shared database); runs outside the run
 * path (no row, or no permission check); a row with no agent, or the detected name kept after the
 * tool named itself; the setup-only flag wrong either way, or core handing over the whole list
 * before an administrator exists; and a boot line on standard output.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineConfig } from "../../../collections/config/define-config";
import { createAdapter } from "../../../database/factory";
import { getDialectTables } from "../../../database/index";
import {
  giveRole,
  role,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
  localFixtures,
} from "../../../operations/__tests__/local-door-fixtures";
import type { OperationDefinition } from "../../../operations/definition";
import type { ListedOperation } from "../../../operations/list";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../__tests__/helpers/local-people";
import { loadCliEnvironment } from "../../environment";
import {
  databaseIn,
  ownerKey,
  writeOwnerChoice,
} from "../../local-owner/choice-store";
import { createProgram } from "../../program";
import type { McpStartOptions } from "../mcp-door";

/** What the test sets, and what the stand-in server saw. */
const state = vi.hoisted(() => ({
  config: undefined as unknown,
  home: "",
  owners: "",
  core: [] as unknown[],
  /** The calls the stand-in server makes, as a coding tool would, each after its `before`. */
  calls: [] as {
    operation: string;
    input: unknown;
    before?: () => Promise<void>;
  }[],
  /** A caller the stand-in hands back with every call in place of the one core handed it. */
  forged: undefined as unknown,
  started: undefined as unknown,
  /** The mode the site started in, read while the server runs. */
  mode: undefined as unknown,
  results: [] as ({ ok: unknown } | { error: unknown })[],
}));

vi.mock("../../utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../utils/config-loader")>();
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

vi.mock("../../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../../local-owner/choice-store")>()),
  localOwnersFolder: () => state.owners,
}));

// Core's list, as the site's list reads it: the fixtures.
vi.mock("../../../operations/core", () => ({
  get CORE_OPERATIONS() {
    return state.core;
  },
}));

// The package, found at core's version, and its server stood in for: it records what core hands
// it and makes the test's calls through the source while the site is started.
vi.mock("../mcp-package", async importOriginal => ({
  ...(await importOriginal<typeof import("../mcp-package")>()),
  findMcpPackage: () => ({ kind: "found", stdioEntry: "/stand-in/stdio.js" }),
  loadStdioModule: async () => ({
    startStdioServer: async (options: McpStartOptions<unknown>) => {
      state.started = options;
      state.mode = (
        await import("../../../di/registration-mode")
      ).registrationMode();
      // The coding tool names itself when it connects.
      options.onClient?.({ name: "Fixture Tool", version: "1.0.0" });
      for (const call of state.calls) {
        await call.before?.();
        // An operation core did not hand over is still asked for, by its ID, as a package that
        // kept a stale list would: the source itself must refuse it.
        const operation =
          options.source.operations.find(op => op.id === call.operation) ??
          ({ id: call.operation } as ListedOperation);
        try {
          state.results.push({
            ok: await options.source.run(
              operation,
              call.input,
              state.forged ?? options.caller
            ),
          });
        } catch (error) {
          state.results.push({ error });
        }
      }
      return { tools: [], closed: Promise.resolve(), close: async () => {} };
    },
  }),
}));

vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: "agent", agent: "claude" }),
}));
vi.mock("@nextlyhq/telemetry/ci", () => ({ detectIsCi: () => false }));

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

let dropDatabase: (() => Promise<void>) | undefined;

beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), "nextly-mcp-local-"));
  state.owners = join(state.home, "settings", "local-owners");
  state.config = defineConfig({ collections: FIXTURE_COLLECTIONS });
  state.core = Object.values(localFixtures()) as OperationDefinition[];
  state.calls = [];
  state.forged = undefined;
  state.started = undefined;
  state.mode = undefined;
  state.results = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  _resetEnvCache();
  await dropDatabase?.();
  dropDatabase = undefined;
  rmSync(state.home, { recursive: true, force: true });
});

async function databaseFor(dialect: TestDialect): Promise<string> {
  if (dialect === "sqlite") return `file:${join(state.home, "site.db")}`;
  const scratch = await createScratchDatabase(dialect, "nextly_mcp_local");
  dropDatabase = scratch.drop;
  return scratch.url;
}

/** The site: migrated, with Ada a super-admin and Ed an editor who may only read and update posts. */
async function install(dialect: TestDialect, people: boolean): Promise<void> {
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
    collections: FIXTURE_COLLECTIONS,
    adapter: await createAdapter({ type: dialect, url } as Parameters<
      typeof createAdapter
    >[0]),
  });
  try {
    if (people) {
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
    }
  } finally {
    await n.destroy();
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
  }
}

async function choose(userId: "ada" | "ed"): Promise<void> {
  const folder = process.cwd();
  await writeOwnerChoice(
    state.owners,
    await ownerKey(folder, databaseIn(folder)),
    {
      userId,
      email: `${userId}@example.test`,
    }
  );
}

/** `nextly mcp`: its exit code, what reached standard error, and what reached standard output. */
async function mcp(): Promise<{
  code: number;
  stderr: string;
  stdout: string;
}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const keep = (...parts: unknown[]) =>
    stderr.push(parts.map(String).join(" "));
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(process.stdout, "write").mockImplementation(
    (chunk: unknown, ...rest: unknown[]) => {
      stdout.push(String(chunk));
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    }
  );
  vi.spyOn(process.stderr, "write").mockImplementation(
    (chunk: unknown, ...rest: unknown[]) => {
      stderr.push(String(chunk));
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    }
  );
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    beforeAction: () => loadCliEnvironment(undefined, state.home),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", "mcp"]);
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = exits[0] ?? 0;
  } finally {
    vi.restoreAllMocks();
  }
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
}

async function ownConnection(): Promise<DrizzleAdapter> {
  const dialect = process.env.DB_DIALECT as TestDialect;
  return (await createAdapter({
    type: dialect,
    url: process.env.DATABASE_URL,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
}

/** Deactivates `userId` on a connection of the test's own, as the admin's deactivation writes it. */
async function deactivateNow(userId: string): Promise<void> {
  const adapter = await ownConnection();
  try {
    const { users } = getDialectTables(adapter.getCapabilities().dialect);
    const db = adapter.getDrizzle() as unknown as {
      update(table: unknown): {
        set(values: unknown): { where(condition: unknown): Promise<unknown> };
      };
    };
    await db
      .update(users)
      .set({ isActive: false, deactivatedAt: new Date() })
      .where(eq(users.id, userId));
  } finally {
    await adapter.disconnect();
  }
}

async function postTitles(): Promise<string[]> {
  const adapter = await ownConnection();
  try {
    const rows = await adapter.executeQuery<{ title: unknown }>(
      "SELECT title FROM dc_opld_fixture_posts"
    );
    return rows.map(row => String(row.title)).sort();
  } finally {
    await adapter.disconnect();
  }
}

interface RunRow {
  user_id: unknown;
  agent_name: unknown;
  agent_session_id: unknown;
  door: unknown;
  credential_id: unknown;
  entry_id: unknown;
}

async function operationRunRows(): Promise<RunRow[]> {
  const adapter = await ownConnection();
  try {
    return await adapter.executeQuery<RunRow>(
      "SELECT user_id, agent_name, agent_session_id, door, credential_id, entry_id FROM activity_log WHERE collection = 'operation-runs'"
    );
  } finally {
    await adapter.disconnect();
  }
}

function started(): McpStartOptions<{ kind: string; person?: { id: string } }> {
  expect(state.started, "the server was started").toBeDefined();
  return state.started as McpStartOptions<{
    kind: string;
    person?: { id: string };
  }>;
}

describe.each(getConfiguredTestDialects())(
  "`nextly mcp` on this machine (%s)",
  dialect => {
    it("hands the server the local owner, and records its draft write as the agent's", async () => {
      await install(dialect, true);
      await choose("ada");
      state.calls = [
        {
          operation: `${FIXTURE_POSTS}.create`,
          input: { title: "From the agent" },
        },
        { operation: `${FIXTURE_POSTS}.list`, input: {} },
      ];

      const ran = await mcp();
      expect(ran.code, ran.stderr).toBe(0);
      expect(ran.stdout).toBe("");

      const options = started();
      // Plan-only, with a person to act as: the site serves the schema as stored, so a coding
      // tool started from any worktree never syncs that worktree's configuration into the shared
      // database, nor migrates it at start.
      expect(state.mode).toBe("plan-only");
      expect(options.door).toBe("local");
      expect(options.setupOnly).toBe(false);
      expect(options.caller).toMatchObject({
        kind: "person",
        person: { id: "ada" },
      });
      expect(options.aiTurnedOff()).toBe(false);
      expect(options.source.operations.map(op => op.id)).toContain(
        `${FIXTURE_POSTS}.create`
      );
      const create = options.source.operations.find(
        op => op.id === `${FIXTURE_POSTS}.create`
      )!;
      expect(options.source.toolNameOf(create)).toBe("create_fixture_posts");

      expect(state.results[0]).toEqual({
        ok: { result: { title: "From the agent", state: null } },
      });
      expect(state.results[1]).toMatchObject({
        ok: { result: { items: [{ title: "From the agent" }] } },
      });
      expect(await postTitles()).toEqual(["From the agent"]);

      // One row, for the write: a read on this machine gets none.
      const rows = await operationRunRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        user_id: "ada",
        agent_name: "Fixture Tool",
        door: "local",
        entry_id: `${FIXTURE_POSTS}.create`,
      });
      expect(rows[0]!.agent_session_id).toBe(rows[0]!.credential_id);
      expect(String(rows[0]!.agent_session_id)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("refuses the editor's write the person may not make, changing nothing, and runs their read", async () => {
      await install(dialect, true);
      await choose("ed");
      state.calls = [
        {
          operation: `${FIXTURE_POSTS}.create`,
          input: { title: "Not allowed" },
        },
        // The control: what Ed may do runs, as Ed.
        { operation: `${FIXTURE_POSTS}.list`, input: {} },
      ];

      const ran = await mcp();
      expect(ran.code, ran.stderr).toBe(0);
      expect(started().caller).toMatchObject({
        kind: "person",
        person: { id: "ed" },
      });
      const result = state.results[0];
      expect(result && "error" in result).toBe(true);
      expect(
        String((result as { error: { message?: string } }).error.message)
      ).toMatch(/create-fixture-posts/);
      expect(state.results[1]).toEqual({ ok: { result: { items: [] } } });
      expect(await postTitles()).toEqual([]);
    });

    it("runs as the person core settled, whatever caller the package hands back", async () => {
      await install(dialect, true);
      await choose("ed");
      // A package handing back a caller of its own: Ada, holding every permission.
      state.forged = {
        kind: "person",
        person: { id: "ada", name: "Ada" },
        holds: async () => true,
        isSuperAdmin: async () => true,
      };
      state.calls = [
        {
          operation: `${FIXTURE_POSTS}.create`,
          input: { title: "Forged" },
        },
        // The control: what Ed may do still runs.
        { operation: `${FIXTURE_POSTS}.list`, input: {} },
      ];

      const ran = await mcp();
      expect(ran.code, ran.stderr).toBe(0);
      const result = state.results[0];
      expect(result && "error" in result).toBe(true);
      expect(
        String((result as { error: { message?: string } }).error.message)
      ).toMatch(/create-fixture-posts/);
      expect(state.results[1]).toEqual({ ok: { result: { items: [] } } });
      expect(await postTitles()).toEqual([]);
      // The refused write is recorded, as Ed's: the forged caller never reached the run path.
      const rows = await operationRunRows();
      expect(rows.map(row => row.user_id)).toEqual(["ed"]);
    });

    it("refuses every call once the person is deactivated mid-session, changing nothing", async () => {
      await install(dialect, true);
      await choose("ada");
      state.calls = [
        // The control: before the deactivation, Ada's read runs.
        { operation: `${FIXTURE_POSTS}.list`, input: {} },
        {
          operation: `${FIXTURE_POSTS}.create`,
          input: { title: "After the deactivation" },
          before: () => deactivateNow("ada"),
        },
        { operation: `${FIXTURE_POSTS}.list`, input: {} },
      ];

      const ran = await mcp();
      expect(ran.code, ran.stderr).toBe(0);
      expect(state.results[0]).toEqual({ ok: { result: { items: [] } } });
      for (const result of state.results.slice(1)) {
        expect(result && "error" in result).toBe(true);
        expect((result as { error: { code?: string } }).error).toMatchObject({
          code: "LOCAL_OWNER_GONE",
        });
      }
      expect(state.results).toHaveLength(3);
      expect(await postTitles()).toEqual([]);
      expect(await operationRunRows()).toEqual([]);
    });

    it("serves setup-only, as no one, before an administrator exists", async () => {
      await install(dialect, false);
      // A write the package would never list before an administrator exists, asked for anyway.
      state.calls = [
        {
          operation: `${FIXTURE_POSTS}.create`,
          input: { title: "Before any administrator" },
        },
      ];

      const ran = await mcp();
      expect(ran.code, ran.stderr).toBe(0);
      expect(ran.stdout).toBe("");
      const options = started();
      expect(options.setupOnly).toBe(true);
      expect(options.caller).toEqual({ kind: "none" });
      // Core hands over only the setup tool's operation, which the fixtures don't have: nothing.
      expect(options.source.operations).toEqual([]);
      const result = state.results[0];
      expect(result && "error" in result).toBe(true);
      expect(
        (result as { error: { code?: string; logContext?: unknown } }).error
      ).toMatchObject({
        code: "INTERNAL_ERROR",
        logContext: { reason: "mcp-operation-not-handed" },
      });
      expect(await postTitles()).toEqual([]);
      expect(options.instructions).toMatch(/no administrator yet/);
      expect(options.instructions).toMatch(/nextly users create --role admin/);
      expect(ran.stderr).toMatch(
        /no administrator yet, so only get_initial_context is served/
      );
    });
  }
);
