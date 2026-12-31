/**
 * respondX wire shapes for the endpoints that bypass the dispatcher and live
 * as private branches inside `routeHandler.ts`:
 *
 *   handleAdminMetaRequest         GET    /admin-meta
 *   handleAdminMetaSidebarGroups   PATCH  /admin-meta/sidebar-groups
 *
 * Every assertion includes a regression guard (`not.toHaveProperty("data")`)
 * to make sure the legacy `{ data: ... }` envelope cannot regress through
 * these branches. Mocks isolate the handlers from the DI container and the
 * generalSettingsService.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Mocks (must come before SUT imports so vi.mock hoisting wires up
// before module evaluation) ---------------------------------------------

// Auth middleware: the SUTs call requireAnyPermission / requirePermission
// to gate access. Tests force the happy path (auth allowed); negative auth
// paths are covered by other test suites.
vi.mock("../auth/middleware", () => ({
  admittedActionOf: vi.fn(),
  requireAnyPermission: vi.fn(),
  requirePermission: vi.fn(),
  requireAuthentication: vi.fn(),
  requireCollectionAccess: vi.fn(),
  requireCollectionWriteAccess: vi.fn(),
  requireLifecycleAccess: vi.fn(),
  isErrorResponse: vi.fn(),
  createJsonErrorResponse: vi.fn(),
}));

vi.mock("../auth/middleware/to-nextly-error", () => ({
  toNextlyAuthError: vi.fn((errResponse: unknown) => {
    return new Error(`auth error: ${JSON.stringify(errResponse)}`);
  }),
}));

// `getCachedNextly` is stubbed so nothing the handlers reach boots a real
// adapter.
vi.mock("../init", () => ({
  getCachedNextly: vi.fn().mockResolvedValue(undefined),
}));

// container.has is consulted by the admin-meta branch to decide whether
// to pull DB-overridden branding values; container.get is consulted by the
// sidebar-groups branch.
vi.mock("../di/container", () => ({
  container: {
    has: vi.fn().mockReturnValue(false),
    get: vi.fn(),
  },
}));

// `services/lib/permissions` is pulled into routeHandler to resolve a
// caller's roles. None of the tested branches resolve them, but the import
// must resolve. Derived from the real module rather than written out: a closed
// literal breaks the moment the subject imports one more export, and did.
vi.mock("../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/lib/permissions")>()),
  isSuperAdmin: vi.fn().mockResolvedValue(false),
  resolveRoleSlugs: vi.fn().mockResolvedValue([]),
}));

// The handler-config helper drives admin-meta branding; we feed it from
// `mockHandlerConfig` so individual tests can swap branding payloads.
const mockHandlerConfig: {
  admin?: {
    branding?: Record<string, unknown>;
    pluginOverrides?: Record<string, unknown>;
  };
  plugins?: unknown[];
} = {};

// Watched, and a no-op: nothing in this file boots an app, and a test asks
// when the services start.
const ensureServicesInitialized = vi.hoisted(() =>
  vi.fn(async (): Promise<void> => {})
);
vi.mock("../route-handler", async () => {
  const actual =
    await vi.importActual<typeof import("../route-handler")>(
      "../route-handler"
    );
  return {
    ...actual,
    ensureServicesInitialized,
    // Only the config getter is consulted by the admin-meta branch; the
    // rest of the route-handler surface (parseRestRoute, getDispatcher,
    // etc.) is irrelevant here so we keep the actual implementations.
    getHandlerConfig: vi.fn(() => mockHandlerConfig),
  };
});

// --- SUT imports (must come AFTER vi.mock calls so the mocks apply) -----

import { runWithRequestCaller } from "../auth/caller-scope";
import {
  isErrorResponse,
  requireAnyPermission,
  requirePermission,
  createJsonErrorResponse,
} from "../auth/middleware";
import { container } from "../di/container";
import { clearStart, publishStart } from "../init/start-in-flight";
import { readAuthenticatedUser } from "../dispatcher/helpers/authenticated-user";
import {
  _handleAdminMetaRequestForTest,
  _handleAdminMetaSidebarGroupsForTest,
  _needsResolvedRolesForTest,
  _requestCallerForTest,
  _stripReservedIdentityParamsForTest,
} from "../routeHandler";
import { resolveRoleSlugs } from "../services/lib/permissions";
import { getBrandingCss } from "../utils/color-utils";
beforeEach(() => {
  vi.clearAllMocks();
  // Default: every auth gate allows the request through.
  (isErrorResponse as ReturnType<typeof vi.fn>).mockReturnValue(false);
  (requireAnyPermission as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: "user-1",
    authMethod: "session",
  });
  (requirePermission as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: "user-1",
    authMethod: "session",
  });
  // Reset the swapped-in handler config to an empty branding payload so
  // admin-meta defaults apply unless a test overrides them.
  for (const k of Object.keys(mockHandlerConfig)) {
    delete (mockHandlerConfig as Record<string, unknown>)[k];
  }
});

// =======================================================================
// admin-meta GET (handleAdminMetaRequest)
// =======================================================================

describe("handleAdminMetaRequest (GET /admin-meta)", () => {
  it("emits respondData (bare object body) with the resolved branding payload", async () => {
    // Provide a representative branding config so the response body has a
    // discriminating field beyond the always-included `showBuilder`.
    mockHandlerConfig.admin = {
      branding: {
        logoText: "Test Co.",
        showBuilder: false,
      },
    };

    const res = await _handleAdminMetaRequestForTest();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);

    const json = (await res.json()) as Record<string, unknown>;
    // Regression guard: legacy `{ data: ... }` envelope must not return.
    expect(json).not.toHaveProperty("data");
    // Bare body shape: branding fields live at the top level.
    expect(json.logoText).toBe("Test Co.");
    // `showBuilder` describes the installation rather than its appearance, so
    // it moved to the session-gated route with the rest of the workspace half.
    // Asserted as absent HERE rather than dropped, so the public payload's
    // boundary stays covered from this suite as well.
    expect(json.showBuilder).toBeUndefined();
  });

  it("sends a brand's primary with its label and its hover, as the branding stylesheet writes them", async () => {
    // The admin writes the three from this payload; the hover's direction
    // depends on the label, so it is chosen here beside it, not in the client.
    mockHandlerConfig.admin = { branding: { colors: { primary: "#6366f1" } } };

    const json = (await (await _handleAdminMetaRequestForTest()).json()) as {
      colors?: Record<string, string>;
    };

    const css = getBrandingCss({ colors: { primary: "#6366f1" } }) ?? "";
    const written = (token: string) =>
      new RegExp(`--nx-${token}: ([^;]+);`).exec(css)?.[1];
    expect(json.colors).toEqual({
      primary: written("primary"),
      primaryForeground: written("primary-foreground"),
      primaryHover: written("primary-hover"),
    });
  });

  it("answers with the saved branding when a start is still under way as it is asked", async () => {
    // The start-up hook no longer holds the admin page, so it can ask for
    // this mid-start; the settings service only exists once the start has
    // registered it.
    mockHandlerConfig.admin = { branding: { logoText: "From config" } };
    let finish: () => void = () => {};
    const start = new Promise<never>(resolve => {
      finish = () => {
        (container.has as ReturnType<typeof vi.fn>).mockImplementation(
          (name: string) => name === "generalSettingsService"
        );
        (container.get as ReturnType<typeof vi.fn>).mockReturnValue({
          getSettings: async () => ({ applicationName: "Saved name" }),
          getCustomSidebarGroups: () => [],
        });
        resolve(undefined as never);
      };
    });
    publishStart(start);
    try {
      const answer = _handleAdminMetaRequestForTest();
      setTimeout(() => {
        clearStart();
        finish();
      }, 20);
      const json = (await (await answer).json()) as Record<string, unknown>;
      expect(json.logoText).toBe("Saved name");
    } finally {
      clearStart();
      (container.has as ReturnType<typeof vi.fn>).mockReturnValue(false);
    }
  });
});

// =======================================================================
// admin-meta sidebar-groups PATCH (handleAdminMetaSidebarGroups)
// =======================================================================

describe("handleAdminMetaSidebarGroups (PATCH /admin-meta/sidebar-groups)", () => {
  it("emits respondMutation { message, item } with the updated groups", async () => {
    // Sidebar-groups requires the generalSettingsService from the DI
    // container. Wire `container.has` to true and `container.get` to a
    // service stub whose updateCustomSidebarGroups echoes the validated
    // input.
    const updated = [
      { slug: "marketing", name: "Marketing" },
      { slug: "ops", name: "Operations", icon: "wrench" },
    ];
    (container.has as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (container.get as ReturnType<typeof vi.fn>).mockReturnValue({
      updateCustomSidebarGroups: vi.fn().mockResolvedValue(updated),
    });

    const res = await _handleAdminMetaSidebarGroupsForTest(
      new Request("http://x/api/admin-meta/sidebar-groups", {
        method: "PATCH",
        body: JSON.stringify({ groups: updated }),
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { message: string; item: unknown };
    // Regression guard: legacy `{ data: ... }` envelope must not return.
    expect(json).not.toHaveProperty("data");
    expect(json.message).toMatch(/updated/i);
    expect(json.item).toEqual(updated);
  });
});

describe("requestCallerFor", () => {
  const resolveRoleSlugsMock = vi.mocked(resolveRoleSlugs);
  const sessionUser = {
    userId: "u1",
    roles: ["role-id-1"],
    permissions: [],
    authMethod: "session" as const,
  };

  it("starts the app's services before it looks up the caller's roles", async () => {
    // A route signed-in alone (the field-group list, where a field group is
    // used) starts no services at its gate; on a cold process the role lookup
    // would read an adapter that does not exist yet.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    await _requestCallerForTest(sessionUser, true);

    expect(ensureServicesInitialized).toHaveBeenCalledTimes(1);
    expect(ensureServicesInitialized.mock.invocationCallOrder[0]).toBeLessThan(
      resolveRoleSlugsMock.mock.invocationCallOrder[0]!
    );
  });

  it("resolves the caller's role slugs when the route needs them", async () => {
    // Session auth carries role IDs; the handlers hand access rules SLUGS, so
    // the caller carries the resolved slugs rather than the IDs it came with.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(sessionUser, true);

    expect(caller).toMatchObject({
      userId: "u1",
      actor: { type: "user", id: "u1" },
      roles: ["editor"],
    });
  });

  it("skips role resolution when roles are not needed", async () => {
    const caller = await _requestCallerForTest(sessionUser, false);

    expect(resolveRoleSlugsMock).not.toHaveBeenCalled();
    expect(caller?.userId).toBe("u1");
    // No roles at all, rather than an empty set standing in for "none".
    expect(caller).not.toHaveProperty("roles");
  });

  it("carries an empty role set when the user has none", async () => {
    // Resolved to nothing is still resolved: the caller says so with an empty
    // set, which the handlers read as no roles.
    resolveRoleSlugsMock.mockResolvedValue([]);

    const caller = await _requestCallerForTest(sessionUser, true);

    expect(caller?.roles).toEqual([]);
  });

  it("attributes an API-key request to the key, acting for its owner", async () => {
    // A write records the key itself as its actor, not silently the user
    // that owns the key.
    const caller = await _requestCallerForTest(
      { ...sessionUser, authMethod: "api-key", apiKeyId: "key-1" },
      false
    );

    expect(caller).toMatchObject({
      userId: "u1",
      actor: { type: "apiKey", id: "key-1" },
    });
  });

  it("carries verified claims through", async () => {
    // A stored `custom` rule may decide on a claim the framework knows nothing
    // about. Rebuilding the caller from the canonical fields alone leaves such a
    // rule reading `undefined` over HTTP while it works through the Direct API,
    // so an absence-tolerant rule admits the caller it was written to refuse.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(
      { ...sessionUser, claims: { tenantId: "blocked" } },
      true
    );

    expect(caller?.claims).toEqual({ tenantId: "blocked" });
  });

  it("carries no claims when the caller has none", async () => {
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(sessionUser, true);

    expect(caller).not.toHaveProperty("claims");
  });

  it("is frozen, so no handler can rewrite who the request is", async () => {
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(
      { ...sessionUser, claims: { tenantId: "acme" } },
      true
    );

    expect(Object.isFrozen(caller)).toBe(true);
    expect(Object.isFrozen(caller?.actor)).toBe(true);
    expect(Object.isFrozen(caller?.roles)).toBe(true);
    expect(Object.isFrozen(caller?.claims)).toBe(true);
  });

  it("is no one when there is no authorized user", async () => {
    const caller = await _requestCallerForTest(undefined, true);

    expect(caller).toBeUndefined();
    expect(resolveRoleSlugsMock).not.toHaveBeenCalled();
  });
});

/**
 * The reserved identity param names, which `parseRestRoute` fills from the
 * query string like any other key. Identity no longer travels in them, so a
 * client-supplied copy is dropped before dispatch and nothing can read it.
 */
