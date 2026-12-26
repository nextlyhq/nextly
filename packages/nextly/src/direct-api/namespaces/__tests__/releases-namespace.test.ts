/**
 * That `nextly.releases.*` honours the INSTANCE's access configuration.
 *
 * An instance built with `getNextly({ overrideAccess: false, user })` is asking
 * for every operation on it to be checked. A namespace that defaulted to `true`
 * on its own bypasses that in silence — which is the one failure where a caller
 * has explicitly asked for enforcement and been given none, and no error appears
 * anywhere to say so.
 *
 * Asserted on what the SERVICE was handed, because that is what decides whether
 * the checks run. A test that only asserted the call succeeded would pass
 * against the bypass.
 *
 * @module direct-api/namespaces/__tests__/releases-namespace.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createReleasesNamespace } from "../releases";
import type { NextlyContext } from "../context";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

const service = {
  find: vi.fn(
    async (): Promise<{
      rows: { id: string }[];
      total: number;
      page: number;
      limit: number;
    }> => ({ rows: [], total: 0, page: 1, limit: 50 })
  ),
  count: vi.fn(async () => 0),
  calendar: vi.fn(
    async (query: { from: string; to: string; timezone: string }) => ({
      ...query,
      days: [],
    })
  ),
  create: vi.fn(async () => ({ id: "r1" })),
  addMember: vi.fn(async () => ({ id: "m1" })),
  addMembers: vi.fn(async () => ({ release: { id: "r1" }, members: [] })),
  scheduleDocument: vi.fn(async () => ({
    release: { id: "r1" },
    members: [],
  })),
  update: vi.fn(async () => ({ id: "r1" })),
  delete: vi.fn(async () => undefined),
};

vi.mock("../../../di/container", () => ({
  container: { has: () => true, get: () => service },
}));

/** An instance configured the way the docblock's example configures one. */
function instance(defaultConfig: Record<string, unknown>): NextlyContext {
  return { defaultConfig } as unknown as NextlyContext;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("releases namespace access defaults", () => {
  it("enforces when the INSTANCE asked for enforcement", async () => {
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.find();
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ userId: "u1", overrideAccess: false })
    );
  });

  it("is checked when the instance says nothing, and trusted only when it says true", async () => {
    // Only `true` is trust: a default left out, or forwarded as undefined,
    // is checked.
    await createReleasesNamespace(instance({})).find();
    expect(service.find).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ userId: null, overrideAccess: false })
    );
    // The control on both cases above: an instance that asks for trust is
    // trusted, so the fix cannot be "always enforce".
    await createReleasesNamespace(instance({ overrideAccess: true })).find();
    expect(service.find).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ userId: null, overrideAccess: true })
    );
  });

  it("lets one call override the instance, not the reverse", async () => {
    // Per-call config wins, matching `mergeConfig` and every other namespace, so
    // a single call can act as someone without reconfiguring the instance.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.create({ title: "Launch", userId: "u2" });
    expect(service.create).toHaveBeenCalledWith(
      { title: "Launch", description: undefined },
      expect.objectContaining({ userId: "u2", overrideAccess: false })
    );
  });

  it("carries the instance identity into a member add", async () => {
    // addMember is the operation where a missing identity is worst: the member
    // records its author, and an authorless one can never materialise.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.addMember({
      releaseId: "r1",
      scopeKind: "collection",
      scopeSlug: "posts",
      entryId: "e1",
      locale: null,
      action: "publish",
    });
    expect(service.addMember).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ scopeSlug: "posts" }),
      expect.objectContaining({ userId: "u1", overrideAccess: false })
    );
  });
});

