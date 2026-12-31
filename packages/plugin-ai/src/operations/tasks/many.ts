import {
  checkBulkAIJobAs,
  defineOperation,
  NextlyError,
  type AITaskOfPlugin,
  type OperationAICaller,
  type OperationDefinition,
  type PluginRouteIdentity,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { microToUsd } from "../../budgets/money";
import { BULK_PERMISSION, managesSettings } from "../../bulk/access";
import {
  askedOf,
  CONFIRM,
  confirmedOf,
  estimateJob,
  type JobAsked,
} from "../../bulk/estimate";
import { BULK_MAX_ENTRIES, type JobTask } from "../../bulk/job";
import { costKept } from "../../bulk/price";
import { planConfirmed, startConfirmed } from "../../bulk/start";
import { bulkSiteOf } from "../../bulk/started";
import { jobOf, jobView } from "../../bulk/view";
import { BUDGET_WORDS } from "../../pipeline/errors";
import type { AIRuntime } from "../../runtime";
import { aiCallerOf } from "../caller";

import { namesOf } from "./names";
import {
  COLLECTION,
  describedAs,
  ENTRY_ID,
  FIELD,
  MICRO_USD,
  titleOf,
} from "./shapes";

/** What the job is asked to do, and the estimate it agrees to once it is shown one. */
const INPUT = z.strictObject({
  collection: COLLECTION.describe("The collection the entries are in"),
  field: FIELD.describe("The field each result is for"),
  entries: z
    .array(ENTRY_ID)
    .min(1)
    .max(BULK_MAX_ENTRIES)
    .describe("The entries, by their ids"),
  confirm: CONFIRM.describe(
    "The estimate you agree to, as a dry run gives it"
  ).optional(),
});
type JobInputGiven = z.infer<typeof INPUT>;

/** What a start answers. What a job cost in the end is its own to say, by its id. */
const OUTPUT = z.object({
  job: z.string(),
  /** False where this very job was started before, and is answered again. */
  started: z.boolean(),
  state: z.string(),
  entries: z.number(),
  /** The most it may cost, estimated: an entry with a saved answer costs nothing. */
  estimate: z.object({ costMicroUsd: MICRO_USD }),
  /** What it cost so far. */
  costMicroUsd: z.number(),
  /** The page that says how to run the site's jobs, where nothing does. */
  noRunner: z.string().nullable(),
});

/** What a plan of a job says of it: what the run it is made for reads back. */
const PLANNED = z.object({
  costMicroUsd: MICRO_USD,
  toSend: z.number(),
  confirm: z.string(),
});
type Planned = z.infer<typeof PLANNED>;

const NO_PRICE = "at a cost nobody can estimate, since the model has no price";
const money = (micro: number | null): string =>
  micro === null ? NO_PRICE : `estimated at $${microToUsd(micro)}`;
/** What a job may cost, each of its entries sent. */
const mostMoney = (micro: number | null): string =>
  micro === null
    ? NO_PRICE
    : `estimated at $${microToUsd(micro)} at the most, of the site's AI budget`;

const entriesOf = (count: number): string =>
  count === 1 ? "1 entry" : `${count.toLocaleString("en-US")} entries`;

/** The caller, refused unless they may run bulk AI jobs: "Use AI" and "Run bulk AI jobs", both. */
async function bulkIdentity(
  caller: OperationAICaller
): Promise<PluginRouteIdentity> {
  const identity = await caller.identity();
  await checkBulkAIJobAs(identity);
  return identity;
}

/** The plan of a job nobody was shown yet: its estimate, with what agrees to it. */
async function estimated(
  runtime: AIRuntime,
  caller: OperationAICaller,
  asked: JobAsked
): Promise<{ steps: string[]; planned: Planned }> {
  const identity = await bulkIdentity(caller);
  const told = await estimateJob(
    bulkSiteOf(runtime).db,
    runtime,
    identity,
    asked,
    await managesSettings({ id: identity.user.id, holds: caller.holds })
  );
  const { toSend, costMicroUsd, confirm } = told;
  const counts = [
    [told.saved, "with a saved answer, which costs nothing"],
    [told.cannotRun, "that can't be run"],
  ] as const;
  return {
    steps: [
      `Send ${entriesOf(toSend)} of ${told.entries} to ${told.provider} · ${told.model}, one at a time in the background, ${mostMoney(costMicroUsd)}`,
      ...counts
        .filter(([count]) => count > 0)
        .map(([count, what]) => `Of the rest, ${entriesOf(count)} ${what}`),
      ...(told.overBudget === null
        ? []
        : [
            `This is more than ${BUDGET_WORDS[told.overBudget]} has left: the job pauses there, and keeps what is done`,
          ]),
      "Keep each result as a suggestion, for a person to accept or dismiss",
      `To start it, run this again with --confirm ${confirm}`,
    ],
    planned: { costMicroUsd, toSend, confirm },
  };
}

/** The plan of a job whose estimate was agreed to: refused where it is no longer that job. */
async function agreed(
  runtime: AIRuntime,
  caller: OperationAICaller,
  asked: JobAsked,
  confirm: string
): Promise<{ steps: string[]; planned: Planned }> {
  const plan = await planConfirmed(
    bulkSiteOf(runtime).db,
    runtime,
    { identity: await bulkIdentity(caller) },
    confirmedOf({ ...asked, confirm })
  );
  const entry = costKept(plan.entryCost);
  const count = asked.entries.length;
  // Not looked at again for saved answers, so this is the most it may cost.
  const costMicroUsd = entry === null ? null : entry * count;
  return {
    steps: [
      `Start the job that was estimated, over ${entriesOf(count)} on ${plan.role.provider} · ${plan.role.model}, ${mostMoney(costMicroUsd)}`,
      "Keep each result as a suggestion, for a person to accept or dismiss",
    ],
    planned: { costMicroUsd, toSend: count, confirm },
  };
}

/** The refusal of a start that agrees to no estimate, with the estimate to agree to. */
function notAgreed({ costMicroUsd, toSend, confirm }: Planned): NextlyError {
  return NextlyError.invalidInput({
    message: `This job would send ${entriesOf(toSend)} to a model, ${money(costMicroUsd)}, and nobody agreed to that yet. Nothing was started. To start it, run it again with --confirm ${confirm}.`,
    logContext: { reason: "ai-job-estimate-not-agreed" },
  });
}

/**
 * The operation that runs `task` over many entries in a background job, for a
 * task that may. It takes two runs: the first gives the estimate and starts
 * nothing, and the second says it back, so nobody, an agent least of all,
 * spends on many entries at a cost they weren't told. It asks for "Run bulk AI
 * jobs", and starts the one kind of job the package's own route does.
 */
export function runJobOperation(
  runtime: AIRuntime,
  task: AITaskOfPlugin
): OperationDefinition {
  const name: JobTask = { owner: task.owner, name: task.name };
  const jobAsked = ({ collection, field, entries }: JobInputGiven): JobAsked =>
    askedOf({ task: name, target: { collection, field }, entries });
  return defineOperation({
    ...namesOf("jobs", task.owner, task.name),
    version: 1,
    aliases: [],
    summary: `Run the AI task ${titleOf(task)} over many entries (spends the site's AI budget)`,
    description: `Runs an AI task over up to ${BULK_MAX_ENTRIES.toLocaleString("en-US")} entries in a background job on the site, with the site's own AI key and its monthly budgets.${describedAs(task)} Call it with a dry run first: that gives the estimate, sends nothing, and says what to give as confirm. Without confirm nothing is started. Each result waits as a suggestion; only a person accepts one. Follow the job and its cost with jobs.get.`,
    input: INPUT,
    output: OUTPUT,
    positional: ["entries"],
    level: "draft",
    effects: {
      destroys: false,
      // The same confirm starts one job, however often it is sent.
      idempotent: true,
      outside: true,
      spendsAi: true,
    },
    doors: ["local", "site"],
    permission: { kind: "permission", name: BULK_PERMISSION },
    dryRun: true,
    long: false,
    examples: [
      {
        summary: "What two entries would cost",
        input: {
          collection: "posts",
          field: "summary",
          entries: ["<entry-id>", "<entry-id>"],
        },
      },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (context, input) => {
      const caller = aiCallerOf(context);
      const asked = jobAsked(input);
      const { steps, planned } =
        input.confirm === undefined
          ? await estimated(runtime, caller, asked)
          : await agreed(runtime, caller, asked, input.confirm);
      // Before the run is let go ahead and counted, not as it starts: an agent
      // told to agree first can then start the job it agrees to.
      if (input.confirm === undefined && context.dryRun !== true) {
        throw notAgreed(planned);
      }
      return {
        steps,
        triggers: [],
        // No count of items. A job changes no entry, so it is no bulk change
        // that a copy of the site has to come before; and an agent's start of
        // one on a live site takes all it may change in 10 minutes, as a plan
        // of a plugin's that names no count does.
        target: { task: name, planned },
      };
    },
    run: async (context, input) => {
      const caller = aiCallerOf(context);
      const planned = PLANNED.parse(context.plan?.target["planned"]);
      if (input.confirm === undefined) throw notAgreed(planned);
      const { run, started } = await startConfirmed(
        bulkSiteOf(runtime),
        runtime,
        {
          identity: await bulkIdentity(caller),
          apiKeyId: caller.apiKeyId ?? null,
        },
        confirmedOf({ ...jobAsked(input), confirm: input.confirm })
      );
      const job = jobOf(run);
      if (job === null) {
        throw NextlyError.internal({
          logContext: { reason: "ai-bulk-run-unreadable", runId: run.id },
        });
      }
      const { state, entries, costMicroUsd, noRunner } = jobView(job, null);
      return {
        job: run.id,
        started,
        state,
        entries,
        estimate: { costMicroUsd: planned.costMicroUsd },
        costMicroUsd,
        noRunner,
      };
    },
    text: ({ job, started, entries, estimate, noRunner }) => [
      started
        ? `Started job ${job} over ${entriesOf(entries)}, ${mostMoney(estimate.costMicroUsd)}.`
        : `This job was started already: ${job}, over ${entriesOf(entries)}.`,
      `See how far it is and what it cost: nextly jobs get ${job}`,
      ...(noRunner === null
        ? []
        : [`Nothing runs this site's background jobs yet: ${noRunner}`]),
    ],
  });
}
