import { describe, expect, it } from "vitest";

import { setsAsComponents } from "./sets-as-components";
import type { TransferFile } from "./transfer-contract";

/** A component the file carries, as an export writes it. */
function component(
  id: string,
  area: string
): TransferFile["components"][number] {
  return {
    id,
    title: id,
    slug: id,
    status: "published",
    area,
    content: { formatVersion: 1, kind: "component", nodes: [] },
  } as unknown as TransferFile["components"][number];
}

/** A file made from set `promo`: its own header and the site's footer. */
const SET_FILE = {
  format: "nextly-page-builder-transfer",
  formatVersion: 1,
  exportedAt: "2026-12-01T00:00:00.000Z",
  root: { kind: "layout", id: "promo" },
  components: [component("h-promo", "header"), component("f-main", "footer")],
  patterns: [],
  layouts: [
    {
      id: "promo",
      title: "Promo",
      slug: "promo",
      status: "published",
      areas: [
        { area: "header", component: "h-promo" },
        { area: "footer", component: "f-main" },
      ],
    },
  ],
  classes: [],
  tokens: [],
  breakpoints: [],
  media: [],
  blockTypes: [],
} as unknown as TransferFile;

describe("setsAsComponents", () => {
  it("imports a set's header and footer as components and adds no set", () => {
    const read = setsAsComponents(SET_FILE);
    expect(read.layouts).toStrictEqual([]);
    expect(read.components.map(item => item.id)).toStrictEqual([
      "h-promo",
      "f-main",
    ]);
  });

  it("reads a file made from a set as made from its header", () => {
    expect(setsAsComponents(SET_FILE).root).toStrictEqual({
      kind: "component",
      id: "h-promo",
    });
  });

  it("reads a set with no header as made from its footer", () => {
    const footerOnly = {
      ...SET_FILE,
      layouts: [
        {
          ...SET_FILE.layouts[0],
          areas: [{ area: "footer", component: "f-main" }],
        },
      ],
    } as TransferFile;
    expect(setsAsComponents(footerOnly).root).toStrictEqual({
      kind: "component",
      id: "f-main",
    });
  });

  it("leaves a file holding no set as it is", () => {
    const plain = {
      ...SET_FILE,
      root: { kind: "component", id: "h-promo" },
      layouts: [],
    } as TransferFile;
    expect(setsAsComponents(plain)).toBe(plain);
  });
});
