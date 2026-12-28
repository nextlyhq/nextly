import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import type { AIKeyTestReport, AIKeyTestRequest } from "nextly/ai-contract";

import { sealedValuesOf } from "../keys/sealing";
import { createKeyStore, type KeyStore } from "../keys/store";
import type { AIRuntime } from "../runtime";

import { runKeyTest } from "./run";

/** The key store each runtime's plugin started with, as a key test reads it. */
const started = new WeakMap<AIRuntime, KeyStore>();

/**
 * Keeps the key store a key test reads where each provider's key comes
 * from, when `runtime`'s plugin starts: over the plugin's database and the
 * site's sealing, as the keys' own routes read them.
 */
export function startKeyTest(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(
    runtime,
    createKeyStore(runtime.options, {
      db: ctx.db,
      sealed: () => sealedValuesOf(ctx),
      audit: () => ctx.audit,
      logger: ctx.logger,
    })
  );
}

/**
 * A key test of `runtime`'s site, for whoever `request` names: the one
 * entry both doors take, the AI settings' route and core's `test` (through
 * the package's "ai" service). Each door has already decided the caller may
 * manage AI's settings. Refused before the plugin has started.
 */
export function testKeys(
  runtime: AIRuntime,
  request: AIKeyTestRequest
): Promise<AIKeyTestReport> {
  const keys = started.get(runtime);
  if (keys === undefined) {
    return Promise.reject(
      NextlyError.serviceUnavailable({
        publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
        logContext: { reason: "ai-key-test-not-started" },
      })
    );
  }
  return runKeyTest(runtime, keys, request);
}
