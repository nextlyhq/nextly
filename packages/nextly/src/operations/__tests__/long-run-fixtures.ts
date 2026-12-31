/**
 * A long operation and the run kind that does its work, for the tests of long runs and the jobs
 * operations: `stub.export` "exports" posts one per step, counting them, and ends with how many it
 * exported, its output. A second long operation, `stub.purge`, needs a permission an editor lacks,
 * so whose runs a person may follow can be told apart.
 *
 * Each step calls `onStep` first, which a test uses to stop part-way, to say where it got to, or
 * to hold a step under way.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import type { DataRunView } from "../../domains/data/runs/data-runs";
import {
  defineRunKind,
  RunKindRegistry,
  type RunKind,
  type RunStepContext,
} from "../../domains/data/runs/run-kinds";
import { defineOperation, type OperationDefinition } from "../definition";

import { FIXTURE_POSTS } from "./local-door-fixtures";

export const STUB_EXPORT = "stub.export";
export const STUB_PURGE = "stub.purge";

/** The run's input, as the operation hands it over. */
type StubInput = { items: number };
type StubPosition = { at: number };

/** A write a step makes inside the transaction that saves it. */
export type StubWrite = (tx: TransactionContext) => Promise<void>;

/** What a step is told, for a test's hook. */
export type StubStep = RunStepContext<StubInput, StubPosition>;

const EXPORT_OUTPUT = z.object({ exported: z.number().int() });

/** A long operation, `kind`: its run exports `items` posts, one per step. */
function stubLong(
  id: typeof STUB_EXPORT | typeof STUB_PURGE,
  permission: string
): OperationDefinition {
  const verb = id.split(".")[1];
  return defineOperation({
    id,
    version: 1,
    command: ["stub", verb],
    aliases: [],
    summary: `A stub long operation (${verb})`,
    description: "Runs in the background, one item per step.",
    input: z.object({ items: z.number().int().min(1).max(50).optional() }),
    output: EXPORT_OUTPUT,
    level: "draft",
    effects: {
      destroys: false,
      idempotent: false,
      outside: false,
      spendsAi: false,
    },
    doors: ["local", "site", "chat"],
    chatExposed: true,
    permission: { kind: "permission", name: permission },
    dryRun: true,
    long: true,
    examples: [{ summary: "Three items", input: { items: 3 } }],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    plan: (_context, input) =>
      Promise.resolve({
        steps: [`${verb} ${input.items ?? 3} items in the background`],
        triggers: [],
        target: {},
      }),
    run: (_context, input) => Promise.resolve({ items: input.items ?? 3 }),
    text: result => [`Exported ${result.exported}.`],
  });
}

/** Exports posts; anyone who may update them may run it, and follow its runs. */
export const stubExportOperation = stubLong(
  STUB_EXPORT,
  `update-${FIXTURE_POSTS}`
);

/** The same work under a permission the editor lacks. */
export const stubPurgeOperation = stubLong(
  STUB_PURGE,
  `delete-${FIXTURE_POSTS}`
);

/** The run kind doing a stub operation's work, one item per step. */
export function stubRunKind(
  kind: typeof STUB_EXPORT | typeof STUB_PURGE,
  onStep?: (step: StubStep) => void | Promise<void>,
  writeFor?: (step: StubStep) => StubWrite | undefined
): RunKind<StubInput, StubPosition> {
  return defineRunKind<StubInput, StubPosition>({
    kind,
    start: input =>
      Promise.resolve({
        position: { at: 0 },
        stage: "exporting",
        counts: { items: { done: 0, total: input.items } },
      }),
    step: async context => {
      await onStep?.(context);
      const at = context.position.at + 1;
      const total = context.input.items;
      const write = writeFor?.(context);
      return {
        ...(write === undefined ? {} : { write }),
        position: { at },
        stage: at === total ? "done" : "exporting",
        counts: { items: { done: at, total } },
        ...(at === total ? { finished: { result: { exported: total } } } : {}),
      };
    },
  });
}

/**
 * A registry holding both stub kinds, `onStep` called at each step of either, and the write
 * `writeFor` names, where it names one, made in the step's own transaction.
 */
export function stubKinds(
  onStep?: (step: StubStep) => void | Promise<void>,
  writeFor?: (step: StubStep) => StubWrite | undefined
): RunKindRegistry {
  const kinds = new RunKindRegistry();
  kinds.register(stubRunKind(STUB_EXPORT, onStep, writeFor));
  kinds.register(stubRunKind(STUB_PURGE, onStep, writeFor));
  return kinds;
}

/**
 * A run of the stub export just queued for the jobs runner, whole, as the run record answers it:
 * for tests that stand in for the record rather than keep runs in a database.
 */
export function queuedStubRun(): DataRunView {
  const at = new Date("2026-12-01T00:00:00.000Z");
  return {
    id: "run-1",
    kind: STUB_EXPORT,
    state: "queued",
    stage: "exporting",
    counts: { items: { done: 0, total: 3 } },
    position: { at: 0 },
    input: { items: 3 },
    step: 0,
    planDigest: null,
    startedBy: "u1",
    onBehalfOf: null,
    siteRole: null,
    backupId: null,
    runsIn: "jobs",
    runnerId: null,
    heldUntil: null,
    cancelRequestedAt: null,
    error: null,
    result: null,
    queuedAt: at,
    startedAt: null,
    endedAt: null,
    updatedAt: at,
    noRunner: null,
    runnerStopped: false,
    // Queued, so a cancel stops it at once.
    cancelsAtOnce: true,
  };
}