describe("stripReservedIdentityParams", () => {
  it("drops every reserved identity param a client sent, and keeps the rest", () => {
    // Attacker-supplied copies of what used to be server-authored identity.
    const routeParams: Record<string, string> = {
      collectionName: "posts",
      page: "2",
      _authenticatedUserId: "attacker",
      _authenticatedUserName: "Attacker",
      _authenticatedUserEmail: "attacker@example.com",
      _authenticatedUserRoles: JSON.stringify(["admin"]),
      _authenticatedActorType: "system",
      _authenticatedActorId: "forged",
      _authenticatedPermissions: JSON.stringify(["delete-posts"]),
      _authenticatedClaims: JSON.stringify({ tenantId: "acme" }),
    };

    _stripReservedIdentityParamsForTest(routeParams);

    expect(routeParams).toEqual({ collectionName: "posts", page: "2" });
  });

  it("tolerates a route with no params", () => {
    expect(() => _stripReservedIdentityParamsForTest(undefined)).not.toThrow();
  });

  it("leaves the dispatcher reading the authenticated caller, never a forged param", async () => {
    // The order the route handler runs them in: strip, then build the caller.
    // The user a handler builds comes from the caller alone, so the injected
    // id, roles and claims are nowhere in it.
    vi.mocked(resolveRoleSlugs).mockResolvedValue(["editor"]);
    const routeParams: Record<string, string> = {
      collectionName: "posts",
      _authenticatedUserId: "attacker",
      _authenticatedUserRoles: JSON.stringify(["admin"]),
      _authenticatedClaims: JSON.stringify({ tenantId: "acme" }),
    };

    _stripReservedIdentityParamsForTest(routeParams);
    const caller = await _requestCallerForTest(
      {
        userId: "u1",
        roles: ["role-id-1"],
        permissions: [],
        authMethod: "session",
        claims: { tenantId: "blocked" },
      },
      true
    );
    const user = runWithRequestCaller(caller, () => readAuthenticatedUser());

    expect(routeParams).toEqual({ collectionName: "posts" });
    expect(user).toMatchObject({
      id: "u1",
      roles: ["editor"],
      tenantId: "blocked",
    });
  });
});

