"use client";

/**
 * The site's fonts on the canvas, written apart from its other styles.
 *
 * A published page's site sheet is written once, so it holds the font faces
 * with everything else. The canvas's is written again each time a style is
 * saved, and a browser then sets up every `@font-face` in that element again:
 * the words fall back to another font until each file is read, for as long as
 * a file kept off the site takes. In an element of their own, the faces are
 * written again only when the fonts change.
 *
 * @module canvas/canvas-site-fonts
 */
import { emitFontFaces } from "@nextlyhq/blocks-engine";
import type { PageRendererProps } from "@nextlyhq/blocks-react";
import { useMemo, type JSX } from "react";

type SiteStyles = NonNullable<PageRendererProps["siteStyles"]>;

/** Marks the element holding the site's font faces, for whoever debugs it. */
const SITE_FONTS_ATTRIBUTE = "data-nx-site-fonts";

/**
 * The site's styles as the page is drawn with them, without its fonts, and
 * the element that loads those. A host serving no site sheet has neither.
 */
export function useSiteFonts(siteStyles: SiteStyles): {
  readonly sheet: SiteStyles;
  readonly fonts: JSX.Element | null;
} {
  const sheet = useMemo(() => {
    if (typeof siteStyles !== "object" || siteStyles.fonts === undefined) {
      return siteStyles;
    }
    const { fonts: _written, ...rest } = siteStyles;
    return rest;
  }, [siteStyles]);
  const faces = typeof siteStyles === "object" ? siteStyles.fonts : undefined;
  // The rules the site sheet would hold, by the engine's own emitter, so a
  // face the page would not load is not loaded here either.
  const css = useMemo(() => emitFontFaces(faces ?? []).css, [faces]);
  const fonts = useMemo(
    () =>
      css === "" ? null : (
        <style {...{ [SITE_FONTS_ATTRIBUTE]: "" }}>{css}</style>
      ),
    [css]
  );
  return { sheet, fonts };
}
