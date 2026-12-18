/**
 * A text style a block wears replaces its element's Site text row.
 *
 * A heading row may follow a text style ("Heading 3 uses Card title", which
 * is uppercase). A Heading at level 3 wearing another text style ("Heading 4",
 * which sets no case) must show Heading 4's look, not Heading 4 laid over
 * Card title: the two text styles are never mixed. The element's own defaults
 * (bold, no outer margin) still apply to it.
 *
 * @module style/site-text-rows.test
 */
import { describe, expect, it } from "vitest";

import { FIXTURE_BREAKPOINTS } from "../validation.fixtures";

import { compilePageCss } from "./compile-page";
import { siteTextElementTiers, type SiteTextMap } from "./site-text";
import { styleOrigin } from "./style-origin";

/** "Card title": the look the Heading 3 row follows, in capitals. */
const CARD_TITLE = {
  id: "t-card",
  slug: "card-title",
  label: "Card title",
  orderIndex: 0,
  role: "text" as const,
  styles: {
    base: {
      base: { fontSize: "22px", textTransform: "uppercase", fontWeight: 600 },
    },
  },
};

/** "Heading 4": a text style that sets a size and nothing else. */
const HEADING_4 = {
  id: "t-h4",
  slug: "heading-4",
  label: "Heading 4",
  orderIndex: 1,
  role: "text" as const,
  styles: { base: { base: { fontSize: "18px" } } },
};

const CLASSES = [CARD_TITLE, HEADING_4] as never[];

const STATED: SiteTextMap = {
  h3: { textStyle: "t-card" },
  h2: { fontFamily: "Georgia, serif", fontSize: "28px" },
};

/** The compiled sheet of an empty page under the stated rows. */
function compiled(classes: readonly never[] = CLASSES, trace = false) {
  const tiers = siteTextElementTiers(STATED, classes);
  return compilePageCss(
    { formatVersion: 1, kind: "page", nodes: [] } as never,
    {
      breakpoints: FIXTURE_BREAKPOINTS,
      elementBases: tiers.bases,
      elementRows: tiers.rows,
      namedClasses: classes,
      trace,
    }
  );
}

/** The one rule whose selector is exactly `selector`. */
function ruleAt(css: string, selector: string): string | undefined {
  return css.split("\n").find(line => line.startsWith(`${selector} {`));
}

describe("the element tier, split into defaults and rows", () => {
  it("keeps each heading's own defaults apart from its row", () => {
    const { bases, rows } = siteTextElementTiers(STATED, CLASSES);
    // The element's own default stays under every h3.
    expect(bases.h3?.base?.base).toMatchObject({ fontWeight: 700 });
    expect(JSON.stringify(bases.h3)).not.toContain("uppercase");
    // The row is apart, and holds the followed text style's whole look.
    expect(rows.h3?.base?.base).toMatchObject({
      fontSize: "22px",
      textTransform: "uppercase",
    });
    // A row stated with its own values is apart too.
    expect(rows.h2?.base?.base).toMatchObject({ fontFamily: "Georgia, serif" });
  });

  it("leaves Body and Links in the defaults, where no text style replaces them", () => {
    const { bases, rows } = siteTextElementTiers(
      { body: { fontSize: "18px" }, link: { color: "#00f" } },
      CLASSES
    );
    expect(bases.root?.base?.base).toMatchObject({ fontSize: "18px" });
    expect(bases.a?.base?.base).toMatchObject({ color: "#00f" });
    expect(rows.root).toBeUndefined();
    expect(rows.a).toBeUndefined();
  });
});

describe("a heading wearing a text style", () => {
  const not = ":where(:not(.nx-t-card-title, .nx-t-heading-4))";

  it("does not take its level's row: no capitals from the row's text style", () => {
    const { css } = compiled();
    // The row reaches only the h3s that wear no text style.
    const row = ruleAt(css, `:where(.nx-pb-page) h3${not}`);
    expect(row).toContain("text-transform: uppercase");
    // Every h3 keeps its own defaults, and nothing of the row.
    const own = ruleAt(css, ":where(.nx-pb-page) h3");
    expect(own).toContain("font-weight: 700");
    expect(own).not.toContain("text-transform");
    expect(own).not.toContain("22px");
  });

  it("does not take its level's font with a text style that sets only a size", () => {
    // "Heading 4" sets a size alone. The Heading 2 row's font is the row's,
    // so a Heading 2 wearing "Heading 4" draws the font around it, as the
    // text style draws it everywhere else, rather than Georgia.
    const { css } = compiled();
    const row = ruleAt(css, `:where(.nx-pb-page) h2${not}`);
    expect(row).toContain("font-family: Georgia, serif");
    expect(ruleAt(css, ":where(.nx-pb-page) h2")).not.toContain("Georgia");
  });

  it("writes the row on every heading while the site has no text styles", () => {
    const { css } = compiled([]);
    // Two rules on the plain element: its defaults, then the row over them.
    const rules = css
      .split("\n")
      .filter(line => line.startsWith(":where(.nx-pb-page) h2 {"));
    expect(rules).toHaveLength(2);
    expect(rules[1]).toContain("font-family: Georgia, serif");
    expect(css).not.toContain(":not(");
  });

  it("weighs one element, so a block's own class still beats the row", () => {
    const { css } = compiled();
    // `:where()` adds nothing: the row weighs what the bare `h3` does.
    expect(css).toContain(`:where(.nx-pb-page) h3${not} {`);
  });

  it("is traced as a row that a text style's wearer does not take", () => {
    const { trace } = compiled(CLASSES, true);
    const entries = trace ?? [];
    const query = {
      property: "text-transform",
      state: "base" as const,
      breakpoints: ["base"],
    };
    // A plain h3 shows the row's capitals...
    expect(
      styleOrigin(entries, { nodeId: "n1", tag: "h3" }, query)?.origin
    ).toMatchObject({ kind: "element", tag: "h3" });
    // ...and an h3 wearing "Heading 4" shows none.
    expect(
      styleOrigin(
        entries,
        { nodeId: "n1", tag: "h3", classIds: ["t-h4"] },
        query
      )
    ).toBeUndefined();
  });
});
