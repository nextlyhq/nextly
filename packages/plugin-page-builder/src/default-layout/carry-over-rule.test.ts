import {
  sitePartDefaults,
  type PartsSite,
  type PublishedSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { carriedPageParts, keptPartChoice } from "./carry-over-rule";

/** The site's default set: the Main header and the Main footer. */
const MAIN: PublishedSet = {
  id: "set-main",
  regions: [
    { area: "header", componentId: "h-main" },
    { area: "footer", componentId: "f-main" },
  ],
};

/** A second set with its own header and the default's footer. */
const PROMO: PublishedSet = {
  id: "set-promo",
  regions: [
    { area: "header", componentId: "h-promo" },
    { area: "footer", componentId: "f-main" },
  ],
};

/** A set with a header and no footer. */
const BARE: PublishedSet = {
  id: "set-bare",
  regions: [{ area: "header", componentId: "h-bare" }],
};

/** A site whose defaults come from `defaultSet`, every component published. */
function siteFrom(defaultSet: PublishedSet | null): PartsSite {
  return {
    defaults: sitePartDefaults({}, defaultSet),
    isPublished: () => true,
  };
}

const NOTHING = {};

describe("carriedPageParts", () => {
  it("follows the site default for a part the page's set shares with it, and names the part that differs", () => {
    expect(
      carriedPageParts(NOTHING, { set: PROMO }, siteFrom(MAIN))
    ).toStrictEqual({
      header: "h-promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });

  it("follows the site default for both parts of a page on the default set itself", () => {
    expect(
      carriedPageParts(NOTHING, { set: MAIN }, siteFrom(MAIN))
    ).toStrictEqual({
      header: null,
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });

  it("gives None for both parts to a page with the switch on, whatever the site's default draws", () => {
    expect(
      carriedPageParts(NOTHING, { switchedOff: true }, siteFrom(MAIN))
    ).toStrictEqual({
      header: null,
      noHeader: true,
      footer: null,
      noFooter: true,
    });
  });

  it("keeps a part the page chose on its own over the switch", () => {
    expect(
      carriedPageParts(
        { header: "h-own" },
        { switchedOff: true },
        siteFrom(MAIN)
      )
    ).toStrictEqual({
      header: "h-own",
      noHeader: false,
      footer: null,
      noFooter: true,
    });
  });

  it("follows the site default for a page whose set is not published or gone", () => {
    expect(carriedPageParts(NOTHING, null, siteFrom(MAIN))).toStrictEqual({
      header: null,
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });

  it("gives None for a part the set leaves empty while the site's default draws one", () => {
    expect(
      carriedPageParts(NOTHING, { set: BARE }, siteFrom(MAIN))
    ).toStrictEqual({
      header: "h-bare",
      noHeader: false,
      footer: null,
      noFooter: true,
    });
  });
});

describe("keptPartChoice", () => {
  it("follows the site default for an empty part when the site chose None for it", () => {
    const site: PartsSite = {
      defaults: sitePartDefaults({ noDefaultFooter: true }, MAIN),
      isPublished: () => true,
    };
    expect(keptPartChoice("footer", {}, { set: BARE }, site)).toStrictEqual({
      kind: "default",
    });
  });

  it("gives None for an empty part when the site has no default yet, which may draw one later", () => {
    expect(
      keptPartChoice("footer", {}, { set: BARE }, siteFrom(null))
    ).toStrictEqual({ kind: "none" });
  });

  it("keeps the page's own None even where the site's default draws none too", () => {
    const site: PartsSite = {
      defaults: sitePartDefaults({ noDefaultHeader: true }, null),
      isPublished: () => true,
    };
    expect(
      keptPartChoice("header", { noHeader: true }, null, site)
    ).toStrictEqual({ kind: "none" });
  });

  it("compares with the component the site's own default names, not its default set", () => {
    const site: PartsSite = {
      defaults: sitePartDefaults({ defaultHeader: "h-promo" }, MAIN),
      isPublished: () => true,
    };
    expect(keptPartChoice("header", {}, { set: PROMO }, site)).toStrictEqual({
      kind: "default",
    });
    expect(keptPartChoice("header", {}, { set: MAIN }, site)).toStrictEqual({
      kind: "component",
      id: "h-main",
    });
  });
});
