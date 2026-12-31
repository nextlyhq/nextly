/**
 * The access step's guards around background runs, which the database-backed suite never reaches:
 *
 * - an operation judged on the run it reads or steers that is not one of core's jobs operations
 *   is refused at the access step too, whatever the person holds, should it reach the run path
 *   without the list's check;
 * - a plan reads runs and never steers one: a cancel asked for while planning is refused, and
 *   the run's record is never asked to cancel; the run itself may (the control);
 * - a resume names the step its plan was told, so a run that went on and paused anew meanwhile,
 *   which may ask something else, isn't resumed by it.
 *
 * What separates a correct path from a plausible broken one: trust granted by the declaration
 * alone (a plugin's `background-run` operation follows every run of a person with
 * `manage-background-jobs`), and a plan given the same record as the run (a dry run cancels).
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import type { DataRunView } from "../../domains/data/runs/data-runs";
import type { OperationDefinition } from "../definition";
import { JOBS_OPERATIONS } from "../core/jobs";
import { assembleOperationList } from "../list";
import type { OperationRunRecord } from "../long/runs";
import { accessFor } from "../run/access";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  type ApprovalDecider,
} from "../run/approval";
import type { RunCaller } from "../run/request";

import { writeOperation } from "./fixtures";
import {
  queuedStubRun,
  STUB_EXPORT,
  stubExportOperation,
} from "./long-run-fixtures";
import { NO_ROWS } from "./run-fixtures";

/** Someone who holds every permission, `manage-background-jobs` included. */
const MANAGER: RunCaller = {
  kind: "person",
  person: { id: "u1", name: "Mo" },
  holds: () => Promise.resolve(true),
  isSuperAdmin: () => Promise.resolve(true),
};

const FOLLOWS_RUNS = {
  kind: "background-run",
  reason: "A person follows the runs of the operations they may run.",
} as const;

/** A run's record that answers one run, and counts what it is asked to steer. */
function recordOf() {
  const run = { id: "r1", kind: "stub.export" } as DataRunView;
  const record = {
    start: vi.fn(() => Promise.resolve(run)),
    get: vi.fn(() => Promise.resolve(run)),
    list: vi.fn(() => Promise.resolve([run])),
    cancel: vi.fn(() => Promise.resolve(run)),
    resume: vi.fn(() => Promise.resolve(run)),
    kindOf: vi.fn(() => Promise.resolve("stub.export")),
    maySteer: vi.fn(() => Promise.resolve(true)),
    mayRead: vi.fn(() => Promise.resolve(false)),
  } satisfies OperationRunRecord;
  return record;
}

/** A core jobs operation that cancels a run, in its plan or in its run, as `where` says. */
function cancelling(where: "plan" | "run"): OperationDefinition {
  return writeOperation({
    id: `jobs.cancel-in-${where}`,
    command: ["jobs", `cancel-in-${where}`],
    input: z.object({ id: z.string() }),
    examples: [{ summary: "One run", input: { id: "r1" } }],
    permission: FOLLOWS_RUNS,
    plan: async (context, input) => {
      if (where === "plan") {
        await context.runs?.record.cancel((input as { id: string }).id);
      }
      return { steps: ["Cancel it"], triggers: [], target: {} };
    },
    run: async (context, input) => {
      await context.runs?.record.cancel((input as { id: string }).id);
      return {};
    },
  });
}

