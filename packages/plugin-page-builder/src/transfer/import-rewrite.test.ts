import {
  COMPONENT_INSTANCE_TYPE,
  type BlockDocument,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  ownStylesIn,
  rewriteClass,
  rewriteDocument,
  type ReferenceMaps,
} from "./import-rewrite";

const maps: ReferenceMaps = {
  components: new Map([["c-src", "c-dst"]]),
  classes: new Map([["k-src", "k-dst"]]),
  tokens: {
    ids: new Map([["color.src", "color.dst"]]),
    identities: ["color.src"],
    from: "--site-",
    to: "--site-",
  },
  breakpoints: new Map([["tablet", "md"]]),
  media: new Map([["m-src", "m-dst"]]),
};

const lookups = {
  mediaProps: (type: string): readonly string[] =>
    type === "core/image" ? ["mediaId"] : [],
  imageExposures: (id: string): ReadonlySet<string> =>
    new Set(id === "c-src" ? ["photo"] : []),
};

/** A passage of one run of words in `style`. */
const words = (style: string) => ({
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text: "word", style }] },
    ],
  },
});

describe("rewriteDocument", () => {
  it("maps the site's colours on words in a block, a placement, a binding's fallback and a variant", () => {
    const from = "color: site-color(color.src);";
    const to = "color: site-color(color.dst);";
    const document = (style: string): ComponentDocument => ({
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "text",
          type: "core/rich-text",
          version: 1,
          props: { content: words(style), label: from },
        },
        {
          id: "bound",
          type: "core/rich-text",
          version: 1,
          props: {},
          bindings: {
            content: {
              source: "entry",
              path: "body",
              fallback: words(style),
            },
          },
        } as ComponentDocument["nodes"][number],
        {
          id: "copy",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: {
            componentId: style === from ? "c-src" : "c-dst",
            overrides: { body: words(style) },
          },
        },
      ],
      exposed: [],
      variants: { loud: { label: "Loud", overrides: { body: words(style) } } },
    });
    // The label is a plain string: words an author typed, so it stays.
    expect(rewriteDocument(document(from), maps, lookups)).toEqual(
      document(to)
    );
  });

  it("maps the variable a container names as its own content width", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "pattern",
      nodes: [
        {
          id: "band",
          type: "core/section",
          version: 1,
          props: { contained: true, contentWidth: { $token: "color.src" } },
        },
        {
          id: "img",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-src", contentWidth: { $token: "color.src" } },
        },
        {
          id: "typed",
          type: "core/section",
          version: 1,
          props: { contained: true, contentWidth: "1400px" },
        },
      ],
    };
    const [band, img, typed] = rewriteDocument(document, maps, lookups).nodes;
    expect(band?.props).toEqual({
      contained: true,
      contentWidth: { $token: "color.dst" },
    });
    // Beside a mapped media prop, both are mapped.
    expect(img?.props).toEqual({
      mediaId: "m-dst",
      contentWidth: { $token: "color.dst" },
    });
    expect(typed?.props).toEqual({ contained: true, contentWidth: "1400px" });
  });

  it("keeps a page's custom CSS and each block's as the author wrote them", () => {
    // The stored CSS keeps `selector`, so an imported block's CSS scopes to the
    // block wherever it lands: nothing in it is a reference to map.
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      settings: { customCss: ".page-mark { color: teal; }" },
      nodes: [
        {
          id: "band",
          type: "core/section",
          version: 1,
          props: {},
          customCss: "selector { border: 4px solid blue; }",
          slots: {
            children: [
              {
                id: "inner",
                type: "core/text",
                version: 2,
                props: {},
                customCss: "selector:hover { color: red; }",
              },
            ],
          },
        },
      ],
    };
    const rewritten = rewriteDocument(document, maps, lookups);
    expect(rewritten.settings?.customCss).toBe(".page-mark { color: teal; }");
    expect(rewritten.nodes[0]?.customCss).toBe(
      "selector { border: 4px solid blue; }"
    );
    expect(rewritten.nodes[0]?.slots?.children?.[0]?.customCss).toBe(
      "selector:hover { color: red; }"
    );
  });

  it("maps every reference and drops what sits under a breakpoint not kept", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "pattern",
      settings: { styles: { base: { gone: { color: "red" } } } },
      assets: { mediaIds: ["m-src"] },
      nodes: [
        {
          id: "box",
          type: "core/box",
          version: 1,
          props: {},
          classes: ["k-src", "k-unknown"],
          styles: {
            base: {
              base: { padding: { top: { $token: "color.src" } } },
              tablet: { color: { $token: "color.src" } },
              dropped: { color: "blue" },
            },
            hover: { dropped: { color: "blue" } },
          },
          visibility: { devices: { tablet: false, dropped: false } },
          slots: {
            children: [
              {
                id: "img",
                type: "core/image",
                version: 1,
                props: { mediaId: "m-src", alt: "m-src" },
              },
              {
                id: "place",
                type: COMPONENT_INSTANCE_TYPE,
                version: 1,
                props: {
                  componentId: "c-src",
                  variant: "v-1",
                  overrides: { photo: "m-src", title: "m-src" },
                },
              },
            ],
          },
        },
      ],
    };

    const rewritten = rewriteDocument(document, maps, lookups);

    expect(rewritten.settings).toEqual({});
    expect(rewritten.assets).toEqual({ mediaIds: ["m-dst"] });
    const box = rewritten.nodes[0];
    // A class the file does not carry is left behind, never bound by id.
    expect(box?.classes).toEqual(["k-dst"]);
    expect(box?.styles).toEqual({
      base: {
        base: { padding: { top: { $token: "color.dst" } } },
        md: { color: { $token: "color.dst" } },
      },
    });
    expect(box?.visibility).toEqual({ devices: { md: false } });
    const [image, placement] = box?.slots?.children ?? [];
    expect(image?.props).toEqual({ mediaId: "m-dst", alt: "m-src" });
    expect(placement?.props).toEqual({
      componentId: "c-dst",
      variant: "v-1",
      overrides: { photo: "m-dst", title: "m-src" },
    });
    // The source is left as it was.
    expect(document.nodes[0]?.classes).toEqual(["k-src", "k-unknown"]);
  });

  it("maps a media prop's media-id fallback as the prop's own id, and leaves an address fallback", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      assets: { mediaIds: ["m-src", "m-fallback-src"] },
      nodes: [
        {
          id: "img",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-src" },
          bindings: {
            mediaId: {
              $bind: "cover",
              source: "single",
              sourceKey: "home",
              fallback: "m-fallback-src",
            },
          },
        },
        {
          id: "address",
          type: "core/image",
          version: 1,
          props: {},
          bindings: {
            mediaId: { $bind: "cover", fallback: "/media/fallback.jpg" },
          },
        },
        {
          id: "heading",
          type: "core/heading",
          version: 1,
          props: {},
          bindings: { text: { $bind: "title", fallback: "m-src" } },
        },
      ],
    };
    const withFallback: ReferenceMaps = {
      ...maps,
      media: new Map([
        ["m-src", "m-dst"],
        ["m-fallback-src", "m-fallback-dst"],
      ]),
    };

    const rewritten = rewriteDocument(document, withFallback, lookups);

    const [image, address, heading] = rewritten.nodes;
    expect(image?.props).toEqual({ mediaId: "m-dst" });
    // The binding is otherwise kept as stored.
    expect(image?.bindings).toEqual({
      mediaId: {
        $bind: "cover",
        source: "single",
        sourceKey: "home",
        fallback: "m-fallback-dst",
      },
    });
    expect(address?.bindings).toEqual(document.nodes[1]?.bindings);
    // Only a media prop's fallback is a reference.
    expect(heading?.bindings).toEqual(document.nodes[2]?.bindings);
    expect(rewritten.assets).toEqual({
      mediaIds: ["m-dst", "m-fallback-dst"],
    });
    // The source is left as it was.
    expect(document.nodes[0]?.bindings?.mediaId?.fallback).toBe(
      "m-fallback-src"
    );
  });

  it("completes a media index that lists only the prop's id with the fallback's, mapped", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      assets: { mediaIds: ["m-src"] },
      nodes: [
        {
          id: "img",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-src" },
          bindings: {
            mediaId: { $bind: "cover", fallback: "m-fallback-src" },
          },
        },
      ],
    };
    const withFallback: ReferenceMaps = {
      ...maps,
      media: new Map([
        ["m-src", "m-dst"],
        ["m-fallback-src", "m-fallback-dst"],
      ]),
    };

    const rewritten = rewriteDocument(document, withFallback, lookups);

    // The media usage record reads only the index, so the fallback's file
    // would otherwise read as unused on the new site.
    expect(rewritten.assets).toEqual({
      mediaIds: ["m-dst", "m-fallback-dst"],
    });
    expect(document.assets).toEqual({ mediaIds: ["m-src"] });
  });

  it("adds no media index to a document that has none", () => {
    const rewritten = rewriteDocument(
      {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "img",
            type: "core/image",
            version: 1,
            props: { mediaId: "m-src" },
            bindings: { mediaId: { $bind: "cover", fallback: "m-src" } },
          },
        ],
      },
      maps,
      lookups
    );
    // A document without one is walked whole by the usage record.
    expect(rewritten).not.toHaveProperty("assets");
  });

  it("keeps a component's variant keys and maps the images they set", () => {
    const definition: ComponentDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "img",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-src" },
        },
      ],
      exposed: [
        {
          id: "photo",
          label: "Photo",
          nodeId: "img",
          propPath: "mediaId",
          type: "image",
        },
      ],
      variants: { "v-dark": { label: "Dark", overrides: { photo: "m-src" } } },
    };

    const rewritten = rewriteDocument(definition, maps, lookups);

    expect(rewritten.variants).toEqual({
      "v-dark": { label: "Dark", overrides: { photo: "m-dst" } },
    });
    expect(rewritten.exposed).toEqual(definition.exposed);
  });
});

