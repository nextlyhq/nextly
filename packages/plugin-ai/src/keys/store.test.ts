/**
 * The key a provider's requests carry: the server's environment first, a key
 * saved here only when the environment has none and the config allows saved
 * keys, and what saving and removing check before anything is sealed or
 * written. Over a stand-in database and sealing; the integration suite runs
 * the same store on each database with the plugin's real context.
 */
import {
  NextlyError,
  secret,
  type PluginAuditApi,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";

import { keyPath, type OpenedValue, type SealedValues } from "./sealing";
import { createKeyStore, type KeyStore } from "./store";

const ENV_KEY = "sk-from-the-server-0001";
const SAVED_KEY = "sk-saved-in-settings-9f3a";

/** A sealed row as the table holds it. */
interface Row {
  provider: string;
  sealedKey: string;
  lastFour: string;
  setBy: string | null;
  setAt: Date;
}

/**
 * Sealing that marks what it sealed and the path it was sealed for, and
 * opens only its own marks for the same path. `readable: false` makes every
 * open fail, as after the site's secret changed.
 */
function fakeSealing(readable = true, stale = false) {
  const sealed: SealedValues & {
    seal: ReturnType<typeof vi.fn>;
    open: ReturnType<typeof vi.fn>;
  } = {
    seal: vi.fn(
      (plaintext: string, path: readonly string[]) =>
        `sealed(${path.join("/")}):${[...plaintext].reverse().join("")}`
    ),
    open: vi.fn((envelope: string, path: readonly string[]): OpenedValue => {
      const prefix = `sealed(${path.join("/")}):`;
      if (!readable) return { readable: false, reason: "unknown-key" };
      if (!envelope.startsWith(prefix)) {
        return { readable: false, reason: "auth-failed" };
      }
      return {
        readable: true,
        value: secret([...envelope.slice(prefix.length)].reverse().join("")),
        stale,
      };
    }),
  };
  return sealed;
}

/**
 * The plugin database, standing in for the `ai__keys` table: a select finds
 * the row for the only provider these tests save a key for.
 */
function fakeDb(rows: Row[]) {
  const calls = { inserted: 0, updated: 0, deleted: 0 };
  const db = {
    table: () => ({ provider: "provider" }),
    select: () => ({
      where: () => ({ first: () => Promise.resolve(rows[0] ?? null) }),
      all: () => Promise.resolve(rows),
    }),
    update: (_table: unknown, values: Partial<Row>) => ({
      where: () => {
        calls.updated += 1;
        if (rows[0] === undefined) return Promise.resolve(0);
        Object.assign(rows[0], values);
        return Promise.resolve(1);
      },
    }),
    insert: (_table: unknown, values: Row) => {
      calls.inserted += 1;
      rows.push(values);
      return Promise.resolve();
    },
    delete: () => ({
      where: () => {
        calls.deleted += 1;
        return Promise.resolve(rows.splice(0).length);
      },
    }),
  };
  return { db: db as unknown as PluginContext["db"], calls };
}

function savedRow(sealing: SealedValues): Row {
  return {
    provider: "openai",
    sealedKey: sealing.seal(SAVED_KEY, keyPath(openai)),
    lastFour: "9f3a",
    setBy: "owner-1",
    setAt: new Date("2026-12-14T10:00:00Z"),
  };
}

function storeOver(options: {
  providers?: AIProviderOptions[];
  storedKeys?: boolean;
  rows: Row[];
  sealing: SealedValues;
  environment: Record<string, string | undefined>;
  /** A database of the test's own, in place of the rows' stand-in. */
  db?: PluginContext["db"];
}) {
  const fake = fakeDb(options.rows);
  const db = options.db ?? fake.db;
  const calls = fake.calls;
  const written: Parameters<PluginAuditApi["write"]>[0][] = [];
  const audit: PluginAuditApi = {
    write: event => {
      written.push(event);
      return Promise.resolve();
    },
  };
  const store: KeyStore = createKeyStore(
    resolveOptions({
      providers: options.providers ?? [{ kind: "openai" }],
      ...(options.storedKeys === undefined
        ? {}
        : { storedKeys: options.storedKeys }),
    }),
    {
      db,
      sealed: () => options.sealing,
      audit: () => audit,
      logger: {
        warn: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      } as unknown as PluginContext["logger"],
      environment: options.environment,
      now: () => new Date("2026-12-14T12:00:00Z"),
    }
  );
  return { store, calls, written };
}

const openai = resolveOptions({ providers: [{ kind: "openai" }] }).providers[0];

describe("the key a provider's requests carry", () => {
  it("is the server's when both the server and the AI settings have one", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      environment: { OPENAI_API_KEY: ENV_KEY },
    });
    const key = await store.apiKey(openai);
    expect(key?.reveal()).toBe(ENV_KEY);

    const [view] = await store.views();
    expect(view).toMatchObject({
      provider: "openai",
      source: "environment",
      variable: "OPENAI_API_KEY",
      lastFour: "0001",
      serverKeyWins: true,
      saved: { lastFour: "9f3a", readable: true },
    });
  });

  it("is the saved one when the server has none, and it redacts if logged", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      environment: {},
    });
    const key = await store.apiKey(openai);
    expect(key?.reveal()).toBe(SAVED_KEY);
    expect(JSON.stringify({ key })).not.toContain(SAVED_KEY);
    expect(`${String(key)}`).not.toContain(SAVED_KEY);

    const [view] = await store.views();
    expect(view).toMatchObject({
      source: "stored",
      lastFour: "9f3a",
      serverKeyWins: false,
      askAgain: false,
    });
  });

  it("refuses the run, and asks for the key again, when the saved one no longer opens", async () => {
    const sealed = fakeSealing();
    const row = savedRow(sealed);
    const { store } = storeOver({
      rows: [row],
      sealing: fakeSealing(false),
      environment: {},
    });
    await expect(store.apiKey(openai)).rejects.toMatchObject({
      logContext: {
        reason: "ai-provider-key-unreadable",
        provider: "openai",
        unreadable: "unknown-key",
      },
    });
    const [view] = await store.views();
    expect(view).toMatchObject({
      source: "stored-unreadable",
      askAgain: true,
      lastFour: null,
      saved: { lastFour: "9f3a", readable: false },
    });
  });

  it("leaves a saved key unused while the config turns saved keys off", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      storedKeys: false,
      environment: {},
    });
    await expect(store.apiKey(openai)).rejects.toMatchObject({
      logContext: {
        reason: "ai-provider-key-missing",
        variable: "OPENAI_API_KEY",
      },
    });
    const [view] = await store.views();
    expect(view).toMatchObject({ source: "none", savingAllowed: false });
  });
});

