/**
 * Whether a Direct API call carries an acting identity.
 *
 * `DirectAPIConfig.user` is how a caller says who an operation is for — it is
 * required whenever `overrideAccess` is false. Forwarding it is what lets a
 * write through this API be attributed like one through the admin, instead of
 * the audit trail silently covering one supported surface and not the other.
 */

import { describe, expect, it } from "vitest";

import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";
import {
  apiKeyScopeFrom,
  narrowScope,
} from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import { directApiActor, directApiSecurityActor } from "../helpers";

describe("the actor a Direct API call carries", () => {
  it("is the user named on the operation", () => {
    expect(directApiActor({}, { user: { id: "user-1" } })).toEqual({
      type: "user",
      id: "user-1",
    });
  });

  it("falls back to the instance default", () => {
    expect(directApiActor({ user: { id: "default-user" } }, {})).toEqual({
      type: "user",
      id: "default-user",
    });
  });

  it("lets one call act as someone else without reconfiguring the instance", () => {
    // Matches `mergeConfig`: per-operation config wins over the default.
    expect(
      directApiActor(
        { user: { id: "default-user" } },
        { user: { id: "other" } }
      )
    ).toEqual({ type: "user", id: "other" });
  });

  it("is the person a call names, not the instance's key, when the call names no key", () => {
    // The access check reads the call the same way: a user named without a key
    // is that person, not the key the instance was made with. Recording the
    // key would put a write the check judged as a person against the key.
    const key = { actorType: "apiKey" as const, permissions: [] };
    expect(
      directApiActor(
        { user: { id: "owner" }, actor: key },
        { user: { id: "other" } }
      )
    ).toEqual({ type: "user", id: "other" });
  });

  it("keeps the instance's key when the call names nobody", () => {
    const key = { actorType: "apiKey" as const, permissions: [] };
    expect(directApiActor({ user: { id: "owner" }, actor: key }, {})).toEqual({
      type: "apiKey",
    });
  });

  describe("for a key authentication made", () => {
    const key = apiKeyScopeFrom({
      grants: grantsNamed(["read-posts", "create-posts"]),
      apiKeyId: "key-1",
      userId: "owner",
    });
    const user = { id: "owner" };
    const recorded = (defaults: object, args: object) => [
      directApiActor(defaults, args),
      directApiSecurityActor(defaults, args),
    ];
    const byKey = [
      { type: "apiKey", id: "key-1" },
      { userId: "owner", actor: { type: "apiKey", id: "key-1" } },
    ];

    it("is that key, by its id, whether the call or the request names it", () => {
      expect(recorded({}, { user, actor: key })).toEqual(byKey);
      expect(runWithCallerScope(key, () => recorded({}, { user }))).toEqual(
        byKey
      );
    });

    it("is that key for a narrowed scope too", () => {
      const narrowed = narrowScope(key, grant => grant.action === "read");
      expect(recorded({}, { user, actor: narrowed })).toEqual(byKey);
    });

    it("is the instance's key for a call that forwards an actor it has none for", () => {
      for (const actor of [undefined, null]) {
        expect(recorded({ user, actor: key }, { actor })).toEqual(byKey);
      }
    });

    it("is the request's key for a call whose actor is no key", () => {
      const actor = { actorType: "user", permissions: [] };
      expect(
        runWithCallerScope(key, () => recorded({}, { user, actor }))
      ).toEqual(byKey);
    });
  });

  it("is absent when nobody is named", () => {
    // Absent means absent. A call naming nobody records nothing, rather than
    // attributing a credential change to a placeholder identity.
    expect(directApiActor({}, {})).toBeUndefined();
  });

  it("is absent when the user carries no id", () => {
    // The control for the guard: a `user` present but unidentifiable is still
    // nobody, and an entry keyed on an empty id would be worse than none.
    expect(directApiActor({}, { user: { id: "" } })).toBeUndefined();
  });
});
