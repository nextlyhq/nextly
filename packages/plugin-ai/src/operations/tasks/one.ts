import {
  defineOperation,
  runAITaskAs,
  type AITaskOfPlugin,
  type OperationAICaller,
  type OperationDefinition,
} from "@nextlyhq/plugin-sdk";
import type { AIRunTarget } from "nextly/ai-contract";
import { z } from "zod";

import { microToUsd } from "../../budgets/money";
import { USE_PERMISSION } from "../../bulk/access";
import { assertRoom } from "../../bulk/budgets";
import { knownTask } from "../../bulk/estimate";
import type { JobTask } from "../../bulk/job";
import { costKept, entryCostOf } from "../../bulk/price";
import { bulkSiteOf } from "../../bulk/started";
import type { AIRuntime } from "../../runtime";
import { aiCallerOf } from "../caller";

import { namesOf } from "./names";
import {
  COLLECTION,
  COST,
  describedAs,
  ENTRY_ID,
  ESTIMATE,
  FIELD,
  jsonLines,
  published,
  titleOf,
  type Cost,
  type Estimate,
} from "./shapes";

/** Where a run points, as its operation's input says it: each part left out where it names none. */
interface Pointed {
  readonly collection?: string | undefined;
  readonly id?: string | undefined;
  readonly field?: string | undefined;
}

/** The input's fields for a task whose result is kept beside or in one field of one entry. */
const KEPT_IN_A_FIELD = {
  collection: COLLECTION.describe("The collection the entry is in"),
  id: ENTRY_ID.describe("The entry, by its id"),
  field: FIELD.describe("The field the result is for"),
};

/** The input's fields for a task that only answers. */
const READ_ALONE = {
  collection: COLLECTION.describe(
    "The collection, or the Single, the task reads"
  ).optional(),
  id: ENTRY_ID.describe("The entry the task reads, by its id").optional(),
};

/** `pointed` as core takes a run's target, or none where it names nothing. */
function targetOf({ collection, id, field }: Pointed): AIRunTarget | undefined {
  if (collection === undefined) return undefined;
  return {
    collection,
    ...(id === undefined ? {} : { id }),
    ...(field === undefined ? {} : { field }),
  };
}

/** What a run would be asked: the task's input, and where it points. */
interface Asked {
  readonly input: unknown;
  readonly target?: AIRunTarget;
}

/**
 * What a run would cost, with nothing sent and nothing spent. The run is
 * admitted by core exactly as a real one, so whoever may not make it is refused
 * here; then a saved answer is looked for, which costs nothing whatever a
 * budget says; and only a run that would be sent is refused for want of room in
 * a budget.
 */
async function estimate(
  runtime: AIRuntime,
  name: JobTask,
  caller: OperationAICaller,
  asked: Asked
): Promise<Estimate> {
  const { db } = bulkSiteOf(runtime);
  const task = knownTask(name);
  const identity = await caller.identity();
  const { output } = await runAITaskAs(identity, {
    task: name,
    ...asked,
    probe: true,
  });
  const saved = (output as { cached?: unknown } | null)?.cached === true;
  const role = await runtime.role(task.role);
  const { provider, model } = role;
  if (saved) return { provider, model, costMicroUsd: 0, saved };
  await assertRoom(db, runtime, name, identity.user.id);
  const cost = await entryCostOf(db, runtime, task, role, new Date());
  return { provider, model, costMicroUsd: costKept(cost), saved };
}

/** An estimate as a plan's line says it. */
function estimateLine({
  provider,
  model,
  costMicroUsd,
  saved,
}: Estimate): string {
  if (saved) return "Use the saved answer: nothing is sent, and it costs $0";
  const cost =
    costMicroUsd === null
      ? "at a cost nobody can estimate, since the model has no price"
      : `estimated at $${microToUsd(costMicroUsd)} of the site's AI budget`;
  return `Send what the task reads to ${provider} · ${model}, ${cost}`;
}

/** Where the task's result goes, as a plan's line says it. */
function resultLine(
  goesTo: AITaskOfPlugin["resultGoesTo"],
  { collection, id, field }: Pointed
): string {
  const place = `"${field ?? ""}" of ${collection ?? ""}/${id ?? ""}`;
  switch (goesTo) {
    case "suggestion":
      return `Keep the result as a suggestion beside ${place}, for a person to accept or dismiss`;
    case "draft":
      return `Save the result in ${place}, as a draft`;
    case "caller":
      return "Answer the result, and keep it nowhere";
  }
}

/** What a run of a task's operation answers. */
interface TaskResult {
  /** The model's answer, checked against the task's own shape. */
  result: unknown;
  /** The suggestion that waits for a person, for a task that makes one. */
  suggestion: { id: string } | null;
  /** The draft that was saved, for a task that saves one. */
  draft: { versionNo: number | null; keptBack: string[] } | null;
  estimate: Estimate;
  cost: Cost;
}
const resultShape = (task: AITaskOfPlugin): z.ZodType<TaskResult> =>
  z.object({
    result: published(task.output, "output"),
    suggestion: z.object({ id: z.string() }).nullable(),
    draft: z
      .object({
        versionNo: z.number().nullable(),
        keptBack: z.array(z.string()),
      })
      .nullable(),
    estimate: ESTIMATE,
    cost: COST,
  });

