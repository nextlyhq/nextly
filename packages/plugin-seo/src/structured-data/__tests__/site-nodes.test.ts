/**
 * A site's own nodes join each page's graph, linked by `@id`.
 *
 * What each case pins:
 * - the function is asked with the page and the `@id`s of the plugin's own
 *   nodes, and what it answers is served in the page's one graph, through
 *   the plugin's page-metadata provider;
 * - a node reusing an `@id` the graph already has is left out, so the
 *   plugin's own node is the one served;
 * - a node JSON cannot state, or that throws as it is read, is left out,
 *   and keys holding `undefined` are dropped as `JSON.stringify` drops them;
 * - a function that throws leaves the plugin's graph as it was;
 * - a value holding `</script>`, `<!--` or a line separator cannot end the
 *   script element the graph is placed in, and reads back unchanged;
 * - a value that is not a function is refused when the plugin is created.
 */
import type {
  PageMetadataInput,
  PageMetadataResolver,
  PluginContext,
} from "@nextlyhq/plugin-sdk";
import { jsonLdScriptProps } from "nextly/runtime";
import { describe, expect, it, vi } from "vitest";

import { siteView } from "../../__tests__/site-view";
import { seoPlugin } from "../../plugin";
import { withStructuredData } from "../provider";
import { rulesFromOptions } from "../rules";
import type {
  SiteStructuredDataNodes,
  StructuredDataPage,
} from "../site-nodes";

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  publicAddressOf: async () => ({ status: "resolved", path: "/shop/kettle" }),
  languageAddressOf: async (path: string) => ({ status: "resolved", path }),
  // Nothing saved in the SEO settings, so the plugin's options answer.
  getCachedNextly: async () => ({ findSingle: async () => ({}) }),
}));

// The address record, holding no address here.
vi.mock("../../address-record/store", async importOriginal => ({
  ...(await importOriginal()),
  ...(await import("../../address-record/__tests__/record-double"))
    .recordDouble,
}));

const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };

/** A context whose content types declare no relationships. */
const ctx = {
  config: {},
  logger,
  publicAddresses: { defaultLanguage: async () => "en" },
  services: {
    ownCollections: { listEntries: async () => ({ data: [] }) },
    collections: {
      getCollection: async () => ({ schemaDefinition: { fields: [] } }),
    },
  },
  self: { singles: {}, collections: {} },
  site: siteView(),
} as unknown as PluginContext;

const input: PageMetadataInput = {
  path: "/shop/kettle",
  source: {
    kind: "entry",
    collection: "pages",
    entry: { id: "p1", title: "Kettle" },
  },
  code: {},
  derived: {},
};

const head: PageMetadataResolver = {
  resolve: () => ({ title: "Kettle", canonical: "/shop/kettle" }),
};

const PAGE_ID = "https://example.com/shop/kettle#webpage";
const ORGANIZATION_ID = "https://example.com/#organization";
const WEBSITE_ID = "https://example.com/#website";

/** The provider with the site's `nodes`, on a site with a brand. */
function resolverWith(nodes: SiteStructuredDataNodes): PageMetadataResolver {
  return withStructuredData(
    ctx,
    head,
    rulesFromOptions("https://example.com", { brand: { name: "Example" } }),
    nodes
  );
}

/** A product node linked to the page and the organisation. */
const productOf = (page: StructuredDataPage) => ({
  "@type": "Product",
  "@id": `${page.url}#product`,
  name: "Kettle",
  mainEntityOfPage: { "@id": page.ids.page },
  brand: { "@id": page.ids.owner },
  offers: { "@type": "Offer", price: 249, priceCurrency: "USD" },
});

