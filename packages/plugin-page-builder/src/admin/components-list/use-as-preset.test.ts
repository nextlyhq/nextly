/**
 * The "Use as" a new component starts with, as the Components list's New
 * menu asks for it in the create form's address: a header or a footer, and
 * nothing for any other value, so an address can never preset a value the
 * field does not offer.
 */
import { describe, expect, it } from "vitest";

import { componentCreateHref, presetUseAsFrom } from "./use-as-preset";

describe("the Use as a new component starts with", () => {
  it("is named in the create form's address", () => {
    expect(componentCreateHref("components")).toBe(
      "/admin/collections/components/create"
    );
    expect(componentCreateHref("components", "header")).toBe(
      "/admin/collections/components/create?use-as=header"
    );
  });

  it("reads a header or a footer back, and nothing else", () => {
    expect(presetUseAsFrom("?use-as=header")).toBe("header");
    expect(presetUseAsFrom("?use-as=footer&x=1")).toBe("footer");
    expect(presetUseAsFrom("?use-as=sidebar")).toBeNull();
    expect(presetUseAsFrom("?use-as=constructor")).toBeNull();
    expect(presetUseAsFrom("")).toBeNull();
  });
});

describe("where the Use as a new component starts with is read", () => {
  it("is the create form alone", () => {
    expect(
      presetUseAsFrom("?use-as=header", "/admin/collections/components/create")
    ).toBe("header");
    expect(
      presetUseAsFrom("?use-as=header", "/admin/collections/components/c1")
    ).toBeNull();
  });
});
