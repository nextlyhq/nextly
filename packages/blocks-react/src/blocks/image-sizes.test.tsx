/**
 * An Image block on a published page offers copies sized to where it sits,
 * and the page's first block's images, and any the author loads at once, load
 * first.
 *
 * Rendered through the page renderer with the context a route builds, so the
 * slot each device draws comes from the site's breakpoints and the copies
 * from a stub of the site's media, which records every width asked for.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { imageSizingFor, type ImageCopy } from "../image-slot";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";
import { coreBlocks } from "./index";

const BREAKPOINTS = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

/** The widths a site keeps copies at, as core media does. */
const KEPT = [96, 160, 240, 320, 640, 960, 1280, 1920];

const image = (id: string, props: Record<string, unknown>): BlockNode => ({
  id,
  type: "core/image",
  version: 1,
  props: { alt: "A view", ...props },
});

const box = (
  id: string,
  children: BlockNode[],
  type = "core/box"
): BlockNode => ({
  id,
  type,
  version: 1,
  props: { as: "div" },
  slots: { children },
});

async function render(
  nodes: BlockNode[],
  options: {
    copies?: boolean;
    /** Whether the site's block defaults for the Image block set a size or a proportion. */
    imageBaseShaped?: boolean;
  } = {}
): Promise<{ html: string; asked: { source: unknown; upTo: number }[] }> {
  const asked: { source: unknown; upTo: number }[] = [];
  const document: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
  };
  const context = {
    ...createStandaloneContext({
      resolveMedia: async (id: string) =>
        id === "photo"
          ? { url: "/media/photo.jpg", width: 3000, height: 2000, alt: "" }
          : id === "small"
            ? { url: "/media/small.png", width: 600, height: 400, alt: "" }
            : id === "logo"
              ? { url: "/media/logo.webp", width: 236, height: 88, alt: "" }
              : null,
    }),
    ...imageSizingFor(
      options.copies === false
        ? undefined
        : async (source, upTo): Promise<readonly ImageCopy[]> => {
            asked.push({ source, upTo });
            // Only this site's own media has copies; an address on another
            // host is drawn as it is.
            if (!("id" in source)) return [];
            // Never wider than the original: the small one's stop at 320.
            const own =
              source.id === "small" ? 600 : source.id === "logo" ? 236 : 3000;
            return KEPT.filter(width => width <= upTo && width <= own).map(
              width => ({
                url: `/media/${source.id}-${width}.webp`,
                width,
              })
            );
          },
      BREAKPOINTS,
      nodes,
      // The default gap between columns, so a row divides its slot.
      true,
      false,
      options.imageBaseShaped === true
    ),
  };
  const stream = await renderToReadableStream(
    <PageRenderer
      document={document}
      blocks={createBlockResolver(coreBlocks)}
      siteStyles={false}
      context={context}
    />,
    {
      onError(error) {
        throw error;
      },
    }
  );
  await stream.allReady;
  return { html: await new Response(stream).text(), asked };
}

