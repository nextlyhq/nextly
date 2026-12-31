/**
 * Judging a run's starter before a step, over reads a test controls: who the
 * step acts as, and every way they can stop standing.
 *
 * What separates a correct rule from a plausible broken one: a key judged on
 * its creator's authority rather than its own scope, a key made by someone
 * else accepted for the starter, an agent's key with no end accepted, a
 * permission the starter lost still honoured, and a caller kept on the input
 * that a step or a plugin could set.
 */
import { describe, expect, it } from "vitest";

import { carriesClaims } from "../../../../auth/authenticated-caller";
import { keyOfScope, scopeKeyId } from "../../../../auth/authenticated-scope";
import { buildUserContext } from "../../../../auth/user-context";
import { agentKeyAttribution } from "../../../agent-access/caller/agent-key";
import type { ApiKeyStanding } from "../../../auth/services/api-key-service";
import {
  inputWithoutRunAs,
  RUN_AS_INPUT_KEY,
  runAsResolver,
  starterOf,
  storedInput,
  storedStarter,
  type RunAsReads,
} from "../run-as";
import type { RunAsCaller, RunJson } from "../run-kinds";

const NEEDS = { permissions: ["read-posts", "update-posts"] };

const grant = (slug: string) => {
  const split = slug.indexOf("-");
  return {
    slug,
    action: slug.slice(0, split),
    resource: slug.slice(split + 1),
  };
};

