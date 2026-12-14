import { afterEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { addressFrom } from "../public-address";
import {
  clearSiteRoot,
  hasSiteRoot,
  ownsSiteContent,
  registerSiteRoot,
  siteRootIn,
} from "../site-root";

/** A site whose plugin `@test/guides` contributes `guides` (the site's content) and `notes`. */
const config = {
  plugins: [
    {
      name: "@test/guides",
      contributes: { collections: [{ slug: "guides" }, { slug: "notes" }] },
    },
  ],
  collections: [
    { slug: "guides", siteContent: true, publicAddress: "/guides/{slug}" },
    { slug: "notes" },
    { slug: "posts", siteContent: true },
  ],
} as never;

const owner = "plugin:@test/guides" as const;

afterEach(() => {
  clearSiteRoot();
});

/** The developer's reason a registration was refused. */
function reasonOf(work: () => unknown): string | undefined {
  try {
    work();
  } catch (error) {
    if (NextlyError.is(error)) return error.logMessage;
    throw error;
  }
  return undefined;
}

describe("ownsSiteContent", () => {
  it("is the plugin contributing the collection as the site's content alone", () => {
    expect(ownsSiteContent(config, owner, "guides")).toBe(true);
    // Its own, but not the site's content.
    expect(ownsSiteContent(config, owner, "notes")).toBe(false);
    // The site's content, but not its own.
    expect(ownsSiteContent(config, owner, "posts")).toBe(false);
    expect(ownsSiteContent(config, "plugin:@test/other", "guides")).toBe(false);
  });
});

describe("registerSiteRoot", () => {
  it("answers the entry the plugin chooses, in the language asked, the default where none is", async () => {
    const asked: string[] = [];
    registerSiteRoot(
      "guides",
      owner,
      async locale => {
        asked.push(locale);
        return locale === "en" ? "7" : null;
      },
      config
    );
    expect(hasSiteRoot("guides")).toBe(true);
    expect(await siteRootIn("guides", "en")).toBe("7");
    expect(await siteRootIn("guides", "de")).toBeNull();
    expect(await siteRootIn("guides", undefined)).toBe("7");
    // Another collection is never asked.
    expect(await siteRootIn("posts", "en")).toBeNull();
    expect(asked).toEqual(["en", "de", "en"]);
  });

  it("refuses a collection the plugin does not contribute as the site's content", () => {
    expect(
      reasonOf(() => registerSiteRoot("notes", owner, async () => null, config))
    ).toBe(
      'Only the plugin that contributes "notes" with siteContent: true can choose which of its entries is served at the site\'s home root.'
    );
    expect(hasSiteRoot("notes")).toBe(false);
  });

  it("refuses a second answer for the one home root, and takes its own back", () => {
    const undo = registerSiteRoot("guides", owner, async () => null, config);
    const second = {
      plugins: [
        {
          name: "@test/docs",
          contributes: { collections: [{ slug: "docs" }] },
        },
      ],
      collections: [{ slug: "docs", siteContent: true }],
    } as never;
    expect(
      reasonOf(() =>
        registerSiteRoot("docs", "plugin:@test/docs", async () => null, second)
      )
    ).toBe(
      'The site\'s home root is already answered for "guides". A site has one home root, so only one collection can serve it.'
    );
    undo();
    expect(hasSiteRoot("guides")).toBe(false);
    registerSiteRoot("docs", "plugin:@test/docs", async () => null, second);
    expect(hasSiteRoot("docs")).toBe(true);
  });
});

describe("addressFrom, with an entry chosen for the home root", () => {
  const guides = { kind: "collection", slug: "guides" } as const;
  const declared = { template: "/guides/{slug}", pathFields: [] };

  it("answers the root for that entry alone, whatever its own address", () => {
    expect(
      addressFrom(guides, declared, { id: 7, slug: "welcome" }, "7")
    ).toEqual({ status: "resolved", path: "/" });
    expect(
      addressFrom(guides, declared, { id: 8, slug: "install" }, "7")
    ).toEqual({ status: "resolved", path: "/guides/install" });
    expect(
      addressFrom(guides, declared, { id: 7, slug: "welcome" }, null)
    ).toEqual({ status: "resolved", path: "/guides/welcome" });
  });

  it("answers none for a type with no address, a root chosen or not", () => {
    expect(addressFrom(guides, undefined, { id: 7 }, "7")).toEqual({
      status: "none",
    });
  });
});
