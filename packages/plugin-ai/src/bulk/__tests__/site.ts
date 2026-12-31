/**
 * The started site the suites of AI jobs over many entries run on: posts, a
 * plugin with tasks a job may run and tasks it may not, the package with a
 * scripted model server on this machine as its providers, and the calls a case
 * makes through the package's routes.
 */
import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
  type RunJson,
  type RunView,
} from "@nextlyhq/plugin-sdk";
import { isNotNull } from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";

import { spendTable, usageTable } from "../../ledger/tables";
import { pipelineSiteOf } from "../../pipeline/register";
import { pipelineRunner } from "../../pipeline/runner";
import { aiPlugin } from "../../plugin";
import { cache, keys, suggestions } from "../../schema/tables";
import {
  startScriptedModelServer,
  type ScriptedReply,
  type StubModelServer,
  type StubRequest,
} from "../../test-support/stub-model-server";
import { BULK_KIND } from "../job";

import { bulkPeople, RUNS_BULK, type BulkPeople, type Person } from "./people";
import { OWNER, task } from "./tasks";

/** The most a case may take: it starts and drives whole jobs. */
export const SLOW = 180_000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const PREFIX = "plugins/@nextlyhq/plugin-ai/bulk";
/** The cases change the settings more often in a minute than a site lets one caller. */
const NO_LIMIT = { config: { rateLimit: { enabled: false } } } as never;
/** What only some may read, which no run for the others may send. */
export const NOTES = "for-the-owner-alone";
/** The providers' key on the server. */
export const SERVER_KEY = "sk-on-the-server-in-plain-words-lynx";

/** The stub model's price, in dollars per million tokens. */
const PRICE = { inUsdPerMillion: 1_000, outUsdPerMillion: 2_000 };

/** An answer of the model. */
type Answer = Extract<ScriptedReply, { answer: unknown }>;
/** What each answer says it used. */
export const ANSWER: Answer = {
  answer: { alt: "From AI" },
  tokensIn: 5,
  tokensOut: 100_000,
};

export type Doc = Record<string, unknown>;
export type Who = { cookie: string } | { bearer: string } | null;
type Method = "GET" | "POST" | "PUT";
interface Told {
  readonly status: number;
  readonly body: Doc;
}

/** What a case may have happen; each is quiet again as the next begins. */
export interface BulkHooks {
  /** What the model does with its n-th request of a case. */
  reply: (count: number) => ScriptedReply | Promise<ScriptedReply>;
  /** Called as a start is about to record its job, past its look for another. */
  recording: () => Promise<void>;
  /** Called before each step, with where its job stands. */
  stepping: (position: unknown) => Promise<void>;
  /** The job's input as a step is given it, where its job stands at `position`. */
  given: (input: RunJson, position: RunJson) => RunJson;
}

/** A job's request: its task, its field and its entries. */
export interface JobRequest {
  readonly task: { readonly owner: string; readonly name: string };
  readonly target: { readonly collection: string; readonly field: string };
  readonly entries: string[];
}

/** What a suite's cases act through. */
export interface BulkSite extends BulkPeople {
  /** What a case may have happen. */
  readonly on: BulkHooks;
  /** The site, its owner and somebody who may run jobs, once it is started. */
  readonly started: () => {
    site: TestNextly;
    owner: Person;
    runner: Person;
  };
  readonly plugin: () => PluginContext;
  /** What the model server was asked in this case, and how often. */
  readonly requests: () => readonly StubRequest[];
  readonly asked: () => number;
  readonly call: (
    method: Method,
    path: string,
    as: Who,
    sent?: unknown
  ) => Promise<Told>;
  readonly ask: (entries: string[], name?: string) => JobRequest;
  readonly estimate: (
    as: Who,
    entries: string[],
    name?: string
  ) => Promise<Told>;
  /** Estimates a job and starts the one estimated; answers its id. */
  readonly start: (
    as: Who,
    entries: string[],
    name?: string
  ) => Promise<string>;
  readonly job: (id: string, as?: Who) => Promise<Doc>;
  readonly steer: (
    id: string,
    verb: "cancel" | "resume" | "advance",
    as: Who,
    body?: Doc
  ) => Promise<Told>;
  /** The jobs that aren't over. */
  readonly open: () => Promise<RunView[]>;
  /** Maps the tasks' role to a model, as an owner does. */
  readonly model: (name: string, fallback?: string) => Promise<void>;
  /** Sets every model's price, `times` the usual; none with 0. */
  readonly price: (times?: number) => Promise<void>;
  readonly budget: (site: number | null) => Promise<void>;
  readonly drive: (id: string) => Promise<{ ran: boolean }>;
  /** Runs the job's passes until none is due. */
  readonly driveOn: (id: string) => Promise<void>;
  /** Lets every pass put off until later come now. */
  readonly makeDue: () => Promise<unknown>;
  readonly posts: (count: number, body?: string) => Promise<string[]>;
  readonly waiting: () => Promise<InferRow<typeof suggestions>[]>;
  /** Holds each start until `count` of them have looked and found no job. */
  readonly holdStarts: (count: number) => () => number;
  /** Whether the model was just asked about an entry that holds `text`. */
  readonly askedOf: (text: string) => boolean;
}

