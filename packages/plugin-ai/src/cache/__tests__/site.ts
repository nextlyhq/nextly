/**
 * A started site for the cache's integration suites: core with the
 * package's own pipeline, model servers on this machine as the providers,
 * and plugins whose cacheable tasks the suites run. Runs go through core's
 * `nextly.ai.run`, and the package's routes through core's handler, so what
 * a suite reads is what a site does.
 *
 * Each model server answers each chat completion with `{ alt }` naming the
 * server and how many it has answered (`stub 1`, `stub 2`, ...), so a suite
 * tells a kept answer from a new one by its text, and counts the calls.
 * Asked about a hint holding {@link HUGE}, it answers with more text than
 * the cache keeps. The role `writer` maps to a provider that always fails,
 * so its runs are answered by the role's fallback.
 */
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import { isNotNull } from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";
import { z } from "zod";

import { spendTable, usageTable } from "../../ledger/tables";
import type { LedgerRowRead } from "../../ledger/totals";
import { pipelineSiteOf } from "../../pipeline/register";
import { pipelineRunner } from "../../pipeline/runner";
import { aiPlugin } from "../../plugin";
import type { AIRuntime } from "../../runtime";
import { cache } from "../../schema/tables";
import {
  startFailingModelServer,
  type StubModelServer,
} from "../../test-support/stub-model-server";
import { cacheOf, type CacheSite } from "../started";

/** The plugin most tasks are of. */
export const OWNER = "@test/cache";
/** A hint that makes a model server answer with more than the cache keeps. */
export const HUGE = "huge-answer-please";
/** The stub model's price, as the AI settings take it: dollars per million tokens. */
const PRICE = {
  overrides: [
    {
      provider: "stub",
      model: "small",
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 2_000,
    },
  ],
};
/** One run's cost at {@link PRICE}: 5 tokens in and 3 out. */
export const RUN_COST = 11_000;

const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];

/** A model server answering `{ alt: "<name> <n>" }`, counting its chat completions. */
export interface CountingModels {
  readonly baseURL: string;
  /** How many chat completions it has answered. */
  readonly calls: () => number;
  /** The messages of each chat completion it was sent, as JSON. */
  readonly sent: string[];
  close(): Promise<void>;
}

function listening(server: Server, host: string, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function countingModels(name: string): Promise<CountingModels> {
  const sent: string[] = [];
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}"
      ) as { model?: string; messages?: unknown };
      const messages = JSON.stringify(body.messages ?? null);
      sent.push(messages);
      const alt = messages.includes(HUGE)
        ? "x".repeat(80 * 1024)
        : `${name} ${sent.length}`;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          id: `chatcmpl-${name}`,
          object: "chat.completion",
          created: 1_764_720_000,
          model: body.model ?? "",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: JSON.stringify({ alt }) },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        })
      );
    });
  };
  const servers = [createServer(handle)];
  await listening(servers[0] as Server, "127.0.0.1", 0);
  const { port } = (servers[0] as Server).address() as AddressInfo;
  const v6 = createServer(handle);
  await listening(v6, "::1", port).then(
    () => servers.push(v6),
    () => undefined
  );
  return {
    baseURL: `http://localhost:${port}/v1`,
    calls: () => sent.length,
    sent,
    close: async () => {
      await Promise.all(
        servers.map(
          server =>
            new Promise<void>((resolve, reject) =>
              server.close(error => (error ? reject(error) : resolve()))
            )
        )
      );
    },
  };
}

/** One cacheable task answering `{ alt }`, given a hint. */
function task(
  name: string,
  options: {
    reads?: readonly string[];
    cacheable?: boolean;
    role?: "fast" | "writer";
  } = {}
) {
  return {
    name,
    version: 1,
    title: name,
    description: `The ${name} task.`,
    input: z.object({ hint: z.string() }),
    output: z.object({ alt: z.string() }),
    role: options.role ?? ("fast" as const),
    instructions: "Describe the entry in one sentence.",
    reads: options.reads ?? [],
    resultGoesTo: "caller" as const,
    cacheable: options.cacheable ?? true,
  };
}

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

/** What a run answered: its output, or its error's code. */
export interface Answered {
  readonly output: unknown;
  readonly code: string | null;
}

