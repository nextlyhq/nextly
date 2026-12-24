/**
 * Sending a plan of several operations to a saved site's command door in one call
 * (`{ plan: [{ operation, input }, ...], dryRun? }`), and reading what the door answers: the plan
 * held as one approval request (202), run at once with each operation's result, or, for a dry run,
 * each operation's plan and what a run would do.
 *
 * Every call goes through the command line's one way to call a site (`callSite`), naming the
 * protocol version, and everything the site sends is parsed with bounded schemas, the ones a
 * single run's answer is read with, before any of it reaches a terminal. A refusal that names
 * operations of the plan (`planItems` in its data) says which, by their place, counting from 1.
 *
 * @module cli/door-client/plan-on-site
 * @experimental
 */
import { z } from "zod";

import { callSite, terminalText, type SiteFetch } from "../commands/login-site";
import { planAnswerLost } from "../errors/areas/plans";
import { siteCallFailed } from "../errors/areas/sites";
import { CliError } from "../errors/cli-error";

import { ItemResultSchema } from "./approval-on-site";
import { doorHeaders } from "./discovery";
import {
  doorRefusal,
  SiteApprovalRefSchema,
  SitePlanSchema,
  type ReachedSite,
} from "./site-run";

/**
 * What an operation of a plan declares, as the site states it, that the question a person's own
 * plan asks before it is sent reads (`questionFor`), beside its plan's `effects`: whether it works
 * on content, and its permission. One the command line can't read is left out, and the question
 * is then decided as for an operation that may remove content.
 */
const DeclaredSchema = z
  .object({
    content: z.enum(["read", "write"]).optional(),
    permission: z.object({
      kind: z.string().max(64),
      name: z.string().max(200).optional(),
    }),
  })
  .optional()
  .catch(undefined);

/**
 * One operation of a plan as a site's answer names it: its ID, what it declares, and its plan,
 * with whether the operation removes data (`effects.destroys`). A site that leaves the effects
 * out is read as one whose operation may remove data.
 */
const PlanItemSchema = z.object({
  operation: z.string().max(200),
  declared: DeclaredSchema,
  plan: SitePlanSchema.extend({
    effects: z.object({ destroys: z.boolean() }).optional(),
  }),
});

/** A plan held as one approval request: 202, exit 5. */
const HeldPlanSchema = z.object({
  status: z.literal("held"),
  exitCode: z.number().int().min(0).max(255),
  approval: SiteApprovalRefSchema,
  items: z.array(PlanItemSchema).max(100),
});

/** A plan that ran at once: whole (`done`), or up to the operation that stopped it. */
const RanPlanSchema = z.object({
  status: z.enum(["done", "stopped"]),
  exitCode: z.number().int().min(0).max(255),
  results: z.array(ItemResultSchema).max(100),
});

/** A dry run of a plan: each operation's plan, the combined summary, and what a run would do. */
const PlannedPlanSchema = z.object({
  status: z.literal("planned"),
  exitCode: z.number().int().min(0).max(255),
  wouldBe: z.enum(["run", "held", "refused"]),
  summary: z
    .object({
      title: z
        .string()
        .max(20_000)
        .transform(text => text.slice(0, 500)),
    })
    .nullable(),
  items: z.array(PlanItemSchema).max(100),
  error: z
    .object({
      code: z.string().max(100),
      message: z.string().max(2000),
      data: z
        .object({ planItems: z.array(z.number().int().min(0)).max(100) })
        .partial()
        .optional(),
    })
    .optional(),
});

/** What a site's door answers a plan with, by its status. */
const PlanAnswerSchema = z.discriminatedUnion("status", [
  HeldPlanSchema,
  RanPlanSchema,
  PlannedPlanSchema,
]);

/**
 * How a plan sent to a site ended, as its door answered.
 *
 * @experimental
 */
export type SitePlanAnswer = z.output<typeof PlanAnswerSchema>;

/**
 * One operation of a plan, as the command line sends it: the operation's ID, as the site's
 * discovery document lists it, and its input.
 *
 * @experimental
 */
export interface PlanOperation {
  readonly operation: string;
  readonly input?: unknown;
  /** The command words it was asked for by, which a refusal naming it shows. */
  readonly words: readonly string[];
}

/**
 * The body a plan is sent as. Its size, as JSON, is what the site's body limit holds, so a caller
 * measures it (`planBodyBytes`) before sending it.
 */