describe("the access step, for an operation judged on a background run", () => {
  it("refuses one that is not core's own jobs operation, whatever the person holds", async () => {
    const answer = await accessFor(
      {
        id: "jobs.peek",
        command: ["jobs", "peek"],
        source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
        permission: FOLLOWS_RUNS,
        level: "read",
        effects: {
          destroys: false,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
      },
      "local",
      MANAGER
    );
    expect(answer.kind).toBe("refused");
    expect(
      answer.kind === "refused" && answer.error instanceof CliError
        ? answer.error.code
        : undefined
    ).toBe("OPERATION_NOT_TRUSTED");

    // The control: core's own, asked by the same person, follows every run.
    const own = await accessFor(
      {
        id: "jobs.peek",
        command: ["jobs", "peek"],
        source: { kind: "core" },
        permission: FOLLOWS_RUNS,
        level: "read",
        effects: {
          destroys: false,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
      },
      "local",
      MANAGER
    );
    expect(own).toMatchObject({ kind: "allowed", follows: "all" });
  });
});

describe("the access step, for an operation that steers the run it names", () => {
  const steerOp = (level: "read" | "change") => ({
    id: level === "read" ? "jobs.get" : "jobs.cancel",
    command: ["jobs", level === "read" ? "get" : "cancel"],
    source: { kind: "core" } as const,
    permission: FOLLOWS_RUNS,
    level,
    effects: {
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
  });
  const readsWith = (answer: boolean) => {
    const maySteer = vi.fn((_id: string, _steerer: { id: string }) =>
      Promise.resolve(answer)
    );
    return {
      maySteer,
      runs: {
        kindOf: () => Promise.resolve("acme-billing.export"),
        operations: [],
        maySteer,
      },
    };
  };

  it("refuses a steer the run's kind refuses, even to someone who follows every run", async () => {
    const { runs, maySteer } = readsWith(false);
    const answer = await accessFor(steerOp("change"), "local", MANAGER, {
      input: { id: "r1" },
      runs,
    });
    expect(
      answer.kind === "refused" && answer.error instanceof CliError
        ? answer.error.code
        : answer.kind
    ).toBe("BACKGROUND_RUN_STEER_REFUSED");
    expect(maySteer).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ id: "u1" })
    );
  });

  it("tells the kind which API key asks, and of none for a person who asks themselves", async () => {
    const { runs, maySteer } = readsWith(true);
    const steer = (caller: RunCaller) =>
      accessFor(steerOp("change"), "local", caller, {
        input: { id: "r1" },
        runs,
      });
    await steer({ ...MANAGER, apiKeyId: "key-1" });
    await steer(MANAGER);
    expect(maySteer.mock.calls.map(([, steerer]) => steerer)).toEqual([
      expect.objectContaining({ id: "u1", apiKeyId: "key-1" }),
      expect.not.objectContaining({ apiKeyId: expect.anything() as unknown }),
    ]);
  });

  it("lets a steer the kind allows go on, and never asks it of a read (controls)", async () => {
    const allowing = readsWith(true);
    expect(
      await accessFor(steerOp("change"), "local", MANAGER, {
        input: { id: "r1" },
        runs: allowing.runs,
      })
    ).toMatchObject({ kind: "allowed", follows: "all" });

    const refusing = readsWith(false);
    expect(
      await accessFor(steerOp("read"), "local", MANAGER, {
        input: { id: "r1" },
        runs: refusing.runs,
      })
    ).toMatchObject({ kind: "allowed", follows: "all" });
    expect(refusing.maySteer).not.toHaveBeenCalled();
  });
});

describe("a plan of an operation that steers runs", () => {
  it("can read runs but never cancel one; the run itself may (control)", async () => {
    const list = await assembleOperationList({
      core: [cancelling("plan"), cancelling("run")],
    });
    const record = recordOf();
    const ask = (operation: string) =>
      list.run(
        { operation, input: { id: "r1" }, door: "local", caller: MANAGER },
        {
          activity: NO_ROWS,
          approval: LOCAL_AND_DEPLOY_APPROVALS,
          runs: { record, operations: list.operations },
        }
      );

    const planned = await ask("jobs.cancel-in-plan");
    expect(planned).toMatchObject({ status: "failed", exitCode: 1 });
    expect(record.cancel).not.toHaveBeenCalled();

    const ran = await ask("jobs.cancel-in-run");
    expect(ran).toMatchObject({ status: "done", exitCode: 0 });
    expect(record.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("nextly jobs resume", () => {
  it("resumes the run only as its plan was told it stands", async () => {
    const list = await assembleOperationList({ core: JOBS_OPERATIONS });
    const run: DataRunView = { ...queuedStubRun(), state: "paused", step: 4 };
    const record = {
      ...recordOf(),
      get: vi.fn(() => Promise.resolve(run)),
      resume: vi.fn((_id: string, _as?: { step?: number }) =>
        Promise.resolve(run)
      ),
    } satisfies OperationRunRecord;
    const outcome = await list.run(
      {
        operation: "jobs.resume",
        input: { id: run.id },
        door: "local",
        caller: MANAGER,
      },
      {
        activity: NO_ROWS,
        approval: LOCAL_AND_DEPLOY_APPROVALS,
        runs: { record, operations: list.operations },
      }
    );
    expect(outcome).toMatchObject({ exitCode: 0 });
    expect(record.resume.mock.calls).toEqual([[run.id, { step: 4 }]]);
  });
});

describe("a long operation on a door that keeps no runs", () => {
  it("fails before its plan is approved, never after; with runs the approval is asked (control)", async () => {
    const list = await assembleOperationList({ core: [stubExportOperation] });
    const approval = {
      decide: vi.fn(() => Promise.resolve({ kind: "run" as const })),
    } satisfies ApprovalDecider;
    const ask = (runs?: OperationRunRecord) =>
      list.run(
        {
          operation: STUB_EXPORT,
          input: { items: 3 },
          door: "local",
          caller: MANAGER,
        },
        {
          activity: NO_ROWS,
          approval,
          ...(runs === undefined
            ? {}
            : { runs: { record: runs, operations: list.operations } }),
        }
      );

    const without = await ask();
    expect(without).toMatchObject({ status: "failed", exitCode: 1 });
    expect(approval.decide).not.toHaveBeenCalled();

    const run = queuedStubRun();
    const record = {
      ...recordOf(),
      start: vi.fn(() => Promise.resolve(run)),
    } satisfies OperationRunRecord;
    const started = await ask(record);
    expect(started).toMatchObject({ status: "started", exitCode: 0 });
    expect(approval.decide).toHaveBeenCalledTimes(1);
    expect(record.start).toHaveBeenCalledTimes(1);
  });
});
