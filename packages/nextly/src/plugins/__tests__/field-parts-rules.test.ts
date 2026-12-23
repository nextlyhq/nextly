/**
 * Whether a field holds a field group whose parts have edit rules of their
 * own: the walk over the field groups a field reaches, and the registry's
 * answer for one field group, each judged as the save would judge it.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  clearFieldFunctions,
  fieldGroupHasWriteRule,
  registerFieldFunctions,
} from "../../shared/lib/field-level-registry";
import {
  reachesRuledFieldGroup,
  type FieldPartsSources,
} from "../field-parts-rules";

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
