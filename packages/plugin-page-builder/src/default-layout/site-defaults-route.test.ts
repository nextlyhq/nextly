/**
 * Which components are the site's default header and footer, as the
 * Components list marks them for every reader of components.
 *
 * The properties a plausible implementation gets wrong: answering more of the
 * settings than the two ids (options, titles, the settings' version), naming
 * a component the caller may not read, reading a part the live site reads as
 * None as a component, and answering defaults on a site whose own code draws
 * its header and footer.
 */
import { describe, expect, it } from "vitest";

import {
  readSiteDefaults,
  type SitePartsDirectApi,
  type SitePartsRouteContext,
} from "./site-parts-route";

const CTX: SitePartsRouteContext = {
  self: { collections: {}, singles: {} },
  caller: { can: async () => false },
  logger: { warn: () => {} },
};

/** The settings Single alone: the defaults read nothing else as the system. */
function settings(stored: Record<string, unknown>): {
  nextly: SitePartsDirectApi;
  finds: unknown[];
} {
  const finds: unknown[] = [];
  const nextly = {
    find: async (args: unknown) => {
      finds.push(args);
      return { items: [], meta: { hasNext: false } };
    },
    findSingle: async () => ({ ...stored, _rev: "4" }),
    updateSingle: async () => {
      throw new Error("a read never writes");
    },
  } as unknown as SitePartsDirectApi;
  return { nextly, finds };
}

/** A caller's read that may read only `ids`, recording what it was asked. */
function caller(ids: readonly string[], asked: string[][] = []) {
  return async (wanted: readonly string[]) => {
    asked.push([...wanted]);
    return new Set(wanted.filter(id => ids.includes(id)));
  };
}

describe("the site's default header and footer, for readers of components", () => {
  it("answers the two components' ids, and nothing else of the settings", async () => {
    const { nextly, finds } = settings({
      defaultHeader: "h1",
      defaultFooter: "f1",
    });
    const read = await readSiteDefaults(CTX, nextly, {
      readable: caller(["h1", "f1"]),
      headerFooterInCode: false,
    });
    expect(read).toStrictEqual({ header: "h1", footer: "f1" });
    // No component is read as the system: titles and options stay out.
    expect(finds).toEqual([]);
  });

  it("answers null for a component the caller may not read", async () => {
    const { nextly } = settings({ defaultHeader: "h1", defaultFooter: "f1" });
    const read = await readSiteDefaults(CTX, nextly, {
      readable: caller(["f1"]),
      headerFooterInCode: false,
    });
    expect(read).toStrictEqual({ header: null, footer: "f1" });
  });

  it("reads a part as the live site does: None over a component, a blank id as never chosen", async () => {
    const asked: string[][] = [];
    const { nextly } = settings({
      defaultHeader: "h1",
      noDefaultHeader: true,
      defaultFooter: "  ",
    });
    const read = await readSiteDefaults(CTX, nextly, {
      readable: caller(["h1"], asked),
      headerFooterInCode: false,
    });
    expect(read).toStrictEqual({ header: null, footer: null });
    expect(asked).toEqual([]);
  });

  it("answers no defaults where the site's own code draws its header and footer", async () => {
    const asked: string[][] = [];
    const { nextly } = settings({ defaultHeader: "h1", defaultFooter: "f1" });
    const read = await readSiteDefaults(CTX, nextly, {
      readable: caller(["h1", "f1"], asked),
      headerFooterInCode: true,
    });
    expect(read).toStrictEqual({ header: null, footer: null });
    expect(asked).toEqual([]);
  });
});
