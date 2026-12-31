/**
 * `keyHoldsPermission` judges a scoped API key on its own grants and defers for
 * everyone else; `readAuthenticatedScope` reads the scope the request caller
 * was authenticated with.
 */
import { afterEach, describe, it, expect, vi } from "vitest";

import {
  asCaller,
  keyCaller,
  sessionCaller,
} from "../dispatcher/__tests__/request-caller";
import { readAuthenticatedScope } from "../dispatcher/helpers/authenticated-actor";
import { consoleLogger } from "../shared/types";

import { grantsNamed } from "./__tests__/helpers/grants-named";
import { keyHoldsPermission } from "./access/key-permission";
import { runWithAccessMemo } from "./access/request-memo";

import {
  apiKeyScope,
  apiKeyScopeFrom,
  keyAuthorityLapsesAtWallClock,
  keyCallerHoldsSuperAdmin,
  narrowScope,
  scopeGrants,
  scopeHoldsSuperAdmin,
  scopeKeyId,
} from "./authenticated-scope";
import {
  SESSION_CUTOFF_SECONDS,
  SESSION_STANDING_TTL_MS,
} from "./session/session-standing";

describe("keyHoldsPermission", () => {
  it("allows when the API key holds the `{operation}-{resource}` grant", () => {
    const scope = apiKeyScope(grantsNamed(["update-posts", "publish-posts"]));
    expect(keyHoldsPermission(scope, "publish", "posts")).toBe(true);
  });

  it("denies when the API key lacks the grant", () => {
    const scope = apiKeyScope(grantsNamed(["update-posts"]));
    expect(keyHoldsPermission(scope, "publish", "posts")).toBe(false);
  });

  it("returns null (defer to RBAC) for a session caller", () => {
    const scope = { actorType: "user" as const, permissions: [] };
    expect(keyHoldsPermission(scope, "publish", "posts")).toBeNull();
  });

  it("returns null (defer to RBAC) when no scope is present", () => {
    expect(keyHoldsPermission(undefined, "publish", "posts")).toBeNull();
  });

  it("does not confuse resources whose names share a prefix", () => {
    const scope = apiKeyScope(grantsNamed(["publish-posts-archive"]));
    // `publish-posts` must not be satisfied by `publish-posts-archive`.
    expect(keyHoldsPermission(scope, "publish", "posts")).toBe(false);
  });

  it("holds the action and resource its row names, and no other", () => {
    const scope = apiKeyScope([
      { slug: "read-posts", action: "export", resource: "reports" },
    ]);
    expect(keyHoldsPermission(scope, "export", "reports")).toBe(true);
    expect(keyHoldsPermission(scope, "read", "posts")).toBe(false);
  });

  it("holds a permission stored under a slug of its own", () => {
    const scope = apiKeyScope([
      { slug: "manage-api-keys", action: "update", resource: "api-keys" },
    ]);
    expect(keyHoldsPermission(scope, "update", "api-keys")).toBe(true);
    expect(keyHoldsPermission(scope, "delete", "api-keys")).toBe(false);
  });
});

describe("readAuthenticatedScope", () => {
  it("answers an API key with the scope the route pinned, whole", () => {
    // The same object every other gate sees, rows included, so a service
    // re-check judges the key on its own grants rather than a copy of them.
    const pinned = apiKeyScope([
      { slug: "update-posts", action: "update", resource: "posts" },
      { slug: "publish-posts", action: "publish", resource: "posts" },
    ]);
    const scope = asCaller(
      keyCaller("key-1"),
      () => readAuthenticatedScope(),
      pinned
    );
    expect(scope).toBe(pinned);
    expect(scope?.permissions).toEqual(["update-posts", "publish-posts"]);
  });

  it("yields an empty permission list for a session caller", () => {
    const scope = asCaller(sessionCaller(), () => readAuthenticatedScope());
    expect(scope).toEqual({ actorType: "user", permissions: [] });
  });

  it("returns undefined when the request has no caller", () => {
    expect(asCaller(undefined, () => readAuthenticatedScope())).toBeUndefined();
  });

  it("denies safely (empty list) for an API key with no pinned scope", () => {
    // Still judged as a key, on no grants at all, rather than falling back to
    // the account that owns it.
    const scope = asCaller(keyCaller("key-1"), () => readAuthenticatedScope());
    expect(scope).toEqual({ actorType: "apiKey", permissions: [] });
    expect(keyHoldsPermission(scope, "publish", "posts")).toBe(false);
  });
});

