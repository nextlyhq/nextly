/**
 * Judging a run's starter before a step, over reads a test controls: who the
 * step acts as, and every way they can stop standing.
 *
 * What separates a correct rule from a plausible broken one: a key judged on
 * its creator's authority rather than its own scope, a key made by someone
 * else accepted for the starter, an agent's key with no end accepted, a
 * permission the starter lost still honoured, a sign-in or a pass that ended
 * taken for its person's standing, and a check that failed taken for either
 * answer.
 */
import { describe, expect, it } from "vitest";

import {
  carriesClaims,
  madeByAuthentication,
} from "../../../../auth/authenticated-caller";
import {
  apiKeyScopeFrom,
  keyOfScope,
  scopeKeyId,
} from "../../../../auth/authenticated-scope";
import type { CliCredentialRefusal } from "../../../../auth/cli-credentials/service";
import { buildUserContext } from "../../../../auth/user-context";
import { agentKeyAttribution } from "../../../agent-access/caller/agent-key";
import type { ApiKeyStanding } from "../../../auth/services/api-key-service";
import { runAsResolver, starterOf, type RunAsReads } from "../run-as";
import {
  startedWithOf,
  type RunCredential,
  type RunStarter,
} from "../run-credential";
import type { RunAsCaller } from "../run-kinds";

const NEEDS = { permissions: ["read-posts", "update-posts"] };

/** The epoch `u1`'s sessions are at, and a session signed in at it. */
const EPOCH = 3;
const SESSION: RunCredential = { kind: "session", sessionEpoch: EPOCH };
const KEY: RunCredential = { kind: "api-key", id: "key-1" };

const startedWith = (credential: RunCredential): RunStarter => ({
  startedBy: "u1",
  credential,
});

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
    /** The epoch the person's row says; null where it can't be read. */
    epoch?: number | null;
    /** Why the sign-in or pass is refused; an error where that can't be told. */
    refusal?: CliCredentialRefusal | Error | null;
    aiOff?: boolean;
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
        sessionEpoch: options.epoch === undefined ? EPOCH : options.epoch,
      };
    },
    credentialRefusal: async ({ kind, id }, userId) => {
      asked.push(`${kind}:${id} of ${userId}`);
      if (options.refusal instanceof Error) throw options.refusal;
      return options.refusal ?? null;
    },
    aiAccessOff: async () => {
      asked.push("ai-access");
      return options.aiOff ?? false;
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
    const answer = await runAsResolver(r).resolve(startedWith(SESSION), NEEDS);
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
    const answer = await runAsResolver(r).resolve(startedWith(KEY), NEEDS);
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
        startedWith(keyId === null ? SESSION : { kind: "api-key", id: keyId }),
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
      expect(await runAsResolver(r).resolve(startedWith(KEY), NEEDS)).toEqual({
        stands: false,
        cause,
      });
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
      expect(await runAsResolver(r).resolve(startedWith(KEY), NEEDS)).toEqual({
        stands: false,
        cause,
      });
    }
  });

  it("refuses a key someone else made, whatever it holds", async () => {
    const { reads: r } = reads({ key: activeKey({ userId: "u2" }) });
    expect(await runAsResolver(r).resolve(startedWith(KEY), NEEDS)).toEqual({
      stands: false,
      cause: "key-not-starters",
    });
  });

  it("refuses an agent's key that never expires, and takes one that does (control)", async () => {
    const unending = reads({
      key: activeKey({ forAgent: true, expiresAt: null }),
    });
    expect(
      await runAsResolver(unending.reads).resolve(startedWith(KEY), NEEDS)
    ).toEqual({ stands: false, cause: "agent-key-never-expires" });

    const ending = reads({ key: activeKey({ forAgent: true }) });
    expect(
      (await runAsResolver(ending.reads).resolve(startedWith(KEY), NEEDS))
        .stands
    ).toBe(true);
    // A person's own key with no end is theirs to keep.
    const own = reads({ key: activeKey({ expiresAt: null }) });
    expect(
      (await runAsResolver(own.reads).resolve(startedWith(KEY), NEEDS)).stands
    ).toBe(true);
  });

  it("refuses a starter missing any permission the kind needs: a person's, or the key's own", async () => {
    const person = reads({ personHolds: ["read-posts"] });
    expect(
      await runAsResolver(person.reads).resolve(startedWith(SESSION), NEEDS)
    ).toEqual({ stands: false, cause: "missing-permission" });

    // The person holds both; the key holds only the read: judged as the key.
    const key = reads({ key: activeKey({ grants: [grant("read-posts")] }) });
    expect(
      await runAsResolver(key.reads).resolve(startedWith(KEY), NEEDS)
    ).toEqual({ stands: false, cause: "missing-permission" });
  });
});

