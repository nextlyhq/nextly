/**
 * Provider keys on a real start, on each configured dialect, through the
 * package's own routes as a super admin's API key calls them: a saved key is
 * stored sealed and still carries a run, the server's key wins, saving is
 * refused without the site's secret and while the config turns it off, a key
 * sealed under another secret is reported unreadable, every change is in the
 * activity log without the key, no route or status answers with a key, no
 * log, activity row or table holds one after a provider echoes it, and no
 * export or backup carries the keys table.
 *
 * Keys are sealed by core's own sealing, `ctx.security.sealed`, which reads
 * `NEXTLY_SECRET` at each call: the cases that unset or change it after the
 * start see core's answer to that.
 */
import {
  definePlugin,
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  archiveTestKit,
  createTestNextly,
  findSeededSecrets,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { resolveOptions, type AIOptions } from "../options";
import { aiPlugin } from "../plugin";
import { directRunner } from "../provider";
import {
  startFailingModelServer,
  startStubModelServer,
} from "../test-support/stub-model-server";

import { keys } from "../schema/tables";

import { keyPath, sealedValuesOf } from "./sealing";
import { createKeyStore } from "./store";

const SLOW = 180_000;
const SAVED_KEY = "sk-saved-here-in-plain-words-wren";
const SERVER_KEY = "sk-on-the-server-in-plain-words-lynx";
const NEWER_KEY = "sk-saved-again-later-in-plain-words-newt";
const FIRST_SECRET = "the-first-site-secret-written-in-plain-words";
const OTHER_SECRET = "another-site-secret-also-written-in-plain-words";
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];
const TASK = { owner: "@test/media", name: "alt-text" };

/** The `ai__keys` row of one provider, as a predicate over the table. */
function eqProvider(db: PluginContext["db"], provider: string) {
  return eq(db.table(keys).provider, provider);
}

const trusted = { overrideAccess: true } as const;

/** A plugin owning one task on the fast role. */
function mediaTasks(): PluginDefinition {
  return definePlugin({
    name: "@test/media",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      aiTasks: [
        {
          name: "alt-text",
          version: 1,
          title: "Alt text",
          description: "Describes an image.",
          input: z.object({ image: z.string() }),
          output: z.object({ alt: z.string() }),
          role: "fast",
          instructions: "Describe the image in one sentence.",
          resultGoesTo: "caller",
        },
      ],
    },
  });
}

/** One provider at `baseURL`, its key read from AI_STUB_KEY, serving "fast". */
function stubOptions(
  baseURL: string,
  extra: Partial<AIOptions> = {}
): AIOptions {
  return {
    providers: [
      {
        kind: "openai-compatible",
        id: "stub",
        baseURL,
        apiKeyEnv: "AI_STUB_KEY",
      },
    ],
    roles: { fast: { provider: "stub", model: "small" } },
    ...extra,
  };
}

