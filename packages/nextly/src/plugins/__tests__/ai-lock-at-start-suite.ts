/**
 * `NEXTLY_AI=off` stops a start that configures a plugin providing AI, before
 * the plugin runs at all: no `setup`, no `init`, no service built, no request
 * made. Each case watches all four, and the control (the same start without
 * the lock) shows they are watched: there, the plugin starts.
 *
 * The config's `ai: "off"` takes the same road and is covered where the
 * whole config is started (`ai-config-lock.sqlite.integration.test.ts`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_LOCK_VARIABLE } from "../../domains/ai/ai-contract";
import { forgetAILock } from "../../domains/ai/ai-switch";
import { NextlyError } from "../../errors/nextly-error";
import { definePlugin, type PluginDefinition } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

/** A plugin providing AI, which records every way it could have run. */
function watchedAIPlugin(over: Partial<PluginDefinition> = {}) {
  const ran = { setup: 0, init: 0, service: 0 };
  const plugin = definePlugin({
    name: "@test/ai",
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    setup: config => {
      ran.setup += 1;
      return config;
    },
    init: () => {
      ran.init += 1;
    },
    contributes: {
      services: {
        ai: () => {
          ran.service += 1;
          return {};
        },
      },
    },
    ...over,
  });
  return { ran, plugin };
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
    `an AI plugin while NEXTLY_AI=off (${dialect})`,
    () => {
      afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        forgetAILock();
      });

      it("stops the start before the plugin runs, naming it and the variable", async () => {
        vi.stubEnv(AI_LOCK_VARIABLE, "off");
        // The network guard: any request the start makes is recorded here.
        const fetched = vi
          .spyOn(globalThis, "fetch")
          .mockRejectedValue(new Error("no request may leave this start"));
        const { ran, plugin } = watchedAIPlugin();

        const refused = await boot(dialect, [plugin]).then(
          async site => {
            await site.destroy();
            return undefined;
          },
          (error: unknown) => error
        );

        expect(
          NextlyError.is(refused) ? refused.logContext : refused
        ).toMatchObject({
          reason: "ai-plugin-while-ai-off",
          plugins: ["@test/ai"],
          switch: "NEXTLY_AI=off",
        });
        expect(ran).toEqual({ setup: 0, init: 0, service: 0 });
        expect(fetched).not.toHaveBeenCalled();
      }, 180_000);

      it("stops the start for an AI plugin turned off too, before its setup runs", async () => {
        // A turned-off plugin's `setup` runs at a start (the schema is the same
        // either way), so it is refused like an enabled one.
        vi.stubEnv(AI_LOCK_VARIABLE, "off");
        const { ran, plugin } = watchedAIPlugin({ enabled: false });
        const refused = await boot(dialect, [plugin]).then(
          async site => {
            await site.destroy();
            return undefined;
          },
          (error: unknown) => error
        );
        expect(
          NextlyError.is(refused) ? refused.logContext : refused
        ).toMatchObject({ reason: "ai-plugin-while-ai-off" });
        expect(ran).toEqual({ setup: 0, init: 0, service: 0 });
      }, 180_000);

      it("starts the same plugin when AI isn't locked off", async () => {
        // The control: with the lock lifted the plugin runs, so the counts of
        // zero above are the lock's doing and not a plugin that never ran.
        vi.stubEnv(AI_LOCK_VARIABLE, undefined);
        const { ran, plugin } = watchedAIPlugin();
        const site = await boot(dialect, [plugin]);
        try {
          expect(ran.setup).toBeGreaterThan(0);
          expect(ran.init).toBe(1);
        } finally {
          await site.destroy();
        }
      }, 180_000);
    }
  );
}