function planBody(
  operations: readonly PlanOperation[],
  dryRun: boolean
): Record<string, unknown> {
  return {
    plan: operations.map(each => ({
      operation: each.operation,
      ...(each.input === undefined ? {} : { input: each.input }),
    })),
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/**
 * The size in bytes of the plan's body as it is sent: JSON, in UTF-8, as the site measures it.
 *
 * @experimental
 */
export function planBodyBytes(
  operations: readonly PlanOperation[],
  dryRun: boolean
): number {
  return Buffer.byteLength(JSON.stringify(planBody(operations, dryRun)));
}

/** The places in the plan a refusal's data names, read from the answer's body. */
function placesOf(body: Record<string, unknown>): number[] {
  const parsed = z
    .object({
      error: z.object({
        data: z.object({
          planItems: z.array(z.number().int().min(0)).max(100),
        }),
      }),
    })
    .safeParse(body);
  return parsed.success ? parsed.data.error.data.planItems : [];
}

/**
 * The operations at `places` of `operations`, by their place counting from 1 and their command
 * words: "operation 2 (`nextly posts publish`)".
 */
function placesText(
  places: readonly number[],
  operations: readonly PlanOperation[]
): string {
  return places
    .map(place => {
      const words = operations[place]?.words;
      return words === undefined
        ? `operation ${place + 1}`
        : `operation ${place + 1} (\`nextly ${words.join(" ")}\`)`;
    })
    .join(" and ");
}

/**
 * `refusal` naming the operations of the plan it is about, where the site named them: the same
 * code, cause, next step and context, its words led by which operations (`lead`, such as "The
 * plan was refused at"), and their places added to its context (`planItems`).
 */
function atPlaces(
  refusal: CliError,
  places: readonly number[],
  operations: readonly PlanOperation[],
  lead = "The plan was refused at"
): CliError {
  if (places.length === 0) return refusal;
  return new CliError(refusal.code, {
    what: `${lead} ${placesText(places, operations)}: ${refusal.what}`,
    why: refusal.why,
    next: refusal.next,
    context: { ...refusal.logContext, planItems: [...places] },
  });
}

/**
 * The error a plan that ran and stopped part-way ends with, or undefined for one that did not
 * stop: the stopping operation's own, as the site answered it, read as a refusal of the door is
 * (`doorRefusal`: a code of the command line's own as that code, any other as the site's), led by
 * which operation stopped it, with its place in the error's context.
 *
 * @experimental
 */
export function stoppedPlanError(
  saved: ReachedSite["saved"],
  answer: SitePlanAnswer,
  operations: readonly PlanOperation[]
): CliError | undefined {
  if (answer.status !== "stopped") return undefined;
  const place = answer.results.length - 1;
  const error = answer.results[place]?.error;
  if (error === undefined) return undefined;
  // The plan's answer, 200, is the one that carried the error.
  const refusal = doorRefusal(saved, { status: 200, body: { error } });
  return atPlaces(refusal, [place], operations, "The plan stopped at");
}

/**
 * Sends the plan of `operations` to `site`'s door, as its credential, and answers how it ended.
 *
 * @throws CliError naming why the door refused it, and which of its operations, or why it failed.
 * @experimental
 */
export async function runPlanOnSite(
  site: ReachedSite,
  plan: { operations: readonly PlanOperation[]; dryRun: boolean },
  fetcher: SiteFetch
): Promise<SitePlanAnswer> {
  const answer = await callSite(fetcher, site.saved.url, "/command", {
    method: "POST",
    bearer: site.token,
    headers: doorHeaders(),
    body: planBody(plan.operations, plan.dryRun),
  });
  if (answer === null) {
    // A dry run changes nothing, so its lost answer is any call's that failed partway.
    throw plan.dryRun
      ? siteCallFailed(site.saved.url, null, { code: null, message: null })
      : planAnswerLost(site.saved.url);
  }
  if (answer.status !== 200 && answer.status !== 202) {
    throw atPlaces(
      doorRefusal(site.saved, answer),
      placesOf(answer.body),
      plan.operations
    );
  }
  const parsed = PlanAnswerSchema.safeParse(answer.body);
  if (!parsed.success) {
    throw siteCallFailed(site.saved.url, answer.status, {
      code: null,
      message: "Its answer is not one this command line can read.",
    });
  }
  return parsed.data;
}

/**
 * A dry run's refusal, as a person reads it: the operations it names and the site's own words,
 * made safe to print.
 *
 * @experimental
 */
export function plannedRefusalText(
  error: NonNullable<Extract<SitePlanAnswer, { status: "planned" }>["error"]>,
  operations: readonly PlanOperation[]
): string {
  const places = error.data?.planItems ?? [];
  const where =
    places.length === 0 ? "" : ` at ${placesText(places, operations)}`;
  return `It would be refused${where}: ${terminalText(error.message)} (${terminalText(error.code)})`;
}
