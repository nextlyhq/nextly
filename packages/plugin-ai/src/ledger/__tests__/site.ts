/**
 * A started site for the ledger's and the budgets' integration suites: core
 * with the package's own pipeline, a model server on this machine as the
 * provider, and plugins whose tasks the suites run. Runs go through core's
 * `nextly.ai.run`, and the package's routes through core's handler, so what
 * a suite reads is what a site does.
 *
 * The model server answers every request with `{ alt: ANSWER }`, having used
 * 5 tokens in and 3 out. Priced at $1,000 and $2,000 per million tokens, a
 * run's row costs 11,000 micro-dollars, and the estimate a budget is checked
 * with (2,000 in and 1,000 out, the default) is 4,000,000.
 */
import {
  definePlugin,
  NextlyError,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { vi } from "vitest";
import { z } from "zod";

import { aiPlugin } from "../../plugin";
import { pipelineSiteOf } from "../../pipeline/register";
import { pipelineRunner } from "../../pipeline/runner";
import type { AIRuntime } from "../../runtime";

import { writeLedgerRow, type LedgerRow } from "../record";
import { ledgerOf, type LedgerSite } from "../started";

import { startLedgerModels, type LedgerModels } from "./model-server";
import { spendTable, usageMonthlyTable, usageTable } from "../tables";
import type { LedgerRowRead } from "../totals";

/** A phrase in the content, the input and the answer of a run, and nowhere in the ledger. */
export const PHRASE = "violet-heron-crossing";
/** What the model server answers every request with. */
export const ANSWER: string = `A ${PHRASE} at dusk.`;
/** The plugin whose tasks most runs are of. */
export const OWNER = "@test/ledger";
/** A run's row cost and a run's estimate at {@link PRICE}, in micro-dollars. */
export const ROW_COST = 11_000;
export const ESTIMATE = 4_000_000;
/** The stub model's price, as the AI settings take it: dollars per million tokens. */
export const PRICE: {
  readonly overrides: readonly {
    provider: string;
    model: string;
    inUsdPerMillion: number;
    outUsdPerMillion: number;
  }[];
} = {
  overrides: [
    {
      provider: "stub",
      model: "small",
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 2_000,
    },
    // An embedding is priced by what it sends: 6 tokens cost 6,000.
    {
      provider: "stub",
      model: "vectors",
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 0,
    },
    // The fallback's model has the same name and a dearer price: 18,000.
    {
      provider: "backup",
      model: "vectors",
      inUsdPerMillion: 3_000,
      outUsdPerMillion: 0,
    },
  ],
};

const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];

/** One task answering `{ alt }` (or `output`) on the fast role. */
function task(
  name: string,
  reads: readonly string[],
  output: z.ZodType = z.object({ alt: z.string() })
) {
  return {
    name,
    version: 1,
    title: name,
    description: `The ${name} task.`,
    input: z.object({ hint: z.string() }),
    output,
    role: "fast" as const,
    instructions: "Describe the entry in one sentence.",
    reads,
    resultGoesTo: "caller" as const,
  };
}

/** A plugin `name` declaring `tasks`. */
function taskPlugin(
  name: string,
  tasks: readonly ReturnType<typeof task>[]
): PluginDefinition {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { aiTasks: [...tasks] },
  });
}

/**
 * What a run or an embedding answered: its output and usage, or its error's
 * code, message, status and the seconds its caller is asked to wait.
 */
export interface Answered {
  readonly output: unknown;
  readonly usage: { readonly estimatedCostMicroUsd: number | null } | null;
  readonly code: string | null;
  readonly message: string | null;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;
  /** A refusal's public data, as an answer over the API carries it; null for an answer. */
  readonly publicData: Readonly<Record<string, unknown>> | null;
}

/** An error as {@link Answered} gives it. */
function refusal(error: unknown): Answered {
  if (!NextlyError.is(error)) {
    return { ...answered(null, null), code: String(error) };
  }
  const data: Record<string, unknown> = { ...(error.publicData ?? {}) };
  const wait = data["retryAfterSeconds"];
  return {
    ...answered(null, null),
    code: String(error.code),
    message: error.publicMessage,
    status: error.statusCode,
    retryAfterSeconds: typeof wait === "number" ? wait : null,
    publicData: data,
  };
}

