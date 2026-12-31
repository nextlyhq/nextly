/**
 * The page's Header and Footer rows as pure answers: what each offers and
 * selects, what each part of the page is drawn from, and what a choice in a
 * row writes, a page still on a header & footer set included.
 */
import { describe, expect, it } from "vitest";

import type { LayoutChoicesResponse } from "../layout-choices-contract";

import {
  drawnParts,
  partRowView,
  partsWriteFor,
  partValue,
  PART_NONE,
  PART_SITE_DEFAULT,
  type StoredPageParts,
} from "./page-parts-view";

/**
 * A site whose default set draws the Main header and the Main footer, a
 * second set (Landing) with its own header and the same footer, and, on its
 * own, a published Promo header.
 */
const choices: LayoutChoicesResponse = {
  items: [
    {
      id: "main",
      title: "Main",
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header", "footer"],
      regions: [
        { area: "header", componentId: "main-h" },
        { area: "footer", componentId: "main-f" },
      ],
    },
    {
      id: "landing",
      title: "Landing",
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header", "footer"],
      regions: [
        { area: "header", componentId: "landing-h" },
        { area: "footer", componentId: "main-f" },
      ],
    },
  ],
  meta: {
    defaultLayout: "main",
    defaultUnreadable: false,
    layoutsCollection: "layouts",
    canUpdateLayouts: true,
    more: false,
    matched: [],
    regionComponents: {},
    // The published definitions the selected and the default sets draw.
    regionDefinitions: {
      "main-h": { formatVersion: 1, kind: "page", nodes: [] },
      "main-f": { formatVersion: 1, kind: "page", nodes: [] },
      "landing-h": { formatVersion: 1, kind: "page", nodes: [] },
    },
    siteParts: {
      defaultHeader: null,
      noDefaultHeader: false,
      defaultFooter: null,
      noDefaultFooter: false,
    },
    partComponents: {
      promo: { title: "Promo", published: true },
      "main-h": { title: "Main header", published: true },
      "main-f": { title: "Main footer", published: true },
    },
  },
};

/** The headers the site has: published, marked "Use as: Header". */
const headers = [
  { id: "main-h", title: "Main header" },
  { id: "promo", title: "Promo" },
];

const follows: StoredPageParts = {
  layout: null,
  noHeaderFooter: false,
  header: null,
  noHeader: false,
  footer: null,
  noFooter: false,
};

describe("a Header row", () => {
  it("reads Site default until changed, and lists the site's other headers, with pictures, and None", () => {
    const view = partRowView("header", follows, choices, headers);
    expect(view.value).toBe(PART_SITE_DEFAULT);
    expect(view.options.map(option => [option.label, option.picture])).toEqual([
      ["Site default", [{ area: "header", componentId: "main-h" }]],
      // The site default's own header is the default, not another header.
      ["Promo", [{ area: "header", componentId: "promo" }]],
      ["None", []],
    ]);
    expect(view.options[0]?.note).toBe("Main header");
    expect(view.why).toBeUndefined();
  });

  it("selects the header the page chose, and None where it chose none", () => {
    expect(
      partRowView("header", { ...follows, header: "promo" }, choices, headers)
        .value
    ).toBe(partValue("promo"));
    expect(
      partRowView("footer", { ...follows, noFooter: true }, choices, []).value
    ).toBe(PART_NONE);
  });

  it("says when the chosen header isn't published, so the site default shows", () => {
    const draft: LayoutChoicesResponse = {
      ...choices,
      meta: {
        ...choices.meta,
        partComponents: {
          ...choices.meta.partComponents,
          promo: { title: "Promo", published: false },
        },
      },
    };
    const view = partRowView(
      "header",
      { ...follows, header: "promo" },
      draft,
      []
    );
    expect(view.why).toBe("Promo isn't published, so the site default shows.");
    // Not in the list of published headers, and still named and selected.
    expect(view.options.map(option => option.label)).toContain("Promo");
  });

  it("shows None on both rows for a page with the old switch on", () => {
    const off = { ...follows, noHeaderFooter: true };
    expect(partRowView("header", off, choices, headers).value).toBe(PART_NONE);
    expect(partRowView("footer", off, choices, []).value).toBe(PART_NONE);
  });

  it("can't be changed where the page names a set this author can't view", () => {
    const view = partRowView(
      "header",
      { ...follows, layout: "hidden" },
      choices,
      headers
    );
    expect(view.readOnly).toBe(true);
  });
});

