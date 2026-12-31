/**
 * The gates' answer about a departed plugin's collection or Single, where the
 * registry says so, cannot be read, or is asked of by a visitor, and where a
 * live entity of the other kind holds the slug.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  callerMay,
  resetCallerAccess,
} from "../../domains/collections/__tests__/collection-test-helpers";

import type { AccessTarget } from "./decide";
import {
  collectionGateVerdict,
  routeEntityGateVerdict,
  singleGateVerdict,
  type CollectionQuestion,
} from "./gate-adapters";
import { schemaListed } from "./route-gate-adapters";

type Departure = { plugin: string } | "kept" | "absent" | Error;

/**
 * What the registry answers for the slug asked, or that it fails: `answer`
 * for either kind, unless `byKind` names the kind asked.
 */
const registry = vi.hoisted(() => ({
  answer: { plugin: "@acme/shop" } as Departure,
  byKind: {} as Partial<Record<"collection" | "single", Departure>>,
}));

vi.mock(
  "../../domains/dynamic-collections/services/removed-from-code-writes",
  async importOriginal => ({
    ...(await importOriginal<object>()),
    departureOf: (kind: "collection" | "single") => {
      const answer = registry.byKind[kind] ?? registry.answer;
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    },
    // The registered target's own departure, read the same way.
    departedPluginOf: (kind: "collection" | "single") => {
      const answer = registry.byKind[kind] ?? registry.answer;
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(typeof answer === "object" ? answer.plugin : null);
    },
  })
);

vi.mock("./resolve-actor", async importOriginal => {
  const fake = await import(
    "../../domains/collections/__tests__/collection-test-helpers"
  );
  const { visitorActor } = await import("./actor");
  return {
    ...(await importOriginal<object>()),
    actorForUser: fake.fakeActorForUser,
    actorForVisitor: async () =>
      visitorActor([{ slug: "read-posts", action: "read", resource: "posts" }]),
    userHoldsPermission: fake.fakeUserHoldsPermission,
    userIsSuperAdmin: fake.fakeUserIsSuperAdmin,
  };
});

/** A read of `posts`, which registers no rules: its plugin's left with it. */
function asked(fields: Partial<CollectionQuestion>): CollectionQuestion {
  return {
    slug: "posts",
    action: "read",
    principal: null,
    rules: { getRegisteredTarget: () => undefined },
    permissionWithoutService: () => Promise.resolve(true),
    ...fields,
  };
}

/** The rules registering `target` under its slug, a live entity. */
const registering = (target: AccessTarget) => ({
  getRegisteredTarget: (slug: string) =>
    slug === target.slug ? target : undefined,
});

beforeEach(() => {
  resetCallerAccess();
  registry.answer = { plugin: "@acme/shop" };
  registry.byKind = {};
});

describe("the gate about a departed plugin's collection", () => {
  it("tells a caller holding the read why, in its own code", async () => {
    callerMay("read");
    const verdict = await collectionGateVerdict(asked({ user: { id: "u1" } }));
    expect(verdict).toMatchObject({
      allowed: false,
      refusal: "removed-with-plugin",
      error: { code: "ENTITY_REMOVED_FROM_CODE" },
    });
  });

  it("asks a visitor to sign in, as for any collection the Public role does not open", async () => {
    expect(await collectionGateVerdict(asked({}))).toEqual({
      allowed: false,
      refusal: "unauthenticated",
    });
  });

  it("answers a registry it cannot read as access it cannot read, not by throwing", async () => {
    const failure = new Error("registry unreadable");
    registry.answer = failure;
    expect(await collectionGateVerdict(asked({ user: { id: "u1" } }))).toEqual({
      allowed: false,
      refusal: "failed",
      error: failure,
    });
  });
});

describe("the gates about a departed plugin's Single", () => {
  it("asks a visitor to sign in, as for any Single the Public role does not open", async () => {
    expect(await singleGateVerdict(asked({}))).toEqual({
      allowed: false,
      refusal: "unauthenticated",
    });
  });

  it("names the Single in the refusal where the route's gate found one", async () => {
    callerMay("read");
    registry.byKind = { collection: "absent" };
    const verdict = await routeEntityGateVerdict(asked({ user: { id: "u1" } }));
    expect(verdict).toMatchObject({
      refusal: "removed-with-plugin",
      error: { publicData: { kind: "single", slug: "posts" } },
    });
  });
});

describe("a kind the registry holds none of", () => {
  it("refuses a Single's read of a slug only a departed collection holds", async () => {
    callerMay("read");
    registry.byKind = { single: "absent" };
    const verdict = await singleGateVerdict(asked({ user: { id: "u1" } }));
    expect(verdict).toMatchObject({
      refusal: "removed-with-plugin",
      error: { publicData: { kind: "collection", slug: "posts" } },
    });
  });
});

describe("a slug a live entity of the other kind holds", () => {
  const liveCollection: AccessTarget = {
    kind: "collection",
    slug: "posts",
    access: { read: () => true },
  };
  const liveSingle: AccessTarget = {
    kind: "single",
    slug: "posts",
    access: { read: () => true },
  };

  it("refuses a read of the departed Single, though a live collection holds its slug", async () => {
    callerMay("read");
    registry.byKind = { collection: "kept" };
    const verdict = await singleGateVerdict(
      asked({ user: { id: "u1" }, rules: registering(liveCollection) })
    );
    expect(verdict).toMatchObject({
      refusal: "removed-with-plugin",
      error: { publicData: { kind: "single" } },
    });
  });

  it("refuses a read of the departed collection, though a live Single holds its slug", async () => {
    callerMay("read");
    registry.byKind = { single: "kept" };
    const verdict = await collectionGateVerdict(
      asked({ user: { id: "u1" }, rules: registering(liveSingle) })
    );
    expect(verdict).toMatchObject({
      refusal: "removed-with-plugin",
      error: { publicData: { kind: "collection" } },
    });
  });

  it("leaves the departed collection out of the schema list, though a live Single holds its slug", async () => {
    const grants = [{ slug: "read-posts", action: "read", resource: "posts" }];
    const listOfKey = () =>
      schemaListed(
        {
          userId: "owner-1",
          permissions: grants.map(each => each.slug),
          grants,
          roles: [],
          authMethod: "api-key",
        },
        [{ slug: "posts" }],
        registering(liveSingle)
      );
    registry.byKind = { single: "kept" };
    expect(await listOfKey()).toEqual([]);
    // The read it holds lists the collection once its plugin is declared.
    registry.byKind = { single: "kept", collection: "kept" };
    expect((await listOfKey()).map(each => each.slug)).toEqual(["posts"]);
  });

  it("judges the live entity at the route's gate, which cannot tell the kind", async () => {
    callerMay("read");
    registry.byKind = { single: "kept" };
    const verdict = await routeEntityGateVerdict(
      asked({ user: { id: "u1" }, rules: registering(liveSingle) })
    );
    expect(verdict).not.toMatchObject({ refusal: "removed-with-plugin" });
  });
});