function activeKey(
  overrides: Partial<Extract<ApiKeyStanding, { verdict: "active" }>> = {}
): ApiKeyStanding {
  return {
    verdict: "active",
    userId: "u1",
    tokenType: "role-based",
    roleId: "role-1",
    roles: ["key-role"],
    grants: [grant("read-posts"), grant("update-posts")],
    forAgent: false,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

/**
 * Reads where the person `u1` is active with the roles `editor`, holding what
 * `held` names: for a session caller by the person, for a key caller by the
 * key's own scope.
 */
function reads(
  options: {
    person?: "active" | "inactive" | "gone";
    key?: ApiKeyStanding;
    personHolds?: readonly string[];
  } = {}
) {
  const asked: string[] = [];
  const held = options.personHolds ?? NEEDS.permissions;
  const r: RunAsReads = {
    person: async id => {
      asked.push(`person:${id}`);
      if (options.person === "gone") {
        return { ok: false, reason: "JOB_IDENTITY_UNRESOLVABLE" };
      }
      if (options.person === "inactive") {
        return { ok: false, reason: "JOB_IDENTITY_DISABLED" };
      }
      return {
        ok: true,
        user: buildUserContext({
          id,
          name: "Ed",
          email: "ed@example.test",
          roles: ["editor"],
        }),
      };
    },
    keyStanding: async id => {
      asked.push(`key:${id}`);
      return options.key ?? activeKey();
    },
    holds: async (caller: RunAsCaller, permission) => {
      asked.push(`holds:${permission}`);
      const scope = caller.authenticatedScope;
      return scope === undefined
        ? held.includes(permission)
        : scope.permissions.includes(permission);
    },
  };
  return { reads: r, asked };
}

describe("judging a run's starter before a step", () => {
  it("rebuilds a person who stands, holding what the kind needs, as an enforced read takes them", async () => {
    const { reads: r } = reads();
    const answer = await runAsResolver(r).resolve(
      { startedBy: "u1", keyId: null },
      NEEDS
    );
    expect(answer).toMatchObject({
      stands: true,
      caller: { user: { id: "u1", roles: ["editor"] } },
    });
    if (!answer.stands) throw new Error("did not stand");
    expect(answer.caller.authenticatedScope).toBeUndefined();
    expect(answer.caller.apiKeyId).toBeUndefined();
  });

  it("rebuilds a key caller on the key's own scope and roles, naming the key", async () => {
    const { reads: r } = reads({
      key: activeKey({ grants: [grant("read-posts"), grant("update-posts")] }),
    });
    const answer = await runAsResolver(r).resolve(
      { startedBy: "u1", keyId: "key-1" },
      NEEDS
    );
    if (!answer.stands) throw new Error(`refused: ${answer.cause}`);
    expect(answer.caller.apiKeyId).toBe("key-1");
    expect(answer.caller.user.roles).toEqual(["key-role"]);
    const scope = answer.caller.authenticatedScope;
    expect(scope?.actorType).toBe("apiKey");
    expect([...(scope?.permissions ?? [])].sort()).toEqual([
      "read-posts",
      "update-posts",
    ]);
    // The scope names its key, so anything judging it again asks that key.
    expect(scopeKeyId(scope)).toBe("key-1");
    expect(keyOfScope(scope)).toEqual({ ownerId: "u1", keyId: "key-1" });
  });

  it("says who the step's work is recorded under: the person, the key, or an agent behind its key", async () => {
    const actorOf = async (keyId: string | null, forAgent = false) => {
      const { reads: r } = reads({ key: activeKey({ forAgent }) });
      const answer = await runAsResolver(r).resolve(
        { startedBy: "u1", keyId },
        NEEDS
      );
      if (!answer.stands) throw new Error(`refused: ${answer.cause}`);
      return answer.actor;
    };
    expect(await actorOf(null)).toEqual({ type: "user", id: "u1" });
    expect(await actorOf("key-1")).toEqual({ type: "apiKey", id: "key-1" });
    expect(await actorOf("key-1", true)).toEqual({
      type: "apiKey",
      id: "key-1",
      attribution: agentKeyAttribution("key-1"),
    });
  });

  it("refuses a person who is deactivated or gone, before reading any key", async () => {
    for (const [person, cause] of [
      ["inactive", "account-inactive"],
      ["gone", "account-gone"],
    ] as const) {
      const { reads: r, asked } = reads({ person });
      expect(
        await runAsResolver(r).resolve(
          { startedBy: "u1", keyId: "key-1" },
          NEEDS
        )
      ).toEqual({ stands: false, cause });
      expect(asked).toEqual(["person:u1"]);
    }
  });

  it("refuses a key that no longer authenticates, for authentication's own cause", async () => {
    for (const [verdict, cause] of [
      ["revoked", "key-revoked"],
      ["unknown", "key-revoked"],
      ["expired", "key-expired"],
      ["creator-inactive", "account-inactive"],
      ["ai-access-off", "ai-access-off"],
    ] as const) {
      const { reads: r } = reads({ key: { verdict } });
      expect(
        await runAsResolver(r).resolve(
          { startedBy: "u1", keyId: "key-1" },
          NEEDS
        )
      ).toEqual({ stands: false, cause });
    }
  });

  it("refuses a key someone else made, whatever it holds", async () => {
    const { reads: r } = reads({ key: activeKey({ userId: "u2" }) });
    expect(
      await runAsResolver(r).resolve({ startedBy: "u1", keyId: "key-1" }, NEEDS)
    ).toEqual({ stands: false, cause: "key-not-starters" });
  });

  it("refuses an agent's key that never expires, and takes one that does (control)", async () => {
    const unending = reads({
      key: activeKey({ forAgent: true, expiresAt: null }),
    });
    expect(
      await runAsResolver(unending.reads).resolve(
        { startedBy: "u1", keyId: "key-1" },
        NEEDS
      )
    ).toEqual({ stands: false, cause: "agent-key-never-expires" });

    const ending = reads({ key: activeKey({ forAgent: true }) });
    expect(
      (
        await runAsResolver(ending.reads).resolve(
          { startedBy: "u1", keyId: "key-1" },
          NEEDS
        )
      ).stands
    ).toBe(true);
    // A person's own key with no end is theirs to keep.
    const own = reads({ key: activeKey({ expiresAt: null }) });
    expect(
      (
        await runAsResolver(own.reads).resolve(
          { startedBy: "u1", keyId: "key-1" },
          NEEDS
        )
      ).stands
    ).toBe(true);
  });

  it("refuses a starter missing any permission the kind needs: a person's, or the key's own", async () => {
    const person = reads({ personHolds: ["read-posts"] });
    expect(
      await runAsResolver(person.reads).resolve(
        { startedBy: "u1", keyId: null },
        NEEDS
      )
    ).toEqual({ stands: false, cause: "missing-permission" });

    // The person holds both; the key holds only the read: judged as the key.
    const key = reads({ key: activeKey({ grants: [grant("read-posts")] }) });
    expect(
      await runAsResolver(key.reads).resolve(
        { startedBy: "u1", keyId: "key-1" },
        NEEDS
      )
    ).toEqual({ stands: false, cause: "missing-permission" });
  });
});

describe("what a run keeps of its starter", () => {
  it("keeps the key's id, or that there was none, under core's own key, and nothing for a run that acts as nobody", () => {
    expect(storedInput({ items: 3 }, null)).toEqual({ items: 3 });
    for (const keyId of ["key-1", null]) {
      const kept = storedInput({ items: 3 }, { keyId });
      expect(kept).toEqual({ items: 3, [RUN_AS_INPUT_KEY]: { keyId } });
      expect(storedStarter(kept)).toEqual({ keyId });
      expect(inputWithoutRunAs(kept)).toEqual({ items: 3 });
    }
  });

  it("reads no starter from input that keeps none, or keeps it in another shape, rather than a person on no key", () => {
    const unreadable: Array<RunJson | null> = [
      null,
      { items: 3 },
      { [RUN_AS_INPUT_KEY]: "key-1" },
      { [RUN_AS_INPUT_KEY]: null },
      { [RUN_AS_INPUT_KEY]: {} },
      { [RUN_AS_INPUT_KEY]: { keyId: "" } },
      { [RUN_AS_INPUT_KEY]: { keyId: 1 } },
      { [RUN_AS_INPUT_KEY]: ["key-1"] },
    ];
    for (const input of unreadable) {
      expect(storedStarter(input), JSON.stringify(input)).toBeNull();
    }
  });

  it("tells a caller whose sign-in carried claims from one it only named", () => {
    const user = buildUserContext({
      id: "u1",
      name: "Ed",
      email: undefined,
      roles: ["editor"],
    });
    expect(carriesClaims({ user })).toBe(false);
    for (const claims of [{ tenant: "acme" }, { restricted: false }]) {
      const claimed = buildUserContext({ id: "u1", claims });
      expect(carriesClaims({ user: claimed })).toBe(true);
    }
  });

  it("refuses input that already carries core's key, so no caller names a key the run acts with", () => {
    expect(() =>
      storedInput({ [RUN_AS_INPUT_KEY]: { keyId: "someone-elses" } }, null)
    ).toThrow(/core keeps it/);
  });

  it("takes the person and the key a caller's scope names, and refuses a key scope naming none", () => {
    expect(starterOf({ user: { id: "u1" } })).toEqual({
      startedBy: "u1",
      keyId: null,
    });
    expect(() =>
      starterOf({
        user: { id: "u1" },
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["read-posts"],
        },
      })
    ).toThrow(/names no key/);
    expect(() => starterOf({ user: { id: "" } })).toThrow(/with a person/);
  });
});