describe("saving a key", () => {
  it("seals it for its provider's row, keeps its last four, and records who, never the key", async () => {
    const sealing = fakeSealing();
    const rows: Row[] = [];
    const { store, written } = storeOver({ rows, sealing, environment: {} });
    const view = await store.save({
      provider: "openai",
      key: SAVED_KEY,
      actorUserId: "owner-1",
      via: "settings",
    });
    expect(sealing.seal).toHaveBeenCalledWith(SAVED_KEY, keyPath(openai));
    expect(rows[0]?.sealedKey).not.toContain(SAVED_KEY);
    expect(rows[0]).toMatchObject({ lastFour: "9f3a", setBy: "owner-1" });
    expect(view).toMatchObject({ source: "stored", lastFour: "9f3a" });
    expect(JSON.stringify(view)).not.toContain(SAVED_KEY);
    expect(written).toEqual([
      {
        kind: "nextlyhq-plugin-ai.key-added",
        actorUserId: "owner-1",
        metadata: { provider: "openai", via: "settings" },
      },
    ]);
  });

  it("records a second save as replacing the key", async () => {
    const sealing = fakeSealing();
    const { store, written } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      environment: {},
    });
    await store.save({
      provider: "openai",
      key: "sk-another-key-7777",
      actorUserId: "owner-2",
      via: "cli",
    });
    expect(written.map(event => event.kind)).toEqual([
      "nextlyhq-plugin-ai.key-replaced",
    ]);
  });

  it("is refused while the config turns saved keys off, before anything is sealed", async () => {
    const sealing = fakeSealing();
    const { store, calls, written } = storeOver({
      rows: [],
      sealing,
      storedKeys: false,
      environment: {},
    });
    for (const via of ["settings", "api", "cli"] as const) {
      const refused = await store
        .save({ provider: "openai", key: SAVED_KEY, actorUserId: null, via })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(NextlyError.is(refused)).toBe(true);
      expect(
        NextlyError.is(refused) ? refused.logContext : undefined
      ).toMatchObject({
        reason: "ai-stored-keys-off",
        via,
      });
    }
    expect(sealing.seal).not.toHaveBeenCalled();
    expect(calls).toEqual({ inserted: 0, updated: 0, deleted: 0 });
    expect(written).toEqual([]);
  });

  it("is refused for a value that isn't a key, without the value in the refusal", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({ rows: [], sealing, environment: {} });
    const pasted = "sk-with a space-123";
    const refused = await store
      .save({ provider: "openai", key: pasted, actorUserId: null, via: "api" })
      .then(
        () => undefined,
        (error: unknown) => error
      );
    expect(
      NextlyError.is(refused) ? refused.logContext : undefined
    ).toMatchObject({
      reason: "ai-key-invalid",
    });
    expect(
      JSON.stringify(
        NextlyError.is(refused) ? refused.toLogJSON("store-test") : refused
      )
    ).not.toContain(pasted);
    expect(sealing.seal).not.toHaveBeenCalled();
  });

  it("writes nothing when the site has no secret, and names the setting", async () => {
    const sealing = fakeSealing();
    // Core's refusal names the setting in its log only.
    sealing.seal.mockImplementation(() => {
      throw NextlyError.configuration({
        logMessage: "NEXTLY_SECRET is not set.",
        logContext: { reason: "sealed-value-no-secret" },
      });
    });
    const { store, calls, written } = storeOver({
      rows: [],
      sealing,
      environment: {},
    });
    const refused = await store
      .save({
        provider: "openai",
        key: SAVED_KEY,
        actorUserId: null,
        via: "api",
      })
      .then(
        () => undefined,
        (error: unknown) => error
      );
    expect(NextlyError.is(refused) ? refused.publicMessage : refused).toContain(
      "NEXTLY_SECRET"
    );
    expect(
      NextlyError.is(refused) ? refused.logContext : refused
    ).toMatchObject({
      reason: "ai-key-no-secret",
    });
    expect(calls).toEqual({ inserted: 0, updated: 0, deleted: 0 });
    expect(written).toEqual([]);
  });

  it("passes any other refusal from sealing on as it is, writing nothing", async () => {
    const sealing = fakeSealing();
    sealing.seal.mockImplementation(() => {
      throw NextlyError.invalidInput({ message: "Not well-formed text." });
    });
    const { store, calls } = storeOver({ rows: [], sealing, environment: {} });
    await expect(
      store.save({
        provider: "openai",
        key: SAVED_KEY,
        actorUserId: null,
        via: "api",
      })
    ).rejects.toMatchObject({ publicMessage: "Not well-formed text." });
    expect(calls).toEqual({ inserted: 0, updated: 0, deleted: 0 });
  });

  it("is refused for a provider the site doesn't configure", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({ rows: [], sealing, environment: {} });
    await expect(
      store.save({
        provider: "mistral",
        key: SAVED_KEY,
        actorUserId: null,
        via: "api",
      })
    ).rejects.toMatchObject({
      logContext: { reason: "ai-key-provider-unknown" },
    });
    expect(sealing.seal).not.toHaveBeenCalled();
  });
});

