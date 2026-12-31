/**
 * The site's root (`/`) held by the homepage: never given up by reconciling
 * a page's own claims, and held in every language the site serves.
 */
import { describe, expect, it } from "vitest";

import { claimKey, servedAddress, type ServedAddress } from "./claim-key";
import {
  holdsExactly,
  isRootClaim,
  rootLocalesOf,
  storedKey,
  type ClaimRow,
} from "./claim-store";
import { withRoot } from "./page-claims";

const at = (locale: string, path: string): ServedAddress => {
  const address = servedAddress(locale, path);
  if (address === null) throw new Error(`${path} names no address`);
  return address;
};

const claim = (address: ServedAddress): ClaimRow => ({
  id: `${address.locale}${address.segments.join("/")}`,
  key: storedKey(claimKey("address", address)),
  kind: "address",
  address,
  holder: { collection: "pages", id: "p1" },
  space: null,
  blockedBy: null,
});

describe("the root claim", () => {
  it("is kept when a page's own fields name only its own address", () => {
    const held = [claim(at("en", "/home")), claim(at("en", "/"))];
    // The page's own claims name `/home` alone; the root is the choice's.
    expect(
      holdsExactly(held, { addresses: [at("en", "/home")], spaces: [] })
    ).toBe(true);
  });

  it("is kept when the page is unpublished and names no address", () => {
    expect(
      holdsExactly([claim(at("en", "/"))], { addresses: [], spaces: [] })
    ).toBe(true);
  });

  it("still gives up a page's own address it no longer names", () => {
    const held = [claim(at("en", "/old")), claim(at("en", "/"))];
    expect(
      holdsExactly(held, { addresses: [at("en", "/new")], spaces: [] })
    ).toBe(false);
  });

  it("is told apart from a page's own address", () => {
    expect(isRootClaim(claim(at("en", "/")))).toBe(true);
    expect(isRootClaim(claim(at("en", "/home")))).toBe(false);
    expect(
      rootLocalesOf([claim(at("de", "/")), claim(at("en", "/home"))])
    ).toEqual(["de"]);
  });
});

describe("withRoot", () => {
  const own = { addresses: [at("en", "/home")], spaces: [] };

  it("adds the root in every language for the homepage", () => {
    const wanted = withRoot(own, ["en"], ["en", "de"]);
    expect(
      wanted.addresses.map(
        address => `${address.locale}:/${address.segments.join("/")}`
      )
    ).toEqual(["en:/", "de:/", "en:/home"]);
  });

  it("adds nothing for any other page", () => {
    expect(withRoot(own, [], ["en", "de"])).toBe(own);
  });
});
