/**
 * A change of the config's providers between starts is recorded once, by the
 * one start that claims it, however many start at once: an activity row
 * naming the providers by id and kind, never an address; the owners owed a
 * notice only where a provider is added or an address changes; nothing at the very first
 * start, or a start that sees what the last one saw.
 */
import { describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";

import { providerChangeMetadata } from "./audit";
import {
  changeBetween,
  generationKey,
  generationOf,
  noticeProviderChanges,
  seenSetOf,
  type SeenSet,
  type SeenSetStore,
} from "./provider-changes";

/** Generations kept in memory under a unique key, as the settings table keeps them. */
function memoryStore(): SeenSetStore & { keys: () => string[] } {
  const rows = new Map<string, SeenSet>();
  return {
    keys: () => [...rows.keys()].sort(),
    latest: () => {
      const last = [...rows.keys()].sort().at(-1);
      if (last === undefined) return Promise.resolve(null);
      return Promise.resolve({
        generation: generationOf(last) ?? 0,
        set: rows.get(last) as SeenSet,
      });
    },
    claim: async (generation, set) => {
      // A turn of the event loop between the read and the write, as a
      // database's round trip has, so two starts can both read first.
      await Promise.resolve();
      const key = generationKey(generation);
      if (rows.has(key)) return false;
      rows.set(key, set);
      return true;
    },
    prune: generation => {
      for (const key of rows.keys()) {
        if ((generationOf(key) ?? 0) < generation) rows.delete(key);
      }
      return Promise.resolve();
    },
    release: generation => {
      rows.delete(generationKey(generation));
      return Promise.resolve();
    },
  };
}

function options(...providers: AIProviderOptions[]) {
  return resolveOptions({ providers });
}

function deps() {
  return {
    record: vi.fn(() => Promise.resolve()),
    owe: vi.fn(() => Promise.resolve()),
    forget: vi.fn(() => Promise.resolve()),
  };
}

const OPENAI: AIProviderOptions = { kind: "openai" };
const MISTRAL: AIProviderOptions = { kind: "mistral" };
const LOCAL: AIProviderOptions = {
  kind: "openai-compatible",
  id: "ollama",
  baseURL: "http://localhost:11434/v1",
};

describe("noticing the config's providers at start", () => {
  it("keeps what the first start saw, recording nothing", async () => {
    const store = memoryStore();
    const told = deps();
    expect(await noticeProviderChanges(store, options(OPENAI), told)).toBe(
      "first"
    );
    expect(told.record).not.toHaveBeenCalled();
    expect(told.owe).not.toHaveBeenCalled();
    expect(store.keys()).toEqual([generationKey(1)]);
  });

  it("records nothing when the providers are as the last start saw them", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI, MISTRAL), deps());
    const told = deps();
    expect(
      await noticeProviderChanges(store, options(MISTRAL, OPENAI), told)
    ).toBe("unchanged");
    expect(told.record).not.toHaveBeenCalled();
  });

  it("records an added provider and owes the owners a notice of it", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI), deps());
    const told = deps();
    expect(
      await noticeProviderChanges(store, options(OPENAI, MISTRAL), told)
    ).toBe("recorded");
    const change = {
      added: [{ id: "mistral", kind: "mistral" }],
      readdressed: [],
      removed: [],
    };
    expect(told.record).toHaveBeenCalledWith(change);
    // With the set the change led to, whose address hashes name the change.
    expect(told.owe).toHaveBeenCalledWith(
      2,
      change,
      seenSetOf(options(OPENAI, MISTRAL))
    );
    // The last seen is the new set alone.
    expect(store.keys()).toEqual([generationKey(2)]);
  });

  it("records a changed address and owes the owners a notice of it", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(LOCAL), deps());
    const told = deps();
    await noticeProviderChanges(
      store,
      options({ ...LOCAL, baseURL: "https://models.example.com/v1" }),
      told
    );
    expect(told.owe).toHaveBeenCalledWith(
      2,
      {
        added: [],
        readdressed: [{ id: "ollama", kind: "openai-compatible" }],
        removed: [],
      },
      seenSetOf(options({ ...LOCAL, baseURL: "https://models.example.com/v1" }))
    );
  });

  it("records a removed provider and owes the owners nothing: content goes nowhere new", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI, MISTRAL), deps());
    const told = deps();
    expect(await noticeProviderChanges(store, options(OPENAI), told)).toBe(
      "recorded"
    );
    expect(told.record).toHaveBeenCalledWith({
      added: [],
      readdressed: [],
      removed: [{ id: "mistral", kind: "mistral" }],
    });
    expect(told.owe).not.toHaveBeenCalled();
  });

  it("gives the change back when its row couldn't be written, so the next start records it", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI), deps());
    const failing = deps();
    failing.record.mockRejectedValueOnce(
      new Error("The activity log is down.")
    );
    await expect(
      noticeProviderChanges(store, options(OPENAI, MISTRAL), failing)
    ).rejects.toThrow("The activity log is down.");
    // The claim is given back, and the owners' notice with it: the last seen
    // is still the first set.
    expect(failing.forget).toHaveBeenCalledWith(2);
    expect(store.keys()).toEqual([generationKey(1)]);

    const next = deps();
    expect(
      await noticeProviderChanges(store, options(OPENAI, MISTRAL), next)
    ).toBe("recorded");
    expect(next.record).toHaveBeenCalledWith({
      added: [{ id: "mistral", kind: "mistral" }],
      readdressed: [],
      removed: [],
    });
  });

  it("gives back a claim made after pruning, when a newer generation is already the last seen", async () => {
    // A slow start read generation 1 as the last seen; by its claim, others
    // claimed 2 and 3 and pruned 2, so its claim of 2 goes in unopposed.
    const first = seenSetOf(options(OPENAI));
    const third = seenSetOf(options(OPENAI, MISTRAL, LOCAL));
    let reads = 0;
    const release = vi.fn(() => Promise.resolve());
    const store: SeenSetStore = {
      latest: () =>
        Promise.resolve(
          reads++ === 0
            ? { generation: 1, set: first }
            : { generation: 3, set: third }
        ),
      claim: () => Promise.resolve(true),
      prune: () => Promise.resolve(),
      release,
    };
    const slow = deps();
    expect(
      await noticeProviderChanges(store, options(OPENAI, MISTRAL), slow)
    ).toBe("recorded-elsewhere");
    expect(slow.record).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(2);
  });

  it("records a change once when several instances start with it at once", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI), deps());
    const told = deps();
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map(() =>
        noticeProviderChanges(store, options(OPENAI, MISTRAL), told)
      )
    );
    expect(outcomes.filter(each => each === "recorded")).toHaveLength(1);
    expect(outcomes.filter(each => each === "recorded-elsewhere")).toHaveLength(
      3
    );
    expect(told.record).toHaveBeenCalledTimes(1);
    expect(told.owe).toHaveBeenCalledTimes(1);
  });

  it("records each change of a set that goes back and forth", async () => {
    const store = memoryStore();
    await noticeProviderChanges(store, options(OPENAI), deps());
    const told = deps();
    await noticeProviderChanges(store, options(OPENAI, MISTRAL), told);
    await noticeProviderChanges(store, options(OPENAI), told);
    await noticeProviderChanges(store, options(OPENAI, MISTRAL), told);
    expect(told.record).toHaveBeenCalledTimes(3);
    expect(told.owe).toHaveBeenCalledTimes(2);
  });
});

describe("what a generation keeps and a row records", () => {
  it("keeps a hash of each address, never the address", () => {
    const set = seenSetOf(options(LOCAL));
    expect(JSON.stringify(set)).not.toContain("localhost");
    expect(set.providers[0]?.address).toMatch(/^[0-9a-f]{64}$/);
  });

  it("names providers by id and kind alone", () => {
    const before = seenSetOf(options(OPENAI, LOCAL));
    const after = seenSetOf(
      options(MISTRAL, { ...LOCAL, baseURL: "https://models.example.com/v1" })
    );
    const metadata = providerChangeMetadata(changeBetween(before, after));
    expect(metadata).toEqual({
      added: "mistral (mistral)",
      readdressed: "ollama (openai-compatible)",
      removed: "openai (openai)",
      via: "config",
    });
    expect(JSON.stringify(metadata)).not.toMatch(
      /https?:|localhost|example\.com/
    );
  });

  it("reads back only keys of its own shape", () => {
    expect(generationOf(generationKey(42))).toBe(42);
    expect(generationOf("budgets")).toBeNull();
    expect(generationOf("provider-set:7")).toBeNull();
  });
});
