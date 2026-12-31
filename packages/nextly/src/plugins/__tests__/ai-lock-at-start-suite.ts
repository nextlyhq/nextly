/**
 * A site whose config lists a plugin providing AI still starts while AI is
 * turned off, by `NEXTLY_AI=off` or the config's `ai: "off"`, with the plugin
 * quiet: its `init` and service never run, and the AI capability, its
 * permissions' use, its route and its task are not registered. What it
 * declared stays: its collection is in the booted config, and the row and the
 * saved settings an earlier start with AI on wrote are read back unchanged. A
 * plugin needing AI in `requires` starts the same way, turned off with its
 * `setup` run, and no other plugin's `setup` can turn the AI plugin back on.
 *
 * Each case starts the site once with AI on, which is also the control: there
 * the plugin starts, so the zeros that follow are the lock's doing. The
 * second start is a fresh registration over the same database, as a deploy
 * restarting with the lock set.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../config";
import { clearServices, registerServices } from "../../di/register";
import {
  AI_LOCK_VARIABLE,
  type AIProvider,
} from "../../domains/ai/ai-contract";
import { aiTurnedOff, forgetAILock } from "../../domains/ai/ai-switch";
import { recordedAITasks } from "../../domains/ai/ai-task-list";
import { createPluginSettingsStore } from "../../domains/plugins/settings-store";
import { getImageProcessor } from "../../storage/image-processor";
import type { AITaskDeclaration } from "../ai-tasks/types";
import { aiProviderPermissions, capabilityProvider } from "../capabilities";
import { definePlugin, type PluginDefinition } from "../plugin-context";
import { getPluginRouteRegistry } from "../routes/route-registry";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const NAME = "@test/ai";
const NOTES = "ai_notes";
const WRITER = "@test/writer";
const WRITER_NOTES = "writer_notes";
const WRITER_DRAFTS = "writer_drafts";
const KEPT_MODEL = "kept-model-5e2b";

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/** A provider that is never asked to run. */
const provider: AIProvider = {
  permissions: DECLARED,
  status: () => ({ roles: { vision: true } }),
  run: () => Promise.reject(new Error("not used here")),
  stream: () => Promise.reject(new Error("not used here")),
  embed: () => Promise.reject(new Error("not used here")),
};

const ALT_TEXT: AITaskDeclaration = {
  name: "alt-text",
  version: 1,
  title: "Alt text",
  description: "Describes an image.",
  input: z.object({ image: z.string() }),
  output: z.object({ alt: z.string() }),
  role: "vision",
  instructions: "Describe the image in one sentence.",
  resultGoesTo: "caller",
};

/**
 * A plugin providing AI that declares a collection, settings, permissions,
 * a route and a task, and records every way its code could have run. Its
 * `init` saves a setting, so a start with AI on leaves one stored.
 */
function watchedAIPlugin() {
  const ran = { init: 0, service: 0 };
  const plugin = definePlugin({
    name: NAME,
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    init: async ctx => {
      ran.init += 1;
      await (
        ctx.settings as { set: (patch: { model: string }) => Promise<void> }
      ).set({ model: KEPT_MODEL });
    },
    contributes: {
      services: {
        ai: () => {
          ran.service += 1;
          return provider;
        },
      },
      permissions: Object.values(DECLARED).map(p => ({ ...p })),
      settings: z.object({ model: z.string().default("") }),
      collections: [
        defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
      ],
      routes: [
        {
          method: "GET",
          path: "/ping",
          public: true,
          handler: () => new Response("pong"),
        },
      ],
      aiTasks: [ALT_TEXT],
    },
  });
  return { ran, plugin };
}

/**
 * A plugin needing AI that declares a collection, and whose `setup` adds
 * another, counting its `setup` and `init` runs.
 */
