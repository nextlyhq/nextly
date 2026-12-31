/**
 * The command line's runner refuses, before it reads anything, a run it can't take: the project's
 * configuration is never loaded and no database is opened.
 *
 * - `--site` on a command whose operation runs through the site's command door: the run goes to
 *   that saved site, reading no database here; one the project does not save, exit 2;
 * - a database not on this machine, outside a deploy pipeline: refused naming `--site`, exit 2;
 *   in a deploy pipeline, an operation not on the deploy door is refused naming its doors, exit 2,
 *   and one on it can't be reached yet, exit 1;
 * - a command whose operation does not run on this machine, typed without `--site`: refused
 *   naming its doors, exit 2;
 * - `--cwd` naming another folder than the run's, whose environment named the database: exit 1;
 * - input flags that can't be taken (`--data` that is not JSON, not an object where the input is
 *   one, a field the input does not take, a field given twice): exit 1.
 *
 * Beside the runner: the real program leaves `generate:widget` its own `--site`; each built
 * command meets the local owner rule as its operation's declaration says (setup work before any
 * administrator exists, a super-admin for upkeep that removes data, a person otherwise); and a run
 * ends only once what it wrote to standard output has been handed on.
 *
 * What separates a correct runner from a plausible broken one: a live database reached as if it
 * were on this machine (the configuration is loaded and the database opened), `--site` taken as
 * the local door, and bad input sent on to the database before the schema could refuse it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadCliEnvironment } from "../../cli/environment";
import { createProgram } from "../../cli/program";
import {
  beginLocalOwnerRun,
  runToHold,
} from "../../cli/local-owner/setup-only";
import type { JsonDocument } from "../../cli/render/json-document";
import { setRunEnding } from "../../cli/usage-data/exit";
import { _resetEnvCache } from "../../shared/lib/env";
import type { OperationDefinition } from "../definition";

import { readOperation, writeOperation } from "./fixtures";

/** What the runner reached for, and whether the run is in a deploy pipeline. */
const reached = vi.hoisted(() => ({
  config: 0,
  database: 0,
  deploy: false,
}));

vi.mock("../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/utils/config-loader")>()),
  loadConfig: () => {
    reached.config += 1;
    return Promise.reject(new Error("the configuration was loaded"));
  },
}));

// Both ways the runner opens a database count: a run that changes nothing (a read, a dry run)
// opens it read-only, any other run as every command does.
vi.mock("../../cli/utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/utils/adapter")>()),
  createCliAdapter: () => {
    reached.database += 1;
    return Promise.reject(new Error("a database was opened"));
  },
  openDryRunAdapter: () => {
    reached.database += 1;
    return Promise.reject(new Error("a database was opened read-only"));
  },
}));

// The site's handles: never reached here, where every run ends before the database opens, and
// left out so the test loads none of the Direct API or the Activity log.
vi.mock("../run/local-site", () => ({
  LOCAL_SITE: {
    forAccess: () => {
      throw new Error("the site was reached");
    },
  },
}));
vi.mock("../run/local-door", () => ({
  localCaller: () => ({ kind: "unresolved" }),
}));
vi.mock("../run/activity", () => ({
  SITE_ACTIVITY_LOG: {
    record: () => Promise.reject(new Error("the activity log was reached")),
  },
}));

vi.mock("@nextlyhq/telemetry/ci", () => ({
  detectIsCi: () => reached.deploy,
}));

// A run reaches the program's telemetry hook; nothing here is reported. Every run is a person's.
vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: "person" }),
}));

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const LOCAL_DATABASE = "file:./data/nextly.db";
const LIVE_DATABASE = "postgres://shop:hunter2@db.example.com:5432/shop";

/** A list on this machine and through the site's command door. */
const LIST = readOperation({
  id: "widgets.list",
  command: ["widgets", "list"],
  permission: { kind: "permission", name: "read-widgets" },
});
/** A write with fields a flag can carry. */
const CREATE = writeOperation({
  id: "widgets.create",
  command: ["widgets", "create"],
  input: z.object({ title: z.string(), count: z.number().optional() }),
  examples: [{ summary: "A widget", input: { title: "Lamp" } }],
  permission: { kind: "permission", name: "create-widgets" },
});
/** A read through the site's command door alone. */
const REMOTE = readOperation({
  id: "widgets.audit",
  command: ["widgets", "audit"],
  doors: ["site"],
  permission: { kind: "permission", name: "read-widgets" },
});
/** A read on this machine and in a deploy pipeline: one of the few the deploy door runs. */
const STATUS = readOperation({
  id: "migrations.status",
  command: ["migrations", "status"],
  doors: ["local", "deploy"],
  permission: { kind: "maintenance", reason: "Reads the schema's state" },
});
/** Project work: a read of nothing but this machine, run with no site data reached. */
const PROJECT = readOperation({
  id: "schema.pull",
  command: ["schema", "pull"],
  doors: ["local"],
  permission: { kind: "project", reason: "Writes files in the project" },
  run: () => Promise.resolve({ items: [{ id: "written" }] }),
});
/** How often the asking project work below was planned and run. */
const asking = vi.hoisted(() => ({
  planned: 0,
  ran: 0,
  /** Whether each plan finds another target than the one before it. */
  moves: false,
}));
/**
 * Project work that asks before it writes (`localQuestion`): its plan holds one step, so its
 * question is asked, unless the step is left out.
 */
