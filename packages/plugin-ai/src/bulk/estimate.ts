import { randomBytes } from "node:crypto";

import {
  aiTaskStatusAs,
  describeAITask,
  NextlyError,
  runAITaskAs,
  type AITaskDescribed,
  type PluginContext,
  type PluginRouteIdentity,
} from "@nextlyhq/plugin-sdk";
import type { AIModelRole } from "nextly/ai-contract";
import { z } from "zod";

import { TASK_NAMED } from "../budgets/rules";
import type { BudgetNamed } from "../pipeline/errors";
import type { ResolvedRole } from "../roles/resolve";
import type { AIRuntime } from "../runtime";

import { budgetsLeft, budgetsTold, type BudgetLeft } from "./budgets";
import { BULK_MAX_ENTRIES, type JobTarget, type JobTask } from "./job";
import { costKept, entryCostOf, type EntryCost } from "./price";
import { digestOf } from "./suggestions";

type Db = PluginContext["db"];

/** How long an estimate looks for saved answers; entries it didn't reach count as paid. */
const LOOK_MS = 15_000;
/** How many entries it looks at side by side. */
const LOOK_AT_ONCE = 4;

/** What a job is asked to do. */
export interface JobAsked {
  readonly task: JobTask;
  readonly target: JobTarget;
  /** The entries, by id, each once. */
  readonly entries: string[];
}

const ASKED = {
  task: z.strictObject({ ...TASK_NAMED }),
  target: z.strictObject({
    collection: z.string().min(1).max(100),
    field: z.string().min(1).max(200),
  }),
  entries: z.array(z.string().min(1).max(64)).min(1).max(BULK_MAX_ENTRIES),
};
const ESTIMATE_BODY = z.strictObject(ASKED);
/** An estimate's `confirm`: the digest of what it showed, and what is its alone. */
export const CONFIRM: z.ZodString = z
  .string()
  .regex(/^[0-9a-f]{64}\.[0-9a-f]{32}$/, {
    message: "give it as the estimate gave it",
  });
const START_BODY = z.strictObject({ ...ASKED, confirm: CONFIRM });

const once = (entries: readonly string[]): string[] => [...new Set(entries)];

/** How many entries a body names, where it names a list of them. */
function namedEntries(body: unknown): number {
  const entries =
    typeof body === "object" && body !== null && "entries" in body
      ? body.entries
      : undefined;
  return Array.isArray(entries) ? entries.length : 0;
}

/** The refusal of a body that asks for no job, or for one too large. */
function askRefused(body: unknown, confirm: boolean): NextlyError {
  const named = namedEntries(body);
  const most = BULK_MAX_ENTRIES.toLocaleString("en-US");
  return NextlyError.invalidInput({
    message:
      named > BULK_MAX_ENTRIES
        ? `A job takes at most ${most} entries, and this one has ${named.toLocaleString("en-US")}. Run it in parts.`
        : `Send { "task": { "owner", "name" }, "target": { "collection", "field" }, "entries": [ids]${confirm ? ', "confirm": the estimate\'s' : ""} }, with 1 to ${most} entries.`,
    logContext: { reason: "ai-bulk-body-invalid" },
  });
}

/** What an estimate's body asks for, or its refusal. */
export function askedOf(body: unknown): JobAsked {
  const parsed = ESTIMATE_BODY.safeParse(body);
  if (!parsed.success) throw askRefused(body, false);
  return { ...parsed.data, entries: once(parsed.data.entries) };
}

/** A start as asked for: the job, and the estimate it confirms. */
export interface JobConfirmed {
  readonly asked: JobAsked;
  /** The digest of what the estimate showed. */
  readonly shown: string;
  /** The whole of what the estimate gave, which starts one job however often it is sent. */
  readonly confirm: string;
}

/** What a start's body asks for, with the estimate it confirms. */
export function confirmedOf(body: unknown): JobConfirmed {
  const parsed = START_BODY.safeParse(body);
  if (!parsed.success) throw askRefused(body, true);
  const { confirm, ...asked } = parsed.data;
  return {
    asked: { ...asked, entries: once(asked.entries) },
    shown: confirm.slice(0, confirm.indexOf(".")),
    confirm,
  };
}

