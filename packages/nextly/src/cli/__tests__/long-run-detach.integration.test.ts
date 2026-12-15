/**
 * A long operation run as a `nextly` command end to end, on every configured dialect, through
 * `createProgram` and `parseAsync` as a shell runs it, on a database of the test's own, with the
 * stub run kind in the site's one run kind registry:
 *
 * - waiting (the default): the command runs the run's passes itself, its progress on standard
 *   error and its result on standard output, and in the JSON document the result with the job
 *   `done`;
 * - `--no-wait`: the run's ID at once, `job` in the JSON document, no step taken, and
 *   `nextly jobs get` reading it queued;
 * - Ctrl+C while waiting: exit 130, the two commands that check and cancel the run printed, and
 *   `nextly jobs get` then finding it still running, never cancelled;
 * - and then `nextly jobs resume`, once the stopped pass's lease has lapsed, finishing it from
 *   where it stopped on this machine: no step done twice.
 *
 * What separates a correct wiring from a plausible broken one: a command that waits without
 * driving (it waits for ever on a machine with no runner), progress written to standard output
 * (the document no longer parses), a Ctrl+C that cancels the run or ends the command another way
 * (the run reads cancelled, or the exit is not 130), and a resume that refuses a run its dead
 * process still nominally holds, or starts it over.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { defineConfig } from "../../collections/config/define-config";
import { createAdapter } from "../../database/factory";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { NO_HELD_EFFECTS } from "../../domains/data/runs/run-held-effects";
import { RUN_HOLD_MS } from "../../domains/data/runs/run-hold";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
} from "../../operations/__tests__/local-door-fixtures";
import {
  STUB_EXPORT,
  stubExportOperation,
  type StubStep,
} from "../../operations/__tests__/long-run-fixtures";
import { JOBS_OPERATIONS } from "../../operations/core/jobs";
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
import { installRegistryResolver } from "../utils/registry-resolver";
import type { JsonDocument } from "../render/json-document";

import { account, makeSuperAdmin, minute } from "./helpers/local-people";

/** The configuration the commands load, the folders they use, and what each stub step does. */
const state = vi.hoisted(() => ({
  config: undefined as unknown,
  home: "",
  owners: "",
  /** Called at each step of a stub run, before it does its work. */
  onStep: undefined as ((step: unknown) => void | Promise<void>) | undefined,
  /** The write a stub step makes in the transaction that saves it, where one is named. */
  writeFor: undefined as
    | ((step: unknown) => ((tx: unknown) => Promise<void>) | undefined)
    | undefined,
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

// The site's run kinds, as its boot registers them: the stub's, its steps reporting to the test.
vi.mock("../../domains/data/runs/core-run-kinds", async () => {
  const { stubKinds } = await import(
    "../../operations/__tests__/long-run-fixtures"
  );
  return {
    coreRunKinds: () =>
      stubKinds(
        step => state.onStep?.(step),
        step => state.writeFor?.(step)
      ),
  };
});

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

const OPERATIONS = [...JOBS_OPERATIONS, stubExportOperation];

let dropDatabase: (() => Promise<void>) | undefined;
let databaseUrl = "";

beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), "nextly-long-run-"));
  state.owners = join(state.home, "settings", "local-owners");
  state.config = defineConfig({ collections: FIXTURE_COLLECTIONS });
  state.onStep = undefined;
  state.writeFor = undefined;
});

