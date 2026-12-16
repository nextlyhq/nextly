import { BUILT_IN_BREAKPOINTS, DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import { phoneMenuWidthOf, sharedStyleInputs } from "@nextlyhq/blocks-react";
import { routeSiteStyles } from "@nextlyhq/blocks-react/next";
import { describe, expect, it } from "vitest";

import { CUSTOM_CSS_CHECKER_ID } from "../site-code/css-check";
import { siteSheet } from "../site-style";
import { loadSiteStyle } from "../site-style-storage";
import { pageRenderInputs } from "./page-render-inputs";

/** A site style declaring one bounded tier, so a container is worth naming. */
const WITH_TIERS = {
  breakpoints: {
    viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
    container: [],
  },
} as never;

/** A site style declaring none, which is the shape a container cannot serve. */
const NO_TIERS = {
  breakpoints: { viewport: [], container: [] },
} as never;

const DEFINITIONS = new Map();

const base = {
  clientConfig: undefined,
  previewContainer: undefined,
  limits: DEFAULT_LIMITS,
  definitions: DEFINITIONS,
};

describe("pageRenderInputs", () => {
  it("always states the site's breakpoints, which is what lets a page sheet compile at all", () => {
    const inputs = pageRenderInputs({ ...base, siteStyle: WITH_TIERS });

    expect(inputs.styleContext?.breakpoints).toBeDefined();
  });

  it("draws custom CSS through the one checker on a surface with a frame of its own", () => {
    // The canvas draws the page in a frame, so CSS styling `body` reaches the
    // page and never the admin around it; it compiles with the checker the
    // published route uses, so the author sees what goes live.
    const { customCss } = pageRenderInputs({
      ...base,
      siteStyle: NO_TIERS,
      framed: true,
    }).styleContext;
    expect(customCss?.id).toBe(CUSTOM_CSS_CHECKER_ID);
    expect(customCss?.accepts("selector { color: red; }", "block")).toBe(true);
    expect(customCss?.accepts("@import url(/a.css);", "page")).toBe(false);
  });

  it("draws no custom CSS on a surface drawn inside the admin's own page", () => {
    // A miniature or a section picture is drawn in the admin document, where
    // a page's `body { display: none; }` would hide the admin itself.
    const inputs = pageRenderInputs({ ...base, siteStyle: NO_TIERS });
    expect(inputs.styleContext).not.toHaveProperty("customCss");
  });

  it("draws the site's CSS where the framed surface was given it", () => {
    const inputs = pageRenderInputs({
      ...base,
      siteStyle: NO_TIERS,
      framed: true,
      siteCss: "body { margin: 0; }",
    });
    expect(inputs.styleContext.customCss?.site).toBe("body { margin: 0; }");
  });

  it("names the container when the site has tiers to simulate", () => {
    const inputs = pageRenderInputs({
      ...base,
      siteStyle: WITH_TIERS,
      previewContainer: "nx-preview-a",
    });

    expect(inputs.styleContext?.previewContainer).toBe("nx-preview-a");
  });

  /*
   * A site with no tiers has no width-dependent rules, so a named container
   * would compile nothing while the element still carried a name answering for
   * nothing.
   */
  it("names no container when the site defines no tiers", () => {
    const inputs = pageRenderInputs({
      ...base,
      siteStyle: NO_TIERS,
      previewContainer: "nx-preview-a",
    });

    expect(inputs.styleContext?.previewContainer).toBeUndefined();
  });

  it("names no container when the surface asks for none", () => {
    const inputs = pageRenderInputs({ ...base, siteStyle: WITH_TIERS });

    expect(inputs.styleContext?.previewContainer).toBeUndefined();
  });

  /*
   * The editor needs a class alternative beside each pseudo-class rule so it
   * can show an author the state they are editing. A surface showing the page
   * as PUBLISHED must not have one, or it can paint a hover nobody is causing.
   */
  it("emits state alternatives only for a surface that asks", () => {
    expect(
      pageRenderInputs({ ...base, siteStyle: WITH_TIERS, previewStates: true })
        .styleContext?.previewStates
    ).toBe(true);

    expect(
      pageRenderInputs({ ...base, siteStyle: WITH_TIERS }).styleContext
        ?.previewStates
    ).toBeUndefined();
  });

  /*
   * The distinction `readRemotePatterns` exists to keep. An OMITTED policy
   * leaves remote fetching open; an EMPTY allowlist refuses every host. A
   * surface that renders with no policy can therefore fetch from a host the
   * published page refuses, and `inert` does not stop a resource load.
   */
  it("states no host policy when the site configured no patterns", () => {
    const inputs = pageRenderInputs({ ...base, siteStyle: WITH_TIERS });

    expect(inputs.hostPolicy).toBeUndefined();
  });

  it("carries the site's remote patterns when it configured some", () => {
    const inputs = pageRenderInputs({
      ...base,
      siteStyle: WITH_TIERS,
      clientConfig: { remotePatterns: [{ hostname: "cdn.example" }] },
    });

    expect(inputs.hostPolicy?.remotePatterns).toEqual([
      { hostname: "cdn.example" },
    ]);
  });

  it("forwards the caps the document is repaired against", () => {
    const raised = {
      ...DEFAULT_LIMITS,
      maxNodes: DEFAULT_LIMITS.maxNodes + 50,
    };
    const inputs = pageRenderInputs({
      ...base,
      siteStyle: WITH_TIERS,
      limits: raised,
    });

    expect(inputs.limits).toBe(raised);
  });

  it("hands the renderer the very map the surface read, so instances resolve", () => {
    // By IDENTITY, not by equality: the renderer memoises its resolution on
    // the map, and a copy taken here would re-resolve every instance on every
    // render of the surface. And present at all, which is the point — the
    // renderer accepts no map and draws a placeholder for every instance, which
    // is exactly the plausible wrong page this module exists to prevent.
    const inputs = pageRenderInputs({ ...base, siteStyle: WITH_TIERS });

    expect(inputs.definitions).toBe(DEFINITIONS);
  });
});

describe("a site stating no screen sizes, on the canvas and published", () => {
  it("resolves one set on both: the built-in Tablet and Mobile, so ☰ shows at the same width", async () => {
    // What both surfaces read: the site's style with nothing configured and
    // nothing stored.
    const style = await loadSiteStyle({
      nextly: { findSingle: async () => null },
    });

    // The canvas: the editor's render inputs and the site sheet it hands the
    // renderer, reconciled as the renderer does.
    const canvas = pageRenderInputs({ ...base, siteStyle: style });
    const onCanvas = sharedStyleInputs(
      canvas.styleContext,
      siteSheet(style)
    ).breakpoints;
    // Published: the site style the route draws with, for a route stating no
    // style context and reading the same loaded style, reconciled as the
    // renderer does.
    const published = sharedStyleInputs(
      undefined,
      routeSiteStyles(style, undefined)
    ).breakpoints;

    expect(canvas.styleContext.breakpoints).toBe(BUILT_IN_BREAKPOINTS);
    expect(onCanvas).toBe(BUILT_IN_BREAKPOINTS);
    expect(published).toBe(BUILT_IN_BREAKPOINTS);
    // A Menu left at the default "Show ☰ menu on" switches at Tablet on both.
    expect(phoneMenuWidthOf(undefined, onCanvas?.viewport)).toBe(1024);
    expect(phoneMenuWidthOf(undefined, published?.viewport)).toBe(1024);
  });
});