/** What a suite reaches on its started site. */
export interface CacheTestSite {
  readonly site: TestNextly;
  /** The `fast` role's model, and the `writer` role's fallback. */
  readonly models: CountingModels;
  readonly backup: CountingModels;
  /** The `writer` role's own model, which fails every request. */
  readonly down: StubModelServer;
  readonly cacheSite: () => CacheSite;
  /** The site's super admin and its full-access key. */
  readonly ownerId: string;
  readonly ownerKey: string;
  /** A person who may use AI and read posts. */
  readonly readerId: string;
  /** A key that may use AI and read posts, but not manage the AI settings. */
  readonly userKey: string;
  readonly postId: string;
  /** A run of `owner/name` on the post. */
  run(
    name: string,
    options?: {
      owner?: string;
      as?: string;
      hint?: string;
      fresh?: boolean;
      /** Ask only whether an answer is kept, calling no model. */
      probe?: boolean;
      /** The post the run is about; the site's own post by default. */
      post?: string;
    }
  ): Promise<Answered>;
  /** A package route through core's handler, as `bearer`. */
  route(
    method: "GET" | "PUT" | "POST",
    path: string,
    bearer: string,
    body?: unknown
  ): Promise<Response>;
  /** Every kept answer, as read. */
  entries(): Promise<InferRow<typeof cache>[]>;
  /** Every ledger row, as read. */
  ledgerRows(): Promise<LedgerRowRead[]>;
  /** The site's spend this month, as its counter holds it. */
  siteSpend(): Promise<number>;
  /** Empties the cache, the ledger and the spend counters, and the never-send list. */
  clear(): Promise<void>;
  destroy(): Promise<void>;
}