afterEach(async () => {
  vi.useRealTimers();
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
  const scratch = await createScratchDatabase(dialect, "nextly_long_run");
  dropDatabase = scratch.drop;
  return scratch.url;
}

/**
 * The site on `dialect`, migrated, with Ada, a super-admin, chosen as the person the command
 * line acts as. Set up through a boot of its own, then shut down, so each command boots the site
 * itself on its own connection.
 */
async function install(dialect: TestDialect): Promise<void> {
  databaseUrl = await databaseFor(dialect);
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", databaseUrl);
  vi.stubEnv(
    "NEXTLY_SECRET",
    process.env.NEXTLY_SECRET ??
      "test-secret-must-be-at-least-32-characters-long!!"
  );
  _resetEnvCache();
  const n = await createTestNextly({
    collections: FIXTURE_COLLECTIONS,
    adapter: await createAdapter({
      type: dialect,
      url: databaseUrl,
    } as Parameters<typeof createAdapter>[0]),
  });
  try {
    await account(n, "ada", "Ada", minute(1));
    await makeSuperAdmin(n, "ada");
    await n.nextly.create({
      collection: FIXTURE_POSTS,
      data: { title: "Spring menu", state: "draft" },
    });
  } finally {
    await n.destroy();
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", databaseUrl);
    _resetEnvCache();
  }
  const folder = process.cwd();
  await writeOwnerChoice(
    state.owners,
    await ownerKey(folder, databaseIn(folder)),
    { userId: "ada", email: "ada@example.test" }
  );
}

/** The run record, read on a connection of the test's own. */
async function recordOf(dialect: TestDialect) {
  const adapter = await createAdapter({
    type: dialect,
    url: databaseUrl,
  } as Parameters<typeof createAdapter>[0]);
  // A connection with no boot has no table registry: install core's tables, as the CLI does.
  installRegistryResolver(adapter);
  return {
    runs: new DataRuns({
      adapter: adapter as unknown as DrizzleAdapter,
      kinds: (
        await import("../../operations/__tests__/long-run-fixtures")
      ).stubKinds(),
      heldEffects: NO_HELD_EFFECTS,
    }),
    close: () => adapter.disconnect(),
  };
}

/** What a run printed to each stream, and how it ended. */
interface Ran {
  code: number;
  out: string;
  err: string;
  document: JsonDocument<unknown> | undefined;
}

/**
 * `nextly <args>` through the program built with the jobs operations and the stub: its exit code,
 * standard output and standard error apart, and its JSON document. `interrupt`, where given, is
 * handed what the command listens to Ctrl+C with, so a stub step can press it.
 */
async function nextly(
  args: string[],
  interrupt?: { press?: () => void }
): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const keep = (...parts: unknown[]) => {
    err.push(parts.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(process.stdout, "write").mockImplementation(
    (chunk: unknown, ...rest: unknown[]) => {
      out.push(String(chunk));
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    }
  );
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    err.push(String(chunk));
    return true;
  });
  // What the command listens to Ctrl+C with, kept so a step can press it: the signal itself
  // would reach every listener in the test's own process.
  const on = process.on.bind(process);
  vi.spyOn(process, "on").mockImplementation(((
    event: string,
    listener: (...a: unknown[]) => void
  ) => {
    if (event === "SIGINT" && interrupt !== undefined) {
      interrupt.press = () => listener("SIGINT");
      return process;
    }
    return on(event, listener);
  }) as typeof process.on);
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    beforeAction: () => loadCliEnvironment(undefined, state.home),
    operations: OPERATIONS,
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
  const written = out.join("").trim();
  return {
    code,
    out: written,
    err: err.join(""),
    document:
      args.includes("--json") && written.length > 0
        ? (JSON.parse(written) as JsonDocument<unknown>)
        : undefined,
  };
}

