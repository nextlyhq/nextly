/**
 * The shapes of a document's top-level component fields: where they are read from, the executor
 * they are given, a write's own transaction where one is open (a registry read inside a write
 * that goes through the pool instead takes a second connection while the transaction holds its
 * own, and reads outside the transaction's snapshot); and what they reach, a component placed
 * directly inside another included.
 */
import { describe, expect, it, vi } from "vitest";

/** The registry's components, by slug: whether each is translated, and its own fields. */
const components = vi.hoisted(
  (): Record<string, { localized: boolean; fields: unknown[] }> => ({
    hero: {
      localized: true,
      fields: [{ name: "title", type: "text", localized: true }],
    },
    // A translated component whose only field places another one directly.
    card: {
      localized: true,
      fields: [{ name: "seo", type: "component", component: "seo" }],
    },
    // One no language keeps its own text of, placing a translated one directly.
    plain_card: {
      localized: false,
      fields: [
        { name: "label", type: "text" },
        { name: "seo", type: "component", component: "seo" },
      ],
    },
    seo: {
      localized: true,
      fields: [{ name: "metaTitle", type: "text" }],
    },
  })
);

const getComponentBySlug = vi.hoisted(() =>
  vi.fn(async (slug: string, _executor?: unknown) => {
    const component = components[slug];
    return component === undefined
      ? null
      : { slug, tableName: `comp_${slug}`, ...component };
  })
);
vi.mock("../../../../di", () => ({
  getService: () => ({ getComponentBySlug }),
}));
// Every component the placing fields reach, the ones placed inside them included, as the
// registry's resolution answers them.
vi.mock("../../../versions/restore-version", () => ({
  resolveComponentSchemas: async (placing: { component?: string }[]) => {
    const resolved = new Map<string, { resolved: true; fields: unknown[] }>();
    const pending = placing.flatMap(field =>
      field.component === undefined ? [] : [field.component]
    );
    while (pending.length > 0) {
      const slug = pending.shift() as string;
      const component = components[slug];
      if (resolved.has(slug) || component === undefined) continue;
      resolved.set(slug, { resolved: true, fields: component.fields });
      for (const field of component.fields as { component?: string }[]) {
        if (field.component !== undefined) pending.push(field.component);
      }
    }
    return resolved;
  },
}));

const { componentFieldShapesOf } = await import("../component-shapes");

describe("the shapes of a document's top-level component fields", () => {
  it("reads each component's registry entry on the executor it is given", async () => {
    const executor = { transaction: "sentinel" };

    await componentFieldShapesOf(
      [{ name: "hero", type: "component", component: "hero" }],
      executor
    );

    expect(getComponentBySlug).toHaveBeenCalled();
    for (const call of getComponentBySlug.mock.calls) {
      expect(call[1]).toBe(executor);
    }
  });

  it("reaches the text of a component placed directly in each instance", async () => {
    const shapes = await componentFieldShapesOf([
      { name: "cards", type: "component", component: "card", repeatable: true },
    ]);

    // The outer component keeps no text of its own per language, yet the one it places is a row
    // of its own table that does: its text is the field's to translate. A repeatable component
    // field holds instances, each with the id the system gives it (`fieldGroup`); the one placed
    // directly in each is a row written in place (`inPlace`).
    expect(shapes.get("cards")).toEqual({
      kind: "repeater",
      texts: [],
      inner: {
        seo: {
          kind: "group",
          texts: ["metaTitle"],
          inner: {},
          inPlace: true,
          offers: ["seo"],
        },
      },
      fieldGroup: true,
      offers: ["card"],
    });
  });

  it("reaches only the placed component's text inside one no language keeps its own of", async () => {
    const shapes = await componentFieldShapesOf([
      { name: "plain", type: "component", component: "plain_card" },
    ]);

    // Its own label is one for every language, and no unit lists it; the translated component it
    // places directly keeps its text per language all the same.
    expect(shapes.get("plain")).toEqual({
      kind: "group",
      texts: [],
      inner: {
        seo: {
          kind: "group",
          texts: ["metaTitle"],
          inner: {},
          inPlace: true,
          offers: ["seo"],
        },
      },
      inPlace: true,
      offers: ["plain_card"],
    });
  });
});
