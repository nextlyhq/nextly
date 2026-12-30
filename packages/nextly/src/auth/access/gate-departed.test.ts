/**
 * The collection gate's answer about a departed plugin's collection, where
 * the registry says so, cannot be read, or is asked of by a visitor.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  callerMay,
  resetCallerAccess,
} from "../../domains/collections/__tests__/collection-test-helpers";

import {
  collectionGateVerdict,
  type CollectionQuestion,
} from "./gate-adapters";

/** What the registry answers for the slug asked, or that it fails. */
const registry = vi.hoisted(() => ({
  answer: { plugin: "@acme/shop" } as
    | { plugin: string }
    | "kept"
    | "absent"
    | Error,
}));

vi.mock(
  "../../domains/dynamic-collections/services/removed-from-code-writes",
  async importOriginal => ({
    ...(await importOriginal<object>()),
    departureOf: () =>
      registry.answer instanceof Error
        ? Promise.reject(registry.answer)
        : Promise.resolve(registry.answer),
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

beforeEach(() => {
  resetCallerAccess();
  registry.answer = { plugin: "@acme/shop" };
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