describe("releases namespace identity", () => {
  it("keeps an EXPLICIT null as anonymous, rather than falling back to the instance user", async () => {
    // A route that turns an absent session into `userId: null` is saying "act as
    // nobody". Treating that as "not supplied" hands it the instance's
    // configured user and, with it, that person's release permissions — the
    // caller asked to be refused and would be authorized instead.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.find({ userId: null });
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ userId: null, overrideAccess: false })
    );
  });

  it("still falls back to the instance user when userId is OMITTED", async () => {
    // The control: omitted and present-but-null are different questions, and a
    // fix answering both as "anonymous" would break every configured instance
    // while passing the case above.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.find();
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ userId: "u1" })
    );
  });

  it("forwards a scoped API key's own grants", async () => {
    // Release authority must resolve from the KEY, not its owner: otherwise a
    // restricted key inherits authority it was never granted, and a key granted
    // release authority is denied when its owner lacks it.
    const scope = {
      actorType: "apiKey",
      permissions: ["read-content-releases"],
      grants: grantsNamed(["read-content-releases"]),
    };
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" }, actor: scope })
    );
    await releases.find();
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ authenticatedScope: scope })
    );
  });
});

describe("releases namespace credential lifetime", () => {
  it("does not carry the instance's key scope onto an overridden identity", async () => {
    // The instance's key authorizes the instance's user. A call that names
    // somebody else — or nobody — must not keep it: `authorize` checks the key
    // scope BEFORE the anonymous guard, so an inherited scope authorizes
    // `userId: null` outright.
    const releases = createReleasesNamespace(
      instance({
        overrideAccess: false,
        user: { id: "u1", roles: ["editor"] },
        actor: {
          actorType: "apiKey",
          permissions: ["read-content-releases"],
          grants: grantsNamed(["read-content-releases"]),
        },
      })
    );
    await releases.find({ userId: null });
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        userId: null,
        authenticatedScope: undefined,
        userRoles: undefined,
      })
    );
  });

  it("keeps the instance's credentials when the identity is NOT overridden", async () => {
    // The control: clearing them unconditionally would strip the scope from
    // every ordinary call on a key-configured instance and pass the case above.
    const scope = {
      actorType: "apiKey",
      permissions: ["read-content-releases"],
      grants: grantsNamed(["read-content-releases"]),
    };
    const releases = createReleasesNamespace(
      instance({
        overrideAccess: false,
        user: { id: "u1", roles: ["editor"] },
        actor: scope,
      })
    );
    await releases.find();
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        userId: "u1",
        authenticatedScope: scope,
        userRoles: ["editor"],
      })
    );
  });

  it("lets a transport supply the scope for the identity it is serving", async () => {
    // A REST request resolves the key for the request it is handling; that wins
    // over anything the instance was built with.
    const requestScope = {
      actorType: "apiKey" as const,
      permissions: ["publish-content-releases"],
      grants: grantsNamed(["publish-content-releases"]),
    };
    const releases = createReleasesNamespace(
      instance({
        overrideAccess: false,
        actor: {
          actorType: "apiKey",
          permissions: ["read-content-releases"],
          grants: grantsNamed(["read-content-releases"]),
        },
      })
    );
    await releases.find({ userId: "u2", authenticatedScope: requestScope });
    expect(service.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        userId: "u2",
        authenticatedScope: requestScope,
      })
    );
  });
});

describe("the list's envelope", () => {
  it("answers `{ items, meta }`, with the page arithmetic from the true total", async () => {
    // The shape every other Direct API list returns. `meta` is derived from
    // the service's total, so a page of 2 out of 7 says 4 pages and more to come.
    service.find.mockResolvedValueOnce({
      rows: [{ id: "a" }, { id: "b" }],
      total: 7,
      page: 2,
      limit: 2,
    });
    const releases = createReleasesNamespace(instance({}));
    await expect(releases.find({ page: 2, limit: 2 })).resolves.toEqual({
      items: [{ id: "a" }, { id: "b" }],
      meta: {
        total: 7,
        page: 2,
        limit: 2,
        totalPages: 4,
        hasNext: true,
        hasPrev: true,
      },
    });
  });

  it("counts with the caller keys stripped from the query", async () => {
    // A caller key left in the query would reach the repository as a filter.
    const releases = createReleasesNamespace(instance({}));
    await releases.count({ tab: "attention", userId: "u2" });
    expect(service.count).toHaveBeenCalledWith(
      { tab: "attention" },
      expect.objectContaining({ userId: "u2" })
    );
  });
});

