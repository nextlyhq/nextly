/**
 * The starter header and footer's content, as stored.
 *
 * What a site draws from them is checked through the real published route in
 * `starter-seed.integration.test.ts`; this pins what makes them follow the
 * site: only core blocks, every colour and spacing step a design variable,
 * the name and year bound to the site, the footer's links a list of the
 * site's own pages collection; and what every starter header holds, from a
 * new site's seed and "Create a header" alike: one Menu holding the pages
 * it was given, by reference.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { headerBeforeTheMenu } from "../__tests__/starter-header-before-menu";

import { SITE_NAME_FALLBACK, starterDocument } from "./starter-documents";

type Json = Record<string, unknown>;

/** Every node of a document, depth first. */
function nodesOf(document: unknown): Json[] {
  const found: Json[] = [];
  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes as Json[]) {
      found.push(node);
      for (const slot of Object.values((node.slots ?? {}) as Json)) walk(slot);
    }
  };
  walk((document as { nodes?: unknown }).nodes);
  return found;
}

/** Every style value under a node's styles, with the property it sets. */
function styleValues(node: Json): [string, unknown][] {
  const out: [string, unknown][] = [];
  const walk = (property: string, value: unknown): void => {
    if (typeof value === "object" && value !== null && !("$token" in value)) {
      for (const [key, inner] of Object.entries(value)) {
        walk(property === "" || property === "base" ? key : property, inner);
      }
      return;
    }
    out.push([property, value]);
  };
  walk("", node.styles ?? {});
  return out;
}

const COLOUR_PROPERTIES = new Set(["color", "backgroundColor", "border"]);
const SPACING_PROPERTIES = new Set(["padding", "margin", "gap", "rowGap"]);

