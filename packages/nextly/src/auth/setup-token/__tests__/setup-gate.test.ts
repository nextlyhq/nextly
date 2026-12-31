/**
 * The request-time pieces of setup: the claim one setup holds at a time, and
 * what a production start says about the token: one waiting line at warn, and
 * never a token.
 */
import { describe, expect, it, vi } from "vitest";

import {
  SETUP_CLAIM_STALE_MS,
  claimFirstSetup,
  issueSetupTokenAtBoot,
} from "../setup-gate";
import {
  SETUP_TOKEN_ENV,
  SETUP_TOKEN_LOG_PREFIX,
  SETUP_TOKEN_META_KEY,
  type SetupTokenMeta,
} from "../setup-token";

function memoryMeta(): SetupTokenMeta {
  const rows = new Map<string, string>();
  return {
    async getEntry<T>(key: string) {
      const raw = rows.get(key);
      return raw === undefined
        ? { present: false as const }
        : { present: true as const, value: JSON.parse(raw) as T };
    },
    async insertIfAbsent(key, value) {
      if (!rows.has(key)) rows.set(key, JSON.stringify(value));
    },
    async compareAndSet(key, expected, next) {
      if (rows.get(key) !== JSON.stringify(expected)) return false;
      rows.set(key, JSON.stringify(next));
      return true;
    },
    async delete(key) {
      rows.delete(key);
    },
  };
}

