/**
 * The Site Style Single keeps an author's change of a design value waiting
 * for Publish, and the published read leaves it out: the hooks a write runs,
 * and the read a published page makes, on one stored record.
 */
import { describe, expect, it } from "vitest";

import { readDesignChanges } from "./site-style-drafts";
import {
  DESIGN_CHANGES_WRITE_CONTEXT,
  publishedStoredSiteStyle,
  readPublishedSiteStyle,
  SHARED_STYLE_LOCK_WRITE_CONTEXT,
  SITE_SETTINGS_WRITE_CONTEXT,
  siteStyleSingle,
} from "./site-style-storage";

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

/** The record as stored before the write: a site that has published its color. */
const stored = {
  tokens: { tokens: [brand("#2563EB")], prefix: "--nx-" },
  fonts: null,
  classes: null,
  breakpoints: null,
};

const author = { id: "user-1" };

/** Every hook the Single runs on one write, in order, and the data it stores. */
async function written(hook: {
  data: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  context?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const hooks = siteStyleSingle({}).hooks ?? {};
  let data = hook.data;
  for (const phase of ["beforeValidate", "beforeChange"] as const) {
    for (const run of hooks[phase] ?? []) {
      const next = await run({ ...hook, data } as never);
      if (next !== undefined && next !== null) {
        data = next as Record<string, unknown>;
      }
    }
  }
  return data;
}

describe("an author's change of a design value", () => {
  it("is stored for the builder and waits for Publish, with the live value kept", async () => {
    const data = await written({
      data: { tokens: { tokens: [brand("#1D4ED8")], prefix: "--nx-" } },
      originalData: stored,
      user: author,
    });
    expect(data.tokens).toEqual({
      tokens: [brand("#1D4ED8")],
      prefix: "--nx-",
    });
    const changes = readDesignChanges(data.designChanges);
    expect(changes.pending["token:brand"]).toMatchObject({
      had: true,
      before: brand("#2563EB"),
      by: "user-1",
    });
    // What a published page reads of the record that write leaves.
    const live = publishedStoredSiteStyle(
      { ...stored, tokens: data.tokens },
      changes
    );
    expect(live.tokens).toMatchObject({ tokens: [brand("#2563EB")] });
  });

  it("reaches the site at once from Settings, from the lock route, and from server code", async () => {
    for (const hook of [
      { user: author, context: { ...SITE_SETTINGS_WRITE_CONTEXT } },
      { user: author, context: { ...SHARED_STYLE_LOCK_WRITE_CONTEXT } },
      {},
    ]) {
      const data = await written({
        data: { tokens: { tokens: [brand("#1D4ED8")], prefix: "--nx-" } },
        originalData: stored,
        ...hook,
      });
      expect(data.designChanges).toBeUndefined();
    }
  });

  it("stores nothing more for a write that changes no design value", async () => {
    const data = await written({
      data: { tokens: { tokens: [brand("#2563EB")], prefix: "--nx-" } },
      originalData: stored,
      user: author,
    });
    expect(data.designChanges).toBeUndefined();
  });
});

describe("a write that does not wait", () => {
  it("stops a waiting value waiting where it puts that value back to the live one", async () => {
    const waiting = {
      ...stored,
      tokens: {
        tokens: [
          brand("#2563EB"),
          {
            id: "accent",
            name: "color.accent",
            kind: "color",
            values: { light: "#f00" },
          },
        ],
        prefix: "--nx-",
      },
      designChanges: {
        pending: {
          "token:accent": { had: false, at: "2026-12-15T05:00:00.000Z" },
        },
        settled: {},
      },
    };
    // The server's own write (an import's take-back) removing the accent.
    const data = await written({
      data: { tokens: { tokens: [brand("#2563EB")], prefix: "--nx-" } },
      originalData: waiting,
    });
    expect(readDesignChanges(data.designChanges).pending).toEqual({});
  });
});

describe("what waits is moved only by its routes", () => {
  it("leaves it out of an author's write, which still waits as any change does", async () => {
    const data = await written({
      data: {
        tokens: { tokens: [brand("#1D4ED8")], prefix: "--nx-" },
        // A restored version's snapshot carries the field through.
        designChanges: { pending: {}, settled: {} },
      },
      originalData: stored,
      user: author,
    });
    expect(Object.keys(readDesignChanges(data.designChanges).pending)).toEqual([
      "token:brand",
    ]);
  });

  it("leaves it out of an author's write of nothing else", async () => {
    const data = await written({
      data: { designChanges: { pending: {}, settled: {} } },
      originalData: {
        ...stored,
        designChanges: {
          pending: {
            "token:brand": { had: false, at: "2026-12-15T05:00:00.000Z" },
          },
          settled: {},
        },
      },
      user: author,
    });
    expect(data).not.toHaveProperty("designChanges");
  });

  it("lets the routes' own write set it", async () => {
    const data = await written({
      data: { designChanges: { pending: {}, settled: {} } },
      originalData: stored,
      user: author,
      context: { ...DESIGN_CHANGES_WRITE_CONTEXT },
    });
    expect(data.designChanges).toEqual({ pending: {}, settled: {} });
  });
});

describe("the published read", () => {
  it("reads a site upgrading with nothing waiting exactly as stored", async () => {
    const read = await readPublishedSiteStyle({
      nextly: { findSingle: async () => stored },
    });
    expect(read).toEqual(stored);
  });

  it("leaves out what waits, SQLite's text included", async () => {
    const read = await readPublishedSiteStyle({
      nextly: {
        findSingle: async () => ({
          ...stored,
          tokens: JSON.stringify({
            tokens: [brand("#1D4ED8")],
            prefix: "--nx-",
          }),
          designChanges: JSON.stringify({
            pending: {
              "token:brand": {
                had: true,
                before: brand("#2563EB"),
                at: "2026-12-15T05:00:00.000Z",
              },
            },
            settled: {},
          }),
        }),
      },
    });
    expect(read.tokens).toMatchObject({
      tokens: [brand("#2563EB")],
      prefix: "--nx-",
    });
  });
});

describe("a screen size removed in Settings while a style's change waits", () => {
  it("takes the removed size's values out of the live copy too", async () => {
    const card = (color: string, withTablet: boolean) => ({
      id: "card",
      slug: "card",
      label: "Card",
      orderIndex: 0,
      styles: {
        base: {
          base: { color },
          ...(withTablet ? { tablet: { color: "#999" } } : {}),
        },
      },
    });
    const breakpoints = (tablet: boolean) => ({
      viewport: [
        { id: "base", label: "Desktop" },
        ...(tablet ? [{ id: "tablet", label: "Tablet", maxWidth: 1024 }] : []),
      ],
      container: [],
    });
    const original = {
      ...stored,
      classes: [card("#222", true)],
      breakpoints: breakpoints(true),
      designChanges: {
        pending: {
          "style:card": {
            had: true,
            before: card("#111", true),
            by: "user-1",
            at: "2026-12-15T05:00:00.000Z",
          },
        },
        settled: {},
      },
    };
    const data = await written({
      data: { breakpoints: breakpoints(false), classes: [card("#222", false)] },
      originalData: original,
      user: author,
      context: { ...SITE_SETTINGS_WRITE_CONTEXT },
    });
    const pending = readDesignChanges(data.designChanges).pending["style:card"];
    expect(pending?.before).toEqual(card("#111", false));

    // The removal undone: the size comes back and the style as edited gets
    // its values back; so does the live copy, so visitors get them again.
    const undone = await written({
      data: { breakpoints: breakpoints(true), classes: [card("#222", true)] },
      originalData: {
        ...original,
        classes: [card("#222", false)],
        breakpoints: breakpoints(false),
        designChanges: data.designChanges,
      },
      user: author,
      context: { ...SITE_SETTINGS_WRITE_CONTEXT },
    });
    expect(
      readDesignChanges(undone.designChanges).pending["style:card"]?.before
    ).toEqual(card("#111", true));

    // A size of that id added afresh, its values not put back in the style
    // as edited, brings none back into the live copy either.
    const fresh = await written({
      data: { breakpoints: breakpoints(true) },
      originalData: {
        ...original,
        classes: [card("#222", false)],
        breakpoints: breakpoints(false),
        designChanges: data.designChanges,
      },
      user: author,
      context: { ...SITE_SETTINGS_WRITE_CONTEXT },
    });
    const kept = fresh.designChanges ?? data.designChanges;
    expect(readDesignChanges(kept).pending["style:card"]?.before).toEqual(
      card("#111", false)
    );
  });
});

describe("a write that does not wait, of a value that does", () => {
  it("moves the value's mark, so a publish of the list showing the old value is refused", async () => {
    const waiting = {
      ...stored,
      tokens: { tokens: [brand("#BBBBBB")], prefix: "--nx-" },
      designChanges: {
        pending: {
          "token:brand": {
            had: true,
            before: brand("#2563EB"),
            by: "user-1",
            at: "2026-12-15T05:00:00.000Z",
          },
        },
        settled: {},
      },
    };
    // The server's own write replaces the waiting value.
    const data = await written({
      data: { tokens: { tokens: [brand("#CCCCCC")], prefix: "--nx-" } },
      originalData: waiting,
    });
    const after = readDesignChanges(data.designChanges).pending["token:brand"];
    expect(after?.before).toEqual(brand("#2563EB"));
    expect(after?.at).not.toBe("2026-12-15T05:00:00.000Z");
    expect(after?.by).toBeUndefined();
  });
});
