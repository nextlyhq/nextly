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

describe("what waits is moved only by its routes", () => {
  it("refuses an author's write that sets it", async () => {
    await expect(
      written({
        data: { designChanges: { pending: {}, published: {} } },
        originalData: stored,
        user: author,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      publicMessage:
        "Design changes are published or discarded with Publish design changes.",
    });
  });

  it("lets the routes' own write set it", async () => {
    const data = await written({
      data: { designChanges: { pending: {}, published: {} } },
      originalData: stored,
      user: author,
      context: { ...DESIGN_CHANGES_WRITE_CONTEXT },
    });
    expect(data.designChanges).toEqual({ pending: {}, published: {} });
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
            published: {},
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
