/**
 * The one rule for which Layout a page is drawn inside, over every
 * combination a writer can store: the switch on or off, the page naming
 * nothing, a published Layout, an unpublished one or one that is gone, and
 * the site default set and published, set and not published, or not set.
 */
import { describe, expect, it } from "vitest";

import type { LayoutRegion } from "./layout-regions";
import {
  PAGE_PARTS,
  pagePartChoices,
  partComponentIds,
  resolvePageLayout,
  resolvePagePart,
  resolvePageParts,
  sitePartDefaults,
  type LayoutSite,
  type PagePart,
  type PartDefault,
  type PartsSite,
} from "./resolve-layout";

/** A site whose published Layouts are `published`, and whose default is `defaultLayout`. */
function site(
  defaultLayout: string | null,
  published: readonly string[]
): LayoutSite {
  return { defaultLayout, isPublished: id => published.includes(id) };
}

const PAGE_CHOICES = [
  { name: "names nothing", layout: null },
  { name: "names a published Layout", layout: "blog" },
  { name: "names an unpublished Layout", layout: "draft-only" },
  { name: "names a Layout that is gone", layout: "deleted" },
] as const;

const DEFAULTS = [
  { name: "a published default", defaultLayout: "main" },
  { name: "an unpublished default", defaultLayout: "draft-only" },
  { name: "no default", defaultLayout: null },
] as const;

const PUBLISHED = ["main", "blog"];

describe("resolvePageLayout", () => {
  describe("with the header and footer switched off", () => {
    for (const choice of PAGE_CHOICES) {
      for (const fallback of DEFAULTS) {
        it(`draws no regions when the page ${choice.name}, with ${fallback.name}`, () => {
          expect(
            resolvePageLayout(
              { layout: choice.layout, noHeaderFooter: true },
              site(fallback.defaultLayout, PUBLISHED)
            )
          ).toEqual({ kind: "none", reason: "switched-off" });
        });
      }
    }
  });

  describe("with the switch off or unset", () => {
    for (const noHeaderFooter of [false, null, undefined]) {
      it(`uses the page's own published Layout (switch ${String(noHeaderFooter)})`, () => {
        expect(
          resolvePageLayout(
            { layout: "blog", noHeaderFooter },
            site("main", PUBLISHED)
          )
        ).toEqual({ kind: "layout", id: "blog", source: "page" });
      });
    }

    it("uses the default for a page that names nothing", () => {
      expect(
        resolvePageLayout({ layout: null }, site("main", PUBLISHED))
      ).toEqual({ kind: "layout", id: "main", source: "default" });
      expect(resolvePageLayout({}, site("main", PUBLISHED))).toEqual({
        kind: "layout",
        id: "main",
        source: "default",
      });
    });

    for (const gone of ["draft-only", "deleted"]) {
      it(`falls back to the default, and says from what, for a page naming "${gone}"`, () => {
        expect(
          resolvePageLayout({ layout: gone }, site("main", PUBLISHED))
        ).toEqual({
          kind: "layout",
          id: "main",
          source: "default",
          fellBackFrom: gone,
        });
      });
    }

    it("draws no regions, and says so, when the default is not published", () => {
      expect(
        resolvePageLayout({ layout: null }, site("draft-only", PUBLISHED))
      ).toEqual({ kind: "none", reason: "no-default" });
      expect(
        resolvePageLayout({ layout: "deleted" }, site("draft-only", PUBLISHED))
      ).toEqual({
        kind: "none",
        reason: "no-default",
        fellBackFrom: "deleted",
      });
    });

    it("draws no regions when no default is set", () => {
      expect(resolvePageLayout({}, site(null, PUBLISHED))).toEqual({
        kind: "none",
        reason: "no-default",
      });
    });

    it("still uses the page's own published Layout when the default is not usable", () => {
      // The page's choice does not depend on the default.
      expect(
        resolvePageLayout({ layout: "blog" }, site(null, PUBLISHED))
      ).toEqual({ kind: "layout", id: "blog", source: "page" });
    });
  });
});

/**
 * The per-part rule: a page's header and its footer are each resolved on
 * their own, from the page's choice for that part and the site's default for
 * that part.
 */
