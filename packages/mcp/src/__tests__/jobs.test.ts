/**
 * Long operations on a door: a call that starts a background run, answered
 * to an app that can't follow tasks with the run and the tools that follow
 * it, and those tools reporting progress, a cancel and the outcome.
 *
 * The run store, the long operation and the status and cancel operations are
 * fixtures standing in for the engine's (none exists in core yet), with the
 * shapes the adapter reads: a run's ID, state, progress, times and outcome.
 */
import { NextlyError } from "nextly/errors";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type {
  AgentOperation,
  OperationJob,
  OperationOutcome,
  OperationSource,
} from "../operation";
import type { ToolTableRow } from "../names";
import { toolSetWithTable, type ToolSet } from "../tool-set";

import { connectedClient, type FixtureCaller } from "./fixtures";

const NONE = {
  destroys: false,
  idempotent: false,
  outside: false,
  spendsAi: false,
};

/** A run as the fixture store keeps it. */
interface StoredRun {
  readonly owner: string;
  state: string;
  progress?: { stage?: string; done?: number; total?: number };
  result?: unknown;
  failure?: { code: string; message: string };
  readonly createdAt: string;
  updatedAt: string;
}

const EXPORT_OUTPUT = z.object({ count: z.number().int() }).strict();
/**
 * A run as the status operation shows it. Its progress is required, null
 * when the record has none: a concise answer keeps only required fields, and
 * the status call an agent is told to make asks for no format.
 */