describe("narrowScope on a caller with no scope", () => {
  it("answers undefined rather than throwing", () => {
    // A SESSION caller reaches the same routes an API key does and carries no
    // scope. Throwing here would make a route that narrows crash for every
    // signed-in person — and the guard each call site would need is exactly the
    // `!` that shipped in the documentation.
    expect(narrowScope(undefined, () => true)).toBeUndefined();
  });
});

describe("scopeGrants", () => {
  const grants = [
    { slug: "read-posts", action: "read", resource: "posts" },
    { slug: "create-posts", action: "create", resource: "posts" },
  ];

  it("answers with the rows behind the slugs", () => {
    expect(scopeGrants(apiKeyScope(grants))).toEqual(grants);
  });

  it("answers the rows a scope copied by hand still names", () => {
    // Spreading a scope and replacing only the slugs keeps every row, so the
    // rows the caller has given up are left out here.
    const fewer = { ...apiKeyScope(grants), permissions: ["read-posts"] };
    expect(scopeGrants(fewer)).toEqual([grants[0]]);
  });

  it("gives nothing for a slug added to a scope copied by hand", () => {
    const more = {
      ...apiKeyScope([grants[0]]),
      permissions: ["read-posts", "create-posts"],
    };
    expect(scopeGrants(more)).toEqual([grants[0]]);
  });

  it("answers what narrowing left", () => {
    const narrowed = narrowScope(
      apiKeyScope(grants),
      grant => grant.action === "read"
    );
    expect(scopeGrants(narrowed)).toEqual([grants[0]]);
  });

  it("answers none for a scope of slugs alone, and names it in the log once", () => {
    const warn = vi.spyOn(consoleLogger, "warn").mockImplementation(() => {});
    const slugsAlone = apiKeyScopeFrom({ permissions: ["read-posts"] });

    expect(scopeGrants(slugsAlone)).toEqual([]);
    expect(scopeGrants(slugsAlone)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("carries no `grants`");
    warn.mockRestore();
  });

  it("names nothing in the log for a key that holds nothing", () => {
    const warn = vi.spyOn(consoleLogger, "warn").mockImplementation(() => {});
    expect(scopeGrants(apiKeyScopeFrom({ permissions: [] }))).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a key's super-admin authority on its scope", () => {
  const grants = [{ slug: "read-posts", action: "read", resource: "posts" }];

  it("is carried by the scope made from an authenticated key that holds it, with or without rows", () => {
    expect(
      scopeHoldsSuperAdmin(
        apiKeyScopeFrom({ grants, roles: [], keyHoldsSuperAdmin: true })
      )
    ).toBe(true);
    expect(
      scopeHoldsSuperAdmin(
        apiKeyScopeFrom({
          permissions: ["read-posts"],
          keyHoldsSuperAdmin: true,
        })
      )
    ).toBe(true);
  });

  it("is carried by no narrowed or copied scope, nor one built without it", () => {
    const withRows = apiKeyScopeFrom({ grants, keyHoldsSuperAdmin: true });
    const withoutRows = apiKeyScopeFrom({
      permissions: ["read-posts"],
      keyHoldsSuperAdmin: true,
    });
    // Narrowed to keep everything: the grants are the same, the authority
    // is not, through either way a scope is narrowed.
    expect(scopeHoldsSuperAdmin(narrowScope(withRows, () => true))).toBe(false);
    expect(scopeHoldsSuperAdmin(narrowScope(withoutRows, () => true))).toBe(
      false
    );
    expect(scopeHoldsSuperAdmin({ ...withRows })).toBe(false);
    expect(scopeHoldsSuperAdmin(apiKeyScope(grants))).toBe(false);
    expect(scopeHoldsSuperAdmin(apiKeyScopeFrom({ grants }))).toBe(false);
    expect(scopeHoldsSuperAdmin(undefined)).toBe(false);
  });
});

describe("the key a scope came from", () => {
  const grants = [{ slug: "read-posts", action: "read", resource: "posts" }];
  /** A caller as key authentication resolves one, rows or slugs alone. */
  const authenticated = [
    { grants, roles: [], keyHoldsSuperAdmin: false, apiKeyId: "key-1" },
    {
      permissions: ["read-posts"],
      keyHoldsSuperAdmin: true,
      apiKeyId: "key-1",
    },
  ];

  it("is the id of the key authentication made it from, with or without rows, whatever its authority", () => {
    for (const caller of authenticated) {
      expect(scopeKeyId(apiKeyScopeFrom(caller))).toBe("key-1");
    }
    // POPULATION CONTROL: each scope answers with its own key.
    expect(
      scopeKeyId(apiKeyScopeFrom({ ...authenticated[0], apiKeyId: "key-2" }))
    ).toBe("key-2");
  });

  it("is unknown for a scope built by hand, copied, narrowed, or made from a caller naming no key", () => {
    const made = apiKeyScopeFrom(authenticated[0]);
    expect(scopeKeyId({ ...made })).toBeUndefined();
    expect(scopeKeyId(narrowScope(made, () => true))).toBeUndefined();
    expect(scopeKeyId(apiKeyScope(grants))).toBeUndefined();
    expect(
      scopeKeyId({ actorType: "apiKey", permissions: ["read-posts"] })
    ).toBeUndefined();
    expect(scopeKeyId(apiKeyScopeFrom({ grants }))).toBeUndefined();
    expect(
      scopeKeyId(apiKeyScopeFrom({ grants, apiKeyId: "" }))
    ).toBeUndefined();
    expect(scopeKeyId(undefined)).toBeUndefined();
  });
});

describe("a key's super-admin authority over time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stands as first answered for the rest of a request, and is asked afresh in a later one", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const scope = apiKeyScopeFrom({
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
    });

    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(scope)).toBe(true);
      vi.advanceTimersByTime(SESSION_CUTOFF_SECONDS * 1000 + 1);
      // Every door this request asks gives the answer its first door got.
      expect(scopeHoldsSuperAdmin(scope)).toBe(true);
    });
    // A later request asks again, once the bound has passed.
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(scope)).toBe(false);
    });
  });

  it("stands as first answered for every scope of the key a request builds, made before the bound or after it", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const caller = {
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
      keyStandingAskedAt: performance.now(),
      apiKeyId: "key-1",
    };
    const first = apiKeyScopeFrom(caller);

    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(first)).toBe(true);
      vi.advanceTimersByTime(SESSION_CUTOFF_SECONDS * 1000 + 1);
      // A door later in the request builds its own scope for the key, after
      // the bound has passed, and is answered as the first door was.
      expect(scopeHoldsSuperAdmin(apiKeyScopeFrom(caller))).toBe(true);
      expect(keyCallerHoldsSuperAdmin(caller)).toBe(true);
      // POPULATION CONTROL: another key, made with the same bound and first
      // asked now, is judged on the clock.
      expect(
        scopeHoldsSuperAdmin(apiKeyScopeFrom({ ...caller, apiKeyId: "key-2" }))
      ).toBe(false);
    });
    // A later request asks again, through any of them.
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(first)).toBe(false);
      expect(scopeHoldsSuperAdmin(apiKeyScopeFrom(caller))).toBe(false);
    });
  });

  it("is refused at every scope of the key a request builds where its first ask came past the bound", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const caller = {
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
      keyStandingAskedAt: performance.now(),
      apiKeyId: "key-1",
    };
    const early = apiKeyScopeFrom(caller);
    vi.advanceTimersByTime(SESSION_CUTOFF_SECONDS * 1000 + 1);

    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(apiKeyScopeFrom(caller))).toBe(false);
      // A scope made before the bound gives the request's first answer too.
      expect(scopeHoldsSuperAdmin(early)).toBe(false);
    });
  });

  it("ends within the cutoff of a deactivation the standing it was made on had not yet seen", () => {
    // The standing that admitted the key may have been read up to one
    // standing lifetime before the scope was made, and the maker deactivated
    // just after that read. The scope must not carry the authority past the
    // cutoff counted from then.
    vi.useFakeTimers({ toFake: ["performance"] });
    const scope = apiKeyScopeFrom({
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
    });

    vi.advanceTimersByTime(
      SESSION_CUTOFF_SECONDS * 1000 - SESSION_STANDING_TTL_MS + 1
    );
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(scope)).toBe(false);
    });
  });

  it("counts its bound from when the standing that admitted the key was asked, not from when the scope is made", () => {
    // The grants and roles are resolved between the standing check and the
    // scope, and that can take a while: the bound must not restart there.
    vi.useFakeTimers({ toFake: ["performance"] });
    const standingAskedAt = performance.now();
    vi.advanceTimersByTime(3_000);
    const scope = apiKeyScopeFrom({
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
      keyStandingAskedAt: standingAskedAt,
    });

    vi.advanceTimersByTime(
      SESSION_CUTOFF_SECONDS * 1000 - SESSION_STANDING_TTL_MS - 3_000 + 1
    );
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(scope)).toBe(false);
    });
  });

  it("lapses at its maker's next role expiry where that comes before the bound", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const grants = [{ slug: "read-posts", action: "read", resource: "posts" }];
    const lapsing = apiKeyScopeFrom({
      grants,
      keyHoldsSuperAdmin: true,
      keyHoldsSuperAdminUntil: Date.now() + 2_000,
    });
    // POPULATION CONTROL: the same scope with no expiry holds past it.
    const lasting = apiKeyScopeFrom({ grants, keyHoldsSuperAdmin: true });

    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(lapsing)).toBe(true);
      expect(scopeHoldsSuperAdmin(lasting)).toBe(true);
    });
    vi.advanceTimersByTime(2_001);
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(lapsing)).toBe(false);
      expect(scopeHoldsSuperAdmin(lasting)).toBe(true);
    });
  });

  it("is carried by no scope made after its maker's role expired", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const scope = apiKeyScopeFrom({
      grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
      keyHoldsSuperAdmin: true,
      keyHoldsSuperAdminUntil: Date.now() - 1,
    });

    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(scope)).toBe(false);
    });
  });
});

