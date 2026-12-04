/**
 * The package on a real start, on each configured dialect: a site with and
 * without it, two packages offering AI, providers serving roles through core's
 * own run, the addresses a run reaches, and what removing the package keeps.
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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ai, type AIOptions } from "./index";
import { settings } from "./schema/tables";
import {
  installNetworkGuard,
  startStubModelServer,
} from "./test-support/stub-model-server";

const trusted = { overrideAccess: true } as const;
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

/** One provider on a stub server, serving the fast role. */
function oneStubProvider(baseURL: string): AIOptions {
  return {
    providers: [{ kind: "openai-compatible", id: "stub", baseURL }],
    roles: { fast: { provider: "stub", model: "small" } },
  };
}

describe.each(getConfiguredTestDialects())("@nextlyhq/ai on %s", dialect => {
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
        expect(AI_PERMISSIONS.filter(slug => slugs.includes(slug))).toEqual([]);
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
        ai(oneStubProvider("http://127.0.0.1:9/v1")),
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
        providers: ["@nextlyhq/ai", "@test/other-ai"],
      });
    },
    SLOW
  );

  it(
    "runs each role on its own provider, added by configuration, reaching no other address",
    async () => {
      const fast = await startStubModelServer({ alt: "A red bicycle." });
      const writer = await startStubModelServer({
        caption: "Red, and ready to ride.",
      });
      const site = await boot(dialect, [
        mediaTasks(),
        ai({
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
        }),
      ]);
      // Every request the process makes while the tasks run passes through here,
      // and any address but the two configured ones fails.
      const guard = installNetworkGuard([fast.baseURL, writer.baseURL]);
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
        expect(caption.output).toEqual({ caption: "Red, and ready to ride." });
        expect(fast.requests.map(request => request.body.model)).toEqual([
          "small",
        ]);
        expect(writer.requests.map(request => request.body.model)).toEqual([
          "large",
        ]);
        expect(guard.requested.map(url => new URL(url).origin)).toEqual([
          new URL(fast.baseURL).origin,
          new URL(writer.baseURL).origin,
        ]);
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
    "keeps its tables and rows when removed, the site starting with AI hidden",
    async () => {
      if (dialect !== "sqlite") return;
      // Two starts on one database file, each through an adapter of its own, so
      // the first start's teardown, which closes its adapter, leaves the second
      // its own connection. SQLite only: what keeps the tables is core's
      // removed-plugin path, which core tests on every dialect.
      const dir = mkdtempSync(join(tmpdir(), "nextly-ai-removal-"));
      const url = `file:${join(dir, "site.db")}`;
      // A start handed its own adapter provisions nothing, so the environment
      // it validates names the database here, as a deployment's does.
      vi.stubEnv("DB_DIALECT", "sqlite");
      vi.stubEnv("DATABASE_URL", url);
      const server = await startStubModelServer({ alt: "unused" });
      try {
        let ctx: PluginContext | undefined;
        const withAI = await createTestNextly({
          adapter: (await connectedSqlite(url)) as never,
          plugins: [
            capturing(ai(oneStubProvider(server.baseURL)), started => {
              ctx = started;
            }),
          ],
          seedPublic: true,
        });
        try {
          if (ctx === undefined) throw new Error("the package never started");
          await ctx.db.insert(settings, { key: "kept", value: { kept: true } });
        } finally {
          await withAI.destroy();
        }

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
          expect(await removed.adapter.tableExists("ai__settings")).toBe(true);
          const rows = await removed.adapter.executeQuery<{ kept: unknown }>(
            "SELECT COUNT(*) AS kept FROM ai__settings"
          );
          expect(Number(rows[0]?.kept)).toBe(1);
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
});
