import { describe, expect, it } from "vitest";

import { SLUG_LINK_READS, slugLinkReads } from "./link-reads";

describe("what settling a link costs on a pages route", () => {
  it("adds one read for each collection searched before the link's own", () => {
    expect(slugLinkReads(["pages", "posts"], "pages")).toBe(SLUG_LINK_READS);
    expect(slugLinkReads(["pages", "posts"], "posts")).toBe(
      SLUG_LINK_READS + 1
    );
  });

  it("counts a collection named twice once, in the order it is first named, as the route searches it", () => {
    expect(slugLinkReads(["pages", "pages", "posts"], "posts")).toBe(
      SLUG_LINK_READS + 1
    );
  });
});