const RUN_VIEW = z
  .object({
    id: z.string(),
    state: z.string(),
    progress: z
      .object({
        stage: z.string().optional(),
        done: z.number().optional(),
        total: z.number().optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();

/** The long operation: exports a collection's entries in the background. */
const EXPORT_ENTRIES: AgentOperation = {
  id: "entries.export",
  summary: "Export entries.",
  description: "Exports a collection's entries in the background.",
  input: z.object({ collection: z.string() }).strict(),
  output: EXPORT_OUTPUT,
  level: "read",
  effects: NONE,
  doors: ["chat", "site"],
  chatExposed: true,
  long: true,
};

/** The status operation: a run's state and progress. */
const GET_JOB: AgentOperation = {
  id: "jobs.get",
  summary: "Get a background run.",
  description: "Gets a background run's state, progress and outcome.",
  input: z.object({ id: z.string() }).strict(),
  output: RUN_VIEW,
  level: "read",
  effects: { ...NONE, idempotent: true },
  doors: ["chat", "site"],
  chatExposed: true,
};

/** The cancel operation: asks a run to stop at its next safe point. */
const CANCEL_JOB: AgentOperation = {
  id: "jobs.cancel",
  summary: "Cancel a background run.",
  description: "Asks a background run to stop at its next safe point.",
  input: z.object({ id: z.string() }).strict(),
  output: RUN_VIEW,
  level: "change",
  effects: { ...NONE, idempotent: true },
  doors: ["chat", "site"],
  chatExposed: true,
};

const JOB_NAMES: ReadonlyMap<string, string> = new Map([
  ["entries.export", "export_entries"],
  ["jobs.get", "get_job"],
  ["jobs.cancel", "cancel_job"],
]);
const JOB_TABLE: readonly ToolTableRow[] = [...JOB_NAMES].map(
  ([operation, name]) => ({ name, operation })
);

/** A fixture engine over a run store: starts runs, reports them and cancels them, each only for its owner. */
class FixtureRuns {
  readonly runs = new Map<string, StoredRun>();
  /** Every operation run, in order. */
  readonly ran: string[] = [];

  jobOf(id: string): OperationJob {
    const run = this.runs.get(id);
    if (!run) throw NextlyError.notFound();
    return {
      id,
      state: run.state,
      ...(run.progress ? { progress: run.progress } : {}),
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      ...(run.state === "done" ? { result: run.result } : {}),
      ...(run.failure ? { failure: run.failure } : {}),
    };
  }

  /** Moves the run `id` on, as its runner would. */
  advance(id: string, change: Partial<StoredRun>): void {
    const run = this.runs.get(id);
    if (!run) throw new Error(`no run ${id}`);
    Object.assign(run, change, { updatedAt: "2026-12-03T10:05:00.000Z" });
  }

  /** The run `id` as `caller` may see it: someone else's is not found, as the engine answers. */
  private owned(id: string, caller: FixtureCaller): OperationJob {
    const run = this.runs.get(id);
    if (!run || run.owner !== caller.person) throw NextlyError.notFound();
    return this.jobOf(id);
  }

  private view(job: OperationJob): OperationOutcome {
    return {
      result: { id: job.id, state: job.state, progress: job.progress ?? null },
      job,
    };
  }

  run(
    operation: AgentOperation,
    input: unknown,
    caller: FixtureCaller
  ): OperationOutcome {
    this.ran.push(operation.id);
    if (operation.id === "entries.export") {
      const id = `run-${this.runs.size + 1}`;
      this.runs.set(id, {
        owner: caller.person,
        state: "queued",
        createdAt: "2026-12-03T10:00:00.000Z",
        updatedAt: "2026-12-03T10:00:00.000Z",
      });
      return { result: null, job: this.jobOf(id) };
    }
    const { id } = z.object({ id: z.string() }).parse(input);
    if (operation.id === "jobs.get") return this.view(this.owned(id, caller));
    if (operation.id === "jobs.cancel") {
      this.owned(id, caller);
      this.advance(id, { state: "cancelled" });
      return this.view(this.jobOf(id));
    }
    throw new Error(`no fixture for ${operation.id}`);
  }
}

/** A source over `operations` running on `runs`. */
function jobSource(
  runs: FixtureRuns,
  operations: readonly AgentOperation[] = [EXPORT_ENTRIES, GET_JOB, CANCEL_JOB]
): OperationSource<FixtureCaller> {
  return {
    operations,
    toolNameOf: operation => JOB_NAMES.get(operation.id) ?? operation.id,
    run: async (operation, input, caller) => runs.run(operation, input, caller),
  };
}

function jobTools(
  runs: FixtureRuns,
  operations?: readonly AgentOperation[]
): ToolSet<FixtureCaller> {
  return toolSetWithTable(
    jobSource(runs, operations),
    { door: "chat" },
    JOB_TABLE
  );
}

type Connected = Awaited<ReturnType<typeof connectedClient>>;
const open: Connected[] = [];

async function connect(
  ...args: Parameters<typeof connectedClient>
): Promise<Connected> {
  const connected = await connectedClient(...args);
  open.push(connected);
  // The client checks structured content against the schemas it listed.
  await connected.client.listTools();
  return connected;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map(connected => connected.close()));
});

function textOf(result: { content?: unknown }): string {
  const first: unknown = Array.isArray(result.content)
    ? result.content[0]
    : undefined;
  return typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof first.text === "string"
    ? first.text
    : "";
}

describe("a long tool's call, for an app that can't follow tasks", () => {
  it("answers with the run and the tools that follow it, and starts one run", async () => {
    const runs = new FixtureRuns();
    const { client } = await connect(jobTools(runs));
    const answer = await client.callTool({
      name: "export_entries",
      arguments: { collection: "posts" },
    });
    expect(answer.isError).toBeFalsy();
    // Not a task: this app declared no Tasks extension.
    expect(answer).not.toHaveProperty("resultType", "task");
    expect(answer.structuredContent).toEqual({
      job: { id: "run-1", state: "queued" },
      statusTool: "get_job",
      cancelTool: "cancel_job",
    });
    const text = textOf(answer);
    expect(text).toContain("`run-1`");
    expect(text).toContain('Call `get_job` with `{"id":"run-1"}`');
    expect(text).toContain("call `cancel_job` with the same to stop it");
    expect(runs.ran).toEqual(["entries.export"]);
  });

  it("follows the run through the status tool: progress part-way, then the outcome", async () => {
    const runs = new FixtureRuns();
    const { client } = await connect(jobTools(runs));
    await client.callTool({
      name: "export_entries",
      arguments: { collection: "posts" },
    });
    runs.advance("run-1", {
      state: "running",
      progress: { stage: "Exporting entries", done: 5, total: 20 },
    });
    const partWay = await client.callTool({
      name: "get_job",
      arguments: { id: "run-1" },
    });
    expect(partWay.structuredContent).toEqual({
      id: "run-1",
      state: "running",
      progress: { stage: "Exporting entries", done: 5, total: 20 },
    });

    runs.advance("run-1", { state: "done", result: { count: 20 } });
    const ended = await client.callTool({
      name: "get_job",
      arguments: { id: "run-1" },
    });
    expect(ended.structuredContent).toMatchObject({
      id: "run-1",
      state: "done",
    });
  });

  it("stops the run through the cancel tool", async () => {
    const runs = new FixtureRuns();
    const { client } = await connect(jobTools(runs));
    await client.callTool({
      name: "export_entries",
      arguments: { collection: "posts" },
    });
    const cancelled = await client.callTool({
      name: "cancel_job",
      arguments: { id: "run-1" },
    });
    expect(cancelled.structuredContent).toMatchObject({ state: "cancelled" });
    expect(runs.runs.get("run-1")?.state).toBe("cancelled");
  });

  it("refuses a long run the engine answered without its run, as a defect, and logs it", async () => {
    const runs = new FixtureRuns();
    const source = jobSource(runs);
    const broken: OperationSource<FixtureCaller> = {
      ...source,
      run: async (operation, input, caller) =>
        operation.id === "entries.export"
          ? { result: null }
          : source.run(operation, input, caller),
    };
    const { client, logged } = await connect(
      toolSetWithTable(broken, { door: "chat" }, JOB_TABLE)
    );
    const answer = await client.callTool({
      name: "export_entries",
      arguments: { collection: "posts" },
    });
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.structuredContent)).toContain(
      "INTERNAL_ERROR"
    );
    // The defect first, then the refusal's own log, as for any internal error.
    expect(logged[0]?.message).toBe(
      "@nextlyhq/mcp: a long operation answered without its run"
    );
  });
});

