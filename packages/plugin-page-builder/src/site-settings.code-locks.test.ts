/**
 * Every route that writes a setting the site's code can lock refuses a
 * change to it while the code locks it, before reading or counting anything:
 * the screen sizes' save, dry run and confirmed removal, their undo, the CSS
 * variable prefix, and the site's header and footer where the code draws
 * them. And a save of the code's own screen sizes stores nothing, so the
 * admin's change is removed and a later code value reaches the site.
 */
import { describe, expect, it, vi } from "vitest";

import { sitePartsRoutes } from "./default-layout/site-parts-route";
import { siteBreakpointUndoRoute } from "./site-breakpoint-undo";
import { siteCssPrefixRoute } from "./site-css-prefix";
import {
  writeSiteBreakpoints,
  type BreakpointCascade,
  type BreakpointRemoval,
  type SiteSettingsDirectApi,
  type SiteSettingsRouteContext,
} from "./site-settings";
import { codeSiteStyle } from "./site-style";
import { SITE_STYLE_SLUG } from "./site-style-storage";

const TABLET_1024 = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
  container: [],
};
const TABLET_1000 = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1000 }],
  container: [],
};

const ctx = {
  self: { collections: {}, singles: { [SITE_STYLE_SLUG]: "site_style" } },
  user: { id: "user-1" },
  caller: null,
} satisfies SiteSettingsRouteContext;

function post(body: unknown): Request {
  return new Request("http://local/site", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** A removal reading the code tier `defaults`, which records every read. */
function removalOver(locked: boolean) {
  const stored = vi.fn(async () => ({ breakpoints: null, version: "v1" }));
  const removal = {
    stored,
    defaults: codeSiteStyle({
      breakpoints: locked ? { value: TABLET_1024, locked: true } : TABLET_1024,
    }),
    count: async () => ({ removed: [], unreadable: 0, complete: true }),
  } as unknown as BreakpointRemoval;
  return { removal, stored };
}

const LOCKED_WORDS =
  "Screen sizes are set by your developer in the site's code, so they can't be changed here.";

describe("screen sizes the site's code locks", () => {
  it("are refused on a dry run, a save and a confirmed removal, before anything is read", async () => {
    const { removal, stored } = removalOver(true);
    const updateSingle = vi.fn<SiteSettingsDirectApi["updateSingle"]>(
      async () => ({})
    );
    for (const body of [
      { breakpoints: TABLET_1000, dryRun: true },
      { breakpoints: TABLET_1000 },
      { breakpoints: TABLET_1000, confirmRemoval: true, version: "v1" },
      // "Use the code value" too: nothing is the admin's to change.
      { breakpoints: null },
    ]) {
      await expect(
        writeSiteBreakpoints(
          post(body),
          ctx as never,
          { updateSingle },
          removal
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        publicMessage: LOCKED_WORDS,
      });
    }
    expect(stored).not.toHaveBeenCalled();
    expect(updateSingle).not.toHaveBeenCalled();
  });

  it("are refused by the undo of a removal, before anything is read", async () => {
    const { removal, stored } = removalOver(true);
    const route = siteBreakpointUndoRoute(
      removal as BreakpointRemoval & { readonly cascade: BreakpointCascade }
    );
    await expect(
      route.handler(post({ runId: "run-1" }), ctx as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN", publicMessage: LOCKED_WORDS });
    expect(stored).not.toHaveBeenCalled();
  });
});

describe("a save of the code's own screen sizes", () => {
  it("stores nothing, so the code's set applies and a later one reaches the site", async () => {
    const { removal } = removalOver(false);
    const updateSingle = vi.fn<SiteSettingsDirectApi["updateSingle"]>(
      async () => ({})
    );
    await writeSiteBreakpoints(
      post({ breakpoints: TABLET_1024 }),
      ctx as never,
      { updateSingle },
      removal
    );
    expect(updateSingle).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ breakpoints: null }),
      })
    );
  });

  it("stores a set of the admin's own as it is", async () => {
    const { removal } = removalOver(false);
    const updateSingle = vi.fn<SiteSettingsDirectApi["updateSingle"]>(
      async () => ({})
    );
    await writeSiteBreakpoints(
      post({ breakpoints: TABLET_1000 }),
      ctx as never,
      { updateSingle },
      removal
    );
    expect(updateSingle).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ breakpoints: TABLET_1000 }),
      })
    );
  });
});

describe("a CSS variable prefix the site's code locks", () => {
  it("is refused on a dry run and a save, before anything is read", async () => {
    const route = siteCssPrefixRoute({
      defaults: codeSiteStyle({
        tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
      }),
    });
    for (const body of [
      { prefix: "--acme-", dryRun: true },
      { prefix: "--acme-" },
    ]) {
      await expect(
        route.handler(post(body), ctx as never)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        publicMessage:
          "The CSS variable prefix is set by your developer in the site's code, so it can't be changed here.",
      });
    }
  });
});

describe("the site's header and footer, where its code draws them", () => {
  it("are refused, before anything is read", async () => {
    const [, save] = sitePartsRoutes(undefined, true);
    await expect(
      save.handler(
        new Request("http://local/site/parts", {
          method: "PUT",
          body: JSON.stringify({ header: null, footer: null }),
        }),
        ctx as never
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      publicMessage:
        "This site's header and footer are set by your developer in the site's code, so they can't be changed here.",
    });
  });
});