describe.each([
  ["header", starterDocument("header", "pages", ["p1", "p2"])],
  ["header with no pages", starterDocument("header", "pages", [])],
  ["footer", starterDocument("footer", "pages", [])],
] as const)("the starter %s", (label, document) => {
  const area = label.startsWith("header") ? "header" : "footer";
  const nodes = nodesOf(document);

  it("is a component built only from core blocks", () => {
    expect(document.kind).toBe("component");
    expect(nodes.length).toBeGreaterThan(3);
    for (const node of nodes) expect(String(node.type)).toMatch(/^core\//);
  });

  it("holds no fixed colour, and takes every spacing step from a design variable", () => {
    for (const node of nodes) {
      for (const [property, value] of styleValues(node)) {
        if (COLOUR_PROPERTIES.has(property) && typeof value === "string") {
          // A border's width and style are words or a hairline; only its
          // colour is a colour, and that is a variable.
          expect(value).not.toMatch(/#|rgb|hsl|oklch|color\(/i);
        }
        if (SPACING_PROPERTIES.has(property)) {
          // A spacing step is a design variable; "0" is no space at all.
          expect(value === "0" || typeof value === "object").toBe(true);
        }
        if (property === "fontSize") expect(value).toBe("inherit");
      }
    }
    const raw = JSON.stringify(document);
    expect(raw).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    // The only two literal lengths: the header's one-pixel rule and the
    // copyright line's word space, which grows with the text.
    const lengths = raw.match(/"\d+(\.\d+)?(px|r?em|vw|vh|%)"/g) ?? [];
    expect(lengths).toEqual(area === "header" ? ['"1px"'] : ['"0.25em"']);
  });

  it("binds the site's name, with its words while none is set", () => {
    const named = nodes.filter(node =>
      JSON.stringify(node.bindings ?? {}).includes('"applicationName"')
    );
    expect(named.length).toBeGreaterThan(0);
    for (const node of named) {
      expect(JSON.stringify(node.bindings)).toContain(
        `"fallback":"${SITE_NAME_FALLBACK}"`
      );
    }
  });

  it.skipIf(area === "header")(
    "lists the site's own pages collection as links, oldest first",
    () => {
      const lists = nodes.filter(node => node.type === "core/collection-loop");
      expect(lists).toHaveLength(1);
      expect(lists[0]?.props).toMatchObject({
        collection: "pages",
        sort: "createdAt",
        limit: 4,
      });
      expect(JSON.stringify(starterDocument(area, "site-pages", []))).toContain(
        '"collection":"site-pages"'
      );
    }
  );
});

describe("what the starter says", () => {
  it("offers Contact us to /contact in the header, and a Pages column and the year in the footer", () => {
    const header = JSON.stringify(starterDocument("header", "pages", []));
    expect(header).toContain('"label":"Contact us","href":"/contact"');
    expect(header).toContain('"href":"/"');
    const footer = JSON.stringify(starterDocument("footer", "pages", []));
    expect(footer).toContain('"text":"Pages"');
    expect(footer).toContain('"text":"©"');
    expect(footer).toContain('"$bind":"currentYear","source":"site"');
  });
});

describe("the starter header", () => {
  const pageIds = ["p1", "p2", "p3"];
  const header = starterDocument("header", "site-pages", pageIds);
  const nodes = nodesOf(header);
  const menus = nodes.filter(node => node.type === "core/menu");

  it("draws its page links with one Menu, holding the pages it was given as picked links, in order", () => {
    expect(menus).toHaveLength(1);
    // No list of pages: the Menu holds them.
    expect(nodes.some(node => node.type === "core/collection-loop")).toBe(
      false
    );
    const links = (menus[0]?.props as { links?: Json[] }).links;
    // Picked by reference only: no label (the page's title shows) and no
    // typed address.
    expect(links).toEqual(
      pageIds.map(id => ({
        id: expect.any(String),
        entryCollection: "site-pages",
        entryId: id,
      }))
    );
    expect(new Set(links?.map(link => link.id)).size).toBe(pageIds.length);
  });

  it("sits between the site's name on the left and Contact us on the right", () => {
    const bar = nodes.find(node => node.id === "starter-header-bar");
    const order = (node: Json | undefined): unknown[] =>
      (((node?.slots as Json | undefined)?.children ?? []) as Json[]).map(
        child => child.id
      );
    const [start, contact] = order(bar);
    expect(contact).toBe("starter-header-contact");
    expect(order(nodes.find(node => node.id === start))).toEqual([
      "starter-header-name",
      menus[0]?.id,
    ]);
  });

  it("takes the Menu's own defaults: no style, no phone setting, so ☰ shows at the first screen size below Desktop", () => {
    const menu = menus[0];
    expect(menu?.styles).toBeUndefined();
    expect(Object.keys((menu?.props ?? {}) as Json)).toEqual(["links"]);
  });

  it("holds at most five pages", () => {
    const many = starterDocument("header", "pages", [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    const menu = nodesOf(many).find(node => node.type === "core/menu");
    expect(
      ((menu?.props as { links: Json[] }).links ?? []).map(link => link.entryId)
    ).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("with no pages yet, holds no links and asks the builder for samples: its links never written", () => {
    const empty = starterDocument("header", "pages", []);
    const menu = nodesOf(empty).find(node => node.type === "core/menu");
    expect(menu?.props).toEqual({ samplesWhenEmpty: true });
    // Nothing saved as a sample link.
    expect(JSON.stringify(empty)).not.toMatch(/Page 1|"Sample/);
  });

  it("keeps everything else of the starter header as it was before the Menu: only the page links change", () => {
    const before = headerBeforeTheMenu("site-pages");
    const list = nodesOf(before).find(
      node => node.id === "starter-header-pages"
    );
    // The starter header with its Menu put back as the list of pages.
    const swapped = JSON.parse(
      JSON.stringify(header),
      (_key, value: unknown) =>
        typeof value === "object" &&
        value !== null &&
        (value as Json).type === "core/menu"
          ? list
          : value
    ) as unknown;
    expect(list).toBeDefined();
    expect(swapped).toEqual(before);
  });

  it("leaves the footer the same whatever pages the header is given", () => {
    expect(starterDocument("footer", "pages", pageIds)).toEqual(
      starterDocument("footer", "pages", [])
    );
  });
});

describe("the starter footer without its Pages column", () => {
  const without = starterDocument("footer", "pages", [], {
    withPagesColumn: false,
  });

  it("is the footer as designed with only its Pages column left out", () => {
    // The designed footer with its Pages column taken out of its columns.
    const designed = JSON.parse(
      JSON.stringify(starterDocument("footer", "pages", [])),
      (_key, value: unknown) =>
        Array.isArray(value)
          ? value.filter(
              item =>
                (item as Json | null)?.id !== "starter-footer-pages-column"
            )
          : value
    ) as unknown;
    expect(without).toEqual(designed);
    // The control: the designed footer does hold the column.
    expect(
      nodesOf(starterDocument("footer", "pages", [])).some(
        node => node.id === "starter-footer-pages-column"
      )
    ).toBe(true);
  });

  it("names no list and no field a visitor may not read", () => {
    const nodes = nodesOf(without);
    expect(nodes.some(node => node.type === "core/collection-loop")).toBe(
      false
    );
    expect(JSON.stringify(without)).not.toContain("createdAt");
    expect(JSON.stringify(without)).toContain('"text":"©"');
  });

  it("leaves the header as it is", () => {
    expect(
      starterDocument("header", "pages", ["p1"], { withPagesColumn: false })
    ).toEqual(starterDocument("header", "pages", ["p1"]));
  });
});

describe("what sites seeded before the header held a Menu store", () => {
  const hash = (document: unknown) =>
    createHash("sha256").update(JSON.stringify(document)).digest("hex");

  it("the footer is unchanged, byte for byte", () => {
    expect(hash(starterDocument("footer", "pages", []))).toBe(
      "04d3bfeb74dd961c6396b1eb3cb99db0579bc1cf8a9d34179d3900134de9637c"
    );
  });

  it("the header the tests stand in for it is the list design those sites hold, byte for byte", () => {
    expect(hash(headerBeforeTheMenu("pages"))).toBe(
      "f9745c82904fec165640c123a3cfde27384c5d78ab3c599a2dbb6bd47d4aa108"
    );
  });
});