describe("a door serving long tools", () => {
  it("lists no output schema for a long tool, and keeps every other tool's", () => {
    const tools = jobTools(new FixtureRuns()).tools;
    const schemaOf = (name: string): unknown =>
      tools.find(tool => tool.name === name)?.definition.outputSchema;
    expect(schemaOf("export_entries")).toBeUndefined();
    expect(schemaOf("get_job")).toBeDefined();
    expect(schemaOf("cancel_job")).toBeDefined();
  });

  it("refuses to start without the status and cancel tools, naming the long tool", () => {
    expect(() =>
      jobTools(new FixtureRuns(), [EXPORT_ENTRIES, GET_JOB])
    ).toThrowError(
      /The long tools "export_entries" need the operations "jobs.get" and "jobs.cancel"/
    );
    expect(() =>
      jobTools(new FixtureRuns(), [EXPORT_ENTRIES, CANCEL_JOB])
    ).toThrowError(/"export_entries"/);
    // Without a long tool, neither is needed.
    expect(() => jobTools(new FixtureRuns(), [GET_JOB])).not.toThrow();
  });

  it("shows a long tool only to a caller who may use the status and cancel tools", async () => {
    const runs = new FixtureRuns();
    const { client } = await connect(jobTools(runs), {
      allows: operation => operation.id !== "jobs.cancel",
    });
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(["get_job"]);
    const hidden = await client
      .callTool({ name: "export_entries", arguments: { collection: "posts" } })
      .catch((error: unknown) => error);
    expect(String(hidden)).toMatch(/Unknown tool\./);
    expect(runs.ran).toEqual([]);
  });
});
