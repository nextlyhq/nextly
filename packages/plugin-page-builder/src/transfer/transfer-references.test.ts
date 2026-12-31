import {
  COMPONENT_INSTANCE_TYPE,
  createBlockRegistry,
  type BlockDocument,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  collectDocumentReferences,
  emptyReferences,
  fallbackMediaIdOf,
  imageExposureIds,
  mediaIdOf,
  registryMediaProps,
} from "./transfer-references";

const mediaProps = (type: string): readonly string[] =>
  type === "core/image" ? ["mediaId"] : [];

function sorted(set: ReadonlySet<string>): string[] {
  return [...set].sort();
}

describe("collectDocumentReferences", () => {
  it("reads classes, tokens, breakpoints, hide settings, media and types through every slot", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "pattern",
      settings: {
        styles: { base: { base: { color: { $token: "color.page" } } } },
      },
      nodes: [
        {
          id: "box",
          type: "core/box",
          version: 1,
          props: {},
          classes: ["c-card"],
          styles: {
            base: { tablet: { padding: { top: { $token: "space.lg" } } } },
            hover: { base: { color: { $token: "color.accent" } } },
          },
          slots: {
            children: [
              {
                id: "img",
                type: "core/image",
                version: 1,
                props: { mediaId: "m-1", src: "m-not-media" },
                visibility: { devices: { phone: false } },
              },
            ],
          },
        },
      ],
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, { mediaProps });

    expect(sorted(into.classes)).toEqual(["c-card"]);
    expect(sorted(into.tokens)).toEqual([
      "color.accent",
      "color.page",
      "space.lg",
    ]);
    expect(sorted(into.breakpoints)).toEqual(["base", "phone", "tablet"]);
    expect(sorted(into.media)).toEqual(["m-1"]);
    expect(sorted(into.blockTypes)).toEqual(["core/box", "core/image"]);
    expect(into.components.size).toBe(0);
  });

  it("reads the variable a container names as its own content width", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "pattern",
      nodes: [
        {
          id: "band",
          type: "core/section",
          version: 1,
          props: { contained: true, contentWidth: { $token: "content.wide" } },
        },
        {
          id: "typed",
          type: "core/section",
          version: 1,
          props: { contained: true, contentWidth: "1400px" },
        },
      ],
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, { mediaProps });
    expect(sorted(into.tokens)).toEqual(["content.wide"]);
  });

  it("carries the site's colours words take, in a block, a placement and a variant", () => {
    const words = (id: string) => ({
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [
              { type: "text", text: "word", style: `color: site-color(${id})` },
            ],
          },
        ],
      },
    });
    const document: ComponentDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "text",
          type: "core/rich-text",
          version: 1,
          props: {
            content: words("color.block"),
            label: "color: site-color(color.typed)",
          },
        },
        {
          id: "copy",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: {
            componentId: "c-1",
            overrides: { body: words("color.copy") },
          },
        },
      ],
      exposed: [],
      variants: {
        loud: { label: "Loud", overrides: { body: words("color.variant") } },
      },
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, { mediaProps });
    expect(sorted(into.tokens)).toEqual([
      "color.block",
      "color.copy",
      "color.variant",
    ]);
  });

  it("carries the variables `$token` names and no var() in a value's CSS text", () => {
    // A shadow keeps its colour as `var()` of the colour's custom property.
    // An export's variables are the ones `$token` names; the usage index's
    // key for a property never reaches its list.
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "pattern",
      nodes: [
        {
          id: "card",
          type: "core/box",
          version: 1,
          props: {},
          styles: {
            base: {
              base: {
                boxShadow: "0 1px 2px var(--site-color-ink)",
                color: { $token: "color.brand" },
              },
            },
          },
        },
      ],
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, { mediaProps });
    expect(sorted(into.tokens)).toEqual(["color.brand"]);
  });

  it("reads a placement's component, its image values and its own slot content, never its type", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "p",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: {
            componentId: "card",
            overrides: { photo: "m-2", heading: "m-3-is-text" },
          },
          slots: {
            body: [{ id: "t", type: "core/text", version: 1, props: {} }],
          },
        },
      ],
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, {
      mediaProps,
      imageExposures: id => new Set(id === "card" ? ["photo"] : []),
    });

    expect(sorted(into.components)).toEqual(["card"]);
    expect(sorted(into.media)).toEqual(["m-2"]);
    expect(sorted(into.blockTypes)).toEqual(["core/text"]);
  });

  it("reads the media a component's variants set on its image exposures", () => {
    const definition: ComponentDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "img",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-own" },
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
        {
          id: "title",
          label: "Title",
          nodeId: "img",
          propPath: "alt",
          type: "text",
        },
      ],
      variants: {
        v1: { label: "Dark", overrides: { photo: "m-dark", title: "m-not" } },
      },
    };
    const into = emptyReferences();
    collectDocumentReferences(definition, into, { mediaProps });

    expect(sorted(into.media)).toEqual(["m-dark", "m-own"]);
    expect(sorted(imageExposureIds(definition))).toEqual(["photo"]);
  });

  it("reads the media a document lists among its assets", () => {
    const into = emptyReferences();
    collectDocumentReferences(
      {
        formatVersion: 1,
        kind: "page",
        nodes: [],
        assets: { mediaIds: ["m-9"] },
      },
      into,
      { mediaProps }
    );
    expect(sorted(into.media)).toEqual(["m-9"]);
  });

  it("reads the media id a media prop's binding falls back to, never an address fallback or another prop's", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "bound-image",
          type: "core/image",
          version: 1,
          props: { mediaId: "m-own" },
          bindings: { mediaId: { $bind: "cover", fallback: "m-fallback" } },
          slots: {
            children: [
              {
                id: "nested-image",
                type: "core/image",
                version: 1,
                props: {},
                bindings: {
                  mediaId: { $bind: "cover", fallback: "m-nested" },
                },
              },
            ],
          },
        },
        {
          id: "address-fallback",
          type: "core/image",
          version: 1,
          props: {},
          bindings: {
            mediaId: { $bind: "cover", fallback: "/media/fallback.jpg" },
          },
        },
        {
          // A text prop's fallback that looks like an id is no media.
          id: "heading",
          type: "core/heading",
          version: 1,
          props: {},
          bindings: { text: { $bind: "title", fallback: "m-not-media" } },
        },
      ],
    };
    const into = emptyReferences();
    collectDocumentReferences(document, into, { mediaProps });
    expect(sorted(into.media)).toEqual(["m-fallback", "m-nested", "m-own"]);
  });

  it("reads a fallback's media id a document lists among its assets", () => {
    const into = emptyReferences();
    collectDocumentReferences(
      {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "bound-image",
            type: "core/image",
            version: 1,
            props: {},
            bindings: { mediaId: { $bind: "cover", fallback: "m-fallback" } },
          },
        ],
        assets: { mediaIds: ["m-fallback"] },
      },
      into,
      { mediaProps }
    );
    expect(sorted(into.media)).toEqual(["m-fallback"]);
  });
});

