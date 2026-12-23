import { describe, expect, it } from "vitest";

import { registerPartDefaultGuard } from "./part-default-guard";

/** A plugin context capturing each handler by phase and collection. */
function context() {
  const registered: { type: string; collection: string }[] = [];
  const handlers = new Map<string, (context: unknown) => unknown>();
  const ctx = {
    hooks: {
      on(type: string, collection: string, h: (context: unknown) => unknown) {
        registered.push({ type, collection });
        handlers.set(type, h);
      },
    },
  };
  return {
    ctx,
    registered,
    remove: (c: unknown) => handlers.get("beforeDelete")?.(c),
    update: (c: unknown) => handlers.get("beforeChange")?.(c),
  };
}

/** A Direct API whose settings Single holds `settings`, counting its reads. */
function api(settings: Record<string, unknown>) {
  const reads: { slug: string; override?: boolean }[] = [];
  const nextly = {
    findSingle: async (args: { slug: string; overrideAccess?: boolean }) => {
      reads.push({ slug: args.slug, override: args.overrideAccess });
      return settings;
    },
  };
  return { reads, nextly };
}

const register = (ctx: ReturnType<typeof context>["ctx"]) =>
  registerPartDefaultGuard({
    ctx,
    componentsCollection: "nx_pb_components",
    slugs: { layouts: "nx_pb_layouts", settings: "nx_pb_settings" },
  });

const deleting = (id: string, nextly: unknown) => ({
  data: { id },
  req: { nextly },
});

const unpublishing = (id: string, nextly: unknown) => ({
  operation: "update",
  data: { status: "draft" },
  originalData: { id, status: "published" },
  req: { nextly },
});

describe("taking away the site's default header or footer", () => {
  it("registers on the components' beforeDelete and beforeChange only", () => {
    const c = context();
    register(c.ctx);
    expect(c.registered).toEqual([
      { type: "beforeDelete", collection: "nx_pb_components" },
      { type: "beforeChange", collection: "nx_pb_components" },
    ]);
  });

  it("refuses deleting or unpublishing it, naming the part, as a typed conflict", async () => {
    const c = context();
    register(c.ctx);
    const { nextly, reads } = api({ defaultHeader: "site-header" });

    await expect(c.remove(deleting("site-header", nextly))).rejects.toThrow(
      /cannot be deleted because it is used as the site's default header\./
    );
    await expect(
      c.update(unpublishing("site-header", nextly))
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(
        /cannot be unpublished because it is used as the site's default header\./
      ),
    });
    // Read as the system, from the settings Single.
    expect(reads[0]).toEqual({ slug: "nx_pb_settings", override: true });
  });

  it("names both parts when the site uses it for both", async () => {
    const c = context();
    register(c.ctx);
    const { nextly } = api({ defaultHeader: "band", defaultFooter: "band" });

    await expect(c.remove(deleting("band", nextly))).rejects.toThrow(
      /the site's default header and footer/
    );
  });

  it("lets a component go that the site does not name, or names only behind a None", async () => {
    // The controls: a guard refusing every write would pass the refusals.
    const c = context();
    register(c.ctx);
    const { nextly } = api({
      defaultHeader: "site-header",
      noDefaultFooter: true,
      defaultFooter: "old-footer",
    });

    await expect(
      c.remove(deleting("promo-header", nextly))
    ).resolves.toBeUndefined();
    await expect(
      c.update(unpublishing("old-footer", nextly))
    ).resolves.toBeUndefined();
  });

  it("lets every other save through without reading the settings", async () => {
    const c = context();
    register(c.ctx);
    const { nextly, reads } = api({ defaultHeader: "site-header" });

    await expect(
      c.update({
        operation: "update",
        data: { title: "Renamed" },
        originalData: { id: "site-header", status: "published" },
        req: { nextly },
      })
    ).resolves.toBeUndefined();
    expect(reads).toEqual([]);
  });

  it("refuses inside a caller's transaction rather than reading from it", async () => {
    const c = context();
    register(c.ctx);
    const { nextly, reads } = api({});

    await expect(
      c.remove({ ...deleting("any", nextly), executor: {} })
    ).rejects.toThrow(/in a bulk operation/);
    expect(reads).toEqual([]);
  });

  it("refuses, as a typed conflict, when the settings cannot be read", async () => {
    const c = context();
    register(c.ctx);
    const failing = {
      findSingle: async () => {
        throw new Error("settings unavailable");
      },
    };

    await expect(
      c.remove(deleting("site-header", failing))
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/could not be checked/),
    });
  });

  it("does not refuse a write it could not evaluate at all", async () => {
    const c = context();
    register(c.ctx);

    await expect(c.remove({ data: {}, req: {} })).resolves.toBeUndefined();
    await expect(
      c.remove(deleting("site-header", { find: async () => ({}) }))
    ).resolves.toBeUndefined();
  });
});