describe("resolvePagePart", () => {
  /** A site whose published components are `published`. */
  function parts(
    defaults: Partial<Record<PagePart, PartDefault>>,
    published: readonly string[]
  ): PartsSite {
    return {
      defaults: {
        header: defaults.header ?? null,
        footer: defaults.footer ?? null,
      },
      isPublished: id => published.includes(id),
    };
  }

  const LIVE = ["main-header", "promo-header", "main-footer", "new-footer"];

  for (const part of PAGE_PARTS) {
    describe(`the ${part}`, () => {
      const main = `main-${part}`;
      const promo = part === "header" ? "promo-header" : "new-footer";

      it("draws none for a page that chose None, whatever the site default", () => {
        expect(
          resolvePagePart(
            { kind: "none" },
            part,
            parts({ [part]: { kind: "component", id: main } }, LIVE)
          )
        ).toEqual({ kind: "none", reason: "chose-none" });
      });

      it("draws the component a page names while it is published", () => {
        expect(
          resolvePagePart(
            { kind: "component", id: promo },
            part,
            parts({ [part]: { kind: "component", id: main } }, LIVE)
          )
        ).toEqual({ kind: "component", id: promo, source: "page" });
      });

      it("still draws the page's own component when the site has no default", () => {
        expect(
          resolvePagePart(
            { kind: "component", id: promo },
            part,
            parts({}, LIVE)
          )
        ).toEqual({ kind: "component", id: promo, source: "page" });
      });

      for (const gone of ["draft-only", "deleted"]) {
        it(`falls back to the site default, and says from what, for a page naming "${gone}"`, () => {
          expect(
            resolvePagePart(
              { kind: "component", id: gone },
              part,
              parts({ [part]: { kind: "component", id: main } }, LIVE)
            )
          ).toEqual({
            kind: "component",
            id: main,
            source: "default",
            fellBackFrom: gone,
          });
        });
      }

      it("draws the site default for a page that follows it, while it is published", () => {
        expect(
          resolvePagePart(
            { kind: "default" },
            part,
            parts({ [part]: { kind: "component", id: main } }, LIVE)
          )
        ).toEqual({ kind: "component", id: main, source: "default" });
      });

      it("draws none, as the site chose, when the site default is None", () => {
        expect(
          resolvePagePart(
            { kind: "default" },
            part,
            parts({ [part]: { kind: "none" } }, LIVE)
          )
        ).toEqual({ kind: "none", reason: "default-none" });
        expect(
          resolvePagePart(
            { kind: "component", id: "deleted" },
            part,
            parts({ [part]: { kind: "none" } }, LIVE)
          )
        ).toEqual({
          kind: "none",
          reason: "default-none",
          fellBackFrom: "deleted",
        });
      });

      it("draws none, and says so, when the site default is unset or not published", () => {
        expect(
          resolvePagePart({ kind: "default" }, part, parts({}, LIVE))
        ).toEqual({
          kind: "none",
          reason: "no-default",
        });
        expect(
          resolvePagePart(
            { kind: "default" },
            part,
            parts({ [part]: { kind: "component", id: "draft-only" } }, LIVE)
          )
        ).toEqual({ kind: "none", reason: "no-default" });
        expect(
          resolvePagePart(
            { kind: "component", id: "deleted" },
            part,
            parts({ [part]: { kind: "component", id: "draft-only" } }, LIVE)
          )
        ).toEqual({
          kind: "none",
          reason: "no-default",
          fellBackFrom: "deleted",
        });
      });

      it("draws a published set's part as the set draws it, without asking about the component", () => {
        const none: PartsSite = { ...parts({}, []), isPublished: () => false };
        expect(
          resolvePagePart(
            { kind: "component", id: "set-part", set: "promo-set" },
            part,
            none
          )
        ).toEqual({
          kind: "component",
          id: "set-part",
          source: "page",
          set: "promo-set",
        });
        expect(
          resolvePagePart({ kind: "default" }, part, {
            ...none,
            defaults: {
              header: { kind: "component", id: "set-part", set: "main" },
              footer: { kind: "component", id: "set-part", set: "main" },
            },
          })
        ).toEqual({
          kind: "component",
          id: "set-part",
          source: "default",
          set: "main",
        });
      });

      it("reads only this part's default", () => {
        const other = part === "header" ? "footer" : "header";
        expect(
          resolvePagePart(
            { kind: "default" },
            part,
            parts({ [other]: { kind: "component", id: `main-${other}` } }, LIVE)
          )
        ).toEqual({ kind: "none", reason: "no-default" });
      });
    });
  }
});

describe("resolvePageParts", () => {
  const site: PartsSite = {
    defaults: {
      header: { kind: "component", id: "main-header" },
      footer: { kind: "component", id: "main-footer" },
    },
    isPublished: id => id !== "draft-only",
  };

  it("resolves each part on its own: the Promo header with the default footer", () => {
    expect(
      resolvePageParts(
        {
          header: { kind: "component", id: "promo-header" },
          footer: { kind: "default" },
        },
        site
      )
    ).toEqual({
      header: { kind: "component", id: "promo-header", source: "page" },
      footer: { kind: "component", id: "main-footer", source: "default" },
    });
  });

  it("follows a changed default footer on a page that chose its own header", () => {
    const changed: PartsSite = {
      ...site,
      defaults: {
        ...site.defaults,
        footer: { kind: "component", id: "new-footer" },
      },
    };
    expect(
      resolvePageParts(
        {
          header: { kind: "component", id: "promo-header" },
          footer: { kind: "default" },
        },
        changed
      ).footer
    ).toEqual({ kind: "component", id: "new-footer", source: "default" });
  });

  it("lets None on one part leave the other part alone", () => {
    expect(
      resolvePageParts(
        { header: { kind: "none" }, footer: { kind: "default" } },
        site
      )
    ).toEqual({
      header: { kind: "none", reason: "chose-none" },
      footer: { kind: "component", id: "main-footer", source: "default" },
    });
  });
});

