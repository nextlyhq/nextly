/**
 * How the AI access setting reads: Off with nothing stored and with a record
 * this release cannot parse, the stored level otherwise, and Off in force
 * under either source of the AI lock, which names its switch and keeps the
 * stored level beside it. A configuration file can hold it at Off and do
 * nothing else: a config naming a level opens nothing. The lock is read as a
 * boot records it, so each case records the lock it needs and forgets it
 * after.
 */
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import type { NextlyConfig } from "../../../shared/types/config";
import { aiLockSnapshot, forgetAILock, recordAILock } from "../../ai/ai-switch";
import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  AI_ACCESS_META_KEY,
  aiAccessStateOf,
  type StoredAIAccess,
} from "../ai-access-level";
import { effectiveAIAccessLevel, readAIAccess } from "../ai-access-setting";

const stored = (level: StoredAIAccess["level"]): StoredAIAccess => ({
  changeId: "c1",
  level,
  changedAt: "2026-12-13T18:31:00.000Z",
  changedBy: { type: "user", id: "u1" },
  via: "settings",
});

afterEach(() => {
  forgetAILock();
  vi.unstubAllEnvs();
});

/** Record the boot's lock as `environment` and `configuration` set it. */
function boot(env: Record<string, string | undefined>, configuration = false) {
  vi.stubEnv("NEXTLY_AI", env.NEXTLY_AI);
  recordAILock({ environment: process.env, configuration });
}

describe("the AI access setting's default", () => {
  it("reads Off with nothing stored, never changed and not locked", async () => {
    boot({});
    expect(await readAIAccess(fakeMeta())).toEqual({
      level: "off",
      storedLevel: "off",
      lockedBy: null,
      changedAt: null,
    });
  });

  it.each([
    ["a level this release does not know", { ...stored("full"), level: "all" }],
    ["a record missing its change", { level: "full" }],
    ["a bare level", "full"],
  ])("reads Off for %s", async (_name, value) => {
    boot({});
    const state = await readAIAccess(fakeMeta({ [AI_ACCESS_META_KEY]: value }));
    expect(state.level).toBe("off");
    expect(state.storedLevel).toBe("off");
  });

  it("reads the stored level when one is stored and nothing locks it (control)", async () => {
    boot({});
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("drafts") });
    expect(await readAIAccess(meta)).toEqual({
      level: "drafts",
      storedLevel: "drafts",
      lockedBy: null,
      changedAt: "2026-12-13T18:31:00.000Z",
    });
    expect(await effectiveAIAccessLevel(meta)).toEqual({
      level: "drafts",
      lockedBy: null,
    });
  });
});

describe("the AI access setting under the AI lock", () => {
  it.each([
    ["NEXTLY_AI=off", { NEXTLY_AI: "off" }, false, "NEXTLY_AI=off"],
    [
      "NEXTLY_AI=OFF, any case and around spaces",
      { NEXTLY_AI: " OFF " },
      false,
      "NEXTLY_AI=off",
    ],
    ['the config\'s ai: "off"', {}, true, 'ai: "off"'],
    [
      'NEXTLY_AI=off and ai: "off" both, the environment named',
      { NEXTLY_AI: "off" },
      true,
      "NEXTLY_AI=off",
    ],
  ] as const)(
    "is Off in force under %s, naming the switch and keeping the stored Full",
    async (_name, env, configuration, lockedBy) => {
      boot(env, configuration);
      const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
      expect(await readAIAccess(meta)).toEqual({
        level: "off",
        storedLevel: "full",
        lockedBy,
        changedAt: "2026-12-13T18:31:00.000Z",
      });
      meta.getEntry.mockClear();
      expect(await effectiveAIAccessLevel(meta)).toEqual({
        level: "off",
        lockedBy,
      });
      // Off under the lock is answered without reading what is stored.
      expect(meta.getEntry).not.toHaveBeenCalled();
    }
  );

  it("is not locked by any other value of NEXTLY_AI", async () => {
    boot({ NEXTLY_AI: "on" });
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
    expect(await effectiveAIAccessLevel(meta)).toEqual({
      level: "full",
      lockedBy: null,
    });
  });

  it("reads the stored level again once a boot records no lock", async () => {
    boot({ NEXTLY_AI: "off" });
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
    expect((await readAIAccess(meta)).level).toBe("off");
    boot({});
    expect((await readAIAccess(meta)).level).toBe("full");
  });

  it("reads Off in force with nothing stored under a lock", () => {
    expect(aiAccessStateOf(null, "NEXTLY_AI=off")).toEqual({
      level: "off",
      storedLevel: "off",
      lockedBy: "NEXTLY_AI=off",
      changedAt: null,
    });
  });
});

describe("the level in force before a boot has decided the AI lock", () => {
  it('is Off, read from nothing, with Full stored and the config\'s ai: "off" not recorded yet', async () => {
    forgetAILock();
    vi.stubEnv("NEXTLY_AI", undefined);
    // The config holds the lock, but no boot has read it yet.
    const configured = aiLockSnapshot({ ai: "off" });
    expect(configured.configuration).toBe(true);
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
    expect(await effectiveAIAccessLevel(meta)).toEqual({
      level: "off",
      lockedBy: null,
    });
    expect(meta.getEntry).not.toHaveBeenCalled();

    // The controls: the boot that records it names the config's switch, and
    // one that records no lock reads the stored Full.
    recordAILock(configured);
    expect(await effectiveAIAccessLevel(meta)).toEqual({
      level: "off",
      lockedBy: 'ai: "off"',
    });
    recordAILock(aiLockSnapshot({}));
    expect(await effectiveAIAccessLevel(meta)).toEqual({
      level: "full",
      lockedBy: null,
    });
  });
});

describe("a configuration file and the AI access setting", () => {
  it('can hold it at Off and do nothing else: the config\'s one AI key takes only "off"', () => {
    expectTypeOf<NextlyConfig["ai"]>().toEqualTypeOf<"off" | undefined>();
  });

  it.each<[string, Record<string, unknown>]>([
    ["ai set to a level", { ai: "full" }],
    ["a key naming the setting", { aiAccess: "full" }],
  ])(
    "opens nothing with %s: the level read is the stored one, Off with none",
    async (_name, config) => {
      vi.stubEnv("NEXTLY_AI", undefined);
      recordAILock(aiLockSnapshot(config));
      expect(await readAIAccess(fakeMeta())).toMatchObject({
        level: "off",
        lockedBy: null,
      });
      const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("drafts") });
      expect(await readAIAccess(meta)).toMatchObject({
        level: "drafts",
        lockedBy: null,
      });
    }
  );
});