/** Digits of a confirm's time: milliseconds in hexadecimal, enough for any date. */
const TIME_DIGITS = 12;

/**
 * What an estimate made at `now` is confirmed by: the digest of what it showed,
 * then what is its alone, so that sent twice, by a second press of the button,
 * it starts one job. That begins with when it was made ({@link estimatedAt}).
 */
const confirmOf = (shown: string, now: Date): string =>
  `${shown}.${now.getTime().toString(16).padStart(TIME_DIGITS, "0")}${randomBytes(10).toString("hex")}`;

/** When the estimate that `confirm` confirms was made. */
export const estimatedAt = (confirm: string): Date =>
  new Date(
    Number.parseInt(
      confirm.slice(confirm.indexOf(".") + 1).slice(0, TIME_DIGITS),
      16
    )
  );

/** The task `name` names, refused where this site has none by that name. */
export function knownTask(name: JobTask): AITaskDescribed {
  const task = describeAITask(name);
  if (task === undefined) {
    throw NextlyError.notFound({
      message: `There is no AI task "${name.owner}/${name.name}" on this site.`,
      logContext: { reason: "ai-task-unknown-here" },
    });
  }
  return task;
}

/**
 * Whether a job may run a task: it says it may run over many entries, and its
 * results wait for a person as suggestions. The one rule: for the operation a
 * task gets, for a job's start, and for each of its entries, since a deployment
 * can change the task meanwhile.
 */
export const mayRunInJob = (task: {
  readonly bulk?: boolean;
  readonly resultGoesTo: string;
}): boolean => task.bulk === true && task.resultGoesTo === "suggestion";

/** The task `name` names, refused where it isn't one a job may run. */
export function bulkTask(name: JobTask): AITaskDescribed {
  const task = knownTask(name);
  if (!mayRunInJob(task.declaration)) {
    throw NextlyError.invalidInput({
      message: task.declaration.bulk
        ? `The AI task "${name.owner}/${name.name}" can't run over many entries: only a task whose results wait for review as suggestions can.`
        : `The AI task "${name.owner}/${name.name}" can't run over many entries: it doesn't say that it may.`,
      logContext: { reason: "ai-bulk-task-not-bulk" },
    });
  }
  return task;
}

/** A job as it would run now: its task, the model, and one entry's estimated cost. */
export interface JobPlan {
  readonly task: AITaskDescribed;
  readonly role: ResolvedRole;
  /** In micro-dollars, or the refusal a run gets where a model has no price. */
  readonly entryCost: number | NextlyError;
  /** The digest of what the starter confirms: it changes with anything they were shown to decide on. */
  readonly shown: string;
}

/**
 * The digest of what an estimate shows: of the entries in any order, the task's
 * version, the model and its fallback, and what one entry costs. A change to
 * any of them is another job than the one confirmed.
 */
export function shownOf(
  asked: JobAsked,
  version: number,
  role: Pick<ResolvedRole, "provider" | "model" | "fallback">,
  entryCost: EntryCost
): string {
  return digestOf({
    ...asked,
    entries: [...asked.entries].sort(),
    version,
    model: [role.provider, role.model],
    fallback: [role.fallback?.provider, role.fallback?.model],
    entryCost,
  });
}

/**
 * The job `asked` as it would run now for `caller`, who is refused where they
 * may not run its task on the collection. The estimate and the start both make
 * it, so a start that confirms another digest is asking for something else than was
 * shown: other entries, another model, or another price.
 */
export async function planOf(
  db: Db,
  runtime: AIRuntime,
  caller: PluginRouteIdentity,
  asked: JobAsked,
  now: Date
): Promise<JobPlan> {
  const task = bulkTask(asked.task);
  const role = await runtime.role(task.role);
  const status = await aiTaskStatusAs(caller, asked.task, {
    collection: asked.target.collection,
  });
  if (status?.available !== true) {
    throw NextlyError.forbidden({
      logContext: {
        reason: "ai-bulk-task-not-available",
        why: status?.reason,
        permission: status?.permission,
      },
    });
  }
  const entryCost = await entryCostOf(db, runtime, task, role, now);
  return {
    task,
    role,
    entryCost,
    shown: shownOf(asked, task.declaration.version, role, costKept(entryCost)),
  };
}