/** What a suite reaches on its started site. */
export interface LedgerTestSite {
  readonly site: TestNextly;
  readonly models: LedgerModels;
  /** The embedding role's fallback, on another provider with a model of the same name. */
  readonly backup: LedgerModels;
  /** The ledger as the package's steps reach it. */
  readonly ledger: () => LedgerSite;
  /** The package's runtime, as the plugin started it. */
  readonly runtime: () => AIRuntime;
  /** The site's first account, its super admin, and its full-access key. */
  readonly ownerId: string;
  readonly ownerKey: string;
  /** An account holding no AI permission, and its key. */
  readonly strangerKey: string;
  readonly postId: string;
  /** A run of `owner/name` as the owner on the post: its output, or its error's code and message. */
  run(
    name: string,
    options?: {
      owner?: string;
      agent?: { id: string };
      /** How the run says it started, which core keeps where it can stand behind it. */
      startedBy?: "admin" | "cli" | "bulk" | "api";
      jobId?: string;
      /** The run's input hint, which goes into its request; a short one by default. */
      hint?: string;
    }
  ): Promise<Answered>;
  /** Texts embedded through core as the owner: what core answered, or its error. */
  embed(texts: readonly string[]): Promise<Answered>;
  /** A package route through core's handler, as `bearer`. */
  route(
    method: "GET" | "PUT",
    path: string,
    bearer: string,
    body?: unknown
  ): Promise<Response>;
  /** Every ledger row, as read. */
  rows(): Promise<LedgerRowRead[]>;
  /** Adds a row to the ledger as the usage step writes one. */
  seed(
    row: Partial<LedgerRow> & { costMicroUsd: number | null }
  ): Promise<string>;
  /** Empties the ledger, its monthly totals and its spend counters. */
  clear(): Promise<void>;
  destroy(): Promise<void>;
}

/** What a run or an embedding that went through answered. */
function answered(
  output: unknown,
  usage: { readonly estimatedCostMicroUsd: number | null } | null
): Answered {
  return {
    output,
    usage,
    code: null,
    message: null,
    status: null,
    retryAfterSeconds: null,
    publicData: null,
  };
}

/** Boots the site on `dialect`, with the stub model priced through the AI settings' route. */
export async function startLedgerSite(
  dialect: TestDialect
): Promise<LedgerTestSite> {
  vi.stubEnv("AI_STUB_KEY", "sk-stub-ledger");
  const models = await startLedgerModels({ alt: ANSWER });
  let backup: LedgerModels | undefined;
  try {
    backup = await startLedgerModels({ alt: ANSWER });
    return await startOn(dialect, models, backup);
  } catch (error) {
    // A start that failed part-way leaves no server listening behind it.
    vi.unstubAllEnvs();
    await Promise.allSettled([models.close(), backup?.close()]);
    throw error;
  }
}

