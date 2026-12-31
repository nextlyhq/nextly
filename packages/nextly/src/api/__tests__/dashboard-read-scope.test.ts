/**
 * The dashboard's read scope must be the ACCESS LAYER's answer, not a re-read
 * of the permission table's slugs.
 *
 * `api/dashboard.test.ts` covers the SHAPE of the scope — that a write grant
 * confers no visibility, that an empty grant stays empty, that an API key is
 * judged on its own stamped scope. Every one of those assertions is satisfied
 * by a resolver that only ever looks at permission slugs, which is what this
 * file exists to disprove.
 *
 * A collection may narrow its grant in code:
 *
 *     defineCollection({ slug: "posts", access: { read: ctx => ... } })
 *
 * `checkAccess` asks that rule after the stored grant, so a slug-only resolver
 * answers a different question from the one the row read answers: a rule that
 * REFUSES a collection the caller holds `posts:read` for made `/stats` disclose
 * that collection's count and `/activity` disclose its entry titles, user names
 * and emails, while `GET /api/collections/posts` correctly returned 403.
 *
 * These tests therefore drive a REAL `RBACAccessControlService` with real
 * registered access rules, and stub only the database reads underneath it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { containerGet, containerHas, getStats, getRecentActivity } = vi.hoisted(
  () => ({
    containerGet: vi.fn(),
    containerHas: vi.fn(),
    getStats: vi.fn(),
    getRecentActivity: vi.fn(),
  })
);

// `api/dashboard` reads the container through `../di`, which re-exports it from
// `../di/container` — the same specifier `auth/entity-read-access` imports. One
// mock therefore serves both, and it has to: a resolver that consulted a
// DIFFERENT container from the one the RBAC service is registered in would
// silently deny everything and still look like a working scope.
vi.mock("../../di/container", () => ({
  container: { get: containerGet, has: containerHas },
}));

vi.mock("../../auth/middleware", () => ({
  requireAuthentication: vi.fn(),
  isErrorResponse: vi.fn(() => false),
  // The summary's admin counts are decided through these. This file is about
  // the read SCOPE, so they only need to answer; which counts a caller is
  // given is `services/dashboard/__tests__/admin-counts.test.ts`'s question.
  authorizeCaller: vi.fn(async () => ({ statusCode: 403, error: "Forbidden" })),
  authorizeCallerForAny: vi.fn(async () => ({
    statusCode: 403,
    error: "Forbidden",
  })),
}));

vi.mock("../../auth/middleware/to-nextly-error", () => ({
  toNextlyAuthError: vi.fn((e: unknown) => new Error(String(e))),
}));

vi.mock("../../init", () => ({
  getCachedNextly: vi.fn().mockResolvedValue(undefined),
}));

// The database underneath the access layer. `RBACAccessControlService` calls
// these directly, so stubbing them is what makes a real service runnable in a
// unit test — the registered code rules above them are NOT stubbed, because
// they are the subject.
// Derived from the real module, not a closed literal: this file does not use
// the rest of it, but something in the graph it loads does, and a literal
// answers `undefined` for every export it omits. Written as a literal it broke
// on a change to the plugin facade that has nothing to do with the dashboard.
vi.mock("../../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<typeof import("../../services/lib/permissions")>()),
  isSuperAdmin: vi.fn(),
  hasPermission: vi.fn(),
  listEffectivePermissions: vi.fn(),
  listEffectiveGrants: vi.fn(),
  listRoleSlugsForUser: vi.fn(),
  resolveRoleSlugs: vi.fn(),
}));

import { grant } from "../../auth/access/__tests__/gate-answer-fixtures";
import { clearDeclaredTargets } from "../../auth/access/declared-rules";
import { requireAuthentication } from "../../auth/middleware";
import { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import {
  SETTINGS_ACTIVITY_NAMESPACES,
  settingsNamespaceReadWith,
} from "../../domains/audit/settings-activity-namespaces";
import { EMAIL_PROVIDER_ACTIVITY_COLLECTION } from "../../domains/email/provider-activity";
import { EMAIL_TEMPLATE_ACTIVITY_COLLECTION } from "../../domains/email/template-activity";
import {
  hasPermission,
  isSuperAdmin,
  listEffectiveGrants,
  listEffectivePermissions,
  listRoleSlugsForUser,
  resolveRoleSlugs,
} from "../../services/lib/permissions";
import { getDashboardActivity, getDashboardStats } from "../dashboard";
import { grantsNamed } from "../../auth/__tests__/helpers/grants-named";

const asMock = (fn: unknown): ReturnType<typeof vi.fn> =>
  fn as ReturnType<typeof vi.fn>;

/** Two collections and one single, standing in for a real registry. */
const COLLECTIONS = ["posts", "pages"];
const SINGLES = ["site-settings"];
/** Every resource the dashboard offers for a decision. */
const CANDIDATES = [
  ...COLLECTIONS,
  ...SINGLES,
  ...SETTINGS_ACTIVITY_NAMESPACES,
];

