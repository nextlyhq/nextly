/**
 * The AI tasks plugins declare, on a booted site: one suite, run once per
 * dialect by its `ai-tasks-boot.<dialect>.integration.test.ts` files, so each
 * leg can be run and reported on its own.
 *
 * Pinned here:
 * - two plugins may each declare `alt-text`: the site starts, the status
 *   lists two tasks, and a run of one is told to the usage listeners under
 *   its own owner, the other task left unrun;
 * - what the start checked before any database work is what it records,
 *   whatever a plugin's `init` changes in its declarations afterwards;
 * - one owner's two tasks of one name, a task with no input or output shape
 *   and one with no model role each stop the start, naming the task and its
 *   owner;
 * - a plugin's task stays listed on a site with no AI package, and is
 *   available on the next start with a provider;
 * - a turned-off plugin's tasks are not listed, and a run naming one is
 *   refused as an unknown task;
 * - a run is checked against the task's own shapes: input that doesn't
 *   match is refused before the provider is asked, the provider is handed
 *   the parsed input, and a provider answer that doesn't match the output
 *   shape ends the run as failed;
 * - with `NEXTLY_AI=off`, a plugin's task is listed and its run refused as
 *   turned off;
 * - a task's reads for a run acting on an API key are judged on the key's own
 *   scope, not its owner's roles, outside any request.
 *
 * @module plugins/__tests__/ai-tasks-boot-suite
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AI_LOCK_VARIABLE,
  type AIProvider,
  type AIProviderRunRequest,
  type AIUsageEvent,
} from "../../domains/ai/ai-contract";
import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { apiKeyScope } from "../../auth/authenticated-scope";
import { defineCollection, text } from "../../config";
import { NextlyError } from "../../errors/nextly-error";
import type { AuthUserId } from "../../types/auth";
import { createAITaskContext } from "../ai-tasks/registry";
import type { AITaskDeclaration } from "../ai-tasks/types";
import { definePlugin, type PluginDefinition } from "../plugin-context";
import type { PluginCollectionService } from "../service-opts";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

/** The permissions the stub provider declares and its plugin contributes. */
const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/**
 * An "ai" provider that maps every role, records what it is asked, and
 * answers with `output`.
 */
function stubAI(output: unknown = { alt: "A red bicycle" }) {
  const asked: AIProviderRunRequest[] = [];
  const provider: AIProvider = {
    permissions: DECLARED,
    status: () => ({ roles: { vision: true, writer: true, embedding: true } }),
    run: async request => {
      asked.push(request);
      return {
        output,
        usage: {
          model: "stub",
          tokensIn: 1,
          tokensOut: 1,
          estimatedCostMicroUsd: 1,
        },
      };
    },
    stream: () => Promise.reject(new Error("not used here")),
    embed: () => Promise.reject(new Error("not used here")),
  };
  const plugin = definePlugin({
    name: "@test/ai",
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    contributes: {
      services: { ai: () => provider },
      permissions: Object.values(DECLARED).map(p => ({ ...p })),
    },
  });
  return { asked, plugin };
}

/** An AI task as a plugin declares it; `alt-text` unless told otherwise. */
function task(over: Partial<AITaskDeclaration> = {}): AITaskDeclaration {
  return {
    name: "alt-text",
    version: 1,
    title: "Alt text",
    description: "Describes an image.",
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "vision",
    instructions: "Describe the image in one sentence.",
    resultGoesTo: "caller",
    ...over,
  };
}

/** A plugin that declares `tasks` and nothing else. */
function taskPlugin(
  name: string,
  tasks: AITaskDeclaration[],
  over: Partial<PluginDefinition> = {}
): PluginDefinition {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { aiTasks: tasks },
    ...over,
  });
}

/** Boot a site on `dialect` with `plugins`. */
function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[]
): Promise<TestNextly> {
  return createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins,
  });
}

