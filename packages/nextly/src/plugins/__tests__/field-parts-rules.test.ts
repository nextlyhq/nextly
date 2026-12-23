/**
 * Whether a field holds a field group whose parts have edit rules of their
 * own: the walk over the field groups a field reaches, and the registry's
 * answer for one field group, each judged as the save would judge it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import {
  clearFieldFunctions,
  fieldGroupHasWriteRule,
  registerFieldFunctions,
} from "../../shared/lib/field-level-registry";
import {
  fieldPartsHaveEditRules,
  reachesRuledFieldGroup,
  type FieldPartsSources,
} from "../field-parts-rules";

/** The services the lookup reads, by name, as a test stands them in. */
const services = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../di", () => ({ getService: (name: string) => services[name] }));

/** A collections handler whose `getCollection` answers `answer`. */
function handlerAnswering(answer: () => Promise<unknown>) {
  services["collectionsHandler"] = { getCollection: answer };
  services["fieldGroupDataService"] = {
    getComponentFields: () => Promise.resolve(null),
  };
}

/** Field groups by slug, and which of them have a rule of their own. */
function sourcesOf(
  groups: Record<string, readonly unknown[]>,
  ruled: readonly string[]
): FieldPartsSources & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fieldsOf: slug => {
      asked.push(slug);
      return Promise.resolve(groups[slug] ?? null);
    },
    hasWriteRule: slug => ruled.includes(slug),
  };
}

const component = (name: string, slug: string) => ({
  name,
  type: "component",
  component: slug,
});

describe("the field groups a field reaches", () => {
  it("finds a ruled field group the field is, holds in a group, or holds in a list's rows", async () => {
    const sources = sourcesOf({ ruled: [{ name: "code", type: "text" }] }, [
      "ruled",
    ]);
    expect(
      await reachesRuledFieldGroup(component("part", "ruled"), sources)
    ).toBe(true);
    expect(
      await reachesRuledFieldGroup(
        { name: "box", type: "group", fields: [component("part", "ruled")] },
        sources
      )
    ).toBe(true);
    expect(
      await reachesRuledFieldGroup(
        {
          name: "rows",
          type: "repeater",
          fields: [component("part", "ruled")],
        },
        sources
      )
    ).toBe(true);
  });

  it("finds a ruled field group held inside another field group", async () => {
    const sources = sourcesOf(
      {
        outer: [component("core", "ruled")],
        ruled: [{ name: "code", type: "text" }],
      },
      ["ruled"]
    );
    expect(
      await reachesRuledFieldGroup(component("wrapper", "outer"), sources)
    ).toBe(true);
  });

  it("ends the walk where field groups hold each other, and judges them by their rules", async () => {
    const cycle = {
      a: [component("toB", "b")],
      b: [component("toA", "a")],
    };
    // Neither has a rule: no, and each is read once.
    const open = sourcesOf(cycle, []);
    expect(await reachesRuledFieldGroup(component("start", "a"), open)).toBe(
      false
    );
    expect(open.asked).toEqual(["a", "b"]);
    // One of them has a rule: yes, whichever the walk starts from.
    expect(
      await reachesRuledFieldGroup(
        component("start", "a"),
        sourcesOf(cycle, ["b"])
      )
    ).toBe(true);
    expect(
      await reachesRuledFieldGroup(
        component("start", "b"),
        sourcesOf(cycle, ["b"])
      )
    ).toBe(true);
  });

  it("answers no for a field holding no field group, or only ones without rules", async () => {
    const sources = sourcesOf({ open: [{ name: "label", type: "text" }] }, []);
    expect(
      await reachesRuledFieldGroup({ name: "title", type: "text" }, sources)
    ).toBe(false);
    expect(
      await reachesRuledFieldGroup(component("part", "open"), sources)
    ).toBe(false);
  });
});