/** The site itself, its model servers already listening. */
async function startOn(
  dialect: TestDialect,
  models: LedgerModels,
  backup: LedgerModels
): Promise<LedgerTestSite> {
  let runtime: AIRuntime | undefined;
  const ai = aiPlugin(
    {
      providers: [
        {
          kind: "openai-compatible",
          id: "stub",
          baseURL: models.baseURL,
          apiKeyEnv: "AI_STUB_KEY",
        },
        {
          kind: "openai-compatible",
          id: "backup",
          baseURL: backup.baseURL,
          apiKeyEnv: "AI_STUB_KEY",
        },
      ],
      roles: {
        fast: { provider: "stub", model: "small" },
        embedding: {
          provider: "stub",
          model: "vectors",
          fallback: { provider: "backup", model: "vectors" },
        },
      },
    },
    started => {
      runtime = started;
      return pipelineRunner(started, {
        site: pipelineSiteOf(started),
        // The cache keeps no answers yet: this task's run is answered from
        // it, as a cached run is.
        steps: {
          cacheLook: run =>
            Promise.resolve(
              run.task.name === "remembered"
                ? { answer: { alt: "From the cache." } }
                : undefined
            ),
        },
      });
    }
  );
  const site = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [
      { slug: "posts", fields: [{ name: "title", type: "text" as const }] },
    ],
    seedPublic: true,
    plugins: [
      taskPlugin(OWNER, [
        task("describe", ["title"]),
        task("remembered", ["title"]),
        // The model's `{ alt }` isn't this shape, so core refuses the answer.
        task("unusable", ["title"], z.object({ caption: z.string() })),
      ]),
      // Two plugins' tasks of one name.
      taskPlugin("@test/media", [task("alt-text", [])]),
      taskPlugin("@test/seo", [task("alt-text", [])]),
      // The task "Test my key" runs, under the package's own name.
      {
        ...ai,
        contributes: {
          ...ai.contributes,
          aiTasks: [task("test", [])],
        },
      },
    ],
  });
  try {
    const owner = await site.nextly.users.create({
      email: "owner@ledger.test",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    });
    const ownerId = String((owner.item as { id: string | number }).id);
    const keyOf = async (userId: string) =>
      (
        await site.nextly.apiKeys.create({
          userId,
          name: `key-${userId}`,
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;
    const stranger = await site.nextly.users.create({
      email: "stranger@ledger.test",
      password: "Password123!",
      data: { name: "Stranger", isActive: true },
    });
    const post = await site.nextly.create({
      collection: "posts",
      data: { title: `The ${PHRASE} post` },
      overrideAccess: true,
    });
    const postId = String((post.item as { id: string | number }).id);

    const ledger = (): LedgerSite => {
      const reached = runtime === undefined ? undefined : ledgerOf(runtime);
      if (reached === undefined) throw new Error("the AI plugin never started");
      return reached;
    };

    const route: LedgerTestSite["route"] = (method, path, bearer, body) => {
      const [pathname, query] = path.split("?");
      const params = [
        ...PREFIX,
        ...(pathname ?? "").split("/").filter(Boolean),
      ];
      return createDynamicHandlers()[method](
        new Request(
          `http://localhost/api/${params.join("/")}${query === undefined ? "" : `?${query}`}`,
          {
            method,
            headers: {
              authorization: `Bearer ${bearer}`,
              ...(body === undefined
                ? {}
                : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }
        ),
        { params: Promise.resolve({ params }) }
      );
    };

    const tested: LedgerTestSite = {
      site,
      runtime: () => {
        if (runtime === undefined)
          throw new Error("the AI plugin never started");
        return runtime;
      },
      models,
      backup,
      ledger,
      ownerId,
      ownerKey: await keyOf(ownerId),
      strangerKey: await keyOf(
        String((stranger.item as { id: string | number }).id)
      ),
      postId,
      run: (name, options = {}) =>
        site.nextly.ai
          .run({
            user: { id: ownerId },
            ...(options.agent === undefined ? {} : { agent: options.agent }),
            ...(options.startedBy === undefined
              ? {}
              : { startedBy: options.startedBy }),
            ...(options.jobId === undefined ? {} : { jobId: options.jobId }),
            task: { owner: options.owner ?? OWNER, name },
            input: { hint: options.hint ?? `for the ${PHRASE} gallery` },
            target: { collection: "posts", id: postId },
          })
          .then(result => answered(result.output, result.usage), refusal),
      embed: texts =>
        site.nextly.ai
          .embed({ user: { id: ownerId }, texts: [...texts] })
          .then(result => answered(result.vectors, result.usage), refusal),
      route,
      rows: () => ledger().db.select(usageTable).all(),
      seed: async row =>
        (
          await writeLedgerRow(ledger().db, {
            at: new Date(),
            month: new Date().toISOString().slice(0, 7),
            taskOwner: OWNER,
            taskName: "describe",
            taskVersion: 1,
            provider: "stub",
            model: "small",
            role: "fast",
            tokensIn: 5,
            tokensOut: 3,
            personId: ownerId,
            agentId: null,
            startedBy: "api",
            jobId: null,
            result: "kept",
            ...row,
          })
        ).id,
      clear: async () => {
        const db = ledger().db;
        await db.delete(usageTable).where(isNotNull(db.table(usageTable).id));
        await db
          .delete(usageMonthlyTable)
          .where(isNotNull(db.table(usageMonthlyTable).id));
        await db.delete(spendTable).where(isNotNull(db.table(spendTable).id));
      },
      // The model servers close whether or not the site's own end fails.
      destroy: async () => {
        vi.unstubAllEnvs();
        try {
          await site.destroy();
        } finally {
          await Promise.allSettled([models.close(), backup.close()]);
        }
      },
    };
    const priced = await route("PUT", "prices", tested.ownerKey, PRICE);
    if (priced.status !== 200) {
      throw new Error(`pricing the stub model answered ${priced.status}`);
    }
    // The package makes its runner at the first run, after the start: one run
    // now hands over the runtime the ledger is reached through. Each suite
    // empties the ledger before every case, this run's row with it.
    const warmed = await tested.run("describe");
    if (warmed.code !== null) {
      throw new Error(`the first run failed with ${warmed.code}`);
    }
    return tested;
  } catch (error) {
    // The site goes with a start that failed after it was made.
    await site.destroy().catch(() => undefined);
    throw error;
  }
}