describe("judging what a run was started with", () => {
  const PASSES = ["cli-sign-in", "agent-pass", "ai-app-pass"] as const;

  it("holds a run started on an admin session to the epoch it was signed in at", async () => {
    // Ended since, whichever way the number reads: only the same one stands.
    for (const epoch of [EPOCH + 1, EPOCH - 1, 0]) {
      expect(
        await runAsResolver(reads({ epoch }).reads).resolve(
          startedWith(SESSION),
          NEEDS
        )
      ).toEqual({ stands: false, cause: "session-ended" });
    }
  });

  it("answers neither way where the epoch can't be read", async () => {
    await expect(
      runAsResolver(reads({ epoch: null }).reads).resolve(
        startedWith(SESSION),
        NEEDS
      )
    ).rejects.toThrow();
    // The control: nothing else is held to it.
    const owner = await runAsResolver(reads({ epoch: null }).reads).resolve(
      startedWith({ kind: "local-owner" }),
      NEEDS
    );
    expect(owner.stands).toBe(true);
  });

  it.each(PASSES)(
    "refuses a %s its door would refuse, and takes one that stands (control)",
    async kind => {
      const credential = { kind, id: "cred-1" };
      for (const [refusal, cause] of [
        ["revoked", "credential-revoked"],
        ["expired", "credential-ended"],
        ["invalid", "credential-ended"],
        ["account", "session-ended"],
      ] as const) {
        const { reads: r, asked } = reads({ refusal });
        expect(
          await runAsResolver(r).resolve(startedWith(credential), NEEDS)
        ).toEqual({ stands: false, cause });
        // Asked of that credential as its person's, and nothing after it.
        expect(asked).toEqual(["person:u1", `${kind}:cred-1 of u1`]);
      }
      const answer = await runAsResolver(reads().reads).resolve(
        startedWith(credential),
        NEEDS
      );
      expect(answer).toMatchObject({
        stands: true,
        caller: { user: { id: "u1" } },
        actor: { type: "user", id: "u1" },
      });
    }
  );

  it("shuts an agent's and an AI app's pass out while AI access is off, and never a person's own sign-in", async () => {
    const causeOf = async (kind: (typeof PASSES)[number]) => {
      const answer = await runAsResolver(reads({ aiOff: true }).reads).resolve(
        startedWith({ kind, id: "cred-1" }),
        NEEDS
      );
      return answer.stands ? "stands" : answer.cause;
    };
    expect(await causeOf("agent-pass")).toBe("ai-access-off");
    expect(await causeOf("ai-app-pass")).toBe("ai-access-off");
    expect(await causeOf("cli-sign-in")).toBe("stands");
  });

  it("throws where a credential can't be read, rather than answering either way", async () => {
    for (const kind of PASSES) {
      await expect(
        runAsResolver(
          reads({ refusal: new Error("the database is busy") }).reads
        ).resolve(startedWith({ kind, id: "cred-1" }), NEEDS)
      ).rejects.toThrow("the database is busy");
    }
  });

  it("reads a pass's rows once a pass of the run, and the person and their rights each time", async () => {
    const { reads: r, asked } = reads();
    const starter = startedWith({ kind: "agent-pass", id: "cred-1" });
    const rights = NEEDS.permissions.map(slug => `holds:${slug}`);
    await runAsResolver(r).resolve(starter, NEEDS);
    expect(asked).toEqual([
      "person:u1",
      "agent-pass:cred-1 of u1",
      "ai-access",
      ...rights,
    ]);
    asked.length = 0;
    await runAsResolver(r).resolve(starter, NEEDS, { samePass: true });
    expect(asked).toEqual(["person:u1", ...rights]);
    // An API key is what a step acts with, so it is read again all the same.
    asked.length = 0;
    await runAsResolver(r).resolve(startedWith(KEY), NEEDS, { samePass: true });
    expect(asked).toContain("key:key-1");
  });
});

describe("what a run keeps of its start", () => {
  it("reads back what was recorded, and nothing from any other shape", () => {
    for (const credential of [
      SESSION,
      KEY,
      { kind: "local-owner" } as const,
      { kind: "agent-pass", id: "cred-1" } as const,
    ]) {
      const kept = { credential, needs: ["read-posts"], actsAs: false };
      expect(startedWithOf(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    }
    const rest = { needs: [], actsAs: false };
    for (const stored of [
      null,
      undefined,
      "agent-pass",
      {},
      rest,
      { credential: { kind: "agent-pass" }, ...rest },
      { credential: { kind: "agent-pass", id: "" }, ...rest },
      { credential: { kind: "a-later-kind", id: "x" }, ...rest },
      { credential: { kind: "session" }, ...rest },
      { credential: { kind: "session", sessionEpoch: "3" }, ...rest },
      { credential: SESSION, actsAs: true },
      { credential: SESSION, needs: [] },
    ]) {
      expect(startedWithOf(stored), JSON.stringify(stored)).toBeNull();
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

  it("takes the person with the key they came on or the epoch they were signed in at, and refuses anybody it can't hold a run to", () => {
    const user = { id: "u1" };
    expect(starterOf(madeByAuthentication({ user }, SESSION))).toEqual(
      startedWith(SESSION)
    );
    const authenticatedScope = apiKeyScopeFrom({
      grants: [],
      roles: [],
      apiKeyId: "key-1",
      userId: "u1",
    });
    expect(
      starterOf(madeByAuthentication({ user, authenticatedScope }))
    ).toEqual(startedWith(KEY));

    expect(() =>
      starterOf({
        user,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["read-posts"],
        },
      })
    ).toThrow(/names no key/);
    expect(() => starterOf({ user: { id: "" } })).toThrow(/with a person/);
    // The command line's own, as the door that took it says.
    const pass: RunCredential = { kind: "agent-pass", id: "pass-1" };
    expect(
      starterOf(madeByAuthentication({ user: { id: "u1" } }, pass))
    ).toEqual(startedWith(pass));
    // Known, and not signed in: by hand, a copy, or with nothing said of it.
    const made = madeByAuthentication({ user }, SESSION);
    for (const caller of [
      { user },
      { ...made },
      madeByAuthentication({ user: { id: "u1" } }),
    ]) {
      expect(() => starterOf(caller)).toThrow(/signed in/);
    }
  });
});