describe("a component's block style values", () => {
  const styled = {
    ...lookups,
    styleExposures: (id: string): ReadonlySet<string> =>
      new Set(id === "c-src" ? ["look"] : []),
    // The component's own style, as the file holds it.
    ownStyle: (id: string, exposure: string): string =>
      id === "c-src" && exposure === "look" ? "k-src" : "",
  };

  it("maps a copy's style to the style as the site will hold it, and gives one the file doesn't carry the component's own", () => {
    const page: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "c-src", overrides: { look: "k-src" } },
        },
        {
          id: "b",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: {
            componentId: "c-src",
            overrides: { look: "k-gone", title: "Kept" },
          },
        },
        {
          id: "c",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "c-src", overrides: { look: "" } },
        },
      ],
    };
    const rewritten = rewriteDocument(page, maps, styled);
    expect(rewritten.nodes.map(node => node.props.overrides)).toEqual([
      { look: "k-dst" },
      // Not carried: the component's own style, as the site will hold it,
      // so the copy draws it ahead of any variant, as it did on the source,
      // never a style this site holds under the same id. The import is not
      // refused for it.
      { look: "k-dst", title: "Kept" },
      // The block's own look names no style.
      { look: "" },
    ]);
  });

  it("maps the style a component's variant chooses", () => {
    const definition: ComponentDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "chip",
          type: "core/button",
          version: 1,
          props: {},
          classes: ["k-src"],
        },
      ],
      exposed: [
        {
          id: "look",
          label: "Style",
          nodeId: "chip",
          propPath: "blockStyle",
          type: "style",
        },
      ],
      variants: { active: { label: "Active", overrides: { look: "k-src" } } },
    };
    const rewritten = rewriteDocument(definition, maps, styled);
    expect(rewritten.nodes[0]?.classes).toEqual(["k-dst"]);
    expect(rewritten.variants).toEqual({
      active: { label: "Active", overrides: { look: "k-dst" } },
    });
    // A variant's style the file does not carry is dropped: below a
    // variant comes only the component's own style.
    const gone = rewriteDocument(
      {
        ...definition,
        variants: {
          active: { label: "Active", overrides: { look: "k-gone" } },
        },
      },
      maps,
      styled
    );
    expect(gone.variants).toEqual({
      active: { label: "Active", overrides: {} },
    });
  });
});

