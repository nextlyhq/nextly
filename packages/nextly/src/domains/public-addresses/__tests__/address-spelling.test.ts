/**
 * One spelling for an address in a URL, used by every writer of one: the
 * route's own path (links, canonicals, redirects), a public address filled
 * from an entry, an entry's own address, and a preview link.
 *
 * What separates a correct serialiser from a plausible broken one: each
 * address is written exactly as stored, its bytes percent-encoded as UTF-8,
 * so a link names what the lookup will match. The slug rule stores addresses
 * composed; an address field of another name may hold a decomposed spelling,
 * and a serialiser that recomposed it would link to a spelling nothing holds.
 * Every writer gives the same answer for the same value.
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

  it("writes an address exactly as stored, never recomposing it", () => {
    expect(addressSegment(COMPOSED)).toBe("caf%C3%A9");
    expect(addressSegment(DECOMPOSED)).toBe("cafe%CC%81");
  });

  it("keeps a slash inside a segment from stepping out of it", () => {
    expect(addressSegment("a/b")).toBe("a%2Fb");
  });
});

describe("every writer of an address spells it by the one serialiser", () => {
  /** Each writer's address for one stored slug path. */
  const writers = (slug: string) => [
    slugToPath(slug),
    fillPublicAddress("/{slug}", { slug }, { pathFields: ["slug"] }),
    previewUrlFromTemplate("/{slug}", { pathFields: ["slug"] })({ slug }),
  ];

  it("gives one answer from the route's own path, a public address and a preview link", () => {
    for (const slug of [URDU, `docs/${COMPOSED}`, `docs/${DECOMPOSED}`]) {
      const [route, ...others] = writers(slug);
      for (const other of others) expect(other, slug).toBe(route);
    }
    expect(slugToPath(URDU)).toBe(`/${URDU_ENCODED}`);
    expect(slugToPath(`docs/${DECOMPOSED}`)).toBe("/docs/cafe%CC%81");
  });

  it("an entry's own address, typed plainly or already escaped", () => {
    expect(ownAddressOf(`/${COMPOSED}`)).toEqual({
      status: "resolved",
      path: "/caf%C3%A9",
    });
    expect(ownAddressOf("/caf%C3%A9")).toEqual({
      status: "resolved",
      path: "/caf%C3%A9",
    });
  });

  it("only where it is an address: a query value is encoded as data", () => {
    expect(
      previewUrlFromTemplate("/blog/{slug}?ref={ref}")({
        slug: URDU,
        ref: "a/b",
      })
    ).toBe(`/blog/${URDU_ENCODED}?ref=a%2Fb`);
  });
});
