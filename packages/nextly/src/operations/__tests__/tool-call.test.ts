/**
 * What the Activity log's row for one tool call says, without a database: who
 * core says called, the names a tool declares and never what a caller wrote in
 * their place, and that a row that can't be written, or not in time, is no
 * matter of the call's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordSettingsActivity } from "../../domains/audit/record-settings-activity";
import {
  LONGEST_WAIT_MS,
  recordToolCall,
  type PluginToolCall,
  type ToolCaller,
} from "../run/tool-call";

vi.mock("../../domains/audit/record-settings-activity", () => ({
  recordSettingsActivity: vi.fn(() => Promise.resolve()),
}));

/** The site: one collection, one Single, one post, found as MySQL finds them. */
const site = vi.hoisted(() => ({
  dialect: "postgresql",
  away: false,
  transactions: 0,
  selected: [] as { table: string; columns?: string[] }[],
}));
vi.mock("../../di/container", () => {
  const named = (slug: string) => async (asked: string) => {
    if (site.away) throw new Error("away");
    return asked.toLowerCase() === slug
      ? { slug, tableName: `t_${slug}` }
      : null;
  };
  const services: Record<string, unknown> = {
    collectionRegistryService: { getCollectionBySlug: named("posts") },
    singleRegistryService: { getSingleBySlug: named("homepage") },
    adapter: {
      getCapabilities: () => ({ dialect: site.dialect }),
      transaction: async (work: () => Promise<unknown>) => {
        site.transactions += 1;
        return work();
      },
      select: async (
        table: string,
        options: { columns: string[]; where: { and: { value: string }[] } }
      ) => {
        site.selected.push({ table, columns: options.columns });
        return options.where.and[0]?.value.toLowerCase() === "post-1"
          ? [{ id: "post-1" }]
          : [];
      },
    },
  };
  return {
    container: {
      has: (name: string) => name in services,
      get: (name: string) => services[name],
    },
  };
});

const CREDENTIAL = `ncc_${"0123456789abcdef".repeat(2)}`;
/** The shape of an API key, made of plain words: no key. */
const KEY_SHAPED = ["nx_live", "0a1b2c3d4e5f", "secret"].join("_");
const REQUEST = "5b1c7f0e-9f0a-4b7e-8a52-0f6d3c1e2a4b";

const APP: ToolCaller = {
  actor: { type: "user", id: "u-1" },
  agentName: "Menu assistant",
  credential: { kind: "ai-app-pass", id: CREDENTIAL },
};

const callOf = (changes: Partial<PluginToolCall> = {}): PluginToolCall => ({
  tool: "get_review_state",
  changes: false,
  inputs: ["document"],
  outcome: "done",
  requestId: REQUEST,
  ...changes,
});

/** The one row written, as it was handed to the log. */
function written() {
  const rows = vi.mocked(recordSettingsActivity).mock.calls;
  expect(rows).toHaveLength(1);
  return rows[0][0];
}

beforeEach(() => {
  vi.mocked(recordSettingsActivity).mockReset().mockResolvedValue();
  Object.assign(site, {
    dialect: "postgresql",
    away: false,
    transactions: 0,
    selected: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a tool call's row", () => {
  it("is an agent's, for the person or key core authenticated", async () => {
    await recordToolCall(APP, callOf());
    expect(written()).toMatchObject({
      action: "read",
      entityTitle: "get_review_state",
      required: true,
      actor: {
        type: "user",
        id: "u-1",
        attribution: {
          door: "chat-app",
          agent: { name: "Menu assistant" },
          credentialId: CREDENTIAL,
        },
      },
      metadata: {
        tool: "get_review_state",
        outcome: "done",
        level: "read",
        inputs: ["document"],
        requestId: REQUEST,
        credential: "ai-app-pass",
      },
    });
  });

  it.each([null, "", "x".repeat(400), "Bearer abcdefghijklmnopqrstuvwxyz"])(
    "names an agent where its name is %j, so it is kept as agents' rows are",
    async agentName => {
      await recordToolCall({ ...APP, agentName }, callOf());
      expect(written().actor?.attribution?.agent).toEqual({ name: "an agent" });
    }
  );

  it("is a run for a tool that changes something, whatever became of it", async () => {
    await recordToolCall(
      APP,
      callOf({ changes: true, outcome: "refused", reason: "FORBIDDEN" })
    );
    expect(written()).toMatchObject({
      action: "run",
      metadata: { outcome: "refused", reason: "FORBIDDEN", level: "change" },
    });
  });

  it("names a document that is there, by the ID it is stored under, and no other", async () => {
    const memberOf = async (document: PluginToolCall["document"]) => {
      vi.mocked(recordSettingsActivity).mockClear();
      await recordToolCall(APP, callOf({ document }));
      return written().metadata?.member;
    };
    const posts = { scopeKind: "collection", scopeSlug: "posts" };
    expect(await memberOf({ collection: "POSTS", id: "POST-1" })).toEqual({
      ...posts,
      entryId: "post-1",
    });
    // Read from its own table by its ID alone, past the site's read hooks.
    expect(site.selected).toEqual([{ table: "t_posts", columns: ["id"] }]);
    expect(await memberOf({ collection: "posts", id: "my secret" })).toEqual(
      posts
    );
    expect(await memberOf({ collection: "posts", id: "post-1\u0000" })).toEqual(
      posts
    );
    expect(await memberOf({ single: "homepage" })).toEqual({
      scopeKind: "single",
      scopeSlug: "homepage",
    });
    expect(await memberOf({ single: "posts" })).toBeUndefined();
    expect(await memberOf({ collection: "my secret" })).toBeUndefined();
  });

  it("holds no name that isn't one, whoever hands it over", async () => {
    await recordToolCall(
      APP,
      callOf({
        tool: "not a tool",
        inputs: ["document", "my secret value", KEY_SHAPED],
        otherInputs: 2,
        reason: "it said: my secret",
        requestId: "whatever I like",
        address: async () => "my secret/value",
      })
    );
    expect(written().metadata).toEqual({
      outcome: "done",
      level: "read",
      inputs: ["document"],
      otherInputs: 4,
      credential: "ai-app-pass",
    });
    expect(written().entityTitle).toBe("");
  });

  it("is written without what can't be read", async () => {
    site.away = true;
    await recordToolCall(
      APP,
      callOf({
        document: { collection: "posts", id: "post-1" },
        address: () => Promise.reject(new Error("away")),
      })
    );
    expect(written().metadata).not.toHaveProperty("member");
    expect(written().metadata).not.toHaveProperty("address");
  });
});

describe("a row's own write", () => {
  it.each([
    ["sqlite", 1],
    ["postgresql", 0],
    ["mysql", 0],
  ])(
    "waits its turn on %s where requests share a connection",
    async (dialect, turns) => {
      site.dialect = dialect;
      await recordToolCall(APP, callOf());
      expect(written().entityTitle).toBe("get_review_state");
      expect(site.transactions).toBe(turns);
    }
  );
});

describe("a row that isn't written", () => {
  it("fails nothing", async () => {
    vi.mocked(recordSettingsActivity).mockRejectedValue(new Error("no room"));
    await expect(recordToolCall(APP, callOf())).resolves.toBeUndefined();
  });

  it("is waited for two seconds and no longer", async () => {
    vi.useFakeTimers();
    vi.mocked(recordSettingsActivity).mockReturnValue(
      new Promise<void>(() => undefined)
    );
    let answered = false;
    const done = recordToolCall(APP, callOf()).then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS - 1);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(answered).toBe(true);
  });
});