describe("a key's super-admin authority as a wall-clock time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const grants = [{ slug: "read-posts", action: "read", resource: "posts" }];
  const lifetime = SESSION_CUTOFF_SECONDS * 1000 - SESSION_STANDING_TTL_MS;

  it("is when the scope's own bound lapses, counted from the standing's ask", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const askedAt = performance.now();
    vi.advanceTimersByTime(1_000);
    expect(
      keyAuthorityLapsesAtWallClock({
        keyHoldsSuperAdmin: true,
        keyStandingAskedAt: askedAt,
      })
    ).toBe(Date.now() - 1_000 + lifetime);
  });

  it("is the maker's role expiry where that comes first", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const until = Date.now() + 1_000;
    expect(
      keyAuthorityLapsesAtWallClock({
        keyHoldsSuperAdmin: true,
        keyStandingAskedAt: performance.now(),
        keyHoldsSuperAdminUntil: until,
      })
    ).toBe(until);
  });

  it("gives a scope made from it no authority past it, however late it is made", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const lapses = keyAuthorityLapsesAtWallClock({
      keyHoldsSuperAdmin: true,
      keyStandingAskedAt: performance.now(),
    });
    // Kept as a wall-clock bound, and made into a scope after it.
    vi.advanceTimersByTime(lifetime + 1);
    const late = apiKeyScopeFrom({
      grants,
      keyHoldsSuperAdmin: true,
      keyHoldsSuperAdminUntil: lapses,
    });
    runWithAccessMemo(() => {
      expect(scopeHoldsSuperAdmin(late)).toBe(false);
    });
  });

  it.each([
    ["holds none", { keyHoldsSuperAdmin: false }],
    ["names no bound at all", { keyHoldsSuperAdmin: true }],
    [
      "is past its bound",
      { keyHoldsSuperAdmin: true, keyStandingAskedAt: -1e9 },
    ],
    [
      "was stamped by a clock ahead of this process's",
      { keyHoldsSuperAdmin: true, keyStandingAskedAt: 1e12 },
    ],
    // A role expiry alone would give a fresh lifetime at every ask.
    [
      "names a role expiry but no standing's stamp",
      { keyHoldsSuperAdmin: true, keyHoldsSuperAdminUntil: 8.64e15 },
    ],
  ])("is undefined for a caller that %s", (_what, caller) => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    expect(keyAuthorityLapsesAtWallClock(caller)).toBeUndefined();
  });
});

describe("a key's own grants, for a scope carrying super-admin authority", () => {
  it("allows what the grants leave out, as every other way in does", () => {
    // The key's grant list may lag a permission seeded since it was read.
    const carrying = apiKeyScopeFrom({ grants: [], keyHoldsSuperAdmin: true });
    // POPULATION CONTROL: the same grants without the authority are refused.
    const plain = apiKeyScopeFrom({ grants: [] });

    expect(keyHoldsPermission(carrying, "publish", "content-releases")).toBe(
      true
    );
    expect(keyHoldsPermission(plain, "publish", "content-releases")).toBe(
      false
    );
  });
});