/** The codes of a run refused for its entry alone. */
const ENTRY_REFUSED: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "AI_TARGET_NOT_FOUND",
  "INVALID_INPUT",
  "VALIDATION_ERROR",
]);

/** What looking at a job's entries found. */
interface Looked {
  readonly saved: number;
  readonly cannotRun: number;
  readonly notLooked: number;
}

/**
 * Asks of each entry whether a saved answer would do, as `caller` and with
 * nothing sent, spent or recorded. One whose run would be refused is counted
 * as such; where every one would be, the first refusal is thrown, since it
 * says what to put right. A refusal of the whole job is thrown at once.
 */
async function lookAt(
  caller: PluginRouteIdentity,
  asked: JobAsked
): Promise<Looked> {
  const until = Date.now() + LOOK_MS;
  const { entries, target, task } = asked;
  let next = 0;
  let saved = 0;
  let stopped = false;
  const refused: NextlyError[] = [];
  const look = async (id: string): Promise<void> => {
    try {
      const { output } = await runAITaskAs(caller, {
        task,
        input: {},
        target: { ...target, id },
        probe: true,
      });
      if ((output as { cached?: unknown } | null)?.cached === true) saved += 1;
    } catch (error) {
      if (!NextlyError.is(error) || !ENTRY_REFUSED.has(String(error.code))) {
        stopped = true;
        throw error;
      }
      refused.push(error);
    }
  };
  const looking = async (): Promise<void> => {
    while (!stopped && Date.now() < until) {
      const id = entries[next];
      if (id === undefined) return;
      next += 1;
      await look(id);
    }
  };
  await Promise.all(Array.from({ length: LOOK_AT_ONCE }, looking));
  const [first] = refused;
  if (first !== undefined && refused.length === entries.length) throw first;
  return {
    saved,
    cannotRun: refused.length,
    notLooked: entries.length - next,
  };
}

/** A job's estimate, shown before it starts. Every amount is an estimate, in micro-dollars. */
export interface JobEstimate {
  readonly task: JobTask & { readonly title: string };
  readonly target: JobTarget;
  readonly entries: number;
  /** Entries with a saved answer, which cost nothing. */
  readonly saved: number;
  /** Entries that aren't there, or that the caller may not have a result for. */
  readonly cannotRun: number;
  /** Entries nobody looked at in the time there was; counted as sent. */
  readonly notLooked: number;
  readonly toSend: number;
  readonly role: AIModelRole;
  readonly provider: string;
  readonly model: string;
  /** Null where a model has no price. */
  readonly costMicroUsd: number | null;
  readonly budgets: readonly BudgetLeft[];
  /** The first budget with less left than the job may cost: it may start, and pauses there. */
  readonly overBudget: BudgetNamed | null;
  /** Sent back to start this very job, once. */
  readonly confirm: string;
}

/** Estimates the job `asked` for `caller`; nothing is sent to a model. */
export async function estimateJob(
  db: Db,
  runtime: AIRuntime,
  caller: PluginRouteIdentity,
  asked: JobAsked,
  managesSettings: boolean
): Promise<JobEstimate> {
  const now = new Date();
  const { task, role, entryCost, shown } = await planOf(
    db,
    runtime,
    caller,
    asked,
    now
  );
  const looked = await lookAt(caller, asked);
  const entries = asked.entries.length;
  const toSend = entries - looked.saved - looked.cannotRun;
  const costMicroUsd =
    typeof entryCost === "number" ? entryCost * toSend : null;
  const budgets = await budgetsLeft(
    db,
    asked.task,
    caller.user.id,
    costMicroUsd,
    now
  );
  return {
    task: { ...asked.task, title: task.title },
    target: asked.target,
    entries,
    ...looked,
    toSend,
    role: role.role,
    provider: role.provider,
    model: role.model,
    costMicroUsd,
    budgets: budgetsTold(budgets, managesSettings),
    overBudget: budgets.find(each => each.over)?.budget ?? null,
    confirm: confirmOf(shown, now),
  };
}
