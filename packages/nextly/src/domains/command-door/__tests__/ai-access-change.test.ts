/**
 * The one writer of the AI access setting, over a stand-in `nextly_meta`:
 *
 * - refused under either source of the AI lock, naming the switch, before
 *   anything is read, written, recorded or emailed;
 * - a change from the level the person saw writes the record, one activity
 *   row and the owners' email, all on the change's own transaction;
 * - a change to the level already stored changes and records nothing;
 * - a change from a level someone else has changed since is refused, and so
 *   is one whose compare-and-set loses to another change between the read
 *   and the write, each writing nothing.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { forgetAILock, recordAILock } from "../../ai/ai-switch";
import { fakeMeta, type FakeMeta } from "../../usage-data/__tests__/fake-meta";
import { AI_ACCESS_META_KEY, type StoredAIAccess } from "../ai-access-level";
import { changeAIAccess, type AIAccessChangeDeps } from "../ai-access-setting";

const ACTOR = { type: "user" as const, id: "u1" };
const DB = { drizzle: true };
const TX = { getDrizzle: () => DB } as unknown as TransactionContext;

const stored = (level: StoredAIAccess["level"]): StoredAIAccess => ({
  changeId: "earlier",
  level,
  changedAt: "2026-12-01T00:00:00.000Z",
  changedBy: { type: "user", id: "u0" },
  via: "settings",
});

afterEach(() => {
  forgetAILock();
  vi.unstubAllEnvs();
});

function unlocked(): void {
  vi.stubEnv("NEXTLY_AI", undefined);
  recordAILock({ environment: process.env });
}

function depsOver(meta: FakeMeta) {
  // Counted by hand: a mock would lose the runner's type parameter.
  let opened = 0;
  const transaction: AIAccessChangeDeps["transaction"] = work => {
    opened += 1;
    return work(TX);
  };
  return {
    meta,
    transaction,
    transactionsOpened: () => opened,
    recordChange: vi.fn(async () => undefined),
    notifyOwners: vi.fn(async () => undefined),
  };
}

describe("changing the AI access setting", () => {
  it.each([
    [
      "NEXTLY_AI=off",
      "off",
      false,
      "NEXTLY_AI=off is set where the site is deployed",
    ],
    [
      'ai: "off"',
      undefined,
      true,
      `ai: "off" is set in the site's Nextly config`,
    ],
  ] as const)(
    "is refused under %s, naming it, before anything is read or written",
    async (_name, variable, configuration, named) => {
      vi.stubEnv("NEXTLY_AI", variable);
      recordAILock({ environment: process.env, configuration });
      const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
      const deps = depsOver(meta);
      await expect(
        changeAIAccess(deps, { from: "full", to: "off", actor: ACTOR })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicMessage: `AI access is held at Off because ${named}, so it can't be changed here.`,
      });
      expect(deps.transactionsOpened()).toBe(0);
      expect(meta.getEntry).not.toHaveBeenCalled();
      expect(deps.recordChange).not.toHaveBeenCalled();
      expect(deps.notifyOwners).not.toHaveBeenCalled();
      expect(JSON.parse(meta.rows.get(AI_ACCESS_META_KEY) ?? "")).toEqual(
        stored("full")
      );
    }
  );

  it("moves Off to Drafts on a fresh site, recording once and emailing once, on the change's own transaction", async () => {
    unlocked();
    const meta = fakeMeta();
    const deps = depsOver(meta);
    const now = new Date("2026-12-13T18:31:00.000Z");
    const result = await changeAIAccess(deps, {
      from: "off",
      to: "drafts",
      actor: ACTOR,
      now,
    });
    expect(result).toEqual({
      changed: true,
      state: {
        level: "drafts",
        storedLevel: "drafts",
        lockedBy: null,
        changedAt: now.toISOString(),
      },
    });
    const record = JSON.parse(meta.rows.get(AI_ACCESS_META_KEY) ?? "");
    expect(record).toMatchObject({
      level: "drafts",
      changedAt: now.toISOString(),
      changedBy: ACTOR,
      via: "settings",
    });
    // The locked read, and every write, ran on the transaction's handle.
    expect(meta.getEntry.mock.calls[0]).toEqual([
      AI_ACCESS_META_KEY,
      DB,
      { lock: true },
    ]);
    expect(meta.executors.every(executor => executor === DB)).toBe(true);
    expect(deps.recordChange).toHaveBeenCalledTimes(1);
    expect(deps.recordChange).toHaveBeenCalledWith(
      { actor: ACTOR, from: "off", to: "drafts" },
      DB
    );
    expect(deps.notifyOwners).toHaveBeenCalledTimes(1);
    expect(deps.notifyOwners).toHaveBeenCalledWith(
      { from: "off", to: "drafts", at: now, changeId: record.changeId },
      TX
    );
  });

  it("changes and records nothing for a level already stored", async () => {
    unlocked();
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
    const deps = depsOver(meta);
    const result = await changeAIAccess(deps, {
      from: "drafts",
      to: "full",
      actor: ACTOR,
    });
    expect(result.changed).toBe(false);
    expect(result.state.level).toBe("full");
    expect(meta.compareAndSet).not.toHaveBeenCalled();
    expect(deps.recordChange).not.toHaveBeenCalled();
    expect(deps.notifyOwners).not.toHaveBeenCalled();
  });

  it("refuses a change from a level someone else has changed since, naming the level now stored", async () => {
    unlocked();
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("full") });
    const deps = depsOver(meta);
    await expect(
      changeAIAccess(deps, { from: "off", to: "read-only", actor: ACTOR })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      publicMessage:
        "AI access was changed to Full by someone else. Reload to see it, then choose again.",
    });
    expect(meta.compareAndSet).not.toHaveBeenCalled();
    expect(deps.recordChange).not.toHaveBeenCalled();
    expect(deps.notifyOwners).not.toHaveBeenCalled();
    expect(JSON.parse(meta.rows.get(AI_ACCESS_META_KEY) ?? "")).toEqual(
      stored("full")
    );
  });

  it("refuses a change whose compare-and-set loses to another made between the read and the write", async () => {
    unlocked();
    const meta = fakeMeta({ [AI_ACCESS_META_KEY]: stored("off") });
    // Another change lands after this one read Off: Full is stored, so the
    // compare-and-set from Off finds it moved.
    meta.compareAndSet.mockImplementationOnce(async key => {
      meta.rows.set(key, JSON.stringify(stored("full")));
      return false;
    });
    const deps = depsOver(meta);
    await expect(
      changeAIAccess(deps, { from: "off", to: "drafts", actor: ACTOR })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(deps.recordChange).not.toHaveBeenCalled();
    expect(deps.notifyOwners).not.toHaveBeenCalled();
    expect(JSON.parse(meta.rows.get(AI_ACCESS_META_KEY) ?? "").level).toBe(
      "full"
    );
  });
});
