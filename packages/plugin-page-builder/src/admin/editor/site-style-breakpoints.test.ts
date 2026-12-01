/**
 * Saving the site's screen sizes: a set emptied of every size is refused on
 * every site, because an empty stored set reads back as "not configured" and
 * the sizes the site falls back to (its code's, else the built-in Tablet and
 * Mobile) come straight back after a save that said it worked.
 *
 * @module site-style-breakpoints.test
 */
import { describe, expect, it } from "vitest";

import { emptiedSetRefusal } from "./site-style-breakpoints";

const NONE = { viewport: [], container: [] };
const ONE = {
  viewport: [{ id: "phone", label: "Phone", maxWidth: 480 }],
  container: [],
};

describe("an emptied set of screen sizes", () => {
  it("is refused on a site whose code states none, naming the built-in sizes", () => {
    const refusal = emptiedSetRefusal(NONE, undefined);
    expect(refusal).toMatch(/built-in Tablet and Mobile/);
  });

  it("is refused where the code states sizes, saying the config defines them", () => {
    const refusal = emptiedSetRefusal(NONE, { breakpoints: ONE });
    expect(refusal).toMatch(/configuration defines these screen sizes/);
  });

  it("lets it through where the config states a set with no size, which is what it returns to", () => {
    // Only the built-in base row, or nothing: stated, so the built-in sizes
    // never apply, and an empty save gives the site exactly that set.
    expect(
      emptiedSetRefusal(NONE, {
        breakpoints: {
          viewport: [{ id: "base", label: "Base" }],
          container: [],
        },
      })
    ).toBeUndefined();
    expect(emptiedSetRefusal(NONE, { breakpoints: NONE })).toBeUndefined();
  });

  it("lets any set holding a size through", () => {
    expect(emptiedSetRefusal(ONE, undefined)).toBeUndefined();
    expect(emptiedSetRefusal(ONE, { breakpoints: ONE })).toBeUndefined();
  });
});