let rbac: RBACAccessControlService;

function scopeOf(spy: ReturnType<typeof vi.fn>): Set<string> {
  const arg = spy.mock.calls[0]?.[0] as {
    scope: { kind: string; resources?: Set<string> };
  };
  expect(arg.scope.kind).toBe("some");
  return arg.scope.resources as Set<string>;
}

beforeEach(() => {
  vi.clearAllMocks();
  rbac = new RBACAccessControlService();
  // The service writes each rule through to the declared rules, which outlive
  // it: forget the last test's, as a re-sync does.
  clearDeclaredTargets();

  // 🔴 `has` must agree with what `get` resolves. A real container answers both
  // from one registration map, so a harness reporting `has: false` for a service
  // its `get` returns is a container that cannot exist -- and code that asks
  // `has` before `get` (to tell an ABSENT registry from one that failed to
  // construct) then reads this install as having no content at all.
  const resolvable = new Set([
    "rbacAccessControlService",
    "collectionRegistryService",
    "singleRegistryService",
    "dashboardService",
    "activityLogService",
  ]);
  containerHas.mockImplementation((name: string) => resolvable.has(name));
  containerGet.mockImplementation((name: string) => {
    switch (name) {
      case "rbacAccessControlService":
        return rbac;
      case "collectionRegistryService":
        return { getAllSlugs: vi.fn().mockResolvedValue(COLLECTIONS) };
      case "singleRegistryService":
        return { getAllSlugs: vi.fn().mockResolvedValue(SINGLES) };
      case "dashboardService":
        return { getStats };
      case "activityLogService":
        return { getRecentActivity };
      default:
        throw new Error(`unexpected container.get("${name}")`);
    }
  });

  getStats.mockResolvedValue({});
  getRecentActivity.mockResolvedValue({
    activities: [],
    total: 0,
    hasMore: false,
  });

  // An ordinary editor, holding every stored read grant there is. The stored
  // grants are deliberately PERMISSIVE so that anything this scope excludes was
  // excluded by a code-defined rule and by nothing else.
  asMock(requireAuthentication).mockResolvedValue({
    userId: "alice",
    authMethod: "session",
    permissions: [],
    roles: ["role-7"],
  });
  asMock(isSuperAdmin).mockResolvedValue(false);
  asMock(hasPermission).mockResolvedValue(true);
  asMock(listEffectivePermissions).mockResolvedValue([
    "posts:read",
    "pages:read",
    "site-settings:read",
  ]);
  // The caller's role slugs and grant rows, which the decision reads, follow
  // `isSuperAdmin` and `hasPermission`, as one database answers all four: a
  // test that changes either stub changes the caller everywhere.
  asMock(listRoleSlugsForUser).mockImplementation(async (userId: string) =>
    (await isSuperAdmin(userId)) ? ["super-admin"] : ["editor"]
  );
  asMock(listEffectiveGrants).mockImplementation(async (userId: string) => {
    const held = await Promise.all(
      CANDIDATES.map(async resource =>
        (await hasPermission(userId, "read", resource)) ? [resource] : []
      )
    );
    return held.flat().map(resource => grant("read", resource));
  });
  asMock(resolveRoleSlugs).mockResolvedValue(["editor"]);
});

describe("a code-defined access.read rule bounds the dashboard scope", () => {
  it("excludes a collection the rule REFUSES, though the caller holds its read grant", async () => {
    // The finding, exactly: `posts` is readable only by an auditor, Alice is an
    // editor, and the permissions table still carries `posts:read` for her
    // role. `GET /api/collections/posts` answers 403; `/stats` must agree.
    rbac.registerCollectionAccess("posts", {
      read: ctx => ctx.roles.includes("auditor"),
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has("posts")).toBe(false);
  });

  it("keeps a collection the rule ALLOWS — the resolver must not just drop everything guarded", async () => {
    // The positive control. Without it, an implementation that excluded every
    // collection carrying any code rule would satisfy the assertion above.
    rbac.registerCollectionAccess("posts", {
      read: ctx => ctx.roles.includes("editor"),
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has("posts")).toBe(true);
  });

  it("honours a boolean `read: false` the same way", async () => {
    rbac.registerCollectionAccess("pages", { read: false });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    const scope = scopeOf(getStats);
    expect(scope.has("pages")).toBe(false);
    expect(scope.has("posts")).toBe(true);
  });

  it("leaves out a collection allowed ONLY in code, with no stored grant at all", async () => {
    // A code rule only narrows the read permission, so a `read` rule that
    // allows cannot put a collection in scope for a caller without the grant.
    asMock(hasPermission).mockResolvedValue(false);
    asMock(listEffectivePermissions).mockResolvedValue([]);
    rbac.registerCollectionAccess("posts", { read: true });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    const scope = scopeOf(getStats);
    expect(scope.has("posts")).toBe(false);
    // `pages` has no rule and no grant, so it must still be refused.
    expect(scope.has("pages")).toBe(false);
  });

  it("keeps a collection whose code rule allows a caller holding the grant", async () => {
    // The control: the refusal above is the missing grant's.
    asMock(hasPermission).mockResolvedValue(true);
    rbac.registerCollectionAccess("posts", { read: true });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has("posts")).toBe(true);
  });

  it("applies the same rule to a SINGLE", async () => {
    // `getRegisteredAccess` reads the collection and single maps alike, so a
    // single resolves its own rules with no branch in the resolver.
    rbac.registerSingleAccess("site-settings", { read: false });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has("site-settings")).toBe(false);
  });

  it("bounds /activity by the same decision", async () => {
    // The endpoint that discloses entryTitle, userName and userEmail.
    rbac.registerCollectionAccess("posts", { read: false });

    await getDashboardActivity(new Request("http://x/api/dashboard/activity"));

    expect(scopeOf(getRecentActivity).has("posts")).toBe(false);
  });
});

