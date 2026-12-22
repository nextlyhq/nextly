import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { keysFor, type RunScope } from "./parts";
import { instructionsStore, type StoredInstruction } from "./store";

/**
 * What a run's instructions step reaches once the plugin has started: a
 * read of the rows that could bear on one run. Handed over at the start,
 * since a run's steps are given the runtime, not the plugin's context.
 */
export interface InstructionsReader {
  read(scope: RunScope): Promise<readonly StoredInstruction[]>;
}

/** The reader each runtime's plugin started with. */
const started = new WeakMap<AIRuntime, InstructionsReader>();

/** Keeps the instructions' reader, when `runtime`'s plugin starts. */
export function startInstructions(
  runtime: AIRuntime,
  ctx: PluginContext
): void {
  const store = instructionsStore(ctx);
  started.set(runtime, {
    read: async scope => {
      try {
        return await store.readKeys(keysFor(scope));
      } catch (error) {
        // A run never goes out without the owner's instructions it should
        // carry: one whose instructions can't be read is refused, before
        // anything is sent.
        throw NextlyError.serviceUnavailable({
          publicMessage:
            "The site's AI instructions can't be read right now, so nothing was sent to a model. Try again in a moment.",
          logContext: { reason: "ai-instructions-unreadable" },
          ...(error instanceof Error ? { cause: error } : {}),
        });
      }
    },
  });
}

/**
 * The instructions' reader for `runtime`, or nothing before its plugin
 * started: a runtime whose plugin never starts (a unit test running the
 * pipeline over a site of its own) has no instructions to send.
 */
export function instructionsOf(
  runtime: AIRuntime
): InstructionsReader | undefined {
  return started.get(runtime);
}