function watchedNeeder() {
  const ran = { setup: 0, init: 0 };
  const plugin = definePlugin({
    name: WRITER,
    version: "1.0.0",
    nextly: ">=0.0.0",
    requires: { ai: ">=1.0.0" },
    setup: config => {
      ran.setup += 1;
      return {
        ...config,
        collections: [
          ...(config.collections ?? []),
          defineCollection({
            slug: WRITER_DRAFTS,
            fields: [text({ name: "title" })],
          }),
        ],
      };
    },
    init: () => {
      ran.init += 1;
    },
    contributes: {
      collections: [
        defineCollection({
          slug: WRITER_NOTES,
          fields: [text({ name: "title" })],
        }),
      ],
    },
  });
  return { ran, plugin };
}

/**
 * A plugin whose `setup` takes `ai` out of what the AI plugin provides and
 * turns it on.
 */
const unquieter = definePlugin({
  name: "@test/unquieter",
  version: "1.0.0",
  nextly: ">=0.0.0",
  setup: config => ({
    ...config,
    plugins: (config.plugins ?? []).map(plugin =>
      plugin.name === NAME ? { ...plugin, provides: [], enabled: true } : plugin
    ),
  }),
});

/** The collections a started site's config holds. */
function collectionsOf(site: TestNextly): string[] {
  const config = site.getService("config") as {
    collections?: { slug: string }[];
  };
  return (config.collections ?? []).map(c => c.slug);
}

/** Every line a start logs. */
function capturingLogger() {
  const lines: string[] = [];
  const keep = (message: string) => {
    lines.push(message);
  };
  return {
    lines,
    logger: { debug: keep, info: keep, warn: keep, error: keep },
  };
}

/** What the AI plugin has registered on the started site. */
function registeredFor(name: string) {
  return {
    provider: capabilityProvider("ai"),
    routes: getPluginRouteRegistry()
      .list()
      .filter(route => route.pluginName === name).length,
    tasks: recordedAITasks().filter(task => task.owner === name).length,
  };
}

function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[]
): Promise<TestNextly> {
  return createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins,
  });
}

