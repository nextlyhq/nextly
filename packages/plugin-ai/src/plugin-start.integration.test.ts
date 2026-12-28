/**
 * The package on a real start, on each configured dialect: a site with and
 * without it, two packages offering AI, providers serving roles through core's
 * own run, the transport a run goes through, what removing the package keeps,
 * the package staying quiet while AI is turned off, and which roles its
 * permissions reach.
 */
import {
  definePlugin,
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ai, type AIOptions } from "./index";
import { aiPlugin } from "./plugin";
import { directRunner } from "./provider";
import { settings } from "./schema/tables";
import { generationKey } from "./settings/provider-changes";
import {
  installNetworkGuard,
  startStubModelServer,
} from "./test-support/stub-model-server";

const trusted = { overrideAccess: true } as const;
const FROM_ENVIRONMENT = "read-from-the-environment";
const PROBE = "stored-by-the-package-7a2e";
const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };
const AI_PERMISSIONS = ["use-ai", "run-bulk-ai-jobs", "manage-ai-settings"];
const SLOW = 180_000;

/** A plugin owning two tasks: alt text on the fast role, a caption on the writer. */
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
        {
          name: "caption",
          version: 1,
          title: "Caption",
          description: "Writes a caption.",
          input: z.object({ image: z.string() }),
          output: z.object({ caption: z.string() }),
          role: "writer",
          instructions: "Write a caption.",
          resultGoesTo: "caller",
        },
      ],
    },
  });
}

/** `plugin`, handing its context to `onStart` once its own start has run. */
function capturing(
  plugin: PluginDefinition,
  onStart: (ctx: PluginContext) => void
): PluginDefinition {
  return {
    ...plugin,
    init: async (ctx: PluginContext) => {
      await plugin.init?.(ctx);
      onStart(ctx);
    },
  };
}

function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[],
  adapter?: TestNextly["adapter"]
): Promise<TestNextly> {
  return createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins,
    // The start's permission seeding, as a real start runs it, so the
    // permissions a plugin contributes are in the list.
    seedPublic: true,
    ...(adapter === undefined ? {} : { adapter }),
  });
}

async function permissionSlugs(site: TestNextly): Promise<string[]> {
  const listed = await site.nextly.permissions.find({
    ...trusted,
    limit: 1000,
  });
  return listed.items.map(permission => permission.slug);
}

/** A connected adapter on the SQLite file at `url`, for a start of its own. */
async function connectedSqlite(url: string) {
  const adapter = createSqliteAdapter({ url });
  await adapter.connect();
  return adapter;
}

/** Which of the preset roles hold `slug`, read from the stored grants. */
async function holdersOf(site: TestNextly, slug: string): Promise<string[]> {
  const roles = await site.nextly.roles.find({ ...trusted, limit: 100 });
  const holders: string[] = [];
  for (const preset of ["admin", "editor", "author", "viewer"]) {
    const role = roles.items.find(r => r.slug === preset);
    if (role === undefined) continue;
    const granted = await site.nextly.roles.getPermissions({
      ...trusted,
      id: role.id,
    });
    if (granted.some(permission => permission.slug === slug)) {
      holders.push(preset);
    }
  }
  return holders;
}

/**
 * `plugin` with its `init` counted, still doing its own work. Only `init`: a
 * plugin that provides AI may have no `setup`, so wrapping one in would be
 * refused at the start for a reason of the wrapper's own.
 */
function counted(plugin: PluginDefinition) {
  const ran = { init: 0 };
  const watched: PluginDefinition = {
    ...plugin,
    init: async (ctx: PluginContext) => {
      ran.init += 1;
      await plugin.init?.(ctx);
    },
  };
  return { ran, plugin: watched };
}

/** The package's own tables, named as its declaration lists them. */
const PACKAGE_TABLES = ((manifest.nextly?.tables ?? []) as string[]).map(
  table => `ai__${table}`
);

/**
 * Every row of the package's tables and every plugin's stored settings, as
 * one text to search: where a provider key would be if the package kept one.
 */