describe("removing a key", () => {
  it("records who removed it, and a second removal records nothing", async () => {
    const sealing = fakeSealing();
    const { store, written } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      environment: {},
    });
    const removal = {
      provider: "openai",
      actorUserId: "owner-1",
      via: "settings" as const,
    };
    expect(await store.remove(removal)).toMatchObject({
      source: "none",
      saved: null,
    });
    await store.remove(removal);
    expect(written).toEqual([
      {
        kind: "nextlyhq-plugin-ai.key-removed",
        actorUserId: "owner-1",
        metadata: { provider: "openai", via: "settings" },
      },
    ]);
  });
});

describe("reading the settings", () => {
  it("writes nothing, even for a key opened under the previous secret; a run seals it again", async () => {
    const sealing = fakeSealing(true, true);
    const { store, calls } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      environment: {},
    });
    await store.views();
    expect(calls.updated).toBe(0);
    await store.apiKey(openai);
    expect(calls.updated).toBe(1);
  });

  it("doesn't open a saved key while the config turns saved keys off", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({
      rows: [savedRow(sealing)],
      sealing,
      storedKeys: false,
      environment: {},
    });
    const [view] = await store.views();
    expect(sealing.open).not.toHaveBeenCalled();
    expect(view).toMatchObject({
      source: "none",
      saved: { lastFour: "9f3a", readable: null },
    });
  });

  it("lists keys saved for providers the config no longer has", async () => {
    const sealing = fakeSealing();
    const { store } = storeOver({
      rows: [{ ...savedRow(sealing), provider: "gone" }],
      sealing,
      environment: {},
    });
    expect(await store.unused()).toEqual([
      { provider: "gone", lastFour: "9f3a", setAt: "2026-12-14T10:00:00.000Z" },
    ]);
  });
});

