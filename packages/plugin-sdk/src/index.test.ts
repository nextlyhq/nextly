import { describe, it, expect } from "vitest";
import { definePlugin } from "./index";
import type { PluginDefinition } from "./index";

describe("@nextlyhq/plugin-sdk", () => {
  it("re-exports definePlugin and the contract types", () => {
    const def: PluginDefinition = definePlugin({
      name: "@acme/x",
      version: "1.0.0",
      nextly: "*",
      contributes: { permissions: [{ action: "manage", resource: "x" }] },
    });
    expect(def.name).toBe("@acme/x");
    expect(def.contributes?.permissions?.[0]?.resource).toBe("x");
  });

  it("re-exports NextlyError so a plugin can reject input with a type", async () => {
    // The reason this export exists: a hook throwing a plain Error is
    // indistinguishable from one that crashed, so its message is replaced
    // before the caller sees it. Asserted through the SDK's own entry point,
    // because importing it from core would pass while the stable surface
    // stayed empty.
    const { NextlyError } = await import("./index");
    const error = NextlyError.validation({
      errors: [{ path: "fields", code: "REQUIRED", message: "Required." }],
    });

    expect(NextlyError.is(error)).toBe(true);
    expect(error.publicData).toMatchObject({
      errors: [{ path: "fields", code: "REQUIRED" }],
    });
  });
});

describe("the dashboard widget surface the SDK publishes", () => {
  // A plugin adds a widget one way: `defineWidget`, under
  // `contributes.dashboard`. Asserted through the SDK's own entry point, for
  // the same reason the `NextlyError` case above is: a plugin imports only
  // from here.
  it("publishes defineWidget and no call that adds, changes or removes a widget or a source", async () => {
    const sdk = (await import("./index")) as Record<string, unknown>;
    // The control, in the same read: the module loaded and holds the one door,
    // so the absences below are not an entry point that exports nothing.
    expect(typeof sdk.defineWidget).toBe("function");
    const doors = [
      "registerWidget",
      "overrideWidget",
      "extendWidget",
      "deregisterWidget",
      "registerSource",
    ];
    expect(doors.filter(name => name in sdk)).toEqual([]);
  });

  it("re-exports the vocabularies a source and its query are checked against", async () => {
    // The runtime arrays, not just their types: a plugin picking an op from a
    // list needs the values, and a type-only re-export would compile and then
    // be `undefined` at runtime.
    const sdk = await import("./index");
    expect(sdk.WIDGET_OPS).toContain("count");
    expect(sdk.WIDGET_SOURCE_KINDS).toContain("collection");
    expect(sdk.WIDGET_SOURCE_FIELD_TYPES).toContain("string");
  });
});

describe("the content-type scope the SDK publishes", () => {
  // Through the SDK's own entry point: a plugin imports only from here, and a
  // type-only re-export would compile and then be `undefined` at runtime.
  it("re-exports publicAddressOf and typesWithoutAddress, which a plugin reads addresses through", async () => {
    const sdk = await import("./index");
    expect(typeof sdk.publicAddressOf).toBe("function");
    expect(typeof sdk.typesWithoutAddress).toBe("function");
  });

  it("re-exports publicAddressProblem, the rule a start judges a declared address by", async () => {
    const sdk = await import("./index");
    expect(sdk.publicAddressProblem("/{slug}", "collection", [])).toBeNull();
    expect(sdk.publicAddressProblem(undefined, "collection", [])).toBeNull();
    expect(sdk.publicAddressProblem("/{slug}.html", "collection", [])).toMatch(
      /placeholder must be a whole segment/
    );
  });

  it("re-exports typesReachedBy, which a plugin's extend scope is judged by", async () => {
    const sdk = await import("./index");
    const reached = sdk.typesReachedBy(
      { every: ["collection", "single"], except: ["drafts"] },
      [
        { slug: "posts", kind: "collection" },
        { slug: "drafts", kind: "collection" },
        { slug: "home", kind: "single" },
        { slug: "orders", kind: "collection", plugin: "@acme/shop" },
      ]
    );
    expect(reached.map(type => type.slug)).toEqual(["posts", "home"]);
    expect(sdk.isContentTypeScope({ every: ["single"] })).toBe(true);
  });

  it("re-exports typesExtendedBy, which answers what the start added", async () => {
    const sdk = await import("./index");
    // A value export, not a type alone: a plugin calls it at run time.
    expect(typeof sdk.typesExtendedBy).toBe("function");
    expect(sdk.typesExtendedBy("@acme/never-installed", "meta")).toEqual([]);
  });

  it("accepts a scope as an extend target", () => {
    const def: PluginDefinition = definePlugin({
      name: "@acme/meta",
      version: "1.0.0",
      nextly: "*",
      contributes: {
        extend: [{ target: { every: ["collection"] }, fields: [] }],
      },
    });
    expect(def.contributes?.extend?.[0]?.target).toEqual({
      every: ["collection"],
    });
  });
});

describe("the cache tags the SDK publishes", () => {
  // A value export, read through the SDK's own entry: a type-only re-export
  // would compile and be `undefined` when a plugin calls it.
  it("re-exports entryIdTag, the one entry's tag every write to that entry expires", async () => {
    const sdk = await import("./index");
    expect(sdk.entryIdTag("forms", "f1")).toBe("nextly:forms:id:f1");
    // The entry's own tag, without the collection's that `nextlyTags` leads
    // with, so a write to one entry refreshes only what read that entry.
    expect(sdk.nextlyTags("forms", "f1")).toEqual([
      "nextly:forms",
      sdk.entryIdTag("forms", "f1"),
    ]);
  });
});
