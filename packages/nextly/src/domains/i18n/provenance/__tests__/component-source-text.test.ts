/**
 * Where a write's top-level component text is read from: the write's own transaction.
 *
 * A write records provenance inside its transaction, after it put the component's instances and
 * their companion rows down. Read through the pool instead, PostgreSQL and MySQL answer from
 * before the write, so the text it just saved is missed. Both reads (the instances' ids and their
 * companion rows) go through the executor the reader is given.
 */
import { describe, expect, it, vi } from "vitest";

const getComponentBySlug = vi.hoisted(() =>
  vi.fn(async (slug: string, _executor?: unknown) => ({
    slug,
    tableName: "comp_hero",
    fields: [],
  }))
);
vi.mock("../../../../di", () => ({
  getService: () => ({ getComponentBySlug }),
}));
vi.mock("../../runtime/companion-io", () => ({
  buildCompanionSchema: () => ({
    companionTableName: "comp_hero_i18n",
    localizedFields: [{ name: "title", column: "title" }],
  }),
}));

const { componentSourceReaderOf } = await import("../component-source-text");

describe("reading a write's top-level component text", () => {
  it("reads the instances and their companion rows through the write's executor", async () => {
    const select = vi
      .fn()
      .mockResolvedValueOnce([{ id: "i1" }])
      .mockResolvedValueOnce([{ _parent: "i1", title: "Hola" }]);
    const executor = { transaction: "sentinel" };
    const read = componentSourceReaderOf({
      adapter: { dialect: "sqlite", select } as never,
      executor,
      entryId: "p1",
      parentTable: "dc_pages",
      fields: [{ name: "hero", type: "component", component: "hero" }],
      shapes: new Map([
        ["hero", { kind: "group" as const, texts: ["title"], inner: {} }],
      ]),
      readiness: () => "ready",
    });

    const values = await read("es");

    expect(select).toHaveBeenCalledTimes(2);
    expect(select.mock.calls[0]?.[0]).toBe("comp_hero");
    expect(select.mock.calls[0]?.[2]).toBe(executor);
    expect(select.mock.calls[1]?.[0]).toBe("comp_hero_i18n");
    expect(select.mock.calls[1]?.[2]).toBe(executor);
    expect(values.get("hero#.title")?.value).toBe("Hola");
    // The component's own metadata is read on it too, before either select.
    expect(getComponentBySlug).toHaveBeenCalledWith("hero", executor);
  });
});