/** Starts the site for the suite that calls it, and puts it back before each case. */
export function bulkSite(dialect: TestDialect): BulkSite {
  let site: TestNextly;
  let server: StubModelServer;
  let ctx: PluginContext | undefined;
  /** Requests made before the case began. */
  let before = 0;
  const quiet = (): BulkHooks => ({
    reply: () => ANSWER,
    recording: () => Promise.resolve(),
    stepping: () => Promise.resolve(),
    given: input => input,
  });
  const on = quiet();
  let owner: Person;
  /** The one person shown the notes; read by their rule, so set apart from {@link owner}. */
  let ownerId = "";
  let runner: Person;

  const plugin = (): PluginContext => {
    if (ctx === undefined) throw new Error("the AI plugin never started");
    return ctx;
  };
  const asked = () => server.requests.length - before;
  const people = bulkPeople(() => site);

  const call = async (
    method: "GET" | "POST" | "PUT",
    path: string,
    as: Who,
    sent?: unknown
  ) => {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (sent !== undefined) headers["content-type"] = "application/json";
    if (as !== null && "cookie" in as) {
      headers["cookie"] = `${as.cookie}; nextly_csrf=${CSRF}`;
      headers["x-csrf-token"] = CSRF;
    } else if (as !== null) headers["authorization"] = `Bearer ${as.bearer}`;
    const at = `${PREFIX}/${path}`.replace("bulk/../", "");
    const [pathname = ""] = at.split("?");
    const response = await createDynamicHandlers(NO_LIMIT)[method](
      new Request(`${ORIGIN}/api/${at}`, {
        method,
        headers,
        ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
      }),
      { params: Promise.resolve({ params: pathname.split("/") }) }
    );
    return { status: response.status, body: (await response.json()) as Doc };
  };

  const ask = (entries: string[], name = "alt") => ({
    task: { owner: OWNER, name },
    target: { collection: "posts", field: "summary" },
    entries,
  });
  const estimate = async (as: Who, entries: string[], name = "alt") =>
    call("POST", "estimate", as, ask(entries, name));
  /** Estimates a job and starts the one estimated; answers its id. */
  const start = async (as: Who, entries: string[], name = "alt") => {
    const { body } = await estimate(as, entries, name);
    const started = await call("POST", "jobs", as, {
      ...ask(entries, name),
      confirm: body["confirm"],
    });
    expect(started.status).toBe(201);
    return String((started.body["item"] as Doc)["id"]);
  };
  const job = async (id: string, as: Who = owner.as) => {
    const { status, body } = await call("GET", `jobs/${id}`, as);
    expect(status).toBe(200);
    return body;
  };
  const steer = (
    id: string,
    verb: "cancel" | "resume" | "advance",
    as: Who,
    body: Doc = {}
  ) => call("POST", `jobs/${id}/${verb}`, as, body);
  /** The jobs that aren't over. */
  const open = () =>
    plugin().services.runs.list({
      kind: BULK_KIND,
      states: ["queued", "running", "paused"],
    });
  /** The model the tasks' role is mapped to, saved as an owner does. */
  const model = async (name: string, fallback?: string) => {
    const { status } = await call("PUT", "../roles/fast", owner.as, {
      provider: "stub",
      model: name,
      ...(fallback === undefined
        ? {}
        : { fallback: { provider: "backup", model: fallback } }),
    });
    expect(status).toBe(200);
  };
  /** Every model's price, `times` the usual; none with 0. */
  const price = async (times = 1) => {
    const one = {
      inUsdPerMillion: times * PRICE.inUsdPerMillion,
      outUsdPerMillion: times * PRICE.outUsdPerMillion,
    };
    const { status } = await call("PUT", "../prices", owner.as, {
      overrides:
        times === 0
          ? []
          : [
              { provider: "stub", model: "small", ...one },
              { provider: "stub", model: "large", ...one },
              { provider: "backup", model: "small", ...one },
            ],
    });
    expect(status).toBe(200);
  };
  const drive = (id: string) => plugin().services.runs.driveNow(id);
  /** Runs the job's passes until none is due. */
  const driveOn = async (id: string) => {
    for (let passes = 0; passes < 20; passes += 1) {
      if (!(await drive(id)).ran) return;
    }
    throw new Error("the job never came to rest");
  };
  /** Lets every pass put off until later come now. */
  const makeDue = () =>
    site.adapter.update(
      "nextly_jobs",
      { run_at: new Date(0) },
      { and: [{ column: "runAt", op: "IS NOT NULL", value: null }] }
    );

  const posts = async (count: number, body = "") => {
    const ids: string[] = [];
    for (let at = 0; at < count; at += 1) {
      const { item } = await site.nextly.create({
        collection: "posts",
        data: {
          title: `Post ${at}`,
          summary: "Before",
          body,
          notes: NOTES,
          status: "published",
        },
        overrideAccess: true,
      } as never);
      ids.push(String((item as { id: string | number }).id));
    }
    return ids;
  };
  const waiting = () => plugin().db.select(suggestions).all();
  /** Holds each start until `count` of them have looked and found no job. */
  const holdStarts = (count: number) => {
    let come = 0;
    let letGo: () => void = () => undefined;
    const all = new Promise<void>(resolve => (letGo = resolve));
    on.recording = () => {
      come += 1;
      if (come === count) letGo();
      return all;
    };
    return () => come;
  };
  /** Whether the model was just asked about an entry that holds `text`. */
  const askedOf = (text: string) =>
    JSON.stringify(server.requests.at(-1)?.body).includes(text);
  const budget = async (site: number | null) => {
    const { status } = await call("PUT", "../budgets", owner.as, {
      site,
      perPerson: null,
      tasks: [],
    });
    expect(status).toBe(200);
  };

  beforeAll(async () => {
    vi.stubEnv("AI_STUB_KEY", SERVER_KEY);
    server = await startScriptedModelServer(count => on.reply(count - before));
    const ai = aiPlugin(
      {
        providers: [
          {
            kind: "openai-compatible",
            id: "stub",
            baseURL: server.baseURL,
            apiKeyEnv: "AI_STUB_KEY",
          },
          {
            kind: "openai-compatible",
            id: "backup",
            baseURL: server.baseURL,
            apiKeyEnv: "AI_STUB_KEY",
          },
        ],
        // The role's model is saved in the settings, so a case can change it.
      },
      runtime =>
        // No retry, so each run is one request.
        pipelineRunner(runtime, {
          site: pipelineSiteOf(runtime),
          limits: { retries: 0 },
        })
    );
    const captured: PluginDefinition = {
      ...ai,
      contributes: {
        ...ai.contributes,
        runKinds: ai.contributes?.runKinds?.map(kind => ({
          ...kind,
          start: async (input, context) => {
            await on.recording();
            return kind.start(input, context);
          },
          step: async context => {
            await on.stepping(context.position);
            const input = on.given(context.input, context.position);
            return kind.step({ ...context, input });
          },
        })),
      },
      init: async (started: PluginContext) => {
        await ai.init?.(started);
        ctx = started;
      },
    };
    site = await createTestNextly({
      ...(dialect === "sqlite" ? {} : { dialect }),
      seedPublic: true,
      collections: [
        {
          slug: "posts",
          status: true,
          versions: { drafts: true },
          fields: [
            { name: "title", type: "text" as const },
            { name: "summary", type: "text" as const },
            { name: "body", type: "textarea" as const },
            {
              name: "notes",
              type: "text" as const,
              access: {
                read: ({ user }: { user?: { id?: string } | null }) =>
                  user?.id === ownerId,
              },
            },
          ],
        } as never,
      ],
      plugins: [
        definePlugin({
          name: OWNER,
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            aiTasks: [
              task("alt"),
              task("kept", { cacheable: true }),
              task("one", { bulk: false }),
              task("fill", { resultGoesTo: "draft" }),
            ] as never,
          },
        }),
        captured,
      ],
    });
    // The site's first account is its super admin.
    owner = await people.person();
    ownerId = owner.id;
    runner = await people.person(RUNS_BULK);
  }, SLOW);

  beforeEach(async () => {
    Object.assign(on, quiet());
    const { runs } = plugin().services;
    for (const run of await runs.list({
      kind: BULK_KIND,
      states: ["queued", "running", "paused"],
      limit: 100,
    })) {
      await runs.cancel(run.id);
    }
    const { db } = plugin();
    for (const table of [suggestions, usageTable, spendTable, cache, keys]) {
      await db.delete(table).where(isNotNull(db.table(table).id));
    }
    await budget(null);
    await model("small");
    await price();
    before = server.requests.length;
  }, SLOW);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await site?.destroy();
    await server?.close();
  });

  return {
    ...people,
    on,
    started: () => ({ site, owner, runner }),
    plugin,
    requests: () => server.requests.slice(before),
    asked,
    call,
    ask,
    estimate,
    start,
    job,
    steer,
    open,
    model,
    price,
    budget,
    drive,
    driveOn,
    makeDue,
    posts,
    waiting,
    holdStarts,
    askedOf,
  };
}
