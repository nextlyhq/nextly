/**
 * A site colour stored on words (`site-color(<id>)`), as CSS a browser draws.
 *
 * Two surfaces need it, and they need different things. A page is drawn from
 * the stored words and never read back, so a reference becomes a plain
 * `var()`. An editor draws the words from a style string and later reads that
 * same string back as what to store, so it needs a form that is drawable AND
 * says which variable it stands for.
 *
 * @module style/site-colour-css
 */
import { safeTokenPrefix, tokenCustomProperty } from "./declarations";
import {
  readDeclaration,
  SITE_COLOUR_PROPERTIES,
  siteColourId,
  splitDeclarations,
  takesSiteColour,
} from "./site-colour";

/**
 * The custom property a site colour is written under. `tokenPrefix` is the
 * site's; absent, or one the engine refuses, it is the engine's own, which is
 * what the site's variables are written under then too.
 */
function propertyOf(identity: string, tokenPrefix: string | undefined): string {
  return tokenCustomProperty(identity, safeTokenPrefix(tokenPrefix).prefix);
}

/**
 * The `var()` that draws a site colour. An identity the site has no variable
 * for reads as a `var()` of nothing, which a browser draws as the text's own
 * colour and no highlight, as it does for a missing colour on a block.
 */
export function siteColourVar(identity: string, tokenPrefix?: string): string {
  return `var(${propertyOf(identity, tokenPrefix)})`;
}

/**
 * A site colour in the form an editor holds it: `var(<property>,
 * site-color(<id>))`.
 *
 * The identity rides in the fallback, where the custom property's name could
 * not carry it: a dot and a dash in an identity are both a dash there, so
 * `color.brand-dark` cannot be told from `color.brand.dark` by the name. The
 * fallback is not a colour, so with no such variable the declaration has no
 * usable value and the words are drawn as {@link siteColourVar} draws them.
 */
const DRAWN = /^var\(\s*--[a-z0-9-]+\s*,\s*(site-color\([^()]*\))\s*\)$/;

/**
 * The declarations with those of each colour property put weakest first, in the
 * places that property already had: the one a browser applies is then also the
 * last one written. An editor keeps one value per property when it changes any
 * of a run's style, the last, so an earlier `!important` colour would give way
 * to a later plain one as soon as the words were given a highlight.
 */
function weakestFirst(declarations: readonly string[]): string[] {
  const out = [...declarations];
  const read = declarations.map(readDeclaration);
  for (const property of SITE_COLOUR_PROPERTIES) {
    const places = [...read.keys()].filter(
      at => read[at]?.property === property
    );
    const ranked = [
      ...places.filter(at => read[at]?.important !== true),
      ...places.filter(at => read[at]?.important === true),
    ];
    places.forEach((place, rank) => {
      out[place] = declarations[ranked[rank] ?? place] ?? "";
    });
  }
  return out;
}

/**
 * Rewrites the colour values of a style, leaving the rest as it was written.
 * A rewritten one keeps its `!important`, so the colour that applied still does.
 */
function mapColours(
  style: string,
  rewrite: (value: string) => string | undefined
): string {
  let changed = false;
  const out = weakestFirst(splitDeclarations(style)).map(text => {
    const declaration = readDeclaration(text);
    if (declaration === undefined || !takesSiteColour(declaration.property)) {
      return text;
    }
    const value = rewrite(declaration.value);
    if (value === undefined) return text;
    changed = true;
    const priority = declaration.important ? " !important" : "";
    return `${declaration.property}: ${value}${priority}`;
  });
  // The very string where nothing was a reference, so a style this has no
  // business with is never rewritten by being shown in an editor.
  return changed ? out.join(";") : style;
}

/**
 * A stored style as one an editor can draw live and read back: each site
 * colour as a `var()` under the site's prefix that still names it.
 *
 * @experimental
 */
export function drawSiteColours(style: string, tokenPrefix?: string): string {
  return mapColours(style, value => {
    const identity = siteColourId(value);
    return identity === undefined
      ? undefined
      : `var(${propertyOf(identity, tokenPrefix)}, ${value})`;
  });
}

/**
 * The stored form of a style an editor held ({@link drawSiteColours}), whatever
 * prefix it was drawn under.
 *
 * @experimental
 */
export function storeSiteColours(style: string): string {
  return mapColours(style, value => {
    const held = DRAWN.exec(value)?.[1];
    return siteColourId(held) === undefined ? undefined : held;
  });
}
