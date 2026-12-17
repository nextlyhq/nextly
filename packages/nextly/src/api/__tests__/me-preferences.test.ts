/**
 * The signed-in person's preferences, decided over a fake repository: what
 * each reads as when unset or unreadable, which changes a request may name,
 * how the folds merge, and that a refused fold change keeps nothing of the
 * request. The real table, sessions and the other person are in
 * `me-preferences.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

// The route boots the instance before it reads; these tests read through a
// fake repository, so the instance and its database adapters stay unloaded.
vi.mock("../../init", () => ({ getCachedNextly: vi.fn() }));

import type { DashboardPreferenceKey } from "../../domains/dashboard/dashboard-preferences";
import { NextlyError } from "../../errors/nextly-error";
import {
  changeMePreferences,
  changedFolds,
  type MePreferencesStore,
  parsePreferencesChange,
  readMePreferences,
  readPreferences,
} from "../me-preferences";

const DEFAULTS = {
  contentFolds: [],
  contentLastList: null,
  editorPanel: "open",
  mediaView: "grid",
};

/**
 * A repository over a map, holding a value to 255 characters as the table
 * does. It records each write as `<method>:<key>`, and carries the real
 * repository's plain `set` too, which the route must never reach for.
 */
function memoryStore(
  initial: Record<string, string> = {}
): MePreferencesStore & {
  rows: Map<string, string>;
  writes: string[];
  set: (
    userId: string,
    key: DashboardPreferenceKey,
    value: string
  ) => Promise<void>;
} {
  const rows = new Map(Object.entries(initial));
  const writes: string[] = [];
  const held = (value: string): string => {
    if (value.length > 255) {
      throw NextlyError.invalidInput({ message: "too long" });
    }
    return value;
  };
  return {
    rows,
    writes,
    async getMany<K extends DashboardPreferenceKey>(
      _userId: string,
      keys: readonly K[]
    ) {
      const values = new Map<K, string>();
      for (const key of keys) {
        const value = rows.get(key);
        if (value !== undefined) values.set(key, value);
      }
      return values;
    },
    async set(_userId, key, value) {
      writes.push(`set:${key}`);
      rows.set(key, held(value));
    },
    async update(_userId, key, change) {
      writes.push(`update:${key}`);
      const value = held(change(rows.get(key)));
      rows.set(key, value);
      return value;
    },
  };
}

