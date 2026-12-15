/**
 * `loadSiteStyle` handed no `defaults` reads the site style the site's code
 * states from the started page builder (`pageBuilder({ siteStyle })`), so a
 * route states it nowhere and a setting the code locks holds on the published
 * page over a value stored before the lock. Handed `defaults`, or any
 * `blocks`, it reads no site style from the instance, as before: a route
 * naming its blocks names its site, which may not be the process's.
 */
import {
  createBlockRegistry,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { SITE_BLOCKS_SERVICE, SITE_COPY } from "@nextlyhq/blocks-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SiteStyleOptions } from "./site-style";
import { loadSiteStyle, SITE_STYLE_CODE_SERVICE } from "./site-style-load";
import type { SiteStyleReader } from "./site-style-storage";

/** What the started instance offers, per test. */
let offered: Record<string, Record<string, unknown>> = {};

// `getCachedNextly` alone, as `site-style-load.blocks.test.ts` mocks it: the
// one name `loadSiteStyle` reads of the SDK root, and only at call time.
vi.mock("@nextlyhq/plugin-sdk", () => ({
  getCachedNextly: async () => ({ plugins: offered }),
}));

afterEach(() => {
  offered = {};
});

const sizes = (maxWidth: number): BreakpointSet => ({
  viewport: [{ id: "tablet", label: "Tablet", maxWidth }],
  container: [],
});

/** A site that stored its own screen sizes and prefix before any lock. */
const storedEarlier: SiteStyleReader = {
  findSingle: async () => ({
    tokens: { tokens: [], prefix: "--stored-" },
    breakpoints: sizes(1000),
  }),
};

/** The started site: its blocks, and the site style its code states. */
function startedSite(siteStyle: SiteStyleOptions | undefined): void {
  offered = {
    [SITE_BLOCKS_SERVICE.plugin]: {
      [SITE_BLOCKS_SERVICE.service]: createBlockRegistry(),
      [SITE_STYLE_CODE_SERVICE]: { siteStyle },
    },
  };
}

const lockedCode: SiteStyleOptions = {
  breakpoints: { value: sizes(1024), locked: true },
  tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
};

describe("a published page's site style, with no defaults handed", () => {
  it("keeps the page builder's locked settings over values stored before the lock", async () => {
    startedSite(lockedCode);
    const style = await loadSiteStyle({ nextly: storedEarlier });
    expect(style.breakpoints).toEqual(sizes(1024));
    expect(style.tokens?.prefix).toBe("--brand-");
    expect(style.locked).toEqual(
      expect.arrayContaining(["breakpoints", "prefix"])
    );
  });

  it("starts from the page builder's screen sizes where nothing is stored", async () => {
    startedSite({ breakpoints: sizes(900) });
    const style = await loadSiteStyle({
      nextly: { findSingle: async () => null },
    });
    expect(style.breakpoints).toEqual(sizes(900));
  });

  it("is the stored one where the page builder states no site style", async () => {
    startedSite(undefined);
    const style = await loadSiteStyle({ nextly: storedEarlier });
    expect(style.breakpoints).toEqual(sizes(1000));
    expect(style.tokens?.prefix).toBe("--stored-");
  });

  it("is the stored one where the page builder offers no site style at all", async () => {
    offered = {
      [SITE_BLOCKS_SERVICE.plugin]: {
        [SITE_BLOCKS_SERVICE.service]: createBlockRegistry(),
      },
    };
    const style = await loadSiteStyle({ nextly: storedEarlier });
    expect(style.breakpoints).toEqual(sizes(1000));
  });
});

describe("a published page's site style, with defaults handed", () => {
  it("layers over the defaults handed, not the page builder's", async () => {
    startedSite(lockedCode);
    const style = await loadSiteStyle({
      nextly: storedEarlier,
      defaults: { breakpoints: { value: sizes(800), locked: true } },
    });
    expect(style.breakpoints).toEqual(sizes(800));
    expect(style.tokens?.prefix).toBe("--stored-");
  });
});

describe("a published page's site style, with blocks of a page builder whose copy never started", () => {
  it("reads the started site's blocks but not its style, as where the copy started", async () => {
    startedSite(lockedCode);
    // A production route's copy: bound to its page builder, never started.
    const unstarted = Object.assign(createBlockRegistry(), {
      [SITE_COPY]: { started: () => false },
    });
    const style = await loadSiteStyle({
      nextly: storedEarlier,
      blocks: unstarted,
    });
    expect(style.breakpoints).toEqual(sizes(1000));
    expect(style.tokens?.prefix).toBe("--stored-");
  });
});

describe("a published page's site style, with blocks of a page builder that started here", () => {
  it("reads nothing from the instance, so another site's style is never taken", async () => {
    startedSite(lockedCode);
    const style = await loadSiteStyle({
      nextly: storedEarlier,
      blocks: createBlockRegistry(),
    });
    expect(style.breakpoints).toEqual(sizes(1000));
    expect(style.tokens?.prefix).toBe("--stored-");
  });
});