describe("fallbackMediaIdOf", () => {
  const imageWith = (binding: unknown) =>
    ({
      id: "img",
      type: "core/image",
      version: 1,
      props: {},
      bindings: { mediaId: binding },
    }) as BlockDocument["nodes"][number];

  it("takes a fallback that is a media id, trimmed as the renderer reads it", () => {
    expect(
      fallbackMediaIdOf(
        imageWith({ $bind: "cover", fallback: " m-1 " }),
        "mediaId"
      )
    ).toBe("m-1");
  });

  it("takes no address, no unsafe value, no non-string and no missing fallback", () => {
    for (const fallback of [
      "https://cdn.example/a.jpg",
      "/media/a.jpg",
      "javascript:alert(1)",
      "//elsewhere.example/a.png",
      "",
      7,
      undefined,
    ]) {
      expect(
        fallbackMediaIdOf(imageWith({ $bind: "cover", fallback }), "mediaId")
      ).toBeUndefined();
    }
    expect(fallbackMediaIdOf(imageWith("m-1"), "mediaId")).toBeUndefined();
    expect(
      fallbackMediaIdOf(imageWith({ $bind: "cover", fallback: "m-1" }), "src")
    ).toBeUndefined();
  });
});

describe("mediaIdOf", () => {
  it("takes a non-empty string or a finite number, and nothing else", () => {
    expect(mediaIdOf("m")).toBe("m");
    expect(mediaIdOf(7)).toBe("7");
    expect(mediaIdOf("")).toBeUndefined();
    expect(mediaIdOf({ id: "m" })).toBeUndefined();
    expect(mediaIdOf(Number.NaN)).toBeUndefined();
  });
});

describe("registryMediaProps", () => {
  const CARD = "test/transfer-card";
  /** The site's block registry the card is registered in. */
  const blocks = createBlockRegistry();

  it("lists a block's media and upload props alike, and no other", () => {
    // An `upload` prop holds a media id as a `media` prop does, so its value
    // and its binding's fallback must be carried by a transfer too.
    if (!blocks.has(CARD)) {
      blocks.register(
        [
          {
            name: CARD,
            version: 1,
            description: "A card with two images and a caption.",
            example: { props: {} },
            render: () => null,
            props: {
              photo: { type: "media" },
              cover: { type: "upload" },
              caption: { type: "text", role: "content" },
            },
            defaultProps: { caption: "" },
          },
        ] as never,
        { source: "test" } as never
      );
    }

    expect([...registryMediaProps(blocks, CARD)].sort()).toEqual([
      "cover",
      "photo",
    ]);
    expect(registryMediaProps(blocks, "test/not-registered")).toEqual([]);
  });
});

describe("a component's block style values", () => {
  it("carries the styles a copy and a variant choose, and not the block's own look", () => {
    const definition: ComponentDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "chip",
          type: "core/button",
          version: 1,
          props: {},
          classes: ["chip-dark"],
        },
        {
          id: "nested",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "badge", overrides: { tone: "badge-loud" } },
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
      variants: {
        active: { label: "Active", overrides: { look: "chip-yellow" } },
        plain: { label: "Plain", overrides: { look: "" } },
      },
    };
    const into = emptyReferences();
    collectDocumentReferences(definition, into, {
      mediaProps,
      styleExposures: id => new Set(id === "badge" ? ["tone"] : []),
    });
    expect(sorted(into.classes)).toEqual([
      "badge-loud",
      "chip-dark",
      "chip-yellow",
    ]);
  });
});
