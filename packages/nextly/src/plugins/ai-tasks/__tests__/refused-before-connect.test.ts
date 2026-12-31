/**
 * A start refuses a plugin's AI task that no run could complete before the
 * adapter connects, so a configuration the start is going to refuse never
 * changes the database first: no schema sync, no migration, no plugin `init`.
 *
 * The adapter here throws the first time the start uses it: it asks the
 * adapter's dialect before it connects. Each refusal is paired with a
 * control: the same start with a valid task reaches the adapter, so a
 * refusal seen without that use is the task's own, not any rejection.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import type { AITaskDeclaration } from "../types";

vi.mock("../../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

const { registerServices } = await import("../../../di/register");

const REACHED = "the start used the adapter";

/** An AI task as a plugin declares it, `alt-text` unless told otherwise. */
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

/** What a start with one plugin declaring `tasks` throws, and whether it used the adapter. */
async function start(
  tasks: AITaskDeclaration[]
): Promise<{ error: unknown; connected: boolean }> {
  let connected = false;
  const reached = (): never => {
    connected = true;
    throw new Error(REACHED);
  };
  const adapter = { getCapabilities: reached, connect: reached };
  const plugin = {
    name: "@test/seo",
    version: "1.0.0",
    nextly: "*",
    contributes: { aiTasks: tasks },
  };
  try {
    await registerServices({
      adapter,
      collections: [],
      plugins: [plugin],
    } as unknown as Parameters<typeof registerServices>[0]);
  } catch (error) {
    return { error, connected };
  }
  return { error: undefined, connected };
}

function reasonOf(error: unknown): unknown {
  return NextlyError.is(error) ? error.logContext?.reason : undefined;
}

describe("an AI task no run could complete, at the start", () => {
  it.each([
    ["ai-task-name-taken", [task(), task({ version: 2 })]],
    ["ai-task-no-output", [task({ output: undefined as never })]],
    ["ai-task-no-role", [task({ role: undefined as never })]],
    ["ai-task-no-input", [task({ input: undefined as never })]],
    ["ai-task-no-name", [task({ name: "" })]],
  ])("is refused (%s) before the adapter connects", async (reason, tasks) => {
    const { error, connected } = await start(tasks);
    expect(reasonOf(error)).toBe(reason);
    expect(connected).toBe(false);
  });

  it("lets a start with a valid task reach the adapter", async () => {
    const { error, connected } = await start([task()]);
    expect(connected).toBe(true);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(REACHED);
  });
});