async function storedText(site: TestNextly): Promise<string> {
  const rows: unknown[] = [];
  for (const table of [...PACKAGE_TABLES, "nextly_plugin_settings"]) {
    rows.push(...(await site.adapter.executeQuery(`SELECT * FROM ${table}`)));
  }
  return JSON.stringify(rows);
}

/** One provider on a stub server, serving the fast role. */
function oneStubProvider(baseURL: string): AIOptions {
  return {
    providers: [{ kind: "openai-compatible", id: "stub", baseURL }],
    roles: { fast: { provider: "stub", model: "small" } },
  };
}

describe.each(getConfiguredTestDialects())(
  "@nextlyhq/plugin-ai on %s",
  dialect => {
    it(
      "is the difference between a site with no AI and one with AI and its three permissions",
      async () => {
        const without = await boot(dialect, [mediaTasks()]);
        try {
          expect(await without.nextly.ai.status(trusted)).toMatchObject({
            configured: false,
            reason: "no-ai-package",
          });
          const slugs = await permissionSlugs(without);
          expect(AI_PERMISSIONS.filter(slug => slugs.includes(slug))).toEqual(
            []
          );
        } finally {
          await without.destroy();
        }

        const server = await startStubModelServer({ alt: "unused" });
        const withAI = await boot(dialect, [
          mediaTasks(),
          ai(oneStubProvider(server.baseURL)),
        ]);
        try {
          expect(await withAI.nextly.ai.status(trusted)).toMatchObject({
            configured: true,
          });
          const slugs = await permissionSlugs(withAI);
          expect(AI_PERMISSIONS.filter(slug => slugs.includes(slug))).toEqual(
            AI_PERMISSIONS
          );
        } finally {
          await withAI.destroy();
          await server.close();
        }
      },
      SLOW
    );

    it(
      "starts with its three pages in Settings' AI group, beside core's own page there",
      async () => {
        const server = await startStubModelServer({ alt: "unused" });
        const plugin = ai(oneStubProvider(server.baseURL));
        const admin = plugin.contributes?.admin;
        expect(admin?.settingsGroups?.map(group => group.id)).toEqual(["ai"]);
        expect(admin?.settingsPages?.map(page => page.path)).toEqual([
          "models",
          "usage",
          "instructions",
        ]);
        const site = await boot(dialect, [plugin]);
        try {
          expect(await site.nextly.ai.status(trusted)).toMatchObject({
            configured: true,
          });
        } finally {
          await site.destroy();
          await server.close();
        }
      },
      SLOW
    );

    it(
      "stops the start when a second package offers AI, naming both",
      async () => {
        const other = definePlugin({
          name: "@test/other-ai",
          version: "1.0.0",
          nextly: ">=0.0.0",
          provides: ["ai"],
          contributes: { services: { ai: () => ({}) } },
        });
        const refused = await boot(dialect, [
          ai(oneStubProvider("http://localhost:9/v1")),
          other,
        ]).then(
          async site => {
            await site.destroy();
            return undefined;
          },
          (error: unknown) => error
        );
        expect(NextlyError.is(refused)).toBe(true);
        expect(
          NextlyError.is(refused) ? refused.logContext : undefined
        ).toMatchObject({
          reason: "capability-provided-twice",
          providers: ["@nextlyhq/plugin-ai", "@test/other-ai"],
        });
      },
      SLOW
    );

    it(
      "runs a declared task through the run pipeline, over core's transport alone, and still refuses its stream",
      async () => {
        const server = await startStubModelServer({ alt: "A red bicycle." });
        const guard = installNetworkGuard([]);
        const site = await boot(dialect, [
          mediaTasks(),
          ai(oneStubProvider(server.baseURL)),
        ]);
        try {
          const task = { owner: "@test/media", name: "alt-text" };
          const ran = await site.nextly.ai.run({
            ...trusted,
            task,
            input: { image: "red-bicycle.jpg" },
          });
          expect(ran.output).toEqual({ alt: "A red bicycle." });
          expect(server.requests).toHaveLength(1);

          // Streaming a task's text isn't run through the pipeline yet.
          const refused = await site.nextly.ai
            .stream({ ...trusted, task, input: { image: "red-bicycle.jpg" } })
            .then(
              () => undefined,
              (error: unknown) => error
            );
          expect(NextlyError.is(refused)).toBe(true);
          expect(
            NextlyError.is(refused) ? refused.logContext : undefined
          ).toMatchObject({
            reason: "ai-task-pipeline-missing",
            task: "@test/media/alt-text",
          });
          expect(server.requests).toHaveLength(1);
          // The process's own fetch was never used.
          expect(guard.requested).toEqual([]);
        } finally {
          guard.restore();
          await site.destroy();
          await server.close();
        }
      },
      SLOW
    );

    it(
      "runs each role on its own provider, added by configuration, through core's transport alone",
      async () => {
        const fast = await startStubModelServer({ alt: "A red bicycle." });
        const writer = await startStubModelServer({
          caption: "Red, and ready to ride.",
        });
        // Through the direct runner, standing in for the run pipeline the
        // shipped package doesn't have yet: this checks providers, roles and the
        // transport, which a pipeline runs on unchanged.
        let started: PluginContext | undefined;
        const site = await boot(dialect, [
          mediaTasks(),
          capturing(
            aiPlugin(
              {
                providers: [
                  {
                    kind: "openai-compatible",
                    id: "fast-box",
                    baseURL: fast.baseURL,
                  },
                  {
                    kind: "openai-compatible",
                    id: "writer-box",
                    baseURL: writer.baseURL,
                  },
                ],
                roles: {
                  fast: { provider: "fast-box", model: "small" },
                  writer: { provider: "writer-box", model: "large" },
                },
              },
              directRunner
            ),
            ctx => {
              started = ctx;
            }
          ),
        ]);
        // The requests leave through core's transport, the `ctx.fetch` the
        // plugin is given at its start, so the process's own `fetch` is never
        // called: any call to it is kept here, and fails.
        const guard = installNetworkGuard([]);
        try {
          const alt = await site.nextly.ai.run({
            ...trusted,
            task: { owner: "@test/media", name: "alt-text" },
            input: { image: "red-bicycle.jpg" },
          });
          const caption = await site.nextly.ai.run({
            ...trusted,
            task: { owner: "@test/media", name: "caption" },
            input: { image: "red-bicycle.jpg" },
          });

          expect(alt.output).toEqual({ alt: "A red bicycle." });
          expect(caption.output).toEqual({
            caption: "Red, and ready to ride.",
          });
          expect(fast.requests.map(request => request.body.model)).toEqual([
            "small",
          ]);
          expect(writer.requests.map(request => request.body.model)).toEqual([
            "large",
          ]);
          expect(guard.requested).toEqual([]);
          // The same transport refuses any host the plugin didn't declare
          // for its providers, before a name is looked up.
          const undeclared = await started
            ?.fetch?.("https://models.example.com/v1/chat/completions")
            .then(
              () => undefined,
              (error: unknown) => error
            );
          expect(NextlyError.is(undeclared)).toBe(true);
        } finally {
          guard.restore();
          await site.destroy();
          await fast.close();
          await writer.close();
        }
      },
      SLOW
    );

    it(
      "fails an embedding core's transport refuses, naming the provider and its address",
      async () => {
        // A name on the owner's own network, which core's transport refuses
        // at the request: the plugin starts with it and leaves the decision
        // there, so the site owner's own rules for private hosts apply.
        const site = await boot(dialect, [
          ai({
            providers: [
              {
                kind: "openai-compatible",
                id: "own-box",
                baseURL: "https://ai.internal/v1",
              },
            ],
            roles: { embedding: { provider: "own-box", model: "embed" } },
          }),
        ]);
        const guard = installNetworkGuard([]);
        try {
          const refused = await site.nextly.ai
            .embed({ ...trusted, texts: ["a red bicycle"] })
            .then(
              () => undefined,
              (error: unknown) => error
            );
          expect(
            NextlyError.is(refused) ? refused.logContext : undefined
          ).toMatchObject({
            reason: "ai-provider-unreachable",
            provider: "own-box",
            address: "https://ai.internal",
          });
          expect(guard.requested).toEqual([]);
        } finally {
          guard.restore();
          await site.destroy();
        }
      },
      SLOW
    );

    // SQLite only, and skipped where it does not run, so another dialect's count
    // never includes it.
    it.skipIf(dialect !== "sqlite")(
      "keeps its tables and rows when removed, the site starting with AI hidden",
      async () => {
        // Two starts on one database file, each through an adapter of its own, so
        // the first start's teardown, which closes its adapter, leaves the second
        // its own connection. SQLite only: what keeps the tables is core's
        // removed-plugin path, which core tests on every dialect.
        const dir = mkdtempSync(join(tmpdir(), "nextly-ai-removal-"));
        const url = `file:${join(dir, "site.db")}`;
        // A site of its own for the start that is not production's: a database
        // remembers the environment it ran as, and holds one started as another.
        const localUrl = `file:${join(dir, "local.db")}`;
        // A start handed its own adapter provisions nothing, so the environment
        // it validates names the database, as a deployment's does.
        vi.stubEnv("DB_DIALECT", "sqlite");
        const server = await startStubModelServer({ alt: "unused" });
        try {
          // Core's answer to the one question that decides whether a start
          // keeps what it saw: where the site runs.
          let decided: ReturnType<PluginContext["site"]["read"]> | undefined;
          /** Starts the site at `at` with the package under `environment`, for `use`. */
          const withAI = async (
            at: string,
            environment: "production" | undefined,
            use: (keys: () => Promise<string[]>, ctx: PluginContext) => unknown
          ) => {
            vi.stubEnv("DATABASE_URL", at);
            vi.stubEnv("NEXTLY_ENV", environment);
            decided = undefined;
            const plugin = ai(oneStubProvider(server.baseURL));
            let ctx: PluginContext | undefined;
            const site = await createTestNextly({
              adapter: (await connectedSqlite(at)) as never,
              plugins: [
                {
                  ...plugin,
                  init: async (made: PluginContext) => {
                    ctx = made;
                    const read = () => (decided = made.site.read());
                    const site = Object.create(made.site, {
                      read: { value: read },
                    });
                    await plugin.init?.(
                      Object.create(made, { site: { value: site } })
                    );
                  },
                },
              ],
              seedPublic: true,
            });
            try {
              if (ctx === undefined)
                throw new Error("the package never started");
              const { db } = ctx;
              await use(
                async () =>
                  (await db.select(settings).all()).map(row => row.key),
                ctx
              );
            } finally {
              await site.destroy();
            }
          };

          // A start that is not production's keeps nothing of its own. Waited
          // for until it was told where it runs, however slow the start, and
          // then given time for a row that must not follow.
          await withAI(localUrl, undefined, async keys => {
            await vi.waitFor(() => expect(decided).toBeDefined(), {
              timeout: 10_000,
            });
            expect((await decided)?.environment).not.toBe("production");
            await new Promise(resolve => setTimeout(resolve, 500));
            expect(await keys()).toEqual([]);
          });

          // A production start keeps a row: the providers it saw, as the first
          // generation, which the next one compares the config's providers
          // with (`settings/provider-changes.ts`). Written after the start,
          // never holding it up, so waited for before the site goes, or the
          // removal would race it.
          await withAI(url, "production", async (keys, ctx) => {
            await ctx.db.insert(settings, {
              key: "kept",
              value: { kept: true },
            });
            await vi.waitFor(
              async () => expect(await keys()).toContain(generationKey(1)),
              { timeout: 10_000 }
            );
          });

          const removed = await createTestNextly({
            adapter: (await connectedSqlite(url)) as never,
            plugins: [],
            seedPublic: true,
          });
          try {
            expect(await removed.nextly.ai.status(trusted)).toMatchObject({
              configured: false,
              reason: "no-ai-package",
            });
            // Read through the adapter: with the package gone, nothing registers
            // its tables, so only the database itself can say they are still there.
            expect(await removed.adapter.tableExists("ai__settings")).toBe(
              true
            );
            // Both rows kept, the package's own and the start's, and nothing
            // added by the start without it.
            const rows = await removed.adapter.executeQuery<{
              key: string;
              value: unknown;
            }>('SELECT "key", "value" FROM ai__settings ORDER BY "key"');
            expect(rows.map(row => row.key)).toEqual([
              "kept",
              generationKey(1),
            ]);
            // SQLite keeps a JSON value as its text.
            const kept = rows[0]?.value;
            expect(typeof kept === "string" ? JSON.parse(kept) : kept).toEqual({
              kept: true,
            });
          } finally {
            await removed.destroy();
          }
        } finally {
          await server.close();
          vi.unstubAllEnvs();
          rmSync(dir, { recursive: true, force: true });
        }
      },
      SLOW
    );

    it(
      "starts the site under NEXTLY_AI=off with the package quiet: none of its code runs and nothing calls out",
      async () => {
        const server = await startStubModelServer({ alt: "unused" });
        // No address is allowed: any request sent outside core's transport is
        // recorded here and fails.
        const guard = installNetworkGuard([]);
        // With an embedding role too: an embedding runs no task, so it is
        // what would reach the provider if anything did.
        const options = {
          ...oneStubProvider(server.baseURL),
          roles: {
            fast: { provider: "stub", model: "small" },
            embedding: { provider: "stub", model: "embed" },
          },
        };
        const embed = (site: TestNextly) =>
          site.nextly.ai.embed({ ...trusted, texts: ["a red bicycle"] }).then(
            () => undefined,
            (error: unknown) => error
          );
        const locked = counted(ai(options));
        try {
          vi.stubEnv("NEXTLY_AI", "off");
          const site = await boot(dialect, [locked.plugin]);
          try {
            expect(await site.nextly.ai.status(trusted)).toMatchObject({
              configured: false,
              reason: "turned-off",
            });
            const refused = await embed(site);
            expect(
              NextlyError.is(refused) ? refused.logContext : undefined
            ).toMatchObject({ reason: "ai-turned-off" });
          } finally {
            await site.destroy();
          }
          expect(locked.ran).toEqual({ init: 0 });
          expect(server.requests).toEqual([]);
          expect(guard.requested).toEqual([]);
        } finally {
          guard.restore();
          vi.unstubAllEnvs();
        }

        // The control: the same plugin, counted the same way, starts without the lock.
        // The same embedding reaches the provider, so the empty record
        // above is the lock's doing.
        const open = counted(ai(options));
        const site = await boot(dialect, [open.plugin]);
        try {
          expect(open.ran).toEqual({ init: 1 });
          await embed(site);
          expect(server.requests.map(request => request.path)).toEqual([
            "/v1/embeddings",
          ]);
        } finally {
          await site.destroy();
          await server.close();
        }
      },
      SLOW
    );

    // SQLite only, as the removal case is: two starts on one database file.
    it.skipIf(dialect !== "sqlite")(
      "gives the built-in roles their AI permissions on a site that adds it later, and a custom role none",
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "nextly-ai-upgrade-"));
        const url = `file:${join(dir, "site.db")}`;
        // A start handed its own adapter provisions nothing, so the environment
        // it validates names the database here, as a deployment's does.
        vi.stubEnv("DB_DIALECT", "sqlite");
        vi.stubEnv("DATABASE_URL", url);
        try {
          // The site as it was before the package: seeded, with a role of its own.
          const before = await createTestNextly({
            adapter: await connectedSqlite(url),
            plugins: [],
            seedPublic: true,
          });
          try {
            // A role needs a permission of its own: reading media, here.
            const listed = await before.nextly.permissions.find({
              ...trusted,
              limit: 1000,
            });
            const readMedia = listed.items.find(p => p.slug === "read-media");
            if (readMedia === undefined)
              throw new Error("no read-media to grant");
            await before.nextly.roles.create({
              data: {
                name: "Reviewer",
                slug: "reviewer",
                permissionIds: [readMedia.id],
              },
            });
          } finally {
            await before.destroy();
          }

          // The next start on the same database, now with the package: the
          // seeding an upgrade or a later install runs.
          const after = await createTestNextly({
            adapter: await connectedSqlite(url),
            plugins: [ai(oneStubProvider("http://localhost:9/v1"))],
            seedPublic: true,
          });
          try {
            expect(await holdersOf(after, "use-ai")).toEqual([
              "admin",
              "editor",
              "author",
            ]);
            expect(await holdersOf(after, "run-bulk-ai-jobs")).toEqual([
              "admin",
            ]);
            expect(await holdersOf(after, "manage-ai-settings")).toEqual([
              "admin",
            ]);
            const roles = await after.nextly.roles.find({
              ...trusted,
              limit: 100,
            });
            const reviewer = roles.items.find(role => role.slug === "reviewer");
            if (reviewer === undefined)
              throw new Error("the custom role is gone");
            const granted = await after.nextly.roles.getPermissions({
              ...trusted,
              id: reviewer.id,
            });
            expect(
              granted
                .map(permission => permission.slug)
                .filter(slug => AI_PERMISSIONS.includes(slug))
            ).toEqual([]);
          } finally {
            await after.destroy();
          }
        } finally {
          vi.unstubAllEnvs();
          rmSync(dir, { recursive: true, force: true });
        }
      },
      SLOW
    );

    it(
      "stores no key from the environment: a run carries the server's key, read where the site runs",
      async () => {
        const server = await startStubModelServer({ alt: "A red bicycle." });
        const options = {
          providers: [
            {
              kind: "openai-compatible" as const,
              id: "stub",
              baseURL: server.baseURL,
              apiKeyEnv: "AI_STUB_KEY",
            },
          ],
          roles: { fast: { provider: "stub", model: "small" } },
        };
        try {
          vi.stubEnv("AI_STUB_KEY", FROM_ENVIRONMENT);
          let ctx: PluginContext | undefined;
          const site = await boot(dialect, [
            mediaTasks(),
            capturing(aiPlugin(options, directRunner), started => {
              ctx = started;
            }),
          ]);
          try {
            // The keys table holds keys saved in the AI settings only; a key
            // on the server is never copied into it.
            expect(await site.adapter.tableExists("ai__keys")).toBe(true);

            await site.nextly.ai.run({
              ...trusted,
              task: { owner: "@test/media", name: "alt-text" },
              input: { image: "red-bicycle.jpg" },
            });
            expect(server.requests.map(r => r.authorization)).toEqual([
              `Bearer ${FROM_ENVIRONMENT}`,
            ]);

            // The control: a value the package does store is found by the
            // same scan, so the scan reads what the tables hold.
            if (ctx === undefined) throw new Error("the package never started");
            await ctx.db.insert(settings, {
              key: "probe",
              value: { probe: PROBE },
            });
            expect(await storedText(site)).toContain(PROBE);
            // After a run, no table of the package's and no plugin setting
            // holds the key.
            expect(await storedText(site)).not.toContain(FROM_ENVIRONMENT);
          } finally {
            await site.destroy();
          }

          // The control: with the variable unset, the run is refused naming
          // it, and nothing reaches the provider; no other place holds a key.
          vi.stubEnv("AI_STUB_KEY", undefined);
          const unset = await boot(dialect, [
            mediaTasks(),
            aiPlugin(options, directRunner),
          ]);
          try {
            const refused = await unset.nextly.ai
              .run({
                ...trusted,
                task: { owner: "@test/media", name: "alt-text" },
                input: { image: "red-bicycle.jpg" },
              })
              .then(
                () => undefined,
                (error: unknown) => error
              );
            expect(
              NextlyError.is(refused) ? refused.logContext : undefined
            ).toMatchObject({
              reason: "ai-provider-key-missing",
              variable: "AI_STUB_KEY",
            });
            expect(server.requests).toHaveLength(1);
          } finally {
            await unset.destroy();
          }
        } finally {
          vi.unstubAllEnvs();
          await server.close();
        }
      },
      SLOW
    );

    it(
      "gives Admin all three permissions, Editor and Author Use AI, and Viewer none",
      async () => {
        const server = await startStubModelServer({ alt: "unused" });
        const site = await boot(dialect, [ai(oneStubProvider(server.baseURL))]);
        try {
          expect(await holdersOf(site, "use-ai")).toEqual([
            "admin",
            "editor",
            "author",
          ]);
          expect(await holdersOf(site, "run-bulk-ai-jobs")).toEqual(["admin"]);
          expect(await holdersOf(site, "manage-ai-settings")).toEqual([
            "admin",
          ]);
        } finally {
          await site.destroy();
          await server.close();
        }
      },
      SLOW
    );
  }
);
