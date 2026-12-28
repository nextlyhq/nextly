/**
 * Which key a call is made with when it names a person and passes no key.
 */
import { describe, expect, it, vi } from "vitest";

import { grantsNamed } from "./__tests__/helpers/grants-named";
import { makePrincipal } from "../plugins/principals/principal";

import {
  apiKeyScope,
  apiKeyScopeFrom,
  keyOfScope,
  narrowScope,
} from "./authenticated-scope";
import { requestsKeyOf, runWithCallerScope } from "./caller-scope";
import { runAsPrincipal } from "./principal-scope";

const grants = grantsNamed(["read-posts", "create-posts"]);
const key = apiKeyScopeFrom({ grants, userId: "owner-1", apiKeyId: "key-1" });

describe("whose key a scope is", () => {
  it("is the person's the key was authenticated for", () => {
    expect(keyOfScope(key)).toEqual({ ownerId: "owner-1", keyId: "key-1" });
  });

  it("stays so for a narrowed scope", () => {
    const narrowed = narrowScope(key, grant => grant.action === "read");
    expect(narrowed.permissions).toEqual(["read-posts"]);
    expect(keyOfScope(narrowed)).toEqual(keyOfScope(key));
  });

  it("is unknown for a scope built or copied by hand", () => {
    expect(keyOfScope(apiKeyScope(grants))).toBeUndefined();
    expect(keyOfScope({ ...key })).toBeUndefined();
    expect(keyOfScope(undefined)).toBeUndefined();
  });
});

describe("where the package is loaded twice", () => {
  it("knows in one copy whose key the other authenticated", async () => {
    vi.resetModules();
    const other = await import("./caller-scope");
    const { apiKeyScopeFrom: fromOther } = await import(
      "./authenticated-scope"
    );
    expect(fromOther).not.toBe(apiKeyScopeFrom);
    expect(runWithCallerScope(key, () => other.requestsKeyOf("owner-1"))).toBe(
      key
    );
  });
});

describe("the key a call naming a person is made with", () => {
  const inside = <T>(work: () => T) => runWithCallerScope(key, work);

  it("is the request's, for its owner", () => {
    expect(inside(() => requestsKeyOf("owner-1"))).toBe(key);
  });

  it("is a narrowed one, where the request runs under that", () => {
    const narrowed = narrowScope(key, grant => grant.action === "read");
    expect(runWithCallerScope(narrowed, () => requestsKeyOf("owner-1"))).toBe(
      narrowed
    );
  });

  it("is refused for somebody else", () => {
    expect(() => inside(() => requestsKeyOf("person-2"))).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" })
    );
  });

  it("is refused under a scope that does not say whose it is", () => {
    expect(() =>
      runWithCallerScope(apiKeyScope(grants), () => requestsKeyOf("owner-1"))
    ).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  });

  it("is none for a call that names nobody", () => {
    expect(inside(() => requestsKeyOf(undefined))).toBeUndefined();
    expect(inside(() => requestsKeyOf(null))).toBeUndefined();
    expect(inside(() => requestsKeyOf(""))).toBeUndefined();
  });

  it("is none where no key made the request", () => {
    expect(requestsKeyOf("owner-1")).toBeUndefined();
    expect(
      runWithCallerScope(undefined, () => requestsKeyOf("person-2"))
    ).toBeUndefined();
  });

  it("is none for a plugin-defined person", () => {
    const member = makePrincipal("members:member", "m1", {});
    expect(
      inside(() => runAsPrincipal(member, () => requestsKeyOf("person-2")))
    ).toBeUndefined();
  });
});