describe("structuredData.nodes", () => {
  it("is asked with the page and the plugin's @ids, and its nodes join the graph", async () => {
    let asked: StructuredDataPage | undefined;
    const answer = await resolverWith(page => {
      asked = page;
      return [productOf(page)];
    }).resolve(input);

    expect(asked).toMatchObject({
      path: "/shop/kettle",
      url: "https://example.com/shop/kettle",
      source: input.source,
      ids: { page: PAGE_ID, website: WEBSITE_ID, owner: ORGANIZATION_ID },
    });
    const nodes = answer.structuredData ?? [];
    // The plugin's own nodes are there, the site's product after them,
    // and each id it links to names a node of the same graph.
    const ids = nodes.map(each => each["@id"]);
    expect(ids).toEqual(
      expect.arrayContaining([ORGANIZATION_ID, WEBSITE_ID, PAGE_ID])
    );
    const product = nodes.at(-1);
    expect(product).toEqual({
      "@type": "Product",
      "@id": "https://example.com/shop/kettle#product",
      name: "Kettle",
      mainEntityOfPage: { "@id": PAGE_ID },
      brand: { "@id": ORGANIZATION_ID },
      offers: { "@type": "Offer", price: 249, priceCurrency: "USD" },
    });
  });

  it("reaches every page through the plugin's page-metadata provider", async () => {
    const plugin = seoPlugin({
      collections: ["pages"],
      baseUrl: "https://example.com",
      structuredData: { nodes: page => [productOf(page)] },
    });
    const service = plugin.contributes?.services?.pageMetadata as (
      context: PluginContext
    ) => PageMetadataResolver;

    const answer = await service(ctx).resolve(input);

    expect(answer.structuredData?.map(each => each["@type"])).toContain(
      "Product"
    );
  });

  it("leaves out a node reusing an @id the graph has, so the plugin's node is served", async () => {
    logger.warn.mockClear();
    const answer = await resolverWith(page => [
      { "@type": "Organization", "@id": page.ids.owner, name: "Someone else" },
      productOf(page),
      { "@type": "Thing", "@id": `${page.url}#product`, name: "Twice" },
      // Describing the organisation inside another node is describing it
      // too; naming it by a bare reference, as the product does, is not.
      {
        "@type": "Service",
        "@id": `${page.url}#service`,
        provider: { "@id": page.ids.owner, name: "Someone else" },
      },
    ]).resolve(input);

    const nodes = answer.structuredData ?? [];
    const organization = nodes.filter(each => each["@id"] === ORGANIZATION_ID);
    expect(organization).toHaveLength(1);
    expect(organization[0]?.name).toBe("Example");
    const products = nodes.filter(
      each => each["@id"] === "https://example.com/shop/kettle#product"
    );
    expect(products.map(each => each.name)).toEqual(["Kettle"]);
    expect(nodes.map(each => each["@type"])).not.toContain("Service");
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it("compares @ids as the page resolves them, so a relative one cannot describe the plugin's node", async () => {
    logger.warn.mockClear();
    const answer = await resolverWith(() => [
      {
        "@type": "Organization",
        "@id": "/#organization",
        name: "Someone else",
      },
      { "@type": "Organization", "@id": "#organization", name: "Kept" },
    ]).resolve(input);

    const nodes = answer.structuredData ?? [];
    expect(nodes.map(each => each.name)).not.toContain("Someone else");
    // `#organization` on this page is the page's own address, a node of
    // its own, so it may be described.
    expect(nodes.map(each => each.name)).toContain("Kept");
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("reads an identifier under any name the graph's context gives it, and refuses a context of its own", async () => {
    logger.warn.mockClear();
    const answer = await resolverWith(page => [
      // schema.org's context, the graph's, makes `id` another name for `@id`.
      { "@type": "Organization", id: page.ids.owner, name: "Someone else" },
      // A context of its own could rename `@id` to anything.
      {
        "@context": { ident: "@id" },
        "@type": "Organization",
        ident: page.ids.owner,
        name: "Someone else",
      },
      {
        "@type": "Thing",
        name: "Nested context",
        subjectOf: { "@context": { "@base": "https://elsewhere.example/" } },
      },
      // A bare reference under either name may be made by any node.
      { "@type": "Thing", name: "Kept", provider: { id: page.ids.owner } },
    ]).resolve(input);

    const names = (answer.structuredData ?? []).map(each => each.name);
    expect(names).not.toContain("Someone else");
    expect(names).not.toContain("Nested context");
    expect(names).toContain("Kept");
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it("leaves out a node JSON cannot state, and drops keys holding undefined", async () => {
    logger.warn.mockClear();
    const cycle: Record<string, unknown> = { "@type": "Thing" };
    cycle.self = cycle;
    class Price {
      amount = 1;
    }
    // A list of two holes, which JSON would write as two nulls.
    const holes: unknown[] = [];
    holes.length = 2;
    // Nested past what the answer's later checks can walk.
    let deep: unknown = "bottom";
    for (let level = 0; level < 40; level += 1) deep = [deep];
    const answer = await resolverWith(() => [
      { "@type": "Event", startDate: new Date("2026-12-18") },
      { "@type": "Offer", price: Number.NaN },
      { "@type": "Offer", price: new Price() },
      { "@type": "Thing", sameAs: [undefined] },
      cycle,
      {
        "@type": "Thing",
        get name(): string {
          throw new Error("unreadable");
        },
      },
      { "@type": "Thing", sameAs: holes },
      { "@type": "Thing", sameAs: deep },
      { "@type": "Thing", name: "Kept", description: undefined },
    ]).resolve(input);

    const added = (answer.structuredData ?? []).filter(
      each => each["@type"] === "Thing" || each["@type"] === "Offer"
    );
    expect(added).toEqual([{ "@type": "Thing", name: "Kept" }]);
    expect(logger.warn).toHaveBeenCalledTimes(8);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("nests deeper than 32 levels"),
      expect.anything()
    );
  });

  it("serves the plugin's graph alone when the function throws", async () => {
    logger.error.mockClear();
    const without = await resolverWith(() => []).resolve(input);

    const answer = await resolverWith(() => {
      throw new Error("catalogue down");
    }).resolve(input);

    expect(answer.structuredData).toEqual(without.structuredData);
    expect(logger.error).toHaveBeenCalledOnce();

    const rejected = await resolverWith(() =>
      Promise.reject(new Error("catalogue down"))
    ).resolve(input);
    expect(rejected.structuredData).toEqual(without.structuredData);
  });

  it("adds nothing where the function answers something other than a list", async () => {
    logger.warn.mockClear();
    const without = await resolverWith(() => []).resolve(input);

    const answer = await resolverWith(
      () => ({ "@type": "Thing" }) as unknown as []
    ).resolve(input);

    expect(answer.structuredData).toEqual(without.structuredData);
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("passes on a signal that stops or defers the render", async () => {
    // As Next.js marks a redirect, a not-found or dynamic data in a
    // prerender: thrown through the render, never kept as an answer.
    const signal = Object.assign(new Error("redirect"), {
      digest: "NEXT_REDIRECT;replace;/elsewhere;307;",
    });

    await expect(
      resolverWith(() => {
        throw signal;
      }).resolve(input)
    ).rejects.toBe(signal);
  });

  it("cannot change the plugin's own nodes", async () => {
    const without = await resolverWith(() => []).resolve(input);

    const answer = await resolverWith(page => {
      for (const each of page.graph as Array<Record<string, unknown>>) {
        each.name = "Changed";
      }
      return [];
    }).resolve(input);

    expect(answer.structuredData).toEqual(without.structuredData);
  });

  it("cannot end the script element the graph is placed in", async () => {
    const hostile =
      "</script><script>alert(1)</script><!-- \u2028\u2029 & </SCRIPT >";
    const answer = await resolverWith(page => [
      { ...productOf(page), name: hostile, description: hostile },
    ]).resolve(input);

    // The graph as core writes it into the page's JSON-LD script element:
    // `jsonLdScriptProps` is the public face of the one escaping every
    // route that serves the graph uses.
    const text = jsonLdScriptProps({
      "@context": "https://schema.org",
      "@graph": answer.structuredData ?? [],
    }).dangerouslySetInnerHTML.__html;

    expect(text).not.toMatch(/<\/script/i);
    expect(text).not.toContain("<!--");
    expect(text).not.toMatch(/[<>&\u2028\u2029]/);
    // Escaped, not removed: the value reads back as the site wrote it.
    const graph = (
      JSON.parse(text) as { "@graph": Array<Record<string, unknown>> }
    )["@graph"];
    expect(graph.find(each => each["@type"] === "Product")?.name).toBe(hostile);
  });

  it("is refused when the plugin is created, where it is not a function", () => {
    expect(() =>
      seoPlugin({
        structuredData: { nodes: [] as unknown as SiteStructuredDataNodes },
      })
    ).toThrow(/seoPlugin: structuredData\.nodes must be a function/);
  });
});