describe("pagePartChoices", () => {
  const SET: readonly LayoutRegion[] = [
    { area: "header", componentId: "set-header" },
    { area: "footer", componentId: "set-footer" },
  ];

  it("offers the three values per part: the site default, a named component, or None", () => {
    expect(pagePartChoices({}, null)).toEqual({
      header: { kind: "default" },
      footer: { kind: "default" },
    });
    expect(pagePartChoices({ header: "promo", noFooter: true }, null)).toEqual({
      header: { kind: "component", id: "promo" },
      footer: { kind: "none" },
    });
  });

  it("lets None win over a component the same part also names", () => {
    expect(
      pagePartChoices({ header: "promo", noHeader: true }, null).header
    ).toEqual({
      kind: "none",
    });
  });

  it("reads an empty or blank name as no name", () => {
    expect(pagePartChoices({ header: null, footer: "" }, null)).toEqual({
      header: { kind: "default" },
      footer: { kind: "default" },
    });
  });

  describe("a page that still names a header & footer set", () => {
    it("draws the set's parts for every part it has not chosen itself", () => {
      expect(
        pagePartChoices({}, { set: { id: "promo-set", regions: SET } })
      ).toEqual({
        header: { kind: "component", id: "set-header", set: "promo-set" },
        footer: { kind: "component", id: "set-footer", set: "promo-set" },
      });
    });

    it("lets the page's own choice for a part win over its set", () => {
      expect(
        pagePartChoices(
          { header: "promo", noFooter: true },
          { set: { id: "promo-set", regions: SET } }
        )
      ).toEqual({
        header: { kind: "component", id: "promo" },
        footer: { kind: "none" },
      });
    });

    it("draws none for a part the set leaves empty", () => {
      expect(
        pagePartChoices(
          {},
          {
            set: {
              id: "promo-set",
              regions: [{ area: "header", componentId: "set-header" }],
            },
          }
        ).footer
      ).toEqual({ kind: "none" });
    });

    it("draws none for both parts while the old switch is on", () => {
      expect(pagePartChoices({}, { switchedOff: true })).toEqual({
        header: { kind: "none" },
        footer: { kind: "none" },
      });
      expect(
        pagePartChoices(
          { header: "promo" },
          { switchedOff: true, set: { id: "promo-set", regions: SET } }
        )
      ).toEqual({
        header: { kind: "component", id: "promo" },
        footer: { kind: "none" },
      });
    });
  });
});

describe("sitePartDefaults", () => {
  const SET: readonly LayoutRegion[] = [
    { area: "header", componentId: "set-header" },
    { area: "footer", componentId: "set-footer" },
  ];

  it("reads the stored default for each part, a component or None", () => {
    expect(
      sitePartDefaults(
        { defaultHeader: "main-header", noDefaultFooter: true },
        null
      )
    ).toEqual({
      header: { kind: "component", id: "main-header" },
      footer: { kind: "none" },
    });
  });

  it("reads an unset part from the site's default set while one is in use", () => {
    expect(
      sitePartDefaults(
        { defaultFooter: "new-footer" },
        { id: "main", regions: SET }
      )
    ).toEqual({
      header: { kind: "component", id: "set-header", set: "main" },
      footer: { kind: "component", id: "new-footer" },
    });
    expect(
      sitePartDefaults(
        {},
        { id: "main", regions: [{ area: "header", componentId: "set-header" }] }
      )
    ).toEqual({
      header: { kind: "component", id: "set-header", set: "main" },
      footer: { kind: "none" },
    });
  });

  it("answers unset for a part with no stored default and no default set", () => {
    expect(sitePartDefaults({}, null)).toEqual({ header: null, footer: null });
  });
});

describe("partComponentIds", () => {
  it("names each component a page or the site chose on its own, once, sorted", () => {
    expect(
      partComponentIds(
        {
          header: { kind: "component", id: "promo-header" },
          footer: { kind: "default" },
        },
        {
          header: { kind: "component", id: "main-header" },
          footer: { kind: "component", id: "main-footer" },
        }
      )
    ).toEqual(["main-footer", "main-header", "promo-header"]);
    expect(
      partComponentIds(
        {
          header: { kind: "component", id: "band" },
          footer: { kind: "component", id: "band" },
        },
        { header: null, footer: { kind: "none" } }
      )
    ).toEqual(["band"]);
  });

  it("leaves out a part drawn from a header & footer set, as the rule does", () => {
    // The rule draws a set's part without asking whether it is published, so
    // nobody reads its state: a page's own set and the site's default set.
    expect(
      partComponentIds(
        {
          header: { kind: "component", id: "set-header", set: "landing" },
          footer: { kind: "none" },
        },
        {
          header: { kind: "component", id: "main-header", set: "main" },
          footer: { kind: "component", id: "new-footer" },
        }
      )
    ).toEqual(["new-footer"]);
  });
});
