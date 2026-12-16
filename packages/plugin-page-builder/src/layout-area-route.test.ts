/**
 * The list of published components marked for an area, which a page's
 * Header and Footer rows offer: read as the caller, by title, and gated on
 * reading components.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { areaComponentsRoute, readAreaComponents } from "./layout-area-route";

describe("the components marked for an area", () => {
  const ctx = () => ({
    self: { collections: {} },
    caller: {
      can: vi.fn(async () => true),
      identity: vi.fn(async () => ({ user: { id: "ada" } })),
    },
  });

  function nextly(rows: Record<string, unknown>[], hasNext = false) {
    return {
      find: vi.fn(async (args: Record<string, unknown>) => {
        if ((args.where as { id?: unknown } | undefined)?.id !== undefined) {
          // The pictures' definitions read: none stored here.
          return { items: [] };
        }
        return { items: rows, meta: { hasNext } };
      }),
    };
  }

  it("lists the published components marked for the area, as the caller, by title", async () => {
    const api = nextly([
      { id: "a", title: "Ridgeline" },
      { id: "b", title: "" },
    ]);
    const answer = await readAreaComponents(ctx() as never, api as never, {
      area: "header",
      locale: undefined,
      pictures: false,
      store: { field: "content" },
      limits: {} as never,
    });
    expect(answer.items).toEqual([
      { id: "a", title: "Ridgeline" },
      { id: "b", title: "Untitled" },
    ]);
    expect(answer.meta).toEqual({
      area: "header",
      more: false,
      definitions: {},
    });
    expect(api.find).toHaveBeenCalledTimes(1);
    expect(api.find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "components",
        where: { area: { equals: "header" } },
        status: "published",
        sort: "title",
        overrideAccess: false,
        user: { id: "ada" },
        // Names only: the documents are not read for the list.
        select: { id: true, title: true },
      })
    );
  });

  it("says when more are marked for the area than the list holds", async () => {
    const answer = await readAreaComponents(
      ctx() as never,
      nextly([{ id: "a", title: "A" }], true) as never,
      {
        area: "header",
        locale: undefined,
        pictures: false,
        store: { field: "content" },
        limits: {} as never,
      }
    );
    expect(answer.meta.more).toBe(true);
  });
});

describe("the route", () => {
  it("is the one read, gated on reading components", () => {
    const read = areaComponentsRoute();
    expect(read.method).toBe("GET");
    expect(read.path).toBe("/layouts/area-components");
    expect(
      read.requiredPermission({
        collection: (slug: string, action: string) => `${action}-${slug}`,
      } as never)
    ).toBe("read-components");
  });

  it("refuses an area that is not one", async () => {
    await expect(
      areaComponentsRoute().handler(
        new Request("http://x/layouts/area-components?area=sidebar"),
        { self: { collections: {} } } as never
      )
    ).rejects.toSatisfy(error => NextlyError.isValidation(error));
  });
});