/** The attributes of the one `<img>` the page draws. */
function imgOf(html: string): Record<string, string> {
  const tag = /<img\b[^>]*>/.exec(html)?.[0] ?? "";
  return Object.fromEntries(
    // Attribute names are case-insensitive in HTML, and React writes some in
    // camel case (`srcSet`, `fetchPriority`).
    [...tag.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(([, name, value]) => [
      name.toLowerCase(),
      value.replaceAll("&amp;", "&"),
    ])
  );
}

describe("an Image block's sources", () => {
  it("offer copies sized to the slot on every device, never wider than twice it", async () => {
    // Half of a two-column row: 960px on a desktop and 512 on a tablet; on a
    // phone the row wraps to one column just below 512px (two minimums and
    // the widest gap), so 512 bounds it there.
    const { html, asked } = await render([
      box("intro", []),
      box(
        "row",
        [
          box("a", [image("pic", { mediaId: "photo" })], "core/column"),
          box("b", [], "core/column"),
        ],
        "core/columns"
      ),
    ]);
    const img = imgOf(html);
    expect(img.sizes).toBe(
      "(max-width: 640px) 512px, (max-width: 1024px) 512px, 960px"
    );
    expect(asked).toEqual([{ source: { id: "photo" }, upTo: 1920 }]);
    const widths = (img.srcset ?? "")
      .split(", ")
      .map(candidate => Number(candidate.split(" ")[1]?.replace("w", "")));
    expect(widths).toEqual([96, 160, 240, 320, 640, 960, 1280, 1920]);
    expect(Math.max(...widths)).toBeLessThanOrEqual(2 * 960);
    // The fallback `src` is the widest copy, not the 3000px original.
    expect(img.src).toBe("/media/photo-1920.webp");
    // Below the first block, so it waits until it is near.
    expect(img.loading).toBe("lazy");
    expect(img.fetchpriority).toBeUndefined();
  });

  it("is drawn from its original where no copy can be had", async () => {
    const external = "https://images.example/view.jpg";
    const { html } = await render([
      box("intro", []),
      image("pic", { src: external }),
    ]);
    const img = imgOf(html);
    expect(img.src).toBe(external);
    expect(img.srcset).toBeUndefined();
    expect(img.sizes).toBeUndefined();
  });

  it("keeps its original among the sources where its copies stop short of it", async () => {
    // A 600px upload has copies only to 320; drawn at up to 1920 on a
    // desktop, the original is the sharpest source there is.
    const { html } = await render([
      box("intro", []),
      image("pic", { mediaId: "small" }),
    ]);
    const img = imgOf(html);
    expect(img.srcset?.split(", ")).toEqual([
      "/media/small-96.webp 96w",
      "/media/small-160.webp 160w",
      "/media/small-240.webp 240w",
      "/media/small-320.webp 320w",
      "/media/small.png 600w",
    ]);
    expect(img.src).toBe("/media/small.png");
    expect(img.width).toBe("600");
  });

  it("is drawn from its original where its size is not known", async () => {
    // An address on this site has copies, but no record gives the picture's
    // width and height, and a slot-based `sizes` would then set the size it
    // is drawn at.
    const { html, asked } = await render([
      box("intro", []),
      image("pic", { src: "/media/photo.jpg" }),
    ]);
    const img = imgOf(html);
    expect(img.src).toBe("/media/photo.jpg");
    expect(img.srcset).toBeUndefined();
    expect(img.sizes).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("is drawn as always where the site offers no copies", async () => {
    const { html, asked } = await render(
      [box("intro", []), image("pic", { mediaId: "photo" })],
      { copies: false }
    );
    const img = imgOf(html);
    expect(img.src).toBe("/media/photo.jpg");
    expect(img.srcset).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("loads first inside the page's first block", async () => {
    const { html } = await render([
      box("hero", [image("pic", { mediaId: "photo" })]),
    ]);
    const img = imgOf(html);
    expect(img.loading).toBe("eager");
    expect(img.fetchpriority).toBe("high");
  });
});

describe("an image the author loads at once, sized by its height", () => {
  /** A header logo as a site stores it: 48px tall, its width left to its proportions. */
  const logo = (styles: unknown = { base: { base: { height: "48px" } } }) =>
    ({
      ...image("logo", {
        mediaId: "logo",
        loading: "eager",
        href: "/",
        whenClicked: "link",
      }),
      styles,
    }) as BlockNode;

  it("says it is drawn as wide as its height and proportions make it", async () => {
    // 236 by 88 drawn 48px tall is 128.7px wide: 129px on every device, so a
    // browser takes the 160px copy rather than the 236px original.
    const { html, asked } = await render([box("intro", []), logo()]);
    const img = imgOf(html);
    expect(img.sizes).toBe(
      "(max-width: 640px) 129px, (max-width: 1024px) 129px, 129px"
    );
    expect(img.srcset).toBe(
      "/media/logo-96.webp 96w, /media/logo-160.webp 160w, /media/logo.webp 236w"
    );
    expect(asked.map(ask => ask.upTo)).toEqual([258]);
  });

  it("loads at once and first, outside the page's first block too", async () => {
    const { html } = await render([box("intro", []), logo()]);
    const img = imgOf(html);
    expect(img.loading).toBe("eager");
    expect(img.fetchpriority).toBe("high");
    // React's own preload of it asks for it first as well, with the same sizes.
    const preload = [...html.matchAll(/<link\b[^>]*rel="preload"[^>]*>/g)]
      .map(([tag]) => tag)
      .find(tag => tag.includes("logo"));
    expect(preload).toBeDefined();
    expect(preload).toMatch(/fetchPriority="high"/i);
    expect(preload).toContain("129px");
  });

  it("keeps its proportions where it is drawn unlinked, so it is as wide as its sizes say", async () => {
    // Its width and height attributes keep their place before the file arrives; its CSS width
    // follows the height it is given, rather than staying the attribute's 236px.
    const { html } = await render([
      box("intro", []),
      { ...logo(), props: { mediaId: "logo", loading: "eager", alt: "Logo" } },
    ]);
    const img = imgOf(html);
    expect(img.style).toBe("width:auto");
    expect(img.width).toBe("236");
    expect(img.height).toBe("88");
    expect(img.sizes).toBe(
      "(max-width: 640px) 129px, (max-width: 1024px) 129px, 129px"
    );
  });

  it("keeps the width it sets", async () => {
    const { html } = await render([
      box("intro", []),
      logo({ base: { base: { height: "48px", width: "200px" } } }),
    ]);
    expect(imgOf(html).style).toBeUndefined();
  });

  // Where anything but its own height could set its width, the picture is sized as before and its
  // width is left to the stylesheet: a guess too small would draw it blurry.
  const UNNARROWED =
    "(max-width: 640px) 640px, (max-width: 1024px) 1024px, 1920px";

  it("is sized as before where an aspect ratio of its own sets its width", async () => {
    const { html } = await render([
      box("intro", []),
      logo({ base: { base: { height: "48px", aspectRatio: "2 / 1" } } }),
    ]);
    expect(imgOf(html).sizes).toBe(UNNARROWED);
    expect(imgOf(html).style).toBeUndefined();
  });

  it("is sized as before where a caption's figure carries its height", async () => {
    const { html } = await render([
      box("intro", []),
      {
        ...logo(),
        props: {
          mediaId: "logo",
          loading: "eager",
          alt: "Logo",
          caption: "Our logo",
        },
      },
    ]);
    expect(imgOf(html).sizes).toBe(UNNARROWED);
    expect(imgOf(html).style).toBeUndefined();
  });

  it("is sized as before where a named class may set its width", async () => {
    const { html } = await render([
      box("intro", []),
      {
        ...logo(),
        props: { mediaId: "logo", loading: "eager", alt: "Logo" },
        classes: ["wide"],
      },
    ]);
    expect(imgOf(html).sizes).toBe(UNNARROWED);
    expect(imgOf(html).style).toBeUndefined();
  });

  it("is sized as before where the site's Image defaults set a size", async () => {
    const { html } = await render(
      [
        box("intro", []),
        {
          ...logo(),
          props: { mediaId: "logo", loading: "eager", alt: "Logo" },
        },
      ],
      { imageBaseShaped: true }
    );
    expect(imgOf(html).sizes).toBe(UNNARROWED);
    expect(imgOf(html).style).toBeUndefined();
  });

  it("is sized as before where its height is not the same everywhere", async () => {
    // A height that changes on a phone is left unjudged, as a width is.
    const { html } = await render([
      box("intro", []),
      logo({
        base: { base: { height: "48px" }, mobile: { height: "32px" } },
      }),
    ]);
    expect(imgOf(html).sizes).toBe(
      "(max-width: 640px) 640px, (max-width: 1024px) 1024px, 1920px"
    );
  });

  it("is sized as before where its height is a share of its container", async () => {
    const { html } = await render([
      box("intro", []),
      logo({ base: { base: { height: "50%" } } }),
    ]);
    expect(imgOf(html).sizes).toBe(
      "(max-width: 640px) 640px, (max-width: 1024px) 1024px, 1920px"
    );
  });
});