describe.each(getConfiguredTestDialects())(
  "a long operation as a command (%s)",
  dialect => {
    it("waits for its run, driving it here, with progress on standard error and the result on standard output", async () => {
      await install(dialect);
      // The second step outlasts a read of the run's progress (once a second while a pass runs),
      // so the person sees the run part-way as well as at its start and end.
      state.onStep = async step => {
        if ((step as StubStep).position.at === 1) {
          await new Promise(resolve => setTimeout(resolve, 1_500));
        }
      };
      const text = await nextly(["stub", "export", "--items", "3"]);
      expect(text.code).toBe(0);
      expect(text.out).toBe("Exported 3.");
      // The run's progress, on standard error only.
      for (const line of [
        "exporting: items 0 of 3",
        "exporting: items 1 of 3",
        "done: items 3 of 3",
      ]) {
        expect(text.err).toContain(line);
        expect(text.out).not.toContain(line);
      }

      state.onStep = undefined;
      const json = await nextly(["stub", "export", "--items", "2", "--json"]);
      expect(json.code).toBe(0);
      expect(json.document).toMatchObject({
        operation: STUB_EXPORT,
        ok: true,
        exitCode: 0,
        result: { exported: 2 },
        job: { state: "done", progress: 1 },
      });
      const id = json.document?.job?.id ?? "";
      const { runs, close } = await recordOf(dialect);
      try {
        expect(await runs.get(id)).toMatchObject({
          kind: STUB_EXPORT,
          state: "done",
          runsIn: "jobs",
          startedBy: "ada",
          result: { exported: 2 },
        });
      } finally {
        await close();
      }
    });

    it("hands back the run's ID at once with --no-wait, its job in the JSON document", async () => {
      await install(dialect);
      const steps: unknown[] = [];
      state.onStep = step => {
        steps.push(step);
      };
      const ran = await nextly([
        "stub",
        "export",
        "--items",
        "3",
        "--no-wait",
        "--json",
      ]);
      expect(ran.code).toBe(0);
      expect(ran.document).toMatchObject({
        ok: true,
        result: null,
        job: { state: "queued", progress: 0 },
      });
      expect(steps).toEqual([]);
      const id = ran.document?.job?.id ?? "";
      const got = await nextly(["jobs", "get", id, "--json"]);
      expect(got.document).toMatchObject({
        operation: "jobs.get",
        result: { id, state: "queued", operation: STUB_EXPORT },
        job: { id, state: "queued" },
      });
    });

    it("ends the wait with its run's failure, which jobs get tells as text with how to resume", async () => {
      await install(dialect);
      state.onStep = step => {
        if ((step as { position: { at: number } }).position.at === 1) {
          throw new Error("The export target was not ready.");
        }
      };
      const ran = await nextly(["stub", "export", "--items", "3", "--json"]);
      expect(ran.code).toBe(1);
      expect(ran.document).toMatchObject({
        ok: false,
        result: null,
        job: { state: "failed" },
        errors: [expect.objectContaining({ code: "BACKGROUND_RUN_FAILED" })],
      });
      const id = ran.document?.job?.id ?? "";

      // As text: what ran, how far it got, why it failed and how to go on, on this machine.
      const got = await nextly(["jobs", "get", id]);
      expect(got.code).toBe(0);
      const lines = got.out.split("\n");
      expect(lines[0]).toBe(`Run ${id} · ${STUB_EXPORT} · failed`);
      expect(lines).toContain("  Failed: The export target was not ready.");
      expect(lines).toContain(
        `  Resume it from where it stopped: nextly jobs resume ${id}`
      );
    });

    it("ends on Ctrl+C while a step's write holds its transaction, without waiting for it", async () => {
      await install(dialect);
      const interrupt: { press?: () => void } = {};
      // The second step's write is under way in its transaction when the person presses Ctrl+C,
      // and stays there until the test lets it go.
      let release: (() => void) | undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      state.writeFor = step =>
        (step as StubStep).position.at === 1
          ? async () => {
              interrupt.press?.();
              await held;
            }
          : undefined;
      const ended = await Promise.race([
        nextly(["stub", "export", "--items", "3", "--json"], interrupt),
        new Promise<"still waiting">(resolve =>
          setTimeout(() => resolve("still waiting"), 10_000)
        ),
      ]);
      release?.();
      expect(ended).not.toBe("still waiting");
      if (ended === "still waiting") return;
      expect(ended.code).toBe(130);
      const id = ended.document?.job?.id ?? "";
      expect(ended.err).toContain(`  Check it:  nextly jobs get ${id}`);
    });

    it("stops waiting on Ctrl+C without cancelling the run, which jobs resume then finishes here", async () => {
      await install(dialect);
      const interrupt: { press?: () => void } = {};
      const seen: number[] = [];
      // The second step is under way when the person presses Ctrl+C, and never ends in this
      // process: as when the command line's process ends there.
      let release: (() => void) | undefined;
      const stuck = new Promise<void>(resolve => {
        release = resolve;
      });
      state.onStep = async step => {
        const at = (step as StubStep).position.at;
        seen.push(at);
        if (at === 1 && seen.length === 2) {
          interrupt.press?.();
          await stuck;
          throw new Error("the process that ran this step had ended");
        }
      };
      const waited = await nextly(
        ["stub", "export", "--items", "3", "--json"],
        interrupt
      );
      expect(waited.code).toBe(130);
      const id = waited.document?.job?.id ?? "";
      expect(waited.err).toContain(`  Check it:  nextly jobs get ${id}`);
      expect(waited.err).toContain(`  Cancel it: nextly jobs cancel ${id}`);
      expect(waited.document).toMatchObject({ ok: false, exitCode: 130 });

      // Still running, never cancelled: the run is as its last saved step left it.
      const after = await nextly(["jobs", "get", id, "--json"]);
      expect(after.document?.result).toMatchObject({
        id,
        state: "running",
        cancelRequested: false,
        counts: [{ name: "items", done: 1, total: 3 }],
      });

      // Past the stopped pass's lease (30 seconds), well inside the run's own hold: `jobs resume`
      // takes the pass over here and finishes the run from its last saved step.
      vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
      vi.setSystemTime(Date.now() + 31_000);
      expect(31_000).toBeLessThan(RUN_HOLD_MS);
      const resumed = await nextly(["jobs", "resume", id, "--json"]);
      expect(resumed.code).toBe(0);
      expect(resumed.document).toMatchObject({
        operation: "jobs.resume",
        result: {
          id,
          state: "done",
          result: { exported: 3 },
          counts: [{ name: "items", done: 3, total: 3 }],
        },
        job: { id, state: "done", progress: 1 },
      });
      // The step under way when the first process stopped is taken again; none before it.
      expect(seen).toEqual([0, 1, 1, 2]);
      release?.();
    });
  }
);
