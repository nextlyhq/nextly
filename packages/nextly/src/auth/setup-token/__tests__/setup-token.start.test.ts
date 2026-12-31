/**
 * What a production start does about the setup token now that it never makes
 * one: it says how to get one, writes no token anywhere, and leaves a token
 * already stored working until it expires.
 *
 * What separates a correct start from a plausible broken one: a start that
 * still generates and stores a token but no longer logs it (the row is then
 * present, and the randomness source was asked); a start that clears or
 * replaces a stored token (it then stops opening setup before it expires);
 * and a line that leaves out the address or names the command's old spelling.
 */
import { describe, expect, it, vi } from "vitest";

// The randomness source the generator draws from, watched: a start must never
// ask it, and the command must. The first case asks both, so the spy is shown
// to see the generator at all.
const { randomBytes } = vi.hoisted(() => ({ randomBytes: vi.fn() }));
vi.mock("node:crypto", async importOriginal => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  randomBytes.mockImplementation(actual.randomBytes);
  return { ...actual, randomBytes };
});

import {
  SETUP_TOKEN_ENV,
  SETUP_TOKEN_LIFETIME_MS,
  SETUP_TOKEN_LOG_PREFIX,
  SETUP_TOKEN_META_KEY,
  readSetupTokenRecord,
  replaceSetupToken,
  setupAddress,
  setupTokenAtStart,
  setupTokenDigest,
  setupWaitingLine,
  verifySetupToken,
  type SetupTokenMeta,
} from "../setup-token";

/** The `nextly_meta` row's stand-in, as in setup-token.test.ts. */
function memoryMeta(): SetupTokenMeta & { rows: Map<string, string> } {
  const rows = new Map<string, string>();
  return {
    rows,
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

const NO_ADMIN = async () => false;
const T0 = Date.UTC(2026, 11, 27, 9, 0, 0);
const at = (ms: number) => () => ms;
/** A generated token's shape: 43 base64url characters. */
const TOKEN_SHAPE = /[A-Za-z0-9_-]{43}/;

const accepted = (meta: SetupTokenMeta, token: string, now: number) =>
  verifySetupToken({
    presented: token,
    readRecord: () => readSetupTokenRecord(meta),
    env: {},
    now: at(now),
  });

describe("a production start", () => {
  it("writes no token and stores none, with no administrator and no variable", async () => {
    const meta = memoryMeta();
    // Every write the row takes, watched.
    const writes = [
      vi.spyOn(meta, "insertIfAbsent"),
      vi.spyOn(meta, "compareAndSet"),
      vi.spyOn(meta, "delete"),
    ];
    randomBytes.mockClear();
    const outcome = await setupTokenAtStart({
      meta,
      hasAdministrator: NO_ADMIN,
      env: {},
    });
    expect(outcome.kind).toBe("waiting");
    expect(outcome.kind === "waiting" ? outcome.line : "").not.toMatch(
      TOKEN_SHAPE
    );
    expect(meta.rows.has(SETUP_TOKEN_META_KEY)).toBe(false);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(randomBytes).not.toHaveBeenCalled();
    // The command is the generator: it asks the source, and its token is
    // then stored.
    const made = await replaceSetupToken({ meta, env: {}, now: at(T0) });
    expect(randomBytes).toHaveBeenCalled();
    expect(made.kind === "printed" ? made.token : "").toMatch(TOKEN_SHAPE);
    expect(meta.rows.has(SETUP_TOKEN_META_KEY)).toBe(true);
    // And the watched writes see its store, so their silence above is the
    // start's.
    expect(writes.some(write => write.mock.calls.length > 0)).toBe(true);
  });

  it("keeps accepting a token printed by an earlier release, until it expires", async () => {
    const meta = memoryMeta();
    const earlier = "a".repeat(10) + "B".repeat(10) + "0123456789-_cdefghijklm";
    // As an earlier release's start stored it, an hour before this start.
    const record = {
      digest: setupTokenDigest(earlier),
      createdAt: T0 - 60 * 60 * 1000,
      printed: true,
    };
    meta.rows.set(SETUP_TOKEN_META_KEY, JSON.stringify(record));
    const outcome = await setupTokenAtStart({
      meta,
      hasAdministrator: NO_ADMIN,
      env: {},
    });
    expect(outcome.kind).toBe("waiting");
    expect(meta.rows.get(SETUP_TOKEN_META_KEY)).toBe(JSON.stringify(record));
    expect(await accepted(meta, earlier, T0)).toBe("valid");
    // Until it expires, as it always did.
    expect(
      await accepted(meta, earlier, record.createdAt + SETUP_TOKEN_LIFETIME_MS)
    ).toBe("invalid");
  });

  it("leaves a token the command made in place, still accepted", async () => {
    const meta = memoryMeta();
    const made = await replaceSetupToken({ meta, env: {}, now: at(T0) });
    const token = made.kind === "printed" ? made.token : "";
    const stored = meta.rows.get(SETUP_TOKEN_META_KEY);
    await setupTokenAtStart({
      meta,
      hasAdministrator: NO_ADMIN,
      env: {},
    });
    expect(meta.rows.get(SETUP_TOKEN_META_KEY)).toBe(stored);
    expect(await accepted(meta, token, T0 + 1000)).toBe("valid");
  });

  it("leaves an expired token in place, refused, rather than replacing it", async () => {
    const meta = memoryMeta();
    const made = await replaceSetupToken({ meta, env: {}, now: at(T0) });
    const token = made.kind === "printed" ? made.token : "";
    const stored = meta.rows.get(SETUP_TOKEN_META_KEY);
    randomBytes.mockClear();
    const outcome = await setupTokenAtStart({
      meta,
      hasAdministrator: NO_ADMIN,
      env: {},
    });
    expect(outcome.kind).toBe("waiting");
    expect(randomBytes).not.toHaveBeenCalled();
    expect(meta.rows.get(SETUP_TOKEN_META_KEY)).toBe(stored);
    expect(await accepted(meta, token, T0 + SETUP_TOKEN_LIFETIME_MS)).toBe(
      "invalid"
    );
  });

  // The two discards a start still makes are in setup-token.test.ts: "discards
  // the token once an administrator exists" and "never revives a token after
  // the operator's variable was set and removed".
});

describe("the line a start writes", () => {
  it("begins with the prefix, names the address, the command and the variable, and holds no token", () => {
    const line = setupWaitingLine(
      setupAddress({ VERCEL_PROJECT_PRODUCTION_URL: "site.example" })
    );
    expect(line.startsWith(SETUP_TOKEN_LOG_PREFIX)).toBe(true);
    expect(line).toContain("https://site.example/admin/setup");
    expect(line).toContain("`nextly setup token --reveal`");
    expect(line).toContain(SETUP_TOKEN_ENV);
    // Not the command's earlier spelling.
    expect(line).not.toContain("setup-token");
    expect(line).not.toMatch(TOKEN_SHAPE);
  });

  it("names the setup path where the platform does not say the host", () => {
    expect(setupWaitingLine(setupAddress({}))).toContain(
      "/admin/setup on this site"
    );
  });
});