describe("what each part of the page is drawn from", () => {
  it("draws the page's own header and keeps following the site's footer", () => {
    const parts = drawnParts({ ...follows, header: "promo" }, choices);
    expect(parts.header.resolution).toMatchObject({
      kind: "component",
      id: "promo",
      source: "page",
    });
    expect(parts.footer.resolution).toMatchObject({
      kind: "component",
      id: "main-f",
      source: "default",
    });
  });

  it("draws the site's own default footer over its default set's", () => {
    const own: LayoutChoicesResponse = {
      ...choices,
      meta: {
        ...choices.meta,
        siteParts: { ...choices.meta.siteParts, defaultFooter: "promo-f" },
        partComponents: {
          ...choices.meta.partComponents,
          "promo-f": { title: "Promo footer", published: true },
        },
      },
    };
    expect(drawnParts(follows, own).footer.resolution).toMatchObject({
      kind: "component",
      id: "promo-f",
    });
  });
});

describe("a site default this author can't read", () => {
  it("is not taken for the default set's part, which the site does not draw", () => {
    const hidden: LayoutChoicesResponse = {
      ...choices,
      meta: { ...choices.meta, sitePartsUnreadable: { header: true } },
    };
    expect(drawnParts(follows, hidden).header.resolution).toMatchObject({
      kind: "none",
    });
    expect(
      partRowView("header", follows, hidden, headers).options[0]?.note
    ).toBe("A header you can't view");
  });
});

describe("what a choice in a row writes", () => {
  it("names the header and leaves the footer following the site", () => {
    expect(
      partsWriteFor("header", partValue("promo"), follows, choices)
    ).toEqual({
      layout: null,
      noHeaderFooter: false,
      header: "promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });

  it("writes None for the footer only", () => {
    expect(partsWriteFor("footer", PART_NONE, follows, choices)).toMatchObject({
      header: null,
      noHeader: false,
      footer: null,
      noFooter: true,
    });
  });

  it("moves a page off its set, keeping a footer equal to the site's following the site", () => {
    // Landing's footer is the default's own: it keeps following the site.
    expect(
      partsWriteFor(
        "header",
        partValue("promo"),
        { ...follows, layout: "landing" },
        choices
      )
    ).toEqual({
      layout: null,
      noHeaderFooter: false,
      header: "promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });

  it("moves a page off its set, naming the part that differs from the site's", () => {
    // Landing's header differs from the default's: changing the footer keeps
    // the Landing header by name.
    expect(
      partsWriteFor(
        "footer",
        PART_NONE,
        { ...follows, layout: "landing" },
        choices
      )
    ).toMatchObject({
      layout: null,
      header: "landing-h",
      noHeader: false,
      noFooter: true,
    });
  });

  it("keeps the switch's None on the part not chosen where the site's default draws none there yet", () => {
    // The default set fills no footer, and the site chose none of its own.
    const headerOnly: LayoutChoicesResponse = {
      ...choices,
      items: choices.items.map(item =>
        item.id === "main"
          ? {
              ...item,
              areasFilled: ["header"],
              regions: [{ area: "header", componentId: "main-h" }],
            }
          : item
      ),
    };
    expect(
      partsWriteFor(
        "header",
        PART_SITE_DEFAULT,
        { ...follows, noHeaderFooter: true },
        headerOnly
      )
    ).toMatchObject({ noHeader: false, footer: null, noFooter: true });
  });

  it("turns the old switch into None on the part not chosen", () => {
    expect(
      partsWriteFor(
        "header",
        PART_SITE_DEFAULT,
        { ...follows, noHeaderFooter: true },
        choices
      )
    ).toEqual({
      layout: null,
      noHeaderFooter: false,
      header: null,
      noHeader: false,
      footer: null,
      noFooter: true,
    });
  });
});