/** What the start that throws names: its reason, plugin and task. */
async function startRefusal(
  dialect: TestDialect,
  plugins: PluginDefinition[]
): Promise<Record<string, unknown>> {
  const error = await boot(dialect, plugins).then(
    async site => {
      await site.destroy();
      return undefined;
    },
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) {
    throw new Error(`expected the start to be refused, got ${String(error)}`);
  }
  return error.logContext ?? {};
}

/** The refusal a call rejects with. */
async function refusal(promise: Promise<unknown>): Promise<NextlyError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) {
    throw new Error(`expected a NextlyError, got ${String(error)}`);
  }
  return error;
}

const trusted = { overrideAccess: true } as const;

export function describeAITasksBoot(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `AI tasks plugins declare, on a started site (${dialect})`,
    () => {
      // The lock is read from the process's environment: each case starts
      // from the value it had and puts that value back, rather than deleting
      // one the environment set before the suite.
      let saved: string | undefined;
      beforeEach(() => {
        saved = process.env[AI_LOCK_VARIABLE];
        delete process.env[AI_LOCK_VARIABLE];
      });
      afterEach(() => {
        if (saved === undefined) delete process.env[AI_LOCK_VARIABLE];
        else process.env[AI_LOCK_VARIABLE] = saved;
      });

      it("keeps two plugins' alt-text tasks apart, and tells a run under its own owner", async () => {
        const ai = stubAI();
        const site = await boot(dialect, [
          ai.plugin,
          taskPlugin("@test/seo", [task()]),
          taskPlugin("@test/media", [task()]),
        ]);
        try {
          const status = await site.nextly.ai.status(trusted);
          expect(status.tasks.map(t => [t.owner, t.name, t.available])).toEqual(
            [
              ["@test/seo", "alt-text", true],
              ["@test/media", "alt-text", true],
            ]
          );

          const heard: AIUsageEvent[] = [];
          const stop = site.nextly.ai.onUsage(event => {
            heard.push(event);
          });
          try {
            await site.nextly.ai.run({
              ...trusted,
              task: { owner: "@test/media", name: "alt-text" },
              input: { image: "m1" },
            });
          } finally {
            stop();
          }
          expect(heard.map(e => [e.task, e.result])).toEqual([
            [{ owner: "@test/media", name: "alt-text" }, "succeeded"],
          ]);
          // The provider was asked once, for the media plugin's task only.
          expect(ai.asked.map(r => r.task)).toEqual([
            expect.objectContaining({ owner: "@test/media", name: "alt-text" }),
          ]);
        } finally {
          await site.destroy();
        }
      }, 240_000);

      it("refuses to start for one plugin's two tasks of one name, naming both", async () => {
        expect(
          await startRefusal(dialect, [
            taskPlugin("@test/seo", [task(), task({ version: 2 })]),
          ])
        ).toMatchObject({
          reason: "ai-task-name-taken",
          plugin: "@test/seo",
          task: "alt-text",
        });
      }, 240_000);

      it("refuses to start for a task with no input shape, naming it and its plugin", async () => {
        expect(
          await startRefusal(dialect, [
            taskPlugin("@test/seo", [task({ input: undefined as never })]),
          ])
        ).toMatchObject({
          reason: "ai-task-no-input",
          plugin: "@test/seo",
          task: "alt-text",
        });
      }, 240_000);

      it("refuses to start for a task with no output shape, naming it and its plugin", async () => {
        expect(
          await startRefusal(dialect, [
            taskPlugin("@test/seo", [task({ output: undefined as never })]),
          ])
        ).toMatchObject({
          reason: "ai-task-no-output",
          plugin: "@test/seo",
          task: "alt-text",
        });
      }, 240_000);

      it("refuses to start for a task with no model role, naming it and its plugin", async () => {
        expect(
          await startRefusal(dialect, [
            taskPlugin("@test/seo", [task({ role: undefined as never })]),
          ])
        ).toMatchObject({
          reason: "ai-task-no-role",
          plugin: "@test/seo",
          task: "alt-text",
        });
      }, 240_000);

      it("records what the start checked before database work, whatever a plugin's init changes afterwards", async () => {
        // A plugin whose `init`, run after migrations and the schema sync,
        // adds a task and a broken one to the declarations the start holds
        // for it (`this`: `init` is called on the started plugin).
        const changing = taskPlugin("@test/seo", [task()], {
          init(this: PluginDefinition) {
            this.contributes?.aiTasks?.push(
              task({ name: "added" }),
              task({ name: "broken", output: undefined as never })
            );
          },
        });
        const site = await boot(dialect, [changing]);
        try {
          const status = await site.nextly.ai.status(trusted);
          expect(status.tasks.map(t => `${t.owner}/${t.name}`)).toEqual([
            "@test/seo/alt-text",
          ]);
        } finally {
          await site.destroy();
        }
      }, 240_000);

      it("keeps a plugin's task listed with no AI package, and has it available once one is added", async () => {
        const seo = taskPlugin("@test/seo", [task()]);
        const without = await boot(dialect, [seo]);
        try {
          const status = await without.nextly.ai.status(trusted);
          expect(status).toMatchObject({
            configured: false,
            reason: "no-ai-package",
          });
          expect(status.tasks.map(t => [t.owner, t.name, t.reason])).toEqual([
            ["@test/seo", "alt-text", "not-configured"],
          ]);
        } finally {
          await without.destroy();
        }

        const ai = stubAI();
        const withPackage = await boot(dialect, [ai.plugin, seo]);
        try {
          const status = await withPackage.nextly.ai.status(trusted);
          expect(status.tasks.map(t => [t.owner, t.name, t.available])).toEqual(
            [["@test/seo", "alt-text", true]]
          );
        } finally {
          await withPackage.destroy();
        }
      }, 240_000);

      it("drops a turned-off plugin's tasks and refuses a run naming one", async () => {
        const ai = stubAI();
        const site = await boot(dialect, [
          ai.plugin,
          taskPlugin("@test/seo", [task()], { enabled: false }),
          taskPlugin("@test/media", [task({ name: "caption" })]),
        ]);
        try {
          const status = await site.nextly.ai.status(trusted);
          expect(status.tasks.map(t => `${t.owner}/${t.name}`)).toEqual([
            "@test/media/caption",
          ]);
          const error = await refusal(
            site.nextly.ai.run({
              ...trusted,
              task: { owner: "@test/seo", name: "alt-text" },
              input: { image: "m1" },
            })
          );
          expect(error.code).toBe("NOT_FOUND");
          expect(error.logContext).toMatchObject({ reason: "ai-task-unknown" });
          expect(ai.asked).toEqual([]);
        } finally {
          await site.destroy();
        }
      }, 240_000);

      it("checks a run against the task's own shapes: input before the provider, output after", async () => {
        const ai = stubAI({ alt: 123 });
        const site = await boot(dialect, [
          ai.plugin,
          taskPlugin("@test/seo", [task()]),
        ]);
        try {
          const heard: AIUsageEvent[] = [];
          const stop = site.nextly.ai.onUsage(event => {
            heard.push(event);
          });
          try {
            const badInput = await refusal(
              site.nextly.ai.run({
                ...trusted,
                task: { owner: "@test/seo", name: "alt-text" },
                input: { image: 7 },
              })
            );
            expect(badInput.code).toBe("INVALID_INPUT");
            expect(ai.asked).toEqual([]);

            const badOutput = await refusal(
              site.nextly.ai.run({
                ...trusted,
                task: { owner: "@test/seo", name: "alt-text" },
                input: { image: "m1", note: "not declared" },
              })
            );
            expect(badOutput.code).toBe("EXTERNAL_SERVICE_ERROR");
            // The provider was handed the input as the task's shape parsed
            // it: the key the shape doesn't declare never reached it.
            expect(ai.asked.map(request => request.input)).toEqual([
              { image: "m1" },
            ]);
          } finally {
            stop();
          }
          expect(heard.map(e => e.result)).toEqual(["refused", "failed"]);
          // The refused input cost nothing; the refused answer was paid for,
          // and its usage is told though the run failed.
          expect(heard.map(e => [e.model, e.tokensIn, e.tokensOut])).toEqual([
            [null, 0, 0],
            ["stub", 1, 1],
          ]);
          expect(ai.asked).toHaveLength(1);
        } finally {
          await site.destroy();
        }
      }, 240_000);

      it(`keeps a plugin's task listed with ${AI_LOCK_VARIABLE}=off, and refuses its run as turned off`, async () => {
        process.env[AI_LOCK_VARIABLE] = "off";
        // No AI provider: a start configuring one is stopped while AI is off
        // (`ai-lock-at-start-suite.ts`), and the task's own plugin still starts.
        const site = await boot(dialect, [taskPlugin("@test/seo", [task()])]);
        try {
          const status = await site.nextly.ai.status(trusted);
          expect(status).toMatchObject({
            configured: false,
            reason: "turned-off",
          });
          expect(status.tasks.map(t => `${t.owner}/${t.name}`)).toEqual([
            "@test/seo/alt-text",
          ]);
          const error = await refusal(
            site.nextly.ai.run({
              ...trusted,
              task: { owner: "@test/seo", name: "alt-text" },
              input: { image: "m1" },
            })
          );
          expect(error.code).toBe("SERVICE_UNAVAILABLE");
          expect(error.logContext).toMatchObject({ reason: "ai-turned-off" });
        } finally {
          await site.destroy();
        }
      }, 240_000);

      it("judges a task's reads for an API key on the key's own scope, not its owner's", async () => {
        // A collection with no code-defined rule: a read is judged on grants.
        let collections: PluginCollectionService | undefined;
        const site = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          collections: [
            defineCollection({
              slug: "aitasknotes",
              fields: [text({ name: "title" })],
            }),
          ],
          plugins: [
            definePlugin({
              name: "@test/reader",
              version: "1.0.0",
              nextly: ">=0.0.0",
              init(ctx) {
                collections = ctx.services.collections;
              },
            }),
          ],
        });
        try {
          // The owner may read the collection; the key, made by the same
          // owner, holds only a grant on something else.
          await userWhoMay(site, "owner", "read", ["aitasknotes"]);
          const key = apiKeyScope([
            { slug: "read-other", action: "read", resource: "other" },
          ]);
          await site
            .getService("collectionsHandler")
            .createEntry(
              { collectionName: "aitasknotes", overrideAccess: true },
              { title: "n1" }
            );
          if (collections === undefined) throw new Error("plugin not started");
          const owner = {
            id: "owner" as AuthUserId,
            email: "owner@example.test",
          };
          // The caller asked again before each read: still standing, so the
          // reads below are judged on their scope alone.
          const stands = async (): Promise<void> => undefined;

          // Control: the owner's own session reads the entry.
          const asOwner = createAITaskContext({
            recheckCaller: stands,
            content: collections,
            person: owner,
            scope: null,
            claims: null,
          });
          const read = await asOwner.content.listEntries("aitasknotes");
          expect(read.data).toHaveLength(1);

          // The key is refused, on each read, though its owner may read.
          const asKey = createAITaskContext({
            recheckCaller: stands,
            content: collections,
            person: owner,
            scope: key,
            claims: null,
          });
          for (const attempt of [
            () => asKey.content.listEntries("aitasknotes"),
            () => asKey.content.count("aitasknotes"),
          ]) {
            expect((await refusal(attempt())).code).toBe("FORBIDDEN");
          }
        } finally {
          await site.destroy();
        }
      }, 240_000);
    }
  );
}
