/**
 * Where the shapes of a document's top-level component fields are read from: the executor they
 * are given, a write's own transaction where one is open. A registry read inside a write that
 * goes through the pool instead takes a second connection while the transaction holds its own,
 * and reads outside the transaction's snapshot.
 */
import { describe, expect, it, vi } from "vitest";

const getComponentBySlug = vi.hoisted(() =>
  vi.fn(async (slug: string, _executor?: unknown) => ({
    slug,
    tableName: `comp_${slug}`,
    localized: true,
    fields: [{ name: "title", type: "text", localized: true }],
  }))
);
vi.mock("../../../../di", () => ({
  getService: () => ({ getComponentBySlug }),
}));
vi.mock("../../../versions/restore-version", () => ({
  resolveComponentSchemas: async (placing: { component?: string }[]) =>
    new Map(
      placing.map(field => [
        field.component as string,
        {
          resolved: true,
          fields: [{ name: "title", type: "text", localized: true }],
        },
      ])
    ),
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
});
