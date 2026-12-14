/**
 * A role's fallback on a real start, on each configured dialect: asked only
 * when the first provider fails, the run's usage naming the model that
 * answered and the log saying the content went to a second provider; never
 * asked when none is set, nor when the run fails for a reason of the site's
 * own. Both providers are model servers on this machine, the first one
 * failing every request.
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AIOptions } from "../options";
import { aiPlugin } from "../plugin";
import { directRunner } from "../provider";
import {
  startFailingModelServer,
  startStubModelServer,
  type StubModelServer,
} from "../test-support/stub-model-server";

const SLOW = 180_000;
const trusted = { overrideAccess: true } as const;

/** A plugin owning one task on the writer role. */
function captionTask(): PluginDefinition {
  return definePlugin({
    name: "@test/media",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      aiTasks: [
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

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function start(dialect: TestDialect, options: AIOptions) {
  // The direct runner stands in for the run pipeline the package doesn't
  // have yet; it calls each role through the same fallback a pipeline does.
  const plugin = aiPlugin(options, directRunner);
  const site = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins: [
      captionTask(),
      {
        ...plugin,
        init: async (ctx: PluginContext) => {
          await plugin.init?.(ctx);
          logger = ctx.logger;
        },
      },
    ],
  });
  current = site;
  return site;
}

/** Nextly's logger, as the package was handed it at its start. */
let logger: PluginContext["logger"] | undefined;

/** Two providers, `down` first and `up` second, with the writer role's mapping given. */
function twoProviders(
  down: StubModelServer,
  up: StubModelServer,
  writer: NonNullable<AIOptions["roles"]>["writer"],
  downKeyEnv = "AI_DOWN_KEY"
): AIOptions {
  return {
    providers: [
      {
        kind: "openai-compatible",
        id: "down",
        baseURL: down.baseURL,
        apiKeyEnv: downKeyEnv,
      },
      { kind: "openai-compatible", id: "up", baseURL: up.baseURL },
    ],
    roles: { writer },
  };
}

function caption(site: TestNextly) {
  return site.nextly.ai.run({
    ...trusted,
    task: { owner: "@test/media", name: "caption" },
    input: { image: "red-bicycle.jpg" },
  });
}

describe.each(getConfiguredTestDialects())(
  "a role's fallback on %s",
  dialect => {
    it(
      "answers when the first provider fails, and the run names the model that answered",
      async () => {
        const down = await startFailingModelServer(503);
        const up = await startStubModelServer({ caption: "Red, and ready." });
        const warned: string[] = [];
        try {
          vi.stubEnv("AI_DOWN_KEY", "sk-down-0000-1111");
          const site = await start(
            dialect,
            twoProviders(down, up, {
              provider: "down",
              model: "large",
              fallback: { provider: "up", model: "backup" },
            })
          );
          if (logger === undefined)
            throw new Error("the package never started");
          vi.spyOn(logger, "warn").mockImplementation((message: string) => {
            warned.push(message);
          });
          const answered = await caption(site);
          expect(answered.output).toEqual({ caption: "Red, and ready." });
          expect(answered.usage.model).toBe("backup");
          expect(down.requests.length).toBeGreaterThan(0);
          expect(up.requests.map(request => request.body.model)).toEqual([
            "backup",
          ]);
          expect(warned.join("\n")).toContain(
            'its fallback "up" (backup) was asked instead'
          );
        } finally {
          await down.close();
          await up.close();
        }
      },
      SLOW
    );

    it(
      "isn't asked when the first provider refuses its key: the owner has a key to replace",
      async () => {
        const down = await startFailingModelServer(401);
        const up = await startStubModelServer({ caption: "unused" });
        try {
          vi.stubEnv("AI_DOWN_KEY", "sk-revoked-0000-1111");
          const site = await start(
            dialect,
            twoProviders(down, up, {
              provider: "down",
              model: "large",
              fallback: { provider: "up", model: "backup" },
            })
          );
          const refused = await caption(site).then(
            () => undefined,
            (error: unknown) => error
          );
          expect(
            NextlyError.is(refused) ? refused.logContext : refused
          ).toMatchObject({
            reason: "ai-provider-key-refused",
            provider: "down",
            status: 401,
          });
          expect(down.requests.length).toBeGreaterThan(0);
          expect(up.requests).toEqual([]);
        } finally {
          await down.close();
          await up.close();
        }
      },
      SLOW
    );

    it(
      "is never asked when none is set: the first provider's failure is the answer",
      async () => {
        const down = await startFailingModelServer(503);
        const up = await startStubModelServer({ caption: "unused" });
        try {
          vi.stubEnv("AI_DOWN_KEY", "sk-down-0000-1111");
          const site = await start(
            dialect,
            twoProviders(down, up, { provider: "down", model: "large" })
          );
          const refused = await caption(site).then(
            () => undefined,
            (error: unknown) => error
          );
          expect(
            NextlyError.is(refused) ? refused.logContext : refused
          ).toMatchObject({ reason: "ai-provider-failed", provider: "down" });
          expect(up.requests).toEqual([]);
        } finally {
          await down.close();
          await up.close();
        }
      },
      SLOW
    );

    it(
      "isn't asked when the first provider has no key: that is the site's to fix",
      async () => {
        const down = await startFailingModelServer(503);
        const up = await startStubModelServer({ caption: "unused" });
        try {
          vi.stubEnv("AI_DOWN_KEY", undefined);
          const site = await start(
            dialect,
            twoProviders(down, up, {
              provider: "down",
              model: "large",
              fallback: { provider: "up", model: "backup" },
            })
          );
          const refused = await caption(site).then(
            () => undefined,
            (error: unknown) => error
          );
          expect(
            NextlyError.is(refused) ? refused.logContext : refused
          ).toMatchObject({ reason: "ai-provider-key-missing" });
          expect(down.requests).toEqual([]);
          expect(up.requests).toEqual([]);
        } finally {
          await down.close();
          await up.close();
        }
      },
      SLOW
    );
  }
);
