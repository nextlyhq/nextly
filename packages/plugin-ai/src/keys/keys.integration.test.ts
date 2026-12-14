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

import { sealedValuesOf } from "./sealing";
import { createKeyStore } from "./store";

const SLOW = 180_000;
const SAVED_KEY = "sk-saved-here-7d41c9e2b8a05f3a";
const SERVER_KEY = "sk-on-the-server-0b9e66d1c3f2a817";
const FIRST_SECRET = "the-first-site-secret-0123456789abcdef0123";
const OTHER_SECRET = "another-site-secret-entirely-abcdef0123456789";
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];
const TASK = { owner: "@test/media", name: "alt-text" };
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

async function start(dialect: TestDialect, options: AIOptions): Promise<Site> {
  // The direct runner stands in for the run pipeline the package doesn't
  // have yet, so a run reaches the provider with the key settled for it.
  const definition = aiPlugin(options, directRunner);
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

type Method = "GET" | "PUT" | "DELETE";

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
          item: { provider: "stub", source: "stored", lastFour: "5f3a" },
        });

        // At the storage level: the row holds the sealed value, never the key.
        const rows = await site.adapter.executeQuery<{
          sealed_key: string;
          last_four: string;
        }>("SELECT sealed_key, last_four FROM ai__keys");
        expect(rows).toHaveLength(1);
        expect(rows[0]?.last_four).toBe("5f3a");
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
                lastFour: "a817",
                serverKeyWins: true,
                saved: { lastFour: "5f3a", readable: true },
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
  async function rowSealedUnder(dialect: TestDialect) {
    vi.stubEnv("NEXTLY_SECRET", FIRST_SECRET);
    const first = await start(dialect, stubOptions("http://localhost:9/v1"));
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
              saved: { lastFour: "5f3a", readable: false },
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
        const row = await rowSealedUnder(dialect);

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
        expect(
          ctx.security.sealed.open(resealed?.sealedKey ?? "", [
            "ai__keys",
            "stub",
          ])
        ).toMatchObject({ readable: true, stale: false });
      } finally {
        await server.close();
      }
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
    "refuses a saved key from the API and the CLI's service while the config turns saving off",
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

      // The service the CLI saves a key through, over the started context.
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
      };
      const bodies: Record<string, unknown> = {
        "PUT /keys/:provider": { key: SAVED_KEY },
        "PUT /roles/:role": { provider: "openai", model: "gpt-6.1-terra" },
      };
      const answers: string[] = [];
      const routes = definition.contributes?.routes ?? [];
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        const name = `${route.method} ${route.path}`;
        const method = route.method;
        if (method !== "GET" && method !== "PUT" && method !== "DELETE") {
          throw new Error(`${name}: add a case for this method`);
        }
        if (method === "PUT" && !(name in bodies)) {
          throw new Error(`${name}: add a body for this route`);
        }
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
      // Core's own AI status, which the package answers through its service.
      answers.push(
        (await call("GET", ["ai", "status"], bearer, undefined, [])).text
      );
      // And the package's status as core asks it.
      answers.push(JSON.stringify(await site.nextly.ai.status(trusted)));

      const all = answers.join("\n");
      // The control: the settings route was read, and shows the keys' last
      // four characters, so the scan reads what the routes answered.
      expect(all).toContain('"lastFour":"5f3a"');
      expect(all).toContain('"lastFour":"a817"');
      expect(all).not.toContain(SAVED_KEY);
      expect(all).not.toContain(SERVER_KEY);
    },
    SLOW
  );

  it(
    "writes the key to no log, activity row or table when the provider echoes it back in an error",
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
        expect(failing.requests.length).toBeGreaterThan(0);
        expect(failing.answers.join("")).toContain(SAVED_KEY);
        expect(NextlyError.is(refused)).toBe(true);

        const everything = [
          ...logged,
          NextlyError.is(refused)
            ? JSON.stringify([refused.toLogJSON("log-scan"), refused.message])
            : String(refused),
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

  it(
    "leaves the keys table out of every export and backup",
    async () => {
      const { site, bearer } = await start(
        dialect,
        stubOptions("http://localhost:9/v1")
      );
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

      const kit = archiveTestKit(site);
      for (const profile of [
        { kind: "export", includePersonal: true },
        { kind: "backup" },
      ] as const) {
        const { parts } = await kit.export(profile);
        expect(
          parts
            .filter(
              part =>
                part.plugin === "@nextlyhq/plugin-ai" && part.name === "keys"
            )
            .flatMap(part => part.rows)
        ).toEqual([]);
        expect(
          findSeededSecrets(
            parts.map(part => ({
              where: part.where,
              content: JSON.stringify(part.rows),
            })),
            seeds
          )
        ).toEqual([]);
      }
    },
    SLOW
  );
});
