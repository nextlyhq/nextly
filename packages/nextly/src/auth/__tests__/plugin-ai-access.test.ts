/**
 * What `ctx.auth.aiAccess` answers: the AI access level in force and whether
 * agents are paused, and nothing else of the setting. Off under the AI lock
 * and before a boot has decided it; read again on every call; and a setting
 * that cannot be read rejects rather than answering a level.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AI_ACCESS_LEVELS,
  type AIAccessLevel,
} from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { fakeMeta } from "../../domains/usage-data/__tests__/fake-meta";
import { readPluginAiAccess } from "../plugin-ai-access";

/** The setting stored at `level`, with who changed it and when. */
const storedAt = (level: AIAccessLevel) => ({
  [AI_ACCESS_META_KEY]: {
    changeId: "c1",
    level,
    changedAt: "2026-12-13T18:31:00.000Z",
    changedBy: { type: "user", id: "u1" },
    via: "settings",
  },
});

/** Record the boot's lock: the config's `ai: "off"`, or none. */
const boot = (configuration = false) =>
  recordAILock({ environment: {}, configuration });

afterEach(() => {
  forgetAILock();
});

describe("the AI access a plugin reads", () => {
  it.each(AI_ACCESS_LEVELS)(
    "answers %s as the level in force, not paused, and nothing more",
    async level => {
      boot();
      // The whole answer: not who changed it, nor when, nor what locks it.
      expect(await readPluginAiAccess(fakeMeta(storedAt(level)))).toStrictEqual(
        { level, paused: false }
      );
    }
  );

  it("answers off with nothing stored", async () => {
    boot();
    expect(await readPluginAiAccess(fakeMeta())).toStrictEqual({
      level: "off",
      paused: false,
    });
  });

  it("answers off while the site holds AI off, whatever is stored, and does not say what holds it", async () => {
    boot(true);
    expect(await readPluginAiAccess(fakeMeta(storedAt("full")))).toStrictEqual({
      level: "off",
      paused: false,
    });
  });

  it("answers off before a boot has decided whether AI is held off", async () => {
    forgetAILock();
    expect(await readPluginAiAccess(fakeMeta(storedAt("full")))).toStrictEqual({
      level: "off",
      paused: false,
    });
  });

  it("answers a change on the next call", async () => {
    boot();
    const getEntry = vi.fn();
    for (const level of ["full", "off", "drafts"] as const) {
      getEntry.mockResolvedValueOnce({
        present: true,
        value: storedAt(level)[AI_ACCESS_META_KEY],
      });
      expect((await readPluginAiAccess({ getEntry })).level).toBe(level);
    }
    expect(getEntry).toHaveBeenCalledTimes(3);
  });

  it("rejects when the setting cannot be read", async () => {
    boot();
    const getEntry = vi.fn().mockRejectedValue(new Error("away"));
    await expect(readPluginAiAccess({ getEntry })).rejects.toThrow("away");
  });
});