describe("reading the preferences", () => {
  it("reads each at its default when nothing is stored", () => {
    expect(readPreferences(new Map())).toEqual(DEFAULTS);
  });

  it("reads what is stored", () => {
    expect(
      readPreferences(
        new Map<DashboardPreferenceKey, string>([
          ["content-folds", '["group:blog","collections"]'],
          ["content-last-list", '"collection:posts"'],
          ["editor-panel", '"folded"'],
          ["media-view", '"list"'],
        ])
      )
    ).toEqual({
      contentFolds: ["group:blog", "collections"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "list",
    });
  });

  it("reads a value it cannot use as its default, and folds as the valid keys they name", () => {
    expect(
      readPreferences(
        new Map<DashboardPreferenceKey, string>([
          ["content-folds", '["group:blog","bad\\nkey",3,"group:blog"]'],
          ["content-last-list", '"posts"'],
          ["editor-panel", "not json"],
          ["media-view", '"tiles"'],
        ])
      )
    ).toEqual({ ...DEFAULTS, contentFolds: ["group:blog"] });
  });

  it("reads Media's view as the grid where what is stored is no view, leaving the others as stored", () => {
    // Each beside a valid editor panel and last list, so a read that dropped
    // every preference on one bad value would be seen.
    for (const stored of ['"tiles"', '"GRID"', "null", '""', "not json", "1"]) {
      expect(
        readPreferences(
          new Map<DashboardPreferenceKey, string>([
            ["content-last-list", '"collection:posts"'],
            ["editor-panel", '"folded"'],
            ["media-view", stored],
          ])
        )
      ).toEqual({
        ...DEFAULTS,
        contentLastList: "collection:posts",
        editorPanel: "folded",
        mediaView: "grid",
      });
    }
  });

  it("reads Media's grid the same whether it was chosen or never was", () => {
    expect(
      readPreferences(
        new Map<DashboardPreferenceKey, string>([["media-view", '"grid"']])
      ).mediaView
    ).toBe(readPreferences(new Map()).mediaView);
  });

  it("asks the repository once, for the keys it reads", async () => {
    const asked: string[][] = [];
    const store = memoryStore({ "editor-panel": '"folded"' });
    const getMany = store.getMany;
    store.getMany = (userId, keys) => {
      asked.push([...keys]);
      return getMany(userId, keys);
    };
    expect((await readMePreferences(store, "u1")).editorPanel).toBe("folded");
    expect(asked).toEqual([
      ["content-folds", "content-last-list", "editor-panel", "media-view"],
    ]);
  });
});

describe("a change's body", () => {
  it("takes some of the preferences, each a value it may take", () => {
    expect(
      parsePreferencesChange({
        contentFolds: { "group:blog": true, collections: false },
        contentLastList: "view:drafts",
        editorPanel: "folded",
      })
    ).toEqual({
      contentFolds: { "group:blog": true, collections: false },
      contentLastList: "view:drafts",
      editorPanel: "folded",
    });
  });

  it("takes Media's view, the grid or the list", () => {
    expect(parsePreferencesChange({ mediaView: "list" })).toEqual({
      mediaView: "list",
    });
    expect(parsePreferencesChange({ mediaView: "grid" })).toEqual({
      mediaView: "grid",
    });
  });

  it.each([
    ["nothing", {}],
    // Beside a valid one, so a body that dropped unknown names rather than
    // refusing them would still have something to keep, and pass.
    ["a name it does not know", { editorPanel: "folded", theme: "dark" }],
    ["a value a preference cannot take", { editorPanel: "wide" }],
    ["a view Media does not draw", { mediaView: "tiles" }],
    ["no view for Media", { mediaView: null }],
    ["a last list of no kind", { contentLastList: "posts" }],
    ["a last list naming a path", { contentLastList: "collection:../x" }],
    ["a fold key with a newline", { contentFolds: { "group:a\nb": true } }],
    [
      "a fold key with a C1 control",
      { contentFolds: { "group:a\u0085b": true } },
    ],
    ["an empty fold key", { contentFolds: { "": true } }],
    ["a fold that is not a yes or no", { contentFolds: { singles: 1 } }],
    [
      "more folds than a request may name",
      {
        contentFolds: Object.fromEntries(
          Array.from({ length: 33 }, (_, i) => [`group:g${i}`, true])
        ),
      },
    ],
    ["not an object", "folded"],
  ])("refuses %s", (_name, body) => {
    expect(() => parsePreferencesChange(body)).toThrow(NextlyError);
  });
});

describe("a change naming what every object inherits", () => {
  // Parsed from JSON, as a request body is: JSON makes `__proto__` an own
  // key, where an object literal would set the prototype instead.
  const body = (json: string): unknown => JSON.parse(json);

  it.each([
    ["on its own", '{"contentFolds":{"__proto__":true}}'],
    [
      "beside a valid one",
      '{"contentFolds":{"__proto__":true,"group:a":true}}',
    ],
    ["holding an object", '{"contentFolds":{"__proto__":{"polluted":true}}}'],
  ])(
    "refuses a fold named __proto__ %s, rather than dropping it unseen",
    (_name, json) => {
      // Fails against a body that let the record leave the key out: the change
      // would answer as kept while nothing of that fold was.
      expect(() => parsePreferencesChange(body(json))).toThrow(NextlyError);
      // Nothing reached a prototype on the way.
      expect(Object.prototype).not.toHaveProperty("polluted");
    }
  );

  it("refuses a preference named __proto__", () => {
    expect(() =>
      parsePreferencesChange(body('{"__proto__":{"editorPanel":"folded"}}'))
    ).toThrow(NextlyError);
  });

  it("takes a fold named constructor as its own key", () => {
    const change = parsePreferencesChange(
      body('{"contentFolds":{"constructor":true,"toString":false}}')
    );
    expect(change).toEqual({
      contentFolds: { constructor: true, toString: false },
    });
    expect(Object.getPrototypeOf(change.contentFolds)).toBe(Object.prototype);
  });
});

describe("a fold's key", () => {
  it.each([
    "group:my blog",
    "plugin:@nextlyhq/plugin-form-builder:open",
    "group:café & bar",
  ])("takes %s, as the admin names a group or a plugin's part", key => {
    // Fails against a pattern of letters, digits and a few separators, which
    // refused every group named with a space and every scoped plugin.
    expect(parsePreferencesChange({ contentFolds: { [key]: true } })).toEqual({
      contentFolds: { [key]: true },
    });
  });
});

describe("the folds", () => {
  it("keeps a fold that now differs last, lets go of one that no longer does, and leaves the rest", () => {
    expect(
      changedFolds(["collections", "group:blog", "singles"], {
        "group:blog": false,
        views: true,
        singles: true,
      })
    ).toEqual(["collections", "views", "singles"]);
  });

  it("leaves a stored fold the change does not name, whatever its name", () => {
    // Fails against a merge asking `in`, which finds `constructor`,
    // `toString` and `__proto__` on every object, so a change naming only
    // another fold would let all three go.
    expect(
      changedFolds(["constructor", "toString", "__proto__", "group:a"], {
        "group:b": true,
      })
    ).toEqual(["constructor", "toString", "__proto__", "group:a", "group:b"]);
  });

  it("moves a fold named again to the newest", () => {
    // Fails against a merge that leaves a re-folded key where it was, which
    // would make it the first to be let go.
    expect(changedFolds(["group:a", "group:b"], { "group:a": true })).toEqual([
      "group:b",
      "group:a",
    ]);
  });

  it("lets go of the oldest folds a value can no longer hold, keeping the new one", () => {
    const stored = Array.from(
      { length: 12 },
      (_, i) => `group:old-fold-${String(i).padStart(2, "0")}`
    );
    // Fails against a merge that keeps every stored fold, which the store
    // would then refuse whole, so no new fold is ever kept again.
    const folds = changedFolds(stored, { "group:newest-fold": true });
    expect(JSON.stringify(folds).length).toBeLessThanOrEqual(255);
    expect(folds.at(-1)).toBe("group:newest-fold");
    // The oldest went first, and the rest kept their order.
    expect(folds.slice(0, -1)).toEqual(
      stored.slice(stored.length - (folds.length - 1))
    );
    expect(folds.length).toBeLessThan(stored.length + 1);
  });

  it("measures what a value holds on the JSON it is stored as, escapes counted", () => {
    // Ten keys of 19 characters, each holding two quotes stored escaped: 241
    // characters stored, 221 if the escapes went uncounted, where the new
    // key would still have seemed to fit.
    const stored = Array.from(
      { length: 10 },
      (_, i) => `group:a "quoted" ${String(i).padStart(2, "0")}`
    );
    const folds = changedFolds(stored, { "group:café/@x y": true });
    expect(JSON.stringify(folds).length).toBeLessThanOrEqual(255);
    expect(folds.at(-1)).toBe("group:café/@x y");
    // Without counting the escapes, every stored key would have seemed to fit.
    expect(folds.length).toBeLessThan(stored.length + 1);
  });

  it("leaves a change that cannot fit on its own whole, for the store to refuse", () => {
    const named = Array.from({ length: 20 }, (_, i) => `group:long-group-${i}`);
    expect(
      changedFolds(
        ["collections"],
        Object.fromEntries(named.map(each => [each, true]))
      )
    ).toEqual(named);
  });
});

describe("changing the preferences", () => {
  it("applies the folds to what is stored, and writes the values", async () => {
    const store = memoryStore({ "content-folds": '["collections"]' });
    await changeMePreferences(store, "u1", {
      contentFolds: { "group:blog": true },
      editorPanel: "folded",
    });
    expect(await readMePreferences(store, "u1")).toEqual({
      ...DEFAULTS,
      contentFolds: ["collections", "group:blog"],
      editorPanel: "folded",
    });
  });

  it("writes every preference through update, the folds first, never set", async () => {
    // Fails against values written with the plain upsert, which on MySQL
    // takes the preference row before the person's row, the other way round
    // from update, and can deadlock with a fold change at the same time.
    const store = memoryStore();
    await changeMePreferences(store, "u1", {
      contentFolds: { "group:blog": true },
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "list",
    });
    expect(store.writes).toEqual([
      "update:content-folds",
      "update:content-last-list",
      "update:editor-panel",
      "update:media-view",
    ]);
    expect(await readMePreferences(store, "u1")).toEqual({
      contentFolds: ["group:blog"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "list",
    });
  });

  it("replaces a stored value rather than building on it", async () => {
    const store = memoryStore({
      "content-last-list": '"view:drafts"',
      "editor-panel": '"folded"',
    });
    await changeMePreferences(store, "u1", {
      contentLastList: null,
      editorPanel: "open",
    });
    expect(store.writes).toEqual([
      "update:content-last-list",
      "update:editor-panel",
    ]);
    expect(await readMePreferences(store, "u1")).toEqual(DEFAULTS);
  });

  it("keeps a fold past what a value holds, letting go of the oldest", async () => {
    const stored = Array.from(
      { length: 12 },
      (_, i) => `group:old-fold-${String(i).padStart(2, "0")}`
    );
    const store = memoryStore({ "content-folds": JSON.stringify(stored) });
    await changeMePreferences(store, "u1", {
      contentFolds: { "group:newest-fold": true },
    });
    const { contentFolds } = await readMePreferences(store, "u1");
    expect(contentFolds.at(-1)).toBe("group:newest-fold");
    expect(contentFolds).not.toContain("group:old-fold-00");
  });

  it("keeps nothing of a change whose own folds would hold more than a value may", async () => {
    const many = Array.from({ length: 20 }, (_, i) => `group:long-group-${i}`);
    const store = memoryStore();
    await expect(
      changeMePreferences(store, "u1", {
        contentFolds: Object.fromEntries(many.map(each => [each, true])),
        editorPanel: "folded",
      })
    ).rejects.toThrow(NextlyError);
    expect(store.rows.size).toBe(0);
    // The folds were refused before the value was ever written.
    expect(store.writes).toEqual(["update:content-folds"]);
  });
});