/**
 * The role-resolution decision, tested apart from the caller it shapes.
 *
 * The suite above supplies `needsRoles` directly, so it can only prove that
 * building the caller honors the flag — never that a given request computes it correctly.
 * Any service or method whose access check reads roles has to be listed in the
 * decision, and a method missing from it fails silently: roles are simply absent
 * downstream, and a role-based rule then denies a caller who should be allowed.
 */
describe("needsResolvedRoles", () => {
  const resolveRoleSlugsMock = vi.mocked(resolveRoleSlugs);
  const sessionUser = {
    userId: "u1",
    roles: ["role-id-1"],
    permissions: [],
    authMethod: "session" as const,
  };

  it("resolves roles for the entry reads that evaluate stored read rules", () => {
    // These forward the caller into the query service, which evaluates the
    // collection's stored read rules (role-based matching and the super-admin
    // bypass) against the forwarded role set.
    for (const method of ["listEntries", "getEntry", "countEntries"]) {
      expect(_needsResolvedRolesForTest("collections", method, "GET")).toBe(
        true
      );
    }
  });

  it("resolves roles for where a field group is used, and the list's counts", () => {
    // Both name only the collections and Singles the reader may read, by the
    // read decision a role-based rule needs the resolved slugs for: without
    // them, an owner a role admits is left out and the field group looks
    // used less, or not at all.
    for (const method of ["listComponents", "getComponentUsedBy"]) {
      expect(_needsResolvedRolesForTest("field-groups", method, "GET")).toBe(
        true
      );
    }
  });

  it("resolves roles for the Single document read", () => {
    // Singles evaluate their stored read rule against the caller too, so a
    // role-based rule needs the resolved slugs the same way entry reads do.
    expect(
      _needsResolvedRolesForTest("singles", "getSingleDocument", "GET")
    ).toBe(true);
  });

  it("resolves roles for version reads", () => {
    for (const method of [
      "listEntryVersions",
      "getEntryVersion",
      "listSingleVersions",
      "getSingleVersion",
    ]) {
      const service = method.includes("Single") ? "singles" : "collections";
      expect(_needsResolvedRolesForTest(service, method, "GET")).toBe(true);
    }
  });

  it("resolves roles for collection and single mutations", () => {
    expect(
      _needsResolvedRolesForTest("collections", "createEntry", "POST")
    ).toBe(true);
    expect(
      _needsResolvedRolesForTest("collections", "deleteEntry", "DELETE")
    ).toBe(true);
    expect(_needsResolvedRolesForTest("singles", "updateSingle", "PATCH")).toBe(
      true
    );
  });

  it("resolves roles for the preview of a publish of every language, as for the publish", () => {
    // The preview runs the publish's own gate, whose rules match roles; a GET
    // would otherwise skip the lookup and arrive holding none.
    expect(
      _needsResolvedRolesForTest(
        "singles",
        "previewPublishAllSingleLocales",
        "GET"
      )
    ).toBe(true);
    expect(
      _needsResolvedRolesForTest("singles", "publishAllSingleLocales", "POST")
    ).toBe(true);
    expect(
      _needsResolvedRolesForTest(
        "collections",
        "previewPublishAllLocales",
        "GET"
      )
    ).toBe(true);
  });

  it("resolves roles for reading a translated field's source, as for reading its document", () => {
    expect(
      _needsResolvedRolesForTest("collections", "getEntrySourceChange", "GET")
    ).toBe(true);
    expect(
      _needsResolvedRolesForTest("singles", "getSingleSourceChange", "GET")
    ).toBe(true);
  });

  it("resolves roles for reading a document's units of translation, as for reading the document", () => {
    expect(
      _needsResolvedRolesForTest(
        "collections",
        "getEntryTranslationUnits",
        "GET"
      )
    ).toBe(true);
    expect(
      _needsResolvedRolesForTest("singles", "getSingleTranslationUnits", "GET")
    ).toBe(true);
  });

  it("skips the lookup for reads that consume no roles", () => {
    // A permissions query on every one of these would be paid for nothing.
    expect(_needsResolvedRolesForTest("media", "listMedia", "GET")).toBe(false);
    expect(_needsResolvedRolesForTest("singles", "getSingle", "GET")).toBe(
      false
    );
    expect(_needsResolvedRolesForTest("users", "listUsers", "GET")).toBe(false);
    // A collection preflight carries no access decision of its own.
    expect(
      _needsResolvedRolesForTest("collections", "listMeta", "OPTIONS")
    ).toBe(false);
  });

  it("carries the caller's roles all the way to the dispatcher for an entry read", async () => {
    // The full chain the entry reads depend on: decide, build the caller, then
    // read it in the handler. Asserting only the first or last link lets a
    // break in the middle pass.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(
      sessionUser,
      _needsResolvedRolesForTest("collections", "listEntries", "GET")
    );

    const user = runWithRequestCaller(caller, () => readAuthenticatedUser());
    expect(user).toMatchObject({ id: "u1", roles: ["editor"], role: "editor" });
  });

  it("carries the caller's own claims the same way", async () => {
    // Same chain, for a claim the framework does not define. Asserting the
    // caller alone would not catch the handler's read dropping it again.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(
      { ...sessionUser, claims: { tenantId: "acme", plan: "pro" } },
      _needsResolvedRolesForTest("collections", "listEntries", "GET")
    );

    const user = runWithRequestCaller(caller, () => readAuthenticatedUser());
    expect(user).toMatchObject({ id: "u1", tenantId: "acme", plan: "pro" });
  });

  it("does not let a claim override the authenticated identity", async () => {
    // The claims are verified, but they are still the token's account of
    // itself: a token restating `id` or `roles` must not be able to displace
    // what the route actually authenticated.
    resolveRoleSlugsMock.mockResolvedValue(["editor"]);

    const caller = await _requestCallerForTest(
      { ...sessionUser, claims: { id: "someone-else", roles: ["admin"] } },
      true
    );

    const user = runWithRequestCaller(caller, () => readAuthenticatedUser());
    expect(user).toMatchObject({ id: "u1", roles: ["editor"] });
  });
});