describe("a file from a site with another variable prefix", () => {
  /** A file written under `--acme-`, read on a site writing `--site-`. */
  const acme: ReferenceMaps = {
    ...maps,
    tokens: {
      ids: new Map([
        ["color.src", "color.dst"],
        ["color.kept", "color.kept"],
      ]),
      identities: ["color.src", "color.kept"],
      from: "--acme-",
      to: "--site-",
    },
  };

  it("points every var() of a carried variable here, in styles and custom CSS", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      settings: {
        styles: {
          base: { base: { backgroundColor: "var(--acme-color-kept)" } },
        },
        customCss: ".mark { color: var(--acme-color-src); }",
      },
      nodes: [
        {
          id: "box",
          type: "core/box",
          version: 1,
          props: {},
          styles: {
            base: {
              base: {
                boxShadow: "0 0 4px var(--acme-color-src)",
                color: "var( --acme-color-kept, red)",
                // Not one of the file's variables: CSS the author typed.
                outlineColor: "var(--acme-color-src-dark)",
                borderColor: { $token: "color.src" },
              },
            },
          },
          customCss: "selector { border-color: var(--acme-color-kept); }",
        },
      ],
    };
    const rewritten = rewriteDocument(document, acme, lookups);
    expect(rewritten.settings).toEqual({
      styles: {
        base: { base: { backgroundColor: "var(--site-color-kept)" } },
      },
      customCss: ".mark { color: var(--site-color-dst); }",
    });
    expect(rewritten.nodes[0]?.styles).toEqual({
      base: {
        base: {
          boxShadow: "0 0 4px var(--site-color-dst)",
          color: "var( --site-color-kept, red)",
          outlineColor: "var(--acme-color-src-dark)",
          borderColor: { $token: "color.dst" },
        },
      },
    });
    expect(rewritten.nodes[0]?.customCss).toBe(
      "selector { border-color: var(--site-color-kept); }"
    );
  });

  it("points a shared style's var() here", () => {
    expect(
      rewriteClass(
        {
          id: "k-src",
          slug: "card",
          orderIndex: 0,
          styles: { base: { base: { color: "var(--acme-color-src)" } } },
        },
        "k-dst",
        "card",
        0,
        acme
      ).styles
    ).toEqual({ base: { base: { color: "var(--site-color-dst)" } } });
  });
});