describe("every spelling of a field group reference", () => {
  const ruled = sourcesOf({ ruled: [{ name: "code", type: "text" }] }, [
    "ruled",
  ]);
  const open = sourcesOf({ open: [{ name: "label", type: "text" }] }, []);
  const spellings: [string, unknown][] = [
    ["component", "SLUG"],
    ["fieldGroup", "SLUG"],
    ["componentSlug", "SLUG"],
    ["components", ["SLUG"]],
    ["fieldGroups", ["SLUG"]],
  ];
  /** A field referencing `slug` under `key`, spaced as a stored one may be. */
  const referencing = (key: string, value: unknown, slug: string) => ({
    name: "part",
    type: "component",
    [key]: JSON.parse(JSON.stringify(value).replace("SLUG", ` ${slug} `)),
  });

  it.each(spellings)(
    "finds a ruled field group referenced as %s, and none behind an open one",
    async (key, value) => {
      expect(
        await reachesRuledFieldGroup(referencing(key, value, "ruled"), ruled)
      ).toBe(true);
      expect(
        await reachesRuledFieldGroup(referencing(key, value, "open"), open)
      ).toBe(false);
    }
  );
});

describe("a field group's own write rules, as the registry holds them", () => {
  afterEach(() => {
    clearFieldFunctions();
  });

  it("counts an update or create rule that can refuse, nested in its groups too, and never one written as open", () => {
    registerFieldFunctions("fieldGroup", "by_function", [
      { name: "code", type: "text", access: { update: () => false } },
    ]);
    registerFieldFunctions("fieldGroup", "by_create", [
      { name: "code", type: "text", access: { create: false } },
    ]);
    registerFieldFunctions("fieldGroup", "nested", [
      {
        name: "details",
        type: "group",
        fields: [
          { name: "code", type: "text", access: { update: () => false } },
        ],
      },
    ]);
    registerFieldFunctions("fieldGroup", "open", [
      { name: "label", type: "text", access: { update: true, create: true } },
    ]);
    expect(fieldGroupHasWriteRule("by_function")).toBe(true);
    expect(fieldGroupHasWriteRule("by_create")).toBe(true);
    expect(fieldGroupHasWriteRule("nested")).toBe(true);
    expect(fieldGroupHasWriteRule("open")).toBe(false);
    expect(fieldGroupHasWriteRule("unknown")).toBe(false);
  });
});

describe("the lookup of the field a check names", () => {
  const check = { collection: "kits", field: "ruled" };

  it("answers no for a collection the site doesn't have, answered or thrown as missing", async () => {
    handlerAnswering(() =>
      Promise.resolve({
        success: false,
        statusCode: 404,
        code: "NOT_FOUND",
        message: "Not found",
        data: null,
      })
    );
    expect(await fieldPartsHaveEditRules(check)).toBe(false);
    handlerAnswering(() => Promise.reject(NextlyError.notFound()));
    expect(await fieldPartsHaveEditRules(check)).toBe(false);
  });

  it("refuses, never answering no, where the collection can't be read for any other reason", async () => {
    handlerAnswering(() =>
      Promise.resolve({
        success: false,
        statusCode: 500,
        message: "The database is unavailable",
        data: null,
      })
    );
    await expect(fieldPartsHaveEditRules(check)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    handlerAnswering(() => Promise.reject(new Error("connection lost")));
    await expect(fieldPartsHaveEditRules(check)).rejects.toThrow(
      "connection lost"
    );
  });

  it("answers from the field the collection lists, as read", async () => {
    handlerAnswering(() =>
      Promise.resolve({
        success: true,
        statusCode: 200,
        message: "ok",
        data: {
          fields: [
            { name: "ruled", type: "component", component: "kit_ruled" },
          ],
        },
      })
    );
    registerFieldFunctions("fieldGroup", "kit_ruled", [
      { name: "code", type: "text", access: { update: () => false } },
    ]);
    try {
      expect(await fieldPartsHaveEditRules(check)).toBe(true);
      expect(
        await fieldPartsHaveEditRules({ collection: "kits", field: "unlisted" })
      ).toBe(false);
    } finally {
      clearFieldFunctions();
    }
  });
});