/** A person holding a new role made of exactly the permissions named. */
async function personWith(
  site: TestNextly,
  name: string,
  slugs: readonly string[]
): Promise<string> {
  const role = await roleWith(site, name, slugs);
  const made = await site.nextly.users.create({
    email: `${name}@cache.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  const assigned = await new ServiceContainer(
    site.adapter
  ).userRoles.assignRoleToUser(id, role);
  if (!assigned.success) throw new Error(assigned.message);
  return id;
}

/** A new role made of exactly the permissions named; answers its id. */
async function roleWith(
  site: TestNextly,
  name: string,
  slugs: readonly string[]
): Promise<string> {
  const all = (
    await site.nextly.permissions.find({ overrideAccess: true, limit: 1000 })
  ).items;
  const ids = slugs.map(slug => {
    const found = all.find(permission => permission.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
  const role = await site.nextly.roles.create({
    data: { name, slug: name, permissionIds: ids },
  });
  return String(role.item.id);
}

/** Boots the cache's site on `dialect`. */
export async function startCacheSite(
  dialect: TestDialect
): Promise<CacheTestSite> {
  vi.stubEnv("AI_STUB_KEY", "sk-stub-cache");
  const started: {
    models?: CountingModels;
    backup?: CountingModels;
    down?: StubModelServer;
  } = {};
  try {
    started.models = await countingModels("stub");
    started.backup = await countingModels("backup");
    started.down = await startFailingModelServer(503);
    return await startOn(dialect, started.models, started.backup, started.down);
  } catch (error) {
    vi.unstubAllEnvs();
    await Promise.allSettled(
      [started.models, started.backup, started.down].map(each => each?.close())
    );
    throw error;
  }
}

async function startOn(
  dialect: TestDialect,
  models: CountingModels,
  backup: CountingModels,
  down: StubModelServer
): Promise<CacheTestSite> {
  let runtime: AIRuntime | undefined;
  const stub = (id: string, baseURL: string) => ({
    kind: "openai-compatible" as const,
    id,
    baseURL,
    apiKeyEnv: "AI_STUB_KEY",
  });
  const ai = aiPlugin(
    {
      providers: [
        stub("stub", models.baseURL),
        stub("backup", backup.baseURL),
        stub("down", down.baseURL),
      ],
      roles: {
        fast: { provider: "stub", model: "small" },
        writer: {
          provider: "down",
          model: "small",
          fallback: { provider: "backup", model: "small" },
        },
      },
    },
    each => {
      runtime = each;
      // No retry of the failing provider: its runs go to the fallback at once.
      return pipelineRunner(each, {
        site: pipelineSiteOf(each),
        limits: { retries: 0 },
      });
    }
  );
  const site = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [
      {
        slug: "posts",
        fields: [{ name: "title", type: "text" as const }],
        grants: { presets: ["admin", "editor", "author", "viewer"] as const },
      },
    ],
    seedPublic: true,
    plugins: [
      taskPlugin(OWNER, [
        task("describe", { reads: ["title"] }),
        task("uncached", { reads: ["title"], cacheable: false }),
        task("fallback", { role: "writer" }),
      ]),
      // Two plugins' tasks of one name, alike in every other way.
      taskPlugin("@test/media", [task("alt-text")]),
      taskPlugin("@test/seo", [task("alt-text")]),
      ai,
    ],
  });
  try {
    const owner = await site.nextly.users.create({
      email: "owner@cache.test",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    });
    const ownerId = String((owner.item as { id: string | number }).id);
    const ownerKey = (
      await site.nextly.apiKeys.create({
        userId: ownerId,
        name: "owner",
        tokenType: "full-access",
        expiresIn: "unlimited",
      })
    ).key;
    const readerId = await personWith(site, "cache-reader", [
      "use-ai",
      "read-posts",
    ]);
    const userKey = (
      await site.nextly.apiKeys.create({
        userId: ownerId,
        name: "uses ai",
        tokenType: "role-based",
        roleId: await roleWith(site, "cache-key", ["use-ai", "read-posts"]),
        expiresIn: "unlimited",
      })
    ).key;
    const post = await site.nextly.create({
      collection: "posts",
      data: { title: "A heron at dusk" },
      overrideAccess: true,
    });
    const postId = String((post.item as { id: string | number }).id);

    const cacheSite = (): CacheSite => {
      const reached = runtime === undefined ? undefined : cacheOf(runtime);
      if (reached === undefined) throw new Error("the AI plugin never started");
      return reached;
    };

    const route: CacheTestSite["route"] = (method, path, bearer, body) => {
      const params = [...PREFIX, ...path.split("/").filter(Boolean)];
      return createDynamicHandlers()[method](
        new Request(`http://localhost/api/${params.join("/")}`, {
          method,
          headers: {
            authorization: `Bearer ${bearer}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params }) }
      );
    };

    const tested: CacheTestSite = {
      site,
      models,
      backup,
      down,
      cacheSite,
      ownerId,
      ownerKey,
      readerId,
      userKey,
      postId,
      run: (name, options = {}) =>
        site.nextly.ai
          .run({
            user: { id: options.as ?? ownerId },
            task: { owner: options.owner ?? OWNER, name },
            input: { hint: options.hint ?? "for the gallery" },
            target: { collection: "posts", id: options.post ?? postId },
            ...(options.fresh === undefined ? {} : { fresh: options.fresh }),
            ...(options.probe === undefined ? {} : { probe: options.probe }),
          })
          .then(
            result => ({ output: result.output, code: null }),
            (error: unknown) => ({
              output: null,
              code:
                typeof error === "object" && error !== null && "code" in error
                  ? String((error as { code: unknown }).code)
                  : String(error),
            })
          ),
      route,
      entries: () => cacheSite().db.select(cache).all(),
      ledgerRows: () => cacheSite().db.select(usageTable).all(),
      siteSpend: async () => {
        const rows = await cacheSite().db.select(spendTable).all();
        const month = new Date().toISOString().slice(0, 7);
        const held = rows.find(
          row => row.month === month && row.scope === "site"
        );
        return Number(held?.costMicroUsd ?? 0);
      },
      clear: async () => {
        const db = cacheSite().db;
        await db.delete(cache).where(isNotNull(db.table(cache).id));
        await db.delete(usageTable).where(isNotNull(db.table(usageTable).id));
        await db.delete(spendTable).where(isNotNull(db.table(spendTable).id));
        const cleared = await route("PUT", "never-send", ownerKey, {
          fields: [],
        });
        if (cleared.status !== 200) {
          throw new Error(
            `clearing the never-send list answered ${cleared.status}`
          );
        }
      },
      destroy: async () => {
        vi.unstubAllEnvs();
        try {
          await site.destroy();
        } finally {
          await Promise.allSettled([
            models.close(),
            backup.close(),
            down.close(),
          ]);
        }
      },
    };
    const priced = await route("PUT", "prices", ownerKey, PRICE);
    if (priced.status !== 200) {
      throw new Error(`pricing the stub model answered ${priced.status}`);
    }
    // The package makes its runner at the first run, after the start: one run
    // now hands over the runtime the cache is reached through. Each suite
    // empties the cache before every case, this run's entry with it.
    const warmed = await tested.run("uncached");
    if (warmed.code !== null) {
      throw new Error(`the first run failed with ${warmed.code}`);
    }
    return tested;
  } catch (error) {
    await site.destroy().catch(() => undefined);
    throw error;
  }
}