/** A started site with the package, and its started context. */
interface Site {
  site: TestNextly;
  definition: PluginDefinition;
  ctx: PluginContext;
  /** A full-access API key of the site's super admin, and the admin's id. */
  bearer: string;
  ownerId: string;
}

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function start(
  dialect: TestDialect,
  options: AIOptions,
  adjust: (definition: PluginDefinition) => PluginDefinition = d => d
): Promise<Site> {
  // The direct runner stands in for the run pipeline the package doesn't
  // have yet, so a run reaches the provider with the key settled for it.
  const definition = adjust(aiPlugin(options, directRunner));
  let started: { ctx: PluginContext } | undefined;
  const site = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins: [
      mediaTasks(),
      {
        ...definition,
        init: async (ctx: PluginContext) => {
          await definition.init?.(ctx);
          started = { ctx };
        },
      },
    ],
    seedPublic: true,
  });
  current = site;
  if (started === undefined) throw new Error("the package never started");
  // The site's first user is its super admin.
  const owner = await site.nextly.users.create({
    email: "owner@ai.test",
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  const ownerId = String((owner.item as { id: string | number }).id);
  const made = await site.nextly.apiKeys.create({
    userId: ownerId,
    name: "owner",
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return {
    site,
    definition,
    ...started,
    bearer: made.key,
    ownerId,
  };
}

type Method = "GET" | "PUT" | "POST" | "DELETE";

/** One call to the package's routes through core's handler, as `bearer`. */
async function call(
  method: Method,
  path: readonly string[],
  bearer: string,
  body?: unknown,
  prefix: readonly string[] = PREFIX
): Promise<{ status: number; text: string; json: unknown }> {
  const handlers = createDynamicHandlers();
  const params = [...prefix, ...path];
  const request = new Request(`http://localhost/api/${params.join("/")}`, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = { params: Promise.resolve({ params }) };
  const response = await handlers[method](request, context);
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}

/** Every row of every `ai__` table and of the activity log, as one text. */
async function everythingStored(site: TestNextly): Promise<string> {
  const rows: unknown[] = [];
  for (const table of [
    "ai__settings",
    "ai__usage",
    "ai__usage_monthly",
    "ai__suggestions",
    "ai__cache",
    "ai__keys",
    "ai__version_origins",
    "audit_log",
    "nextly_plugin_settings",
  ]) {
    rows.push(...(await site.adapter.executeQuery(`SELECT * FROM ${table}`)));
  }
  return JSON.stringify(rows);
}

interface AuditRow {
  kind: string;
  actor_user_id?: string | null;
  actorUserId?: string | null;
  metadata: unknown;
}

async function keyRowsOf(site: TestNextly): Promise<AuditRow[]> {
  const rows = await site.adapter.executeQuery<AuditRow>(
    "SELECT * FROM audit_log"
  );
  return rows.filter(row => row.kind.startsWith("nextlyhq-plugin-ai.key-"));
}

function metadataOf(row: AuditRow): unknown {
  return typeof row.metadata === "string"
    ? (JSON.parse(row.metadata) as unknown)
    : row.metadata;
}

function runAltText(site: TestNextly) {
  return site.nextly.ai.run({
    ...trusted,
    task: TASK,
    input: { image: "red-bicycle.jpg" },
  });
}

describe.each(getConfiguredTestDialects())("provider keys on %s", dialect => {
  it(
    "stores a saved key sealed, not as typed, and a run still carries it; the server's key wins",
    async () => {
      const server = await startStubModelServer({ alt: "A red bicycle." });
      try {
        vi.stubEnv("AI_STUB_KEY", undefined);
        const { site, bearer } = await start(
          dialect,
          stubOptions(server.baseURL)
        );
        const saved = await call("PUT", ["keys", "stub"], bearer, {
          key: SAVED_KEY,
        });
        expect(saved.status, saved.text).toBe(200);
        expect(saved.text).not.toContain(SAVED_KEY);
        expect(saved.json).toMatchObject({
          item: { provider: "stub", source: "stored", lastFour: "wren" },
        });

        // At the storage level: the row holds the sealed value, never the key.
        const rows = await site.adapter.executeQuery<{
          sealed_key: string;
          last_four: string;
        }>("SELECT sealed_key, last_four FROM ai__keys");
        expect(rows).toHaveLength(1);
        expect(rows[0]?.last_four).toBe("wren");
        expect(rows[0]?.sealed_key).not.toContain(SAVED_KEY);
        expect(rows[0]?.sealed_key.length).toBeGreaterThan(SAVED_KEY.length);

        await runAltText(site);
        expect(server.requests.map(r => r.authorization)).toEqual([
          `Bearer ${SAVED_KEY}`,
        ]);

        // With a key on the server as well, the server's is the one sent,
        // and the settings say so.
        vi.stubEnv("AI_STUB_KEY", SERVER_KEY);
        await runAltText(site);
        expect(server.requests.at(-1)?.authorization).toBe(
          `Bearer ${SERVER_KEY}`
        );
        const status = await call("GET", ["settings"], bearer);
        expect(status.json).toMatchObject({
          providers: [
            {
              id: "stub",
              key: {
                source: "environment",
                variable: "AI_STUB_KEY",
                lastFour: "lynx",
                serverKeyWins: true,
                saved: { lastFour: "wren", readable: true },
              },
            },
          ],
        });
      } finally {
        await server.close();
      }
    },
    SLOW
  );

  it(
    "refuses to save a key when the site has no secret, naming NEXTLY_SECRET",
    async () => {
      // A site run without a secret, as development allows.
      vi.stubEnv("NEXTLY_SECRET", "");
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const refused = await call("PUT", ["keys", "stub"], bearer, {
        key: SAVED_KEY,
      });
      expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
      expect(refused.text).toContain("NEXTLY_SECRET");
      expect(refused.text).not.toContain(SAVED_KEY);
      expect(await site.adapter.executeQuery("SELECT * FROM ai__keys")).toEqual(
        []
      );
      expect(await keyRowsOf(site)).toEqual([]);
    },
    SLOW
  );

  /**
   * A key saved and sealed on a site run with `FIRST_SECRET`, as its row
   * holds it, for a second start that holds the same row under another
   * secret: what a changed `NEXTLY_SECRET`, or a database moved to another
   * machine, leaves.
   */
  async function rowSealedUnder(
    dialect: TestDialect,
    baseURL = "http://localhost:9/v1"
  ) {
    vi.stubEnv("NEXTLY_SECRET", FIRST_SECRET);
    const first = await start(dialect, stubOptions(baseURL));
    const saved = await call("PUT", ["keys", "stub"], first.bearer, {
      key: SAVED_KEY,
    });
    expect(saved.status, saved.text).toBe(200);
    const [row] = await first.ctx.db.select(keys).all();
    await first.site.destroy();
    current = undefined;
    if (row === undefined) throw new Error("the key wasn't saved");
    return row;
  }

  /** The saved row as another start inserts it, under its own id. */
  function copyOf(row: Awaited<ReturnType<typeof rowSealedUnder>>) {
    return {
      provider: row.provider,
      sealedKey: row.sealedKey,
      lastFour: row.lastFour,
      setBy: null,
      setAt: row.setAt,
    };
  }

  it(
    "says a saved key can't be read once the site's secret changes, asks for it again, and refuses its runs",
    async () => {
      vi.stubEnv("AI_STUB_KEY", undefined);
      const row = await rowSealedUnder(dialect);

      vi.stubEnv("NEXTLY_SECRET", OTHER_SECRET);
      const { site, bearer, ctx } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      await ctx.db.insert(keys, copyOf(row));
      const status = await call("GET", ["settings"], bearer);
      expect(status.json).toMatchObject({
        providers: [
          {
            id: "stub",
            key: {
              source: "stored-unreadable",
              askAgain: true,
              saved: { lastFour: "wren", readable: false },
            },
          },
        ],
      });
      const refused = await runAltText(site).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(
        NextlyError.is(refused) ? refused.logContext : refused
      ).toMatchObject({
        reason: "ai-provider-key-unreadable",
        provider: "stub",
      });
    },
    SLOW
  );

  it(
    "opens a key sealed under the previous secret, and seals it again under the current one",
    async () => {
      const server = await startStubModelServer({ alt: "A red bicycle." });
      try {
        vi.stubEnv("AI_STUB_KEY", undefined);
        // Saved for the same provider at the same address.
        const row = await rowSealedUnder(dialect, server.baseURL);

        vi.stubEnv("NEXTLY_SECRET", OTHER_SECRET);
        vi.stubEnv("NEXTLY_SECRET_PREVIOUS", FIRST_SECRET);
        const { site, ctx } = await start(dialect, stubOptions(server.baseURL));
        await ctx.db.insert(keys, copyOf(row));
        await runAltText(site);
        expect(server.requests.map(r => r.authorization)).toEqual([
          `Bearer ${SAVED_KEY}`,
        ]);
        const [resealed] = await ctx.db.select(keys).all();
        expect(resealed?.sealedKey).not.toBe(row.sealedKey);
        expect(resealed?.sealedKey).not.toContain(SAVED_KEY);

        // Sealed again under the current secret: it opens as current.
        const [stub] = resolveOptions(stubOptions(server.baseURL)).providers;
        expect(
          ctx.security.sealed.open(resealed?.sealedKey ?? "", keyPath(stub))
        ).toMatchObject({ readable: true, stale: false });
      } finally {
        await server.close();
      }
    },
    SLOW
  );

  it(
    "keeps a key an owner saves while a run seals the old one again: the old key never replaces it",
    async () => {
      const baseURL = "http://localhost:9/v1";
      vi.stubEnv("AI_STUB_KEY", undefined);
      const row = await rowSealedUnder(dialect, baseURL);

      vi.stubEnv("NEXTLY_SECRET", OTHER_SECRET);
      vi.stubEnv("NEXTLY_SECRET_PREVIOUS", FIRST_SECRET);
      const { ctx } = await start(dialect, stubOptions(baseURL));
      await ctx.db.insert(keys, copyOf(row));
      const options = resolveOptions(stubOptions(baseURL));
      const [stub] = options.providers;
      if (stub === undefined) throw new Error("the stub provider isn't set up");
      const newer = ctx.security.sealed.seal(NEWER_KEY, keyPath(stub));

      // The database as the run sees it, with an owner's save of a newer key
      // landing after the run opened the old one and before it writes the
      // old key back sealed under the current secret.
      const db = new Proxy(ctx.db, {
        get(target, property, receiver) {
          if (property !== "update") {
            return Reflect.get(target, property, receiver) as unknown;
          }
          return (...args: Parameters<PluginContext["db"]["update"]>) => {
            const pending = target.update(...args);
            return {
              where: async (...predicate: Parameters<typeof pending.where>) => {
                await target
                  .update(keys, { sealedKey: newer, lastFour: "newt" })
                  .where(eqProvider(target, "stub"));
                return pending.where(...predicate);
              },
            };
          };
        },
      });
      const store = createKeyStore(options, {
        db,
        sealed: () => sealedValuesOf(ctx),
        audit: () => ctx.audit,
        logger: ctx.logger,
      });

      // The run still gets the key it opened.
      expect((await store.apiKey(stub))?.reveal()).toBe(SAVED_KEY);
      // The owner's newer key stays, with the last four that describe it.
      const [after] = await ctx.db.select(keys).all();
      expect(after?.sealedKey).toBe(newer);
      expect(after?.lastFour).toBe("newt");
    },
    SLOW
  );

  it(
    "records adding, replacing and removing a key in the activity log: who and when, never the key",
    async () => {
      const { site, bearer, ownerId } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const replacement = "sk-the-replacement-key-44c0e1";
      expect(
        (await call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY })).status
      ).toBe(200);
      expect(
        (await call("PUT", ["keys", "stub"], bearer, { key: replacement }))
          .status
      ).toBe(200);
      expect((await call("DELETE", ["keys", "stub"], bearer)).status).toBe(200);

      // One row for each change. The rows' order isn't asked for: they can
      // share a timestamp, and a database answers ties in any order.
      const rows = await keyRowsOf(site);
      expect(rows.map(row => row.kind).sort()).toEqual([
        "nextlyhq-plugin-ai.key-added",
        "nextlyhq-plugin-ai.key-removed",
        "nextlyhq-plugin-ai.key-replaced",
      ]);
      for (const row of rows) {
        expect(row.actor_user_id ?? row.actorUserId).toBe(ownerId);
        expect(metadataOf(row)).toEqual({ provider: "stub", via: "api" });
      }
      const text = JSON.stringify(rows);
      expect(text).not.toContain(SAVED_KEY);
      expect(text).not.toContain(replacement);
      expect(await site.adapter.executeQuery("SELECT * FROM ai__keys")).toEqual(
        []
      );
    },
    SLOW
  );

  it(
    "refuses a saved key through the API and the keys service while the config turns saving off",
    async () => {
      const { site, bearer, ctx } = await start(
        dialect,
        stubOptions("http://localhost:9/v1", { storedKeys: false })
      );
      const refused = await call("PUT", ["keys", "stub"], bearer, {
        key: SAVED_KEY,
      });
      expect(refused.status).toBe(422);
      expect(refused.text).toContain("storedKeys: false");

      // The keys service itself, over the started context, as any door that
      // saves a key (the API here; the command line later) goes through it.
      const store = createKeyStore(
        resolveOptions(
          stubOptions("http://localhost:9/v1", { storedKeys: false })
        ),
        {
          db: ctx.db,
          sealed: () => sealedValuesOf(ctx),
          audit: () => ctx.audit,
          logger: ctx.logger,
        }
      );
      await expect(
        store.save({
          provider: "stub",
          key: SAVED_KEY,
          actorUserId: null,
          via: "cli",
        })
      ).rejects.toMatchObject({
        logContext: { reason: "ai-stored-keys-off", via: "cli" },
      });

      expect(await site.adapter.executeQuery("SELECT * FROM ai__keys")).toEqual(
        []
      );
      expect(await keyRowsOf(site)).toEqual([]);
      const status = await call("GET", ["settings"], bearer);
      expect(status.json).toMatchObject({
        storedKeys: false,
        providers: [{ key: { savingAllowed: false } }],
      });
    },
    SLOW
  );

  it(
    "answers no route and no status with a key, read as a super admin",
    async () => {
      vi.stubEnv("OPENAI_API_KEY", SERVER_KEY);
      const { site, bearer, definition } = await start(dialect, {
        providers: [
          {
            kind: "openai-compatible",
            id: "stub",
            baseURL: "http://localhost:9/v1",
            apiKeyEnv: "AI_STUB_KEY",
          },
          { kind: "openai" },
        ],
        roles: {
          fast: { provider: "stub", model: "small" },
          writer: { provider: "openai", model: "gpt-6.2-sol" },
        },
      });
      // A saved key and a server key are both in place while every route
      // answers.
      expect(
        (await call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY })).status
      ).toBe(200);

      // Every route the package has, its parameters and bodies filled in: a
      // route added later without an entry here fails, rather than going
      // unread.
      const params: Record<string, string> = {
        provider: "stub",
        role: "vision",
        // No suggestion and no bulk job has this id.
        id: "00000000-0000-4000-8000-000000000000",
      };
      // A bulk job of the site's one task, which doesn't say it may run over
      // many entries: refused before a model is looked at.
      const bulkJob = {
        task: TASK,
        target: { collection: "posts", field: "summary" },
        entries: ["one"],
      };
      const bodies: Record<string, unknown> = {
        "PUT /keys/:provider": { key: SAVED_KEY },
        "PUT /roles/:role": { provider: "openai", model: "gpt-6.1-terra" },
        "PUT /never-send": {
          fields: [{ collection: "posts", field: "notes" }],
        },
        "PUT /budgets": { site: 50, perPerson: null, tasks: [] },
        "PUT /prices": {
          overrides: [
            {
              provider: "stub",
              model: "small",
              inUsdPerMillion: 0,
              outUsdPerMillion: 0,
            },
          ],
        },
        // Clears the kept answers, of which this site has none.
        "POST /cache/clear": {},
        // Test my key reads no body; it checks every provider and role.
        "POST /test": {},
        // This site has no suggestion, and a key accepts none.
        "POST /suggestions/:id/accept": { seenHash: "0".repeat(64) },
        // The owner's instructions: a brand voice, terms, and an
        // instruction, which this site, having no posts, refuses (400).
        "PUT /instructions/brand-voice": { text: "Warm and plain." },
        "PUT /instructions/protected-terms": { terms: ["Harbor Roast"] },
        "PUT /instructions/item": { collection: "posts", text: "Be brief." },
        "POST /bulk/estimate": bulkJob,
        "POST /bulk/jobs": {
          ...bulkJob,
          confirm: `${"0".repeat(64)}.${"0".repeat(32)}`,
        },
        "POST /bulk/jobs/:id/cancel": {},
        "POST /bulk/jobs/:id/resume": {},
        "POST /bulk/jobs/:id/advance": {},
      };
      // What each POST route needs done before it is asked, so it runs
      // nothing costly: Test my key, over a budget too small for any check,
      // refuses every check before anything is sent.
      const before: Record<string, () => Promise<unknown>> = {
        "POST /test": () =>
          call("PUT", ["budgets"], bearer, {
            site: "0.000001",
            perPerson: null,
            tasks: [],
          }),
        // Clearing the kept answers sends nothing to a provider, and this
        // site keeps none, so nothing needs doing first.
        "POST /cache/clear": () => Promise.resolve(),
        // Refused before anything is looked up.
        "POST /suggestions/:id/accept": () => Promise.resolve(),
        // Refused for its task, so nothing is estimated and no job starts.
        "POST /bulk/estimate": () => Promise.resolve(),
        "POST /bulk/jobs": () => Promise.resolve(),
        // This site has no job to stop or to move along, and a key resumes none.
        "POST /bulk/jobs/:id/cancel": () => Promise.resolve(),
        "POST /bulk/jobs/:id/resume": () => Promise.resolve(),
        "POST /bulk/jobs/:id/advance": () => Promise.resolve(),
      };
      const answers: string[] = [];
      const routes = definition.contributes?.routes ?? [];
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        const name = `${route.method} ${route.path}`;
        const method = route.method;
        if (
          method !== "GET" &&
          method !== "PUT" &&
          method !== "POST" &&
          method !== "DELETE"
        ) {
          throw new Error(`${name}: add a case for this method`);
        }
        if ((method === "PUT" || method === "POST") && !(name in bodies)) {
          throw new Error(`${name}: add a body for this route`);
        }
        if (method === "POST" && !(name in before)) {
          throw new Error(`${name}: add what this route needs before it runs`);
        }
        await before[name]?.();
        const path = route.path
          .split("/")
          .filter(part => part !== "")
          .map(part =>
            part.startsWith(":") ? (params[part.slice(1)] ?? part) : part
          );
        const answer = await call(method, path, bearer, bodies[name]);
        expect(answer.status, `${name}: ${answer.text}`).toBeLessThan(500);
        answers.push(`${name} -> ${answer.text}`);
      }
      // Test my key ran with every check refused by the budget before
      // anything was sent: no provider was asked, so nothing passed.
      const tested = answers.find(answer => answer.startsWith("POST /test "));
      expect(tested).toContain("AI_BUDGET_USED_UP");
      expect(tested).not.toContain('"result":"passed"');
      // Core's own AI status, which the package answers through its service.
      answers.push(
        (await call("GET", ["ai", "status"], bearer, undefined, [])).text
      );
      // And the package's status as core asks it.
      answers.push(JSON.stringify(await site.nextly.ai.status(trusted)));

      const all = answers.join("\n");
      // The control: the settings route was read, and shows the keys' last
      // four characters, so the scan reads what the routes answered.
      expect(all).toContain('"lastFour":"wren"');
      expect(all).toContain('"lastFour":"lynx"');
      expect(all).not.toContain(SAVED_KEY);
      expect(all).not.toContain(SERVER_KEY);
    },
    SLOW
  );

  it(
    "writes the key to no log, activity row or table when the provider echoes it back in an error, run or streamed",
    async () => {
      const failing = await startFailingModelServer(401);
      const logged: string[] = [];
      const keep =
        (into: string[]) =>
        (...args: unknown[]) => {
          into.push(
            args
              .map(arg =>
                typeof arg === "string"
                  ? arg
                  : (JSON.stringify(arg) ?? String(arg))
              )
              .join(" ")
          );
        };
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, level).mockImplementation(keep(logged));
      }
      const write = (chunk: unknown): boolean => {
        logged.push(String(chunk));
        return true;
      };
      vi.spyOn(process.stdout, "write").mockImplementation(write);
      vi.spyOn(process.stderr, "write").mockImplementation(write);
      try {
        vi.stubEnv("AI_STUB_KEY", undefined);
        const { site, bearer, ctx } = await start(
          dialect,
          stubOptions(failing.baseURL)
        );
        expect(
          (await call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY }))
            .status
        ).toBe(200);

        // Nextly's logger, which the package and core both log through, is
        // read as well as the console and the process's own output.
        for (const level of ["debug", "info", "warn", "error"] as const) {
          vi.spyOn(ctx.logger, level).mockImplementation(keep(logged));
        }
        // The control for the log: a line the package's logger writes is
        // caught.
        ctx.logger.warn("log-scan-control-line");

        const refused = await runAltText(site).then(
          () => undefined,
          (error: unknown) => error
        );
        // The provider was reached with the key and echoed it back.
        const askedByTheRun = failing.requests.length;
        expect(askedByTheRun).toBeGreaterThan(0);
        expect(failing.answers.join("")).toContain(SAVED_KEY);
        expect(NextlyError.is(refused)).toBe(true);

        // The same task streamed: the provider fails it the same way.
        const chunks: string[] = [];
        const streamFailed = await site.nextly.ai
          .stream({
            ...trusted,
            task: TASK,
            input: { image: "red-bicycle.jpg" },
          })
          .then(async text => {
            for await (const chunk of text) chunks.push(chunk);
          })
          .then(
            () => undefined,
            (error: unknown) => error
          );
        expect(failing.requests.length).toBeGreaterThan(askedByTheRun);
        expect(streamFailed).toBeDefined();

        const errorText = (error: unknown) =>
          NextlyError.is(error)
            ? JSON.stringify([error.toLogJSON("log-scan"), error.message])
            : String(error);
        const everything = [
          ...logged,
          ...chunks,
          errorText(refused),
          errorText(streamFailed),
          await everythingStored(site),
        ].join("\n");
        expect(everything).toContain("log-scan-control-line");
        expect(everything).not.toContain(SAVED_KEY);
      } finally {
        await failing.close();
      }
    },
    SLOW
  );

  /** An API key judged on a role holding exactly `slugs`, minted by the owner. */
  async function keyHolding(
    site: TestNextly,
    ownerId: string,
    slugs: string[]
  ): Promise<string> {
    const listed = await site.nextly.permissions.find({
      ...trusted,
      limit: 1000,
    });
    const ids = slugs.map(slug => {
      const found = listed.items.find(permission => permission.slug === slug);
      if (found === undefined) throw new Error(`${slug} isn't seeded`);
      return found.id;
    });
    const role = await site.nextly.roles.create({
      data: { name: "Uses AI", slug: "uses-ai", permissionIds: ids },
    });
    const made = await site.nextly.apiKeys.create({
      userId: ownerId,
      name: "uses ai",
      tokenType: "role-based",
      roleId: String(role.item.id),
      expiresIn: "unlimited",
    });
    return made.key;
  }

  it(
    "refuses every AI settings route to a caller who may use AI but not manage its settings",
    async () => {
      // A key on the server, so a settings answer that got through would
      // carry its last four characters.
      vi.stubEnv("AI_STUB_KEY", SERVER_KEY);
      const { site, bearer, ownerId } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const usesAI = await keyHolding(site, ownerId, ["use-ai"]);

      const routes: [Method, string[], unknown][] = [
        ["PUT", ["keys", "stub"], { key: SAVED_KEY }],
        ["DELETE", ["keys", "stub"], undefined],
        ["GET", ["settings"], undefined],
        ["PUT", ["roles", "vision"], { provider: "stub", model: "small" }],
        ["DELETE", ["roles", "vision"], undefined],
      ];
      const answers: string[] = [];
      for (const [method, path, body] of routes) {
        const answer = await call(method, path, usesAI, body);
        expect(
          answer.status,
          `${method} ${path.join("/")}: ${answer.text}`
        ).toBe(403);
        answers.push(answer.text);
      }
      expect(answers.join("\n")).not.toContain("lastFour");
      expect(answers.join("\n")).not.toContain("lynx");
      expect(await site.adapter.executeQuery("SELECT * FROM ai__keys")).toEqual(
        []
      );
      expect(
        await site.adapter.select("ai__settings", {
          where: { and: [{ column: "key", op: "=", value: "role.vision" }] },
        })
      ).toEqual([]);

      // The control: the owner, who manages AI settings, is answered.
      const owner = await call("GET", ["settings"], bearer);
      expect(owner.status).toBe(200);
      expect(owner.text).toContain('"lastFour":"lynx"');
    },
    SLOW
  );

  it(
    "answers a role that doesn't exist with a fixed message, never the path's text",
    async () => {
      const { bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const segment = "no-such-role-7f2b";
      for (const method of ["PUT", "DELETE"] as const) {
        const answer = await call(
          method,
          ["roles", segment],
          bearer,
          method === "PUT" ? { provider: "stub", model: "small" } : undefined
        );
        expect(answer.status, answer.text).toBe(404);
        expect(answer.text).toContain("There is no such role.");
        expect(answer.text).not.toContain(segment);
      }
    },
    SLOW
  );

  it(
    "doesn't open a key copied onto another provider's row, and asks for that key again",
    async () => {
      vi.stubEnv("AI_STUB_KEY", undefined);
      vi.stubEnv("AI_OTHER_KEY", undefined);
      const { bearer, ctx } = await start(dialect, {
        providers: [
          {
            kind: "openai-compatible",
            id: "stub",
            baseURL: "http://localhost:9/v1",
            apiKeyEnv: "AI_STUB_KEY",
          },
          {
            kind: "openai-compatible",
            id: "other",
            baseURL: "http://localhost:8/v1",
            apiKeyEnv: "AI_OTHER_KEY",
          },
        ],
      });
      expect(
        (await call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY })).status
      ).toBe(200);
      const [row] = await ctx.db.select(keys).all();
      if (row === undefined) throw new Error("the key wasn't saved");
      await ctx.db.insert(keys, { ...copyOf(row), provider: "other" });

      const status = await call("GET", ["settings"], bearer);
      expect(status.json).toMatchObject({
        providers: [
          { id: "stub", key: { source: "stored", lastFour: "wren" } },
          {
            id: "other",
            key: {
              source: "stored-unreadable",
              askAgain: true,
              saved: { readable: false },
            },
          },
        ],
      });
    },
    SLOW
  );

  it(
    "removes a key left by a provider the config no longer lists, and records it",
    async () => {
      const { site, bearer, ctx } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      await ctx.db.insert(keys, {
        provider: "gone",
        sealedKey: "left-behind",
        lastFour: "0ld1",
        setBy: null,
        setAt: new Date("2026-12-01T00:00:00Z"),
      });
      const listed = await call("GET", ["settings"], bearer);
      expect(listed.json).toMatchObject({
        unusedKeys: [{ provider: "gone", lastFour: "0ld1" }],
      });

      const removed = await call("DELETE", ["keys", "gone"], bearer);
      expect(removed.status, removed.text).toBe(200);
      expect(await site.adapter.executeQuery("SELECT * FROM ai__keys")).toEqual(
        []
      );
      const rows = await keyRowsOf(site);
      expect(rows.map(row => [row.kind, metadataOf(row)])).toEqual([
        ["nextlyhq-plugin-ai.key-removed", { provider: "gone", via: "api" }],
      ]);
    },
    SLOW
  );

  it(
    "saves two keys sent at once for a provider with none: one row, one activity row each",
    async () => {
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const answers = await Promise.all([
        call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY }),
        call("PUT", ["keys", "stub"], bearer, { key: "sk-sent-at-once-9c1e7" }),
      ]);
      expect(answers.map(answer => answer.status)).toEqual([200, 200]);
      expect(
        await site.adapter.executeQuery("SELECT provider FROM ai__keys")
      ).toHaveLength(1);
      expect((await keyRowsOf(site)).map(row => row.kind).sort()).toEqual([
        "nextlyhq-plugin-ai.key-added",
        "nextlyhq-plugin-ai.key-replaced",
      ]);
    },
    SLOW
  );

  /** The saved key and its sealed value, as an archive scan looks for them. */
  async function seededKey(site: TestNextly, bearer: string) {
    expect(
      (await call("PUT", ["keys", "stub"], bearer, { key: SAVED_KEY })).status
    ).toBe(200);
    const [row] = await site.adapter.executeQuery<{ sealed_key: string }>(
      "SELECT sealed_key FROM ai__keys"
    );
    const seeds = [
      { label: "the saved key", value: SAVED_KEY },
      { label: "the sealed key", value: row?.sealed_key ?? "" },
    ];
    // The control: the scan finds both where they are.
    expect(
      findSeededSecrets(
        [{ where: "control", content: JSON.stringify([row, SAVED_KEY]) }],
        seeds
      ).map(sighting => sighting.label)
    ).toEqual(expect.arrayContaining(["the saved key", "the sealed key"]));
    return seeds;
  }

  /** What an export and a backup carry of the seeds, profile by profile. */
  async function archivedSightings(
    site: TestNextly,
    seeds: { label: string; value: string }[]
  ) {
    const kit = archiveTestKit(site);
    const sightings: Record<string, string[]> = {};
    for (const profile of [
      { kind: "export", includePersonal: true },
      { kind: "backup" },
    ] as const) {
      const { parts } = await kit.export(profile);
      sightings[profile.kind] = findSeededSecrets(
        parts.map(part => ({
          where: part.where,
          content: JSON.stringify(part.rows),
        })),
        seeds
      ).map(sighting => sighting.label);
    }
    return sightings;
  }

  /**
   * The package with its keys table's `export` reading the table's rows, and
   * its columns labelled as the package declares them, or all `secret`.
   * Counts the pages asked for, so a case shows core consulted the
   * declaration.
   */
  function archivingKeysAs(
    label: "declared" | "secret",
    pages: { asked: number }
  ) {
    return (definition: PluginDefinition): PluginDefinition => {
      const archive = definition.contributes?.archive;
      const table = archive?.tables?.["keys"];
      if (archive === undefined || table === undefined) {
        throw new Error("the package declares no archive for its keys table");
      }
      const labels =
        label === "declared"
          ? table.labels
          : Object.fromEntries(
              Object.keys(table.labels).map(column => [column, label])
            );
      return {
        ...definition,
        contributes: {
          ...definition.contributes,
          archive: {
            ...archive,
            tables: {
              ...archive.tables,
              keys: {
                ...table,
                labels,
                export: async ctx => {
                  pages.asked += 1;
                  return {
                    rows: await ctx.db.select(keys).all(),
                    cursor: null,
                  };
                },
              },
            },
          },
        },
      };
    };
  }

  it(
    "leaves the keys table out of every export and backup",
    async () => {
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
      const seeds = await seededKey(site, bearer);
      expect(await archivedSightings(site, seeds)).toEqual({
        export: [],
        backup: [],
      });
    },
    SLOW
  );

  it(
    "keeps the keys out by their labels alone, should the table's export read its rows",
    async () => {
      const pages = { asked: 0 };
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1"),
        archivingKeysAs("declared", pages)
      );
      const seeds = await seededKey(site, bearer);
      expect(await archivedSightings(site, seeds)).toEqual({
        export: [],
        backup: [],
      });
      // The control: core asked the table for its rows, which held the key.
      expect(pages.asked).toBeGreaterThan(0);
    },
    SLOW
  );

  it(
    "carries the sealed key in a backup once labelled secret: the control that the scan sees the table's rows",
    async () => {
      const pages = { asked: 0 };
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1"),
        archivingKeysAs("secret", pages)
      );
      const seeds = await seededKey(site, bearer);
      expect(await archivedSightings(site, seeds)).toEqual({
        export: [],
        backup: ["the sealed key"],
      });
    },
    SLOW
  );
});