describe("the resolver no longer parses permission slugs", () => {
  it("does not consult listEffectivePermissions at all", async () => {
    // The decision reaches the stored grants through `listEffectiveGrants`,
    // whose rows each name their resource. `listEffectivePermissions` was the
    // slug-parsing path's own source, and the access layer uses it only to
    // build the context a code rule reads — never registered here, so it must
    // go unused.
    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(listEffectivePermissions).not.toHaveBeenCalled();
    expect(listEffectiveGrants).toHaveBeenCalled();
  });

  it("keeps a hyphenated resource name whole without splitting anything", async () => {
    // `read-site-settings` names `site-settings`. The old api-key branch had to
    // strip the prefix by LENGTH to avoid yielding `site`; asking the access
    // layer removes the parser and the subtlety together.
    asMock(requireAuthentication).mockResolvedValue({
      userId: "owner-1",
      authMethod: "api-key",
      permissions: ["read-site-settings"],
      grants: grantsNamed(["read-site-settings"]),
      roles: ["viewer"],
    });
    asMock(resolveRoleSlugs).mockResolvedValue(["viewer"]);
    // The owner is a super-admin. A key exists to carry LESS reach than that.
    asMock(isSuperAdmin).mockResolvedValue(true);

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    // The two settings namespaces are offered too and refused: the key holds
    // no `read-email-providers` / `read-email-templates` grant.
    expect(scopeOf(getStats)).toEqual(new Set(["site-settings"]));
  });

  it("still refuses an API key's slug when a code rule denies it", async () => {
    asMock(requireAuthentication).mockResolvedValue({
      userId: "owner-1",
      authMethod: "api-key",
      permissions: ["read-posts", "read-pages"],
      grants: grantsNamed(["read-posts", "read-pages"]),
      roles: ["viewer"],
    });
    asMock(resolveRoleSlugs).mockResolvedValue(["viewer"]);
    rbac.registerCollectionAccess("posts", {
      read: ctx => ctx.roles.includes("auditor"),
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats)).toEqual(new Set(["pages"]));
  });
});

describe("a super-admin session", () => {
  it("is granted every registered entity, by the access layer's own bypass", async () => {
    // The decision admits a super-admin before it reads any rule, so the
    // resolver needs no super-admin branch of its own.
    asMock(isSuperAdmin).mockResolvedValue(true);
    asMock(hasPermission).mockResolvedValue(false);
    rbac.registerCollectionAccess("posts", { read: false });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats)).toEqual(
      new Set([
        "posts",
        "pages",
        "site-settings",
        ...SETTINGS_ACTIVITY_NAMESPACES,
      ])
    );
  });
});