/** A run's answer as a person reads it: what was kept, or the answer itself, then its cost. */
export function taskText({
  result,
  suggestion,
  draft,
  estimate: before,
  cost,
}: TaskResult): readonly string[] {
  const kept =
    suggestion !== null
      ? [`Kept as suggestion ${suggestion.id}, for a person to accept.`]
      : draft !== null
        ? [
            "Saved as a draft.",
            ...(draft.keptBack.length === 0
              ? []
              : [`Left as it was: ${draft.keptBack.join(", ")}.`]),
          ]
        : jsonLines(result);
  const usd = (micro: number | null): string =>
    micro === null
      ? "unknown (the model has no price)"
      : `$${microToUsd(micro)}`;
  return [
    ...kept,
    before.saved
      ? "Cost: $0, from a saved answer."
      : `Cost: ${usd(cost.costMicroUsd)}, estimated at ${usd(before.costMicroUsd)} before it ran (${cost.model ?? before.model}, ${cost.tokensIn} tokens in, ${cost.tokensOut} out).`,
  ];
}

/**
 * The operation that runs `task` once: a command and, by its ID, a call an
 * agent makes, on this machine and through a live site's command door. It asks
 * for "Use AI", core judges its target as every AI run's, and the run is held
 * to the same budgets and recorded in the same ledger.
 *
 * Never on the door outside AI apps use, which look and read alone, nor marked
 * for them.
 */
export function runTaskOperation(
  runtime: AIRuntime,
  task: AITaskOfPlugin
): OperationDefinition {
  const name: JobTask = { owner: task.owner, name: task.name };
  const kept = task.resultGoesTo !== "caller";
  const given = published(task.input, "input")
    .default({})
    .describe("What the task is given, in --data");
  const askedOf = ({
    input,
    ...pointed
  }: Pointed & { input: unknown }): Asked => {
    const target = targetOf(pointed);
    return { input, ...(target === undefined ? {} : { target }) };
  };
  return defineOperation({
    ...namesOf("tasks", task.owner, task.name),
    version: 1,
    aliases: [],
    summary: `Run the AI task ${titleOf(task)} (spends the site's AI budget)`,
    description: `Runs an AI task on the site, with the site's own AI key and its monthly budgets.${describedAs(task)} Never publishes. A dry run says what it would cost and sends nothing. Answers the estimate and what it cost.`,
    // One shape for both, so the handlers read one type; which parts are
    // required is what the task's result needs.
    input: (kept
      ? z.strictObject({ ...KEPT_IN_A_FIELD, input: given })
      : z
          .strictObject({ ...READ_ALONE, input: given })
          .refine(
            ({ collection, id }) =>
              id === undefined || collection !== undefined,
            { path: ["collection"], message: "name the entry's collection" }
          )) as z.ZodType<Pointed & { input: unknown }>,
    output: resultShape(task),
    // What an action that writes drafts is, whatever becomes of the result: an
    // agent held to reading spends nothing.
    level: "draft",
    effects: {
      // A draft's earlier value stays in the entry's history.
      destroys: task.resultGoesTo === "draft",
      idempotent: false,
      // What the task reads goes to the AI provider.
      outside: true,
      spendsAi: true,
    },
    doors: ["local", "site"],
    permission: { kind: "permission", name: USE_PERMISSION },
    dryRun: true,
    long: false,
    examples: [
      {
        summary: kept ? "On one field of one entry" : "On what it is given",
        input: kept
          ? { collection: "posts", id: "<entry-id>", field: "summary" }
          : {},
      },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (context, input) => {
      const before = await estimate(
        runtime,
        name,
        aiCallerOf(context),
        askedOf(input)
      );
      return {
        steps: [estimateLine(before), resultLine(task.resultGoesTo, input)],
        triggers: [],
        target: { task: { ...name, version: task.version }, estimate: before },
        removesForGood: false,
        // One result, which is what an agent's limit on a live site counts.
        summary: {
          action: "Run",
          count: 1,
          unit: { one: "AI task", other: "AI tasks" },
          detail: titleOf(task),
        },
      };
    },
    run: async (context, input) => {
      const caller = aiCallerOf(context);
      const { output, usage, suggestion, draft } = await runAITaskAs(
        await caller.identity(),
        {
          task: name,
          ...askedOf(input),
          startedBy: "cli",
          agent: caller.agent,
        }
      );
      return {
        result: output ?? null,
        suggestion: suggestion === undefined ? null : { id: suggestion.id },
        draft:
          draft === undefined
            ? null
            : { versionNo: draft.versionNo, keptBack: [...draft.keptBack] },
        // The one its plan was made with, just before.
        estimate: ESTIMATE.parse(context.plan?.target["estimate"]),
        cost: {
          model: usage.model,
          tokensIn: usage.tokensIn,
          tokensOut: usage.tokensOut,
          costMicroUsd: usage.estimatedCostMicroUsd,
        },
      };
    },
    text: result => taskText(result),
  });
}