/**
 * A database whose first saves race: the update finds no row, the insert
 * loses to another's on the unique index (its error quoting the sealed
 * value, as a driver's does), and the retried update finds `retried` rows.
 */
function racingDb(retried: number) {
  let updates = 0;
  const db = {
    table: () => ({ provider: "provider" }),
    select: () => ({
      where: () => ({ first: () => Promise.resolve(null) }),
      all: () => Promise.resolve([]),
    }),
    update: (_table: unknown, values: { sealedKey?: string }) => ({
      where: () => {
        updates += 1;
        return Promise.resolve(updates === 1 ? 0 : retried);
      },
      values,
    }),
    insert: (_table: unknown, values: { sealedKey: string }) =>
      Promise.reject(
        new Error(
          `UNIQUE constraint failed: ai__keys.provider; params: ${values.sealedKey}`
        )
      ),
    delete: () => ({ where: () => Promise.resolve(0) }),
  };
  return db as unknown as PluginContext["db"];
}

describe("two first saves at once", () => {
  it("replace the row the other added, one activity row each", async () => {
    const sealing = fakeSealing();
    const { store, written } = storeOver({
      rows: [],
      sealing,
      environment: {},
      db: racingDb(1),
    });
    await store.save({
      provider: "openai",
      key: SAVED_KEY,
      actorUserId: "owner-1",
      via: "api",
    });
    expect(written.map(event => event.kind)).toEqual([
      "nextlyhq-plugin-ai.key-replaced",
    ]);
  });

  it("fail with the provider alone, never the database's words or the sealed key", async () => {
    const sealing = fakeSealing();
    const { store, written } = storeOver({
      rows: [],
      sealing,
      environment: {},
      db: racingDb(0),
    });
    const refused = await store
      .save({
        provider: "openai",
        key: SAVED_KEY,
        actorUserId: null,
        via: "api",
      })
      .then(
        () => undefined,
        (error: unknown) => error
      );
    expect(NextlyError.is(refused)).toBe(true);
    const reported = NextlyError.is(refused)
      ? JSON.stringify([
          refused.toLogJSON("race"),
          refused.toResponseJSON("race"),
          refused.message,
          refused.cause === undefined ? null : String(refused.cause),
        ])
      : String(refused);
    expect(reported).toContain("ai-key-write-failed");
    expect(reported).not.toContain("sealed(");
    expect(reported).not.toContain("UNIQUE");
    expect(written).toEqual([]);
  });
});

describe("removing a key left by a provider the config no longer has", () => {
  it("removes the row and records it", async () => {
    const sealing = fakeSealing();
    const rows = [{ ...savedRow(sealing), provider: "gone" }];
    const { store, written } = storeOver({ rows, sealing, environment: {} });
    expect(
      await store.remove({
        provider: "gone",
        actorUserId: "owner-1",
        via: "api",
      })
    ).toMatchObject({ provider: "gone", source: "none", saved: null });
    expect(rows).toEqual([]);
    expect(written.map(event => event.kind)).toEqual([
      "nextlyhq-plugin-ai.key-removed",
    ]);
  });

  it("refuses a name no provider could have, removing nothing", async () => {
    const sealing = fakeSealing();
    const rows = [savedRow(sealing)];
    const { store } = storeOver({ rows, sealing, environment: {} });
    await expect(
      store.remove({ provider: "Not An Id", actorUserId: null, via: "api" })
    ).rejects.toMatchObject({
      logContext: { reason: "ai-key-provider-unknown" },
    });
    expect(rows).toHaveLength(1);
  });
});