describe("the resolver fails closed", () => {
  it("contributes no CONTENT entity when the registries cannot be reached", async () => {
    // A degraded container must not widen the scope. The registries supply the
    // collections and singles, so an unreachable registry costs exactly those;
    // the settings namespaces are a compiled-in list rather than a registry
    // read, so they still get a verdict and this caller holds their grants.
    // An implementation that answered `all` on a registry error -- or that
    // threw -- fails here.
    containerGet.mockImplementation((name: string) => {
      if (name === "dashboardService") return { getStats };
      if (name === "rbacAccessControlService") return rbac;
      throw new Error("registry unavailable");
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    // Every namespace whose stated permission this caller holds: all but the
    // ones owners alone read, which a grant does not open.
    expect(scopeOf(getStats)).toEqual(
      new Set(
        SETTINGS_ACTIVITY_NAMESPACES.filter(
          namespace => settingsNamespaceReadWith(namespace) !== null
        )
      )
    );
  });

  it("admits nothing at all when the caller can be granted nothing", async () => {
    asMock(hasPermission).mockResolvedValue(false);
    containerGet.mockImplementation((name: string) => {
      if (name === "dashboardService") return { getStats };
      if (name === "rbacAccessControlService") return rbac;
      throw new Error("registry unavailable");
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats)).toEqual(new Set());
  });
});

/**
 * `activity_log.collection` is WIDER than the content registries.
 *
 * The column is a free string by design (`record-settings-activity`'s own
 * docblock says so), and `recordSettingsActivity` files settings mutations under
 * names that are neither a collection nor a single. Enumerating candidates from
 * the two content registries alone therefore filtered those rows out of
 * `/activity` and out of `recentChanges24h` for EVERY caller, super-admin
 * included -- because the scope became an `IN (...)` over a list that never
 * contained them.
 *
 * The failure this closes is not hypothetical. Rotating SMTP credentials writes
 * `collection = "email-providers"` with `changedFields: ["host", "username",
 * "password"]`, on the rows the audit module describes as holding "the
 * credentials that send password-reset mail". That entry vanishing from the feed
 * is a credential-change audit trail nobody can see.
 *
 * The decision procedure was never the problem: `canReadEntity("email-providers")`
 * has a real answer, because `read-email-providers` is a SEEDED permission
 * (resource `email-providers`, action `read`) that `routeHandler` already
 * authorizes the provider list with. Only the candidate list was too narrow.
 */
describe("settings activity namespaces are offered for a decision", () => {
  it("admits `email-providers` for a super-admin", async () => {
    asMock(isSuperAdmin).mockResolvedValue(true);

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has(EMAIL_PROVIDER_ACTIVITY_COLLECTION)).toBe(
      true
    );
  });

  it("admits `email-templates` for a super-admin", async () => {
    asMock(isSuperAdmin).mockResolvedValue(true);

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats).has(EMAIL_TEMPLATE_ACTIVITY_COLLECTION)).toBe(
      true
    );
  });

  it("refuses them for an editor holding no read grant on either", async () => {
    // The positive control for the two above. Widening the candidate list must
    // not widen the ANSWER: an implementation that appended the namespaces
    // unconditionally, rather than offering them to `canReadEntity`, would pass
    // the super-admin cases and fail here.
    asMock(hasPermission).mockImplementation(
      async (_userId: string, _action: string, resource: string) =>
        !SETTINGS_ACTIVITY_NAMESPACES.includes(
          resource as (typeof SETTINGS_ACTIVITY_NAMESPACES)[number]
        )
    );

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    const scope = scopeOf(getStats);
    expect(scope.has(EMAIL_PROVIDER_ACTIVITY_COLLECTION)).toBe(false);
    expect(scope.has(EMAIL_TEMPLATE_ACTIVITY_COLLECTION)).toBe(false);
    // ...while a content collection the same caller DOES hold a grant on stays.
    expect(scope.has("posts")).toBe(true);
  });

  it("admits one and refuses the other -- they are separate resources", async () => {
    // The feed groups by this column precisely so a template edit and a
    // credential change do not read as the same kind of event; the two
    // permissions are seeded separately, so the scope must be able to split
    // them rather than admitting or refusing the pair.
    asMock(hasPermission).mockImplementation(
      async (_userId: string, _action: string, resource: string) =>
        resource !== EMAIL_TEMPLATE_ACTIVITY_COLLECTION
    );

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    const scope = scopeOf(getStats);
    expect(scope.has(EMAIL_PROVIDER_ACTIVITY_COLLECTION)).toBe(true);
    expect(scope.has(EMAIL_TEMPLATE_ACTIVITY_COLLECTION)).toBe(false);
  });

  it("bounds /activity by them too -- that is the endpoint they exist for", async () => {
    asMock(isSuperAdmin).mockResolvedValue(true);

    await getDashboardActivity(new Request("http://x/api/dashboard/activity"));

    expect(
      scopeOf(getRecentActivity).has(EMAIL_PROVIDER_ACTIVITY_COLLECTION)
    ).toBe(true);
  });

  it("still admits nothing when the registries are unreachable", async () => {
    // Fail-closed is preserved: a settings namespace is a CANDIDATE, not a
    // standing grant. It is offered for a decision like everything else, and a
    // caller who can decide nothing gets nothing.
    asMock(hasPermission).mockResolvedValue(false);
    containerGet.mockImplementation((name: string) => {
      if (name === "dashboardService") return { getStats };
      if (name === "rbacAccessControlService") return rbac;
      throw new Error("registry unavailable");
    });

    await getDashboardStats(new Request("http://x/api/dashboard/stats"));

    expect(scopeOf(getStats)).toEqual(new Set());
  });
});
