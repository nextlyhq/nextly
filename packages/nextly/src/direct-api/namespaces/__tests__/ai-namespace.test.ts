/**
 * Who a `nextly.ai` call is judged as. Unlike the rest of the Direct API, an
 * instance made trusted (`overrideAccess: true`, as a test harness or a
 * script may be) does not make its AI calls trusted: only a call's own
 * `overrideAccess: true` does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import type { AuthContext } from "../../../auth/middleware";
import { NextlyError } from "../../../errors/nextly-error";
import type { NextlyContext } from "../context";

const seen = vi.hoisted(() => ({
  callers: [] as unknown[],
  /** What each run or stream was handed, and each check of a key caller. */
  asked: [] as Array<[string, unknown]>,
  /** Whether the key caller a run names still stands. */
  stands: true,
}));

vi.mock("../../../domains/ai/ai-wiring", () => ({
  aiService: () => ({
    status: async (caller: unknown) => {
      seen.callers.push(caller);
      return { configured: false };
    },
    confirmCaller: async (caller: unknown) => {
      seen.asked.push(["confirmCaller", caller]);
      if (!seen.stands) throw NextlyError.authRequired();
    },
    run: async (caller: unknown) => {
      seen.asked.push(["run", caller]);
      return { output: null, usage: null };
    },
    stream: async (caller: unknown) => {
      seen.asked.push(["stream", caller]);
      return [];
    },
    embed: async (caller: unknown) => {
      seen.asked.push(["embed", caller]);
      return { vectors: [], usage: null };
    },
  }),
}));

import { createAINamespace } from "../ai";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

function namespaceOn(defaultConfig: Record<string, unknown>) {
  return createAINamespace({ defaultConfig } as unknown as NextlyContext);
}

/** A key scope built by hand: it came from no key authentication made. */
const KEY_SCOPE = {
  actorType: "apiKey" as const,
  permissions: ["read-posts"],
  grants: grantsNamed(["read-posts"]),
  roles: [],
};

/**
 * The scope authentication makes for the key `key-9`, built through the one
 * constructor every authenticated door uses, so it records the key it came
 * from.
 */
const KEY_9_SCOPE = apiKeyScopeFrom({
  grants: grantsNamed(["read-posts"]),
  roles: [],
  keyHoldsSuperAdmin: false,
  apiKeyId: "key-9",
});

beforeEach(() => {
  seen.callers.length = 0;
  seen.asked.length = 0;
  seen.stands = true;
});

describe("who a nextly.ai call is judged as", () => {
  it("checks a call on a trusted instance, so one naming nobody is refused", async () => {
    const ai = namespaceOn({ overrideAccess: true });
    const error = await ai.status().then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect(NextlyError.is(error) && error.code).toBe("AUTH_REQUIRED");
    expect(seen.callers).toEqual([]);
  });

  it("checks a call on a trusted instance as the person it names", async () => {
    const ai = namespaceOn({ overrideAccess: true });
    await ai.status({ user: { id: "u1" } });
    expect(seen.callers).toEqual([
      expect.objectContaining({ userId: "u1", authMethod: "session" }),
    ]);
  });

  it("trusts only a call that itself passes overrideAccess: true", async () => {
    const ai = namespaceOn({ overrideAccess: false });
    await ai.status({ overrideAccess: true });
    expect(seen.callers).toEqual([null]);
  });

  it("judges a call made through a key on the key's own grants", async () => {
    const ai = namespaceOn({});
    await ai.status({ user: { id: "owner" }, actor: KEY_SCOPE });
    const [caller] = seen.callers as AuthContext[];
    expect(caller).toMatchObject({
      userId: "owner",
      authMethod: "api-key",
      permissions: ["read-posts"],
      grants: grantsNamed(["read-posts"]),
    });
  });

  it("carries the person's claims, email and name, as a Direct API read hands them to a hook or a rule", async () => {
    const ai = namespaceOn({});
    await ai.status({
      user: {
        id: "u1",
        email: "ana@example.test",
        name: "Ana",
        role: "editor",
        roles: ["editor"],
        tenant: "acme",
        plan: "suspended",
      },
    });
    const [caller] = seen.callers as AuthContext[];
    expect(caller).toMatchObject({
      userId: "u1",
      userEmail: "ana@example.test",
      userName: "Ana",
      authMethod: "session",
    });
    // Exactly the claims: the identity and the roles travel in their own
    // fields, never as a claim that could restate them.
    expect(caller?.claims).toEqual({ tenant: "acme", plan: "suspended" });
  });

  it("carries the instance's person's claims, where the call names none of its own", async () => {
    const ai = namespaceOn({ user: { id: "u1", tenant: "acme" } });
    await ai.status();
    const [caller] = seen.callers as AuthContext[];
    expect(caller?.claims).toEqual({ tenant: "acme" });
  });

  it("carries the person's claims beside a key's own grants", async () => {
    const ai = namespaceOn({});
    await ai.status({
      user: { id: "owner", tenant: "acme" },
      actor: KEY_SCOPE,
    });
    const [caller] = seen.callers as AuthContext[];
    expect(caller).toMatchObject({
      authMethod: "api-key",
      permissions: ["read-posts"],
      grants: grantsNamed(["read-posts"]),
      claims: { tenant: "acme" },
    });
  });

  it("carries no claims for a person who has none", async () => {
    const ai = namespaceOn({});
    await ai.status({ user: { id: "u1" } });
    const [caller] = seen.callers as AuthContext[];
    expect(caller).not.toHaveProperty("claims");
  });
});