describe("the setup claim", () => {
  it("lets one setup hold it, and frees it on release", async () => {
    const meta = memoryMeta();
    const first = await claimFirstSetup(meta);
    expect(first).not.toBeNull();
    expect(await claimFirstSetup(meta)).toBeNull();
    await first?.release();
    expect(await claimFirstSetup(meta)).not.toBeNull();
  });

  it("is never taken over while its holder is still running, however long that takes", async () => {
    vi.useFakeTimers();
    try {
      const meta = memoryMeta();
      const held = await claimFirstSetup(meta);
      expect(held).not.toBeNull();
      // Twice the stale age, with the holder renewing all along.
      await vi.advanceTimersByTimeAsync(SETUP_CLAIM_STALE_MS * 2);
      expect(await claimFirstSetup(meta)).toBeNull();
      await held?.release();
      expect(await claimFirstSetup(meta)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never runs two renewals at once, so a slow one does not end renewal", async () => {
    vi.useFakeTimers();
    try {
      const meta = memoryMeta();
      const held = await claimFirstSetup(meta);
      expect(held).not.toBeNull();
      // The first renewals take longer than the interval between them.
      const write = meta.compareAndSet.bind(meta);
      let slow = 2;
      meta.compareAndSet = async (key, expected, next) => {
        if (slow > 0) {
          slow -= 1;
          await new Promise(resolve => setTimeout(resolve, 45_000));
        }
        return write(key, expected, next);
      };
      await vi.advanceTimersByTimeAsync(SETUP_CLAIM_STALE_MS * 3);
      expect(await claimFirstSetup(meta)).toBeNull();
      await held?.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps renewing through a failed renewal, so a passing database error loses nothing", async () => {
    vi.useFakeTimers();
    try {
      const meta = memoryMeta();
      const held = await claimFirstSetup(meta);
      expect(held).not.toBeNull();
      // The first renewal fails; every later one works.
      const write = meta.compareAndSet.bind(meta);
      let failed = false;
      meta.compareAndSet = (key, expected, next) => {
        if (!failed) {
          failed = true;
          return Promise.reject(new Error("connection reset"));
        }
        return write(key, expected, next);
      };
      await vi.advanceTimersByTimeAsync(SETUP_CLAIM_STALE_MS * 2);
      expect(failed).toBe(true);
      expect(await claimFirstSetup(meta)).toBeNull();
      await held?.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is taken over once it is stale, so a setup that stopped halfway does not close setup", async () => {
    const meta = memoryMeta();
    const t0 = 1_000_000;
    expect(await claimFirstSetup(meta, () => t0)).not.toBeNull();
    expect(
      await claimFirstSetup(meta, () => t0 + SETUP_CLAIM_STALE_MS - 1)
    ).toBeNull();
    expect(
      await claimFirstSetup(meta, () => t0 + SETUP_CLAIM_STALE_MS)
    ).not.toBeNull();
  });
});

describe("what a production start says", () => {
  const logger = () => ({ warn: vi.fn(), info: vi.fn() });
  const said = (log: ReturnType<typeof logger>) =>
    [...log.warn.mock.calls, ...log.info.mock.calls].map(call =>
      String(call[0])
    );
  /** A generated token's shape: 43 base64url characters. */
  const TOKEN_SHAPE = /[A-Za-z0-9_-]{43}/;

  it("says nothing and writes nothing while `next build` prerenders", async () => {
    const log = logger();
    const meta = memoryMeta();
    await issueSetupTokenAtBoot({
      meta,
      hasAdministrator: async () => false,
      logger: log,
      env: { NEXT_PHASE: "phase-production-build" },
    });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
    expect(await meta.getEntry(SETUP_TOKEN_META_KEY)).toEqual({
      present: false,
    });
  });

  it("logs one waiting line at warn, with the prefix and the command, and stores nothing", async () => {
    const log = logger();
    const meta = memoryMeta();
    await issueSetupTokenAtBoot({
      meta,
      hasAdministrator: async () => false,
      logger: log,
      env: {},
    });
    // At warn, so it shows in every host's default view of the logs.
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
    const line = String(log.warn.mock.calls[0][0]);
    expect(line.startsWith(SETUP_TOKEN_LOG_PREFIX)).toBe(true);
    expect(line).toContain("`nextly setup token --reveal`");
    expect(line).not.toMatch(TOKEN_SHAPE);
    expect(await meta.getEntry(SETUP_TOKEN_META_KEY)).toEqual({
      present: false,
    });
  });

  it("says the same on every start while setup waits, never pointing at earlier output", async () => {
    const meta = memoryMeta();
    for (const _start of [1, 2]) {
      const log = logger();
      await issueSetupTokenAtBoot({
        meta,
        hasAdministrator: async () => false,
        logger: log,
        env: {},
      });
      expect(said(log)).toHaveLength(1);
      expect(said(log)[0]).toContain("setup is waiting for a token");
      expect(said(log)[0]).not.toMatch(/earlier output/);
    }
  });

  it("writes no token in anything it says while the operator's variable sets one", async () => {
    const log = logger();
    const value = "Zq3".repeat(15);
    await issueSetupTokenAtBoot({
      meta: memoryMeta(),
      hasAdministrator: async () => false,
      logger: log,
      env: { [SETUP_TOKEN_ENV]: value },
    });
    expect(said(log).join("\n")).not.toContain(value);
  });

  it("says a weak variable keeps setup closed, without echoing it", async () => {
    const log = logger();
    await issueSetupTokenAtBoot({
      meta: memoryMeta(),
      hasAdministrator: async () => false,
      logger: log,
      env: { [SETUP_TOKEN_ENV]: "weak-value" },
    });
    const message = String(log.warn.mock.calls[0][0]);
    expect(message).toMatch(/too weak/);
    expect(message).not.toContain("weak-value");
  });

  it("never throws, and says how to get a token, when the token's row cannot be reached", async () => {
    const log = logger();
    const broken = {
      ...memoryMeta(),
      getEntry: async () => {
        throw new Error("db down");
      },
    };
    await expect(
      issueSetupTokenAtBoot({
        meta: broken,
        hasAdministrator: async () => false,
        logger: log,
        env: {},
      })
    ).resolves.toBeUndefined();
    const line = String(log.warn.mock.calls[0][0]);
    expect(line).toMatch(/could not check its state \(db down\)/);
    expect(line).toContain("`nextly setup token --reveal`");
  });

  it("says nothing once the install has an administrator", async () => {
    const log = logger();
    await issueSetupTokenAtBoot({
      meta: memoryMeta(),
      hasAdministrator: async () => true,
      logger: log,
      env: {},
    });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });
});