describe("rewriteClass", () => {
  it("keeps a look bound to its block type", () => {
    // Rewritten as a plain style, an imported look would change its place in
    // the cascade and show where looks are kept out.
    expect(
      rewriteClass(
        {
          id: "look:core/button:outline",
          slug: "button-outline",
          orderIndex: 0,
          blockType: "core/button",
          styles: {},
        },
        "look:core/button:outline-2",
        "button-outline-2",
        4,
        maps
      ).blockType
    ).toBe("core/button");
  });

  it("names the class as the site will hold it, its styles mapped", () => {
    expect(
      rewriteClass(
        {
          id: "k-src",
          slug: "card",
          orderIndex: 3,
          styles: {
            base: {
              tablet: { color: { $token: "color.src" } },
              gone: { color: "red" },
            },
          },
        },
        "k-dst",
        "card-2",
        9,
        maps
      )
    ).toEqual({
      id: "k-dst",
      slug: "card-2",
      orderIndex: 9,
      styles: { base: { md: { color: { $token: "color.dst" } } } },
    });
  });
});

describe("ownStylesIn", () => {
  it("reads the style a component's block wears by the engine's rule, the last of two in library order", () => {
    const look = (id: string, orderIndex: number) => ({
      id,
      slug: id,
      orderIndex,
      styles: {},
      blockType: "core/button",
    });
    const own = ownStylesIn(
      [
        {
          id: "chip",
          content: {
            formatVersion: 1,
            kind: "component",
            nodes: [
              {
                id: "b",
                type: "core/button",
                version: 1,
                props: {},
                classes: ["early", "late", "shared"],
              },
            ],
            exposed: [
              {
                id: "look",
                label: "Style",
                nodeId: "b",
                propPath: "blockStyle",
                type: "style",
              },
            ],
          },
        },
      ],
      [look("early", 1), look("late", 2)]
    );
    expect(own("chip", "look")).toBe("late");
    expect(own("chip", "other")).toBe("");
  });
});