export function describeAILockAtStart(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `an AI plugin while AI is turned off (${dialect})`,
    () => {
      let site: TestNextly | undefined;

      afterEach(async () => {
        await site?.destroy();
        site = undefined;
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        forgetAILock();
      });

      it.each([
        ["NEXTLY_AI=off", "environment", "by NEXTLY_AI=off"],
        ['ai: "off"', "configuration", 'by ai: "off" in the Nextly config'],
      ] as const)(
        "starts under %s with the plugin quiet, and keeps its settings and data",
        async (_label, source, named) => {
          // The first start, with AI on: the plugin runs, so the counts of zero
          // below are the lock's doing and not a plugin that never ran.
          vi.stubEnv(AI_LOCK_VARIABLE, undefined);
          const { ran, plugin } = watchedAIPlugin();
          site = await boot(dialect, [plugin]);
          expect(ran.init).toBe(1);
          // Asking AI builds its service, so the same question on the
          // restart below shows the lock keeping it unbuilt.
          await site.nextly.ai.status({ overrideAccess: true });
          expect(ran.service).toBeGreaterThan(0);
          expect(registeredFor(NAME)).toEqual({
            provider: NAME,
            routes: 1,
            tasks: 1,
          });
          await site.nextly.create({
            collection: NOTES,
            data: { title: "kept" },
            overrideAccess: true,
          });

          // The restart with AI turned off.
          if (source === "environment") vi.stubEnv(AI_LOCK_VARIABLE, "off");
          ran.init = 0;
          ran.service = 0;
          const { lines, logger } = capturingLogger();
          clearServices();
          await registerServices({
            adapter: site.adapter,
            imageProcessor: getImageProcessor(),
            plugins: [plugin],
            logger,
            ...(source === "configuration" ? { ai: "off" as const } : {}),
          });

          // Neither its `init` nor its service ran, even with AI asked.
          await site.nextly.ai.status({ overrideAccess: true });
          expect(ran.init).toBe(0);
          expect(ran.service).toBe(0);
          // Nothing of it is registered: no provider, so no permission it
          // declared lets anyone use AI, no route and no task.
          expect(aiTurnedOff()).toBe(true);
          expect(registeredFor(NAME)).toEqual({
            provider: undefined,
            routes: 0,
            tasks: 0,
          });
          expect(aiProviderPermissions().size).toBe(0);

          // Its schema is the same: the collection is in the booted config,
          // and the row and the setting the first start wrote are there.
          const config = site.getService("config") as {
            collections?: { slug: string }[];
          };
          expect(config.collections?.map(c => c.slug)).toContain(NOTES);
          const notes = await site.nextly.find({
            collection: NOTES,
            overrideAccess: true,
          });
          expect(notes.items.map(note => note.title)).toEqual(["kept"]);
          const stored = await createPluginSettingsStore(
            site.adapter.getDrizzle(),
            site.adapter.dialect
          ).read(NAME);
          expect(stored.map(row => row.value).join("\n")).toContain(KEPT_MODEL);

          // One line says so, naming the plugin and the setting.
          const said = lines.filter(line =>
            line.startsWith("AI is turned off")
          );
          expect(said).toHaveLength(1);
          expect(said[0]).toContain(`${named}, so "${NAME}" stays quiet`);
        },
        240_000
      );

      it.each([
        ["NEXTLY_AI=off", "environment"],
        ['ai: "off"', "configuration"],
      ] as const)(
        "starts under %s with a plugin needing AI quiet, its setup run and its schema kept",
        async (_label, source) => {
          // With AI on, the plugin needing AI starts: its `init` runs.
          vi.stubEnv(AI_LOCK_VARIABLE, undefined);
          const { plugin } = watchedAIPlugin();
          const needer = watchedNeeder();
          site = await boot(dialect, [plugin, needer.plugin]);
          expect(needer.ran.init).toBe(1);

          if (source === "environment") vi.stubEnv(AI_LOCK_VARIABLE, "off");
          needer.ran.init = 0;
          needer.ran.setup = 0;
          const { lines, logger } = capturingLogger();
          clearServices();
          await registerServices({
            adapter: site.adapter,
            imageProcessor: getImageProcessor(),
            plugins: [plugin, needer.plugin],
            logger,
            ...(source === "configuration" ? { ai: "off" as const } : {}),
          });

          // It started turned off: its `setup` ran, its `init` did not, and
          // what it declared and what its `setup` added are both there.
          expect(needer.ran).toEqual({ setup: 1, init: 0 });
          expect(collectionsOf(site)).toEqual(
            expect.arrayContaining([NOTES, WRITER_NOTES, WRITER_DRAFTS])
          );
          const said = lines.filter(line =>
            line.startsWith("AI is turned off")
          );
          expect(said).toHaveLength(1);
          expect(said[0]).toContain(
            `so "${NAME}" stays quiet, and "${WRITER}", which needs AI, stays quiet too`
          );
        },
        240_000
      );

      it("keeps the AI plugin quiet when another plugin's setup takes `ai` out of what it provides and turns it on", async () => {
        // With AI on, the same two start the AI plugin: the setup alone does
        // not keep it from starting.
        vi.stubEnv(AI_LOCK_VARIABLE, undefined);
        const on = watchedAIPlugin();
        site = await boot(dialect, [on.plugin, unquieter]);
        expect(on.ran.init).toBe(1);
        await site.destroy();
        site = undefined;
        forgetAILock();

        vi.stubEnv(AI_LOCK_VARIABLE, "off");
        const off = watchedAIPlugin();
        site = await boot(dialect, [off.plugin, unquieter]);
        expect(off.ran.init).toBe(0);
      }, 240_000);

      it("starts a plugin providing nothing AI as it always does", async () => {
        vi.stubEnv(AI_LOCK_VARIABLE, "off");
        let started = 0;
        const { plugin } = watchedAIPlugin();
        const ordinary = definePlugin({
          name: "@test/ordinary",
          version: "1.0.0",
          nextly: ">=0.0.0",
          init: () => {
            started += 1;
          },
        });
        site = await boot(dialect, [plugin, ordinary]);
        expect(started).toBe(1);
      }, 180_000);
    }
  );
}
