/**
 * The site style a published route draws with: the configured style whole,
 * under the configured sizes, else the route context's, else the built-in
 * ones, with a stated `null` kept as the site's own "none".
 *
 * @module route-site-styles.test
 */
import { BUILT_IN_BREAKPOINTS } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { routeSiteStyles } from "./route-site-styles";

const ROUTE = {
  viewport: [{ id: "phone", label: "Phone", maxWidth: 480 }],
  container: [],
};

describe("routeSiteStyles", () => {
  it("takes the built-in sizes where neither tier states any", () => {
    expect(routeSiteStyles(undefined, undefined).breakpoints).toBe(
      BUILT_IN_BREAKPOINTS
    );
    expect(routeSiteStyles({}, {} as never).breakpoints).toBe(
      BUILT_IN_BREAKPOINTS
    );
  });

  it("takes the route context's sizes where the configured style states none", () => {
    expect(routeSiteStyles({}, { breakpoints: ROUTE }).breakpoints).toBe(ROUTE);
  });

  it("keeps a configured null, the site's own none, over the route's and the built-in sizes", () => {
    // A JavaScript host or provider can hand `null`; the renderer reads it as
    // a site with no tiers, so it must reach the renderer as it was stated.
    const configured = { breakpoints: null } as never;
    expect(routeSiteStyles(configured, undefined).breakpoints).toBeNull();
    expect(
      routeSiteStyles(configured, { breakpoints: ROUTE }).breakpoints
    ).toBeNull();
  });
});
