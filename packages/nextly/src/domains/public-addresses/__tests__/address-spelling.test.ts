/**
 * One spelling for an address in a URL, used by every writer of one: the
 * route's own path (links, canonicals, redirects), a public address filled
 * from an entry, an entry's own address, and a preview link.
 *
 * What separates the one serialiser from several that agree today: a
 * decomposed value (`e` + a combining acute) is written in the composed form
 * addresses are stored in. Plain `encodeURIComponent`, which each writer used
 * on its own, writes the decomposed bytes, so a writer that bypasses the
 * serialiser names a different URL for the same entry.
 */
import { describe, expect, it } from "vitest";

import { previewUrlFromTemplate } from "../../collections/services/preview-url-resolver";
import { slugToPath } from "../../../runtime/routing/slug-param";
import { addressSegment, addressSegments } from "../address-spelling";
import { fillPublicAddress, ownAddressOf } from "../public-address-template";

const URDU = "ہمارے-بارے-میں";
const URDU_ENCODED =
  "%DB%81%D9%85%D8%A7%D8%B1%DB%92-%D8%A8%D8%A7%D8%B1%DB%92-%D9%85%DB%8C%DA%BA";
const COMPOSED = "café";
const DECOMPOSED = "café";

describe("an address as a URL writes it", () => {
  it("percent-encodes each segment as UTF-8 with capital hex digits", () => {
    expect(addressSegment(URDU)).toBe(URDU_ENCODED);
    expect(addressSegment("关于我们")).toBe(
      "%E5%85%B3%E4%BA%8E%E6%88%91%E4%BB%AC"
    );
    expect(addressSegments(["docs", COMPOSED])).toBe("docs/caf%C3%A9");
  });

  it("writes a decomposed value in the composed form addresses are stored in", () => {
    expect(addressSegment(DECOMPOSED)).toBe(addressSegment(COMPOSED));
    expect(encodeURIComponent(DECOMPOSED)).not.toBe(addressSegment(COMPOSED));
  });

  it("keeps a slash inside a segment from stepping out of it", () => {
    expect(addressSegment("a/b")).toBe("a%2Fb");
  });
});

describe("every writer of an address spells it by the one serialiser", () => {
  it("the route's own path, which links, canonicals and redirects use", () => {
    expect(slugToPath(URDU)).toBe(`/${URDU_ENCODED}`);
    expect(slugToPath(`docs/${DECOMPOSED}`)).toBe("/docs/caf%C3%A9");
  });

  it("a public address filled from an entry", () => {
    expect(fillPublicAddress("/blog/{slug}", { slug: URDU })).toBe(
      `/blog/${URDU_ENCODED}`
    );
    expect(fillPublicAddress("/blog/{slug}", { slug: DECOMPOSED })).toBe(
      "/blog/caf%C3%A9"
    );
    expect(
      fillPublicAddress(
        "/{slug}",
        { slug: `docs/${DECOMPOSED}` },
        { pathFields: ["slug"] }
      )
    ).toBe("/docs/caf%C3%A9");
  });

  it("an entry's own address, typed plainly or already escaped", () => {
    expect(ownAddressOf(`/${DECOMPOSED}`)).toEqual({
      status: "resolved",
      path: "/caf%C3%A9",
    });
    expect(ownAddressOf("/caf%C3%A9")).toEqual({
      status: "resolved",
      path: "/caf%C3%A9",
    });
  });

  it("only where it is an address: a query value keeps its own bytes", () => {
    expect(
      previewUrlFromTemplate("/preview?ref={ref}")({ ref: DECOMPOSED })
    ).toBe("/preview?ref=cafe%CC%81");
    expect(
      previewUrlFromTemplate("/blog/{slug}?ref={ref}")({
        slug: DECOMPOSED,
        ref: DECOMPOSED,
      })
    ).toBe("/blog/caf%C3%A9?ref=cafe%CC%81");
  });

  it("a preview link", () => {
    expect(
      previewUrlFromTemplate("/preview/{slug}")({ slug: DECOMPOSED })
    ).toBe("/preview/caf%C3%A9");
  });
});