const ASKING = writeOperation({
  id: "migrations.create",
  command: ["migrations", "create"],
  input: z.object({}),
  output: z.object({ written: z.string() }),
  examples: [{ summary: "Record it", input: {} }],
  doors: ["local"],
  permission: { kind: "project", reason: "Writes files in the project" },
  plan: () => {
    asking.planned += 1;
    return Promise.resolve({
      steps: ["Write the record"],
      triggers: [],
      target: asking.moves ? { found: asking.planned } : {},
    });
  },
  localQuestion: plan =>
    plan.steps.length === 0
      ? undefined
      : {
          question: "Write the record?",
          ifNo: "Change nothing, then run it again.",
        },
  run: () => {
    asking.ran += 1;
    return Promise.resolve({ written: "record" });
  },
});
const OPERATIONS: OperationDefinition[] = [
  LIST,
  CREATE,
  REMOTE,
  STATUS,
  PROJECT,
  ASKING,
];

beforeEach(() => {
  asking.planned = 0;
  asking.ran = 0;
  asking.moves = false;
  reached.config = 0;
  reached.database = 0;
  reached.deploy = false;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/**
 * `nextly <args> --json` against `database`, or with no database setting at all where it is
 * null: its exit code and its one document.
 */
async function nextly(
  args: string[],
  database: string | null = LOCAL_DATABASE
): Promise<{ code: number; document: JsonDocument<unknown> }> {
  vi.stubEnv("DATABASE_URL", database ?? undefined);
  vi.stubEnv(
    "DB_DIALECT",
    database === null
      ? undefined
      : database.startsWith("file:")
        ? "sqlite"
        : "postgresql"
  );
  _resetEnvCache();
  const stdout: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(
    (chunk: unknown, ...rest: unknown[]) => {
      stdout.push(String(chunk));
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    }
  );
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    operations: OPERATIONS,
    beforeAction: () => loadCliEnvironment(undefined, process.cwd()),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", ...args, "--json"]);
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = exits[0] ?? 0;
  } finally {
    vi.restoreAllMocks();
  }
  return {
    code,
    document: JSON.parse(stdout.join("")) as JsonDocument<unknown>,
  };
}

/** The first error's code and next step. */
function firstError(document: JsonDocument<unknown>) {
  return { code: document.errors[0]?.code, next: document.errors[0]?.next };
}

/** Nothing was read: no configuration loaded, no database opened. */
function readNothing(): void {
  expect(reached).toMatchObject({ config: 0, database: 0 });
}

describe("the runner's door", () => {
  it("goes to the saved site --site names, reading no database: one not saved is exit 2", async () => {
    const { code, document } = await nextly([
      "widgets",
      "list",
      "--site",
      "live",
    ]);
    expect(code).toBe(2);
    expect(document).toMatchObject({
      ok: false,
      exitCode: 2,
      target: { door: "site", site: { name: "live", role: "live" } },
    });
    expect(firstError(document).code).toBe("SITE_NOT_SAVED");
    readNothing();
  });

  it("refuses a live database outside a deploy pipeline, naming --site: exit 2, nothing read", async () => {
    const { code, document } = await nextly(["widgets", "list"], LIVE_DATABASE);
    expect(code).toBe(2);
    expect(firstError(document)).toMatchObject({
      code: "OPERATION_LIVE_DATABASE_REFUSED",
      next: expect.stringContaining("DATABASE_URL"),
    });
    // The database as its line names it, never the password.
    expect(JSON.stringify(document)).not.toContain("hunter2");
    readNothing();
  });

  it("names no --site for a live database where the operation is not on the site door", async () => {
    const { code, document } = await nextly(
      ["migrations", "status"],
      LIVE_DATABASE
    );
    expect(code).toBe(2);
    expect(firstError(document).code).toBe("OPERATION_LIVE_DATABASE_REFUSED");
    expect(firstError(document).next).not.toContain("--site");
    readNothing();
  });

  it("in a deploy pipeline refuses an operation not on the deploy door, exit 2, and can't reach one on it yet, exit 1", async () => {
    reached.deploy = true;
    const off = await nextly(["widgets", "list"], LIVE_DATABASE);
    expect(off.code).toBe(2);
    expect(firstError(off.document).code).toBe("OPERATION_DOOR_REFUSED");
    expect(off.document.target).toMatchObject({ door: "deploy" });

    const on = await nextly(["migrations", "status"], LIVE_DATABASE);
    expect(on.code).toBe(1);
    expect(firstError(on.document).code).toBe("OPERATION_DOOR_NOT_AVAILABLE");
    readNothing();
  });

  it("refuses on this machine an operation only the site's door runs: exit 2, nothing read", async () => {
    const { code, document } = await nextly(["widgets", "audit"]);
    expect(code).toBe(2);
    expect(firstError(document)).toMatchObject({
      code: "OPERATION_DOOR_REFUSED",
      next: expect.stringContaining("--site"),
    });
    readNothing();
  });

  it("goes on to the project and its database on this machine (the control)", async () => {
    const { code } = await nextly(["widgets", "list"]);
    // The stand-in loader refuses, so the run ends as one that could not run.
    expect(code).toBe(1);
    expect(reached.config).toBe(1);
  });
});

describe("the runner's project work", () => {
  it("runs with no database setting and no configuration, reading neither", async () => {
    const { code, document } = await nextly(["schema", "pull"], null);
    expect(code).toBe(0);
    expect(document).toMatchObject({
      ok: true,
      operation: "schema.pull",
      result: { items: [{ id: "written" }] },
      target: { door: "local" },
      actor: { person: null },
    });
    readNothing();
  });

  it("runs beside a live database setting, which it never reaches", async () => {
    const { code, document } = await nextly(["schema", "pull"], LIVE_DATABASE);
    expect(code).toBe(0);
    expect(document.target).toEqual({ door: "local" });
    readNothing();
  });

  it("still refuses work on the site's data with no database setting (the control)", async () => {
    const { code, document } = await nextly(["widgets", "list"], null);
    expect(code).toBe(1);
    expect(document.ok).toBe(false);
    // The configuration is the first thing such a run reads; the stand-in loader refuses.
    expect(reached.config).toBe(1);
    expect(reached.database).toBe(0);
  });
});

describe("the runner's project work that asks before it writes", () => {
  it("writes nothing under --json without --yes, naming --yes: exit 2", async () => {
    const { code, document } = await nextly(["migrations", "create"], null);
    expect(code).toBe(2);
    expect(document.ok).toBe(false);
    expect(firstError(document).code).toBe("RUN_CONFIRMATION_REQUIRED");
    expect(firstError(document).next).toContain("--yes");
    // Planned from a dry run to find its question, and never run.
    expect(asking).toMatchObject({ planned: 1, ran: 0 });
    readNothing();
  });

  it("writes once its question is answered with --yes", async () => {
    const { code, document } = await nextly(
      ["migrations", "create", "--yes"],
      null
    );
    expect(code).toBe(0);
    expect(document).toMatchObject({ ok: true, result: { written: "record" } });
    expect(asking.ran).toBe(1);
    readNothing();
  });

  it("writes nothing where what the question was asked of has changed by the time it would write", async () => {
    asking.moves = true;
    const { code, document } = await nextly(
      ["migrations", "create", "--yes"],
      null
    );
    expect(code).toBe(2);
    expect(firstError(document).code).toBe("OPERATION_PLAN_CHANGED");
    expect(asking.ran).toBe(0);
  });

  it("asks nothing of a dry run, which writes nothing", async () => {
    const { code, document } = await nextly(
      ["migrations", "create", "--dry-run"],
      null
    );
    expect(code).toBe(0);
    expect(document.ok).toBe(true);
    expect(asking.ran).toBe(0);
  });

  it("takes --yes only where the project work declares a question (the control)", () => {
    const program = createProgram({ operations: OPERATIONS });
    const longs = (group: string, verb: string) =>
      program.commands
        .find(command => command.name() === group)
        ?.commands.find(command => command.name() === verb)
        ?.options.map(option => option.long);
    expect(longs("migrations", "create")).toContain("--yes");
    expect(longs("schema", "pull")).toContain("--json");
    expect(longs("schema", "pull")).not.toContain("--yes");
  });
});

describe("the runner's project", () => {
  it("refuses --cwd naming another folder than the run's, before anything is read: exit 1", async () => {
    const { code, document } = await nextly(["widgets", "list", "--cwd", "/"]);
    expect(code).toBe(1);
    expect(firstError(document)).toMatchObject({
      code: "OPERATION_OUTSIDE_PROJECT",
      next: expect.stringContaining("without --cwd"),
    });
    readNothing();
  });

  it("takes --cwd naming the folder it runs in (the control)", async () => {
    const { code } = await nextly(["widgets", "list", "--cwd", process.cwd()]);
    expect(code).toBe(1);
    expect(reached.config).toBe(1);
  });
});

describe("the runner's input", () => {
  it.each([
    [["--data", "{title"], "not valid JSON"],
    [["--data", '"Lamp"'], "one JSON object"],
    [["--data", '["Lamp"]'], "one JSON object"],
    [["--data", '{"titel":"Lamp"}'], '"titel"'],
    [["--data", '{"title":"Lamp"}', "--title", "Desk"], '"title"'],
  ])("refuses %j before anything is read: exit 1", async (flags, says) => {
    const { code, document } = await nextly(["widgets", "create", ...flags]);
    expect(code).toBe(1);
    expect(firstError(document).code).toBe("INPUT_REFUSED");
    expect(document.errors[0]?.message).toContain(says);
    readNothing();
  });

  it("takes well-formed input flags on to the project (the control)", async () => {
    const { code } = await nextly([
      "widgets",
      "create",
      "--title",
      "Lamp",
      "--count",
      "2",
    ]);
    expect(code).toBe(1);
    expect(reached.config).toBe(1);
  });
});

describe("the real program", () => {
  it("leaves generate:widget its own --site: the program declares none", () => {
    const program = createProgram({ operations: OPERATIONS });
    expect(program.options.map(option => option.long)).not.toContain("--site");
    const widget = program.commands.find(c => c.name() === "generate:widget");
    const site = widget?.options.find(option => option.long === "--site");
    expect(site?.required).toBe(false);
    expect(site?.optional).toBe(false);
  });
});

describe("a built command under the local owner rule", () => {
  /** An operation of `kind`, removing data where `destroys`. */
  const declared = (
    id: string,
    permission: OperationDefinition["permission"],
    destroys = false
  ) =>
    readOperation({
      id,
      command: id.split("."),
      permission,
      effects: { destroys, idempotent: true, outside: false, spendsAi: false },
    });

  it.each([
    [
      "project work",
      declared("schema.pull", { kind: "project", reason: "Writes files" }),
      "setup",
    ],
    [
      "schema upkeep",
      declared("migrations.check", { kind: "maintenance", reason: "Reads" }),
      "setup",
    ],
    [
      "upkeep that removes data",
      declared("db.reset", { kind: "maintenance", reason: "Resets" }, true),
      "super-admin",
    ],
    ["work on the site's data", LIST, "person"],
  ] as const)("holds %s as its declaration says", (_name, operation, kind) => {
    const program = createProgram({ operations: [operation] });
    let command = program as ReturnType<typeof createProgram> | undefined;
    for (const word of operation.command) {
      command = command?.commands.find(child => child.name() === word);
    }
    if (command === undefined) throw new Error("no command was built");
    beginLocalOwnerRun(command, {});
    expect(runToHold()?.kind).toBe(kind);
  });
});

describe("a run's end", () => {
  it("waits until what it wrote to standard output is handed on", async () => {
    vi.stubEnv("DATABASE_URL", LIVE_DATABASE);
    vi.stubEnv("DB_DIALECT", "postgresql");
    _resetEnvCache();
    const pending: (() => void)[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(
      (_chunk: unknown, ...rest: unknown[]) => {
        const done = rest.find(each => typeof each === "function");
        if (typeof done === "function") pending.push(done as () => void);
        return true;
      }
    );
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Exited(typeof code === "number" ? code : undefined);
    });
    const program = createProgram({
      operations: OPERATIONS,
      beforeAction: () => loadCliEnvironment(undefined, process.cwd()),
    });
    program.exitOverride();
    // As text: the refusal of a live database, written without waiting.
    const ran = program
      .parseAsync(["node", "nextly", "widgets", "list"])
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    expect(exit).not.toHaveBeenCalled();
    for (const done of pending.splice(0)) done();
    expect(await ran).toBeInstanceOf(Exited);
    expect(exit).toHaveBeenCalledWith(2);
  });

  it("ends through the run's one way out, its usage data ended with the code before the exit", async () => {
    const order: string[] = [];
    setRunEnding(async exitCode => {
      // Spied by the run: no exit yet when the usage data ends.
      const exits = vi.mocked(process.exit).mock.calls.length;
      order.push(`usage ${exitCode} after ${exits} exits`);
    });
    try {
      const { code } = await nextly(["widgets", "list"], LIVE_DATABASE);
      expect(code).toBe(2);
    } finally {
      setRunEnding(async () => {});
    }
    expect(order).toEqual(["usage 2 after 0 exits"]);
  });
});