describe("a nextly.ai run made for an API key", () => {
  const run = { task: { owner: "plugin-seo", name: "summary" }, input: {} };
  /** Each call that sends to a model, with what it is asked besides the caller. */
  const CALLS = [
    ["run", run],
    ["stream", run],
    ["embed", { texts: ["hello"] }],
  ] as const;

  /** The refusal `call` ends in, which must be a NextlyError. */
  async function refused(call: Promise<unknown>): Promise<NextlyError> {
    const error = await call.then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    if (!NextlyError.is(error)) throw new Error("expected a refusal");
    return error;
  }

  it.each(CALLS)(
    "%s: refuses a key scope that names no key, and confirms one that does",
    async (method, extra) => {
      const ai = namespaceOn({});
      const call = (more: object) =>
        (ai[method] as (args: object) => Promise<unknown>)({
          ...extra,
          user: { id: "owner" },
          actor: KEY_9_SCOPE,
          ...more,
        });
      const error = await refused(call({}));
      expect(error.publicData).toMatchObject({
        errors: [{ path: "apiKeyId", code: "API_KEY_ID_REQUIRED" }],
      });
      expect(seen.asked).toEqual([]);
      await call({ apiKeyId: "key-9" });
      expect(seen.asked.map(([name]) => name)).toEqual([
        "confirmCaller",
        method,
      ]);
    }
  );

  it.each(CALLS)(
    "refuses a %s naming a key with no key scope to go with it, in plain words, before anything is asked",
    async (method, extra) => {
      const ai = namespaceOn({});
      const call = (more: object) =>
        (ai[method] as (args: object) => Promise<unknown>)({
          ...extra,
          ...more,
          apiKeyId: "key-9",
        });
      for (const caller of [{ user: { id: "u1" } }, { overrideAccess: true }]) {
        const error = await refused(call(caller));
        expect(error.code).toBe("VALIDATION_ERROR");
        expect(error.publicData).toMatchObject({
          errors: [{ path: "apiKeyId", code: "API_KEY_ID_WITHOUT_KEY" }],
        });
      }
      expect(seen.asked).toEqual([]);
    }
  );

  it("refuses a key id that isn't a key's id, and reads none from a prototype", async () => {
    const ai = namespaceOn({});
    for (const apiKeyId of [42, "", null]) {
      const error = await refused(
        ai.run({
          ...run,
          user: { id: "owner" },
          actor: KEY_SCOPE,
          apiKeyId: apiKeyId as never,
        })
      );
      expect(error.code).toBe("VALIDATION_ERROR");
    }
    // Inherited, so not the call's own: the key scope names no key.
    const inherited = Object.assign(
      Object.create({ apiKeyId: "key-9" }) as object,
      { ...run, user: { id: "owner" }, actor: KEY_SCOPE }
    );
    const error = await refused(ai.run(inherited as never));
    expect(error.publicData).toMatchObject({
      errors: [{ path: "apiKeyId", code: "API_KEY_ID_REQUIRED" }],
    });
    expect(seen.asked).toEqual([]);
  });

  it.each(["run", "stream"] as const)(
    "refuses a %s whose key scope names no key, in plain words naming apiKeyId, before anything is asked",
    async method => {
      const ai = namespaceOn({});
      const error = await ai[method]({
        ...run,
        user: { id: "owner" },
        actor: KEY_SCOPE,
      }).then(
        () => undefined,
        (thrown: unknown) => thrown
      );
      if (!NextlyError.is(error)) throw error;
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.publicData).toMatchObject({
        errors: [{ path: "apiKeyId", code: "API_KEY_ID_REQUIRED" }],
      });
      expect(seen.asked).toEqual([]);
    }
  );

  it.each(["run", "stream"] as const)(
    "confirms the named key stands and matches the scope before the %s, then runs as a caller carrying the key's id",
    async method => {
      const ai = namespaceOn({});
      await ai[method]({
        ...run,
        user: { id: "owner" },
        actor: KEY_9_SCOPE,
        apiKeyId: "key-9",
      });
      const keyed = expect.objectContaining({
        userId: "owner",
        authMethod: "api-key",
        apiKeyId: "key-9",
        permissions: ["read-posts"],
        grants: grantsNamed(["read-posts"]),
      });
      expect(seen.asked).toEqual([
        ["confirmCaller", keyed],
        [method, keyed],
      ]);
    }
  );

  it("runs nothing when the named key doesn't stand or doesn't match", async () => {
    seen.stands = false;
    const ai = namespaceOn({});
    const error = await ai
      .run({
        ...run,
        user: { id: "owner" },
        actor: KEY_9_SCOPE,
        apiKeyId: "key-9",
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown
      );
    expect(NextlyError.is(error) && error.code).toBe("AUTH_REQUIRED");
    expect(seen.asked.map(([name]) => name)).toEqual(["confirmCaller"]);
  });

  it.each(CALLS)(
    "%s: refuses a key scope naming a key other than the one it came from, or a hand-built scope naming any key, before anything is asked",
    async (method, extra) => {
      const ai = namespaceOn({});
      const call = (actor: object, apiKeyId: string) =>
        (ai[method] as (args: object) => Promise<unknown>)({
          ...extra,
          user: { id: "owner" },
          actor,
          apiKeyId,
        });
      // Another key's id, though the mock below would confirm any key: the
      // scope is held to the key authentication made it from, not to a key
      // alike.
      for (const [actor, apiKeyId] of [
        [KEY_9_SCOPE, "key-8"],
        [KEY_SCOPE, "key-9"],
        [{ ...KEY_9_SCOPE }, "key-9"],
      ] as const) {
        const error = await refused(call(actor, apiKeyId));
        expect(error.code).toBe("AUTH_REQUIRED");
        expect(error.logContext?.cause).toBe("key-mismatch");
        // The caller is told nothing of which key or why.
        expect(JSON.stringify(error.publicData ?? null)).not.toContain("key-");
        expect(error.publicMessage).not.toContain("key-");
      }
      expect(seen.asked).toEqual([]);
    }
  );

  it("holds an instance's key scope to the key it came from too", async () => {
    const ai = namespaceOn({ user: { id: "owner" }, actor: KEY_9_SCOPE });
    const error = await refused(ai.run({ ...run, apiKeyId: "key-8" }));
    expect(error.logContext?.cause).toBe("key-mismatch");
    expect(seen.asked).toEqual([]);
    await ai.run({ ...run, apiKeyId: "key-9" });
    expect(seen.asked.map(([name]) => name)).toEqual(["confirmCaller", "run"]);
  });

  it.each(CALLS)(
    "%s: is the request's key's, known by its own id, for a call naming the key's owner",
    async (method, extra) => {
      const ai = namespaceOn({});
      const requestsKey = apiKeyScopeFrom({
        grants: grantsNamed(["read-posts"]),
        roles: [],
        apiKeyId: "key-9",
        userId: "owner",
      });
      const inRequest = (id: string) =>
        runWithCallerScope(requestsKey, () =>
          (ai[method] as (args: object) => Promise<unknown>)({
            ...extra,
            user: { id },
          })
        );
      await inRequest("owner");
      const keyed = expect.objectContaining({
        userId: "owner",
        authMethod: "api-key",
        apiKeyId: "key-9",
      });
      expect(seen.asked).toEqual([
        ["confirmCaller", keyed],
        [method, keyed],
      ]);
      seen.asked.length = 0;
      expect((await refused(inRequest("u1"))).code).toBe("FORBIDDEN");
      expect(seen.asked).toEqual([]);
    }
  );

  it("asks nothing of a session's run, and needs no key id", async () => {
    const ai = namespaceOn({});
    await ai.run({ ...run, user: { id: "u1" } });
    expect(seen.asked).toEqual([
      ["run", expect.objectContaining({ authMethod: "session" })],
    ]);
  });
});