describe("renaming and deleting through the namespace", () => {
  it("hands the service the two fields of a rename, and the caller only as the actor", async () => {
    // A spread of the argument bag would hand the service `userId` and the
    // key scope as part of the change; the change is the two fields alone.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.update({
      id: "r1",
      title: "Renamed",
      description: null,
      userId: "u2",
    });
    expect(service.update).toHaveBeenCalledWith(
      "r1",
      { title: "Renamed", description: null },
      expect.objectContaining({ userId: "u2", overrideAccess: false })
    );
  });

  it("leaves out a field the call did not name, rather than clearing it", async () => {
    // `description: undefined` in the change would be a different request
    // from no description at all; a title-only rename keeps the description.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: true })
    );
    await releases.update({ id: "r1", title: "Renamed" });
    expect(service.update).toHaveBeenCalledWith(
      "r1",
      { title: "Renamed" },
      expect.objectContaining({ overrideAccess: true })
    );
  });

  it("deletes as the instance's identity when the call names none", async () => {
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.delete({ id: "r1" });
    expect(service.delete).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ userId: "u1", overrideAccess: false })
    );
  });
});

describe("the calendar", () => {
  it("hands the service the window alone, and the caller as the actor", async () => {
    // A caller key left in the query would reach the read as a field of the
    // window; the actor is where it decides anything.
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await expect(
      releases.calendar({
        from: "2026-03-01",
        to: "2026-04-11",
        timezone: "Europe/Berlin",
        kind: "single",
        userId: "u2",
      })
    ).resolves.toEqual({
      from: "2026-03-01",
      to: "2026-04-11",
      timezone: "Europe/Berlin",
      kind: "single",
      days: [],
    });
    expect(service.calendar).toHaveBeenCalledWith(
      {
        from: "2026-03-01",
        to: "2026-04-11",
        timezone: "Europe/Berlin",
        kind: "single",
      },
      expect.objectContaining({ userId: "u2", overrideAccess: false })
    );
  });
});

describe("the steps that add several documents", () => {
  const doc = {
    scopeKind: "collection" as const,
    scopeSlug: "posts",
    entryId: "e1",
    locale: null,
    action: "publish" as const,
  };

  it("hands the service the release and its documents, the caller only as the actor", async () => {
    const releases = createReleasesNamespace(
      instance({ overrideAccess: false, user: { id: "u1" } })
    );
    await releases.addMembers({
      releaseId: "r1",
      members: [doc],
      userId: "u2",
    });
    expect(service.addMembers).toHaveBeenCalledWith(
      "r1",
      [doc],
      expect.objectContaining({ userId: "u2", overrideAccess: false })
    );
  });

  it("schedules a document with the caller keys stripped from its input", async () => {
    // Left in, `authenticatedScope` would reach the plan as a field of the
    // input, a credential in a place it does not belong.
    const releases = createReleasesNamespace(instance({}));
    const scope = { actorType: "apiKey", permissions: [] } as never;
    await releases.scheduleDocument({
      into: "existing",
      document: doc,
      releaseId: "r1",
      userId: "u1",
      overrideAccess: false,
      authenticatedScope: scope,
      userRoles: ["editor"],
      apiKeyId: "k1",
    });
    expect(service.scheduleDocument).toHaveBeenCalledWith(
      { into: "existing", document: doc, releaseId: "r1" },
      expect.objectContaining({
        userId: "u1",
        overrideAccess: false,
        authenticatedScope: scope,
        userRoles: ["editor"],
        apiKeyId: "k1",
      })
    );
  });
});
