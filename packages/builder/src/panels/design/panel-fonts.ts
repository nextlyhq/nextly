/**
 * The site's own fonts, drawn in Design's previews.
 *
 * The canvas loads the site's font faces into its frame, so before this the
 * panel's previews of a font drew in whatever the builder's document had,
 * which was never the site's font. This loads them into the builder's own
 * document too, with three rules:
 *
 * - **Under names only previews use.** Each family is loaded as
 *   `nx-panel-font-<n>`, a name no site face and no builder font has, so a
 *   site font called "Inter" never restyles the builder's own buttons and
 *   labels, which draw in theirs.
 * - **From the site's media only.** The faces are the ones the canvas loads,
 *   written by the engine's own `emitFontFaces`, which drops a face with a
 *   typed address on another server. Nothing is asked of Google, Fontsource
 *   or any other site.
 * - **Only what a preview draws, when it first draws it.** A family's faces
 *   are written the first time a preview asks for it, and the browser fetches
 *   a face only once text uses it.
 *
 * A preview's stack ends with the builder's own font, so while a face loads,
 * or if it fails to, the preview draws as the row would without it, with no
 * word in the panel.
 *
 * @module panel-fonts
 */
import {
  emitFontFaces,
  readFamilyList,
  type FontFaceDef,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { FontChoicesContext } from "./font-family-field";
import { readStack } from "./font-library";

/** The start of every preview-only family name. */
const ALIAS_PREFIX = "nx-panel-font-";

/** What a preview falls back to: the builder's own font, as its rows draw. */
export const CHROME_FALLBACK = "var(--font-sans, system-ui), sans-serif";

/** The style element holding the previews' faces, by its marker. */
const SHEET_MARKER = "data-nx-panel-fonts";

/** One document's previewed families: each family's alias, and what is written. */
interface Registry {
  /** A family, lower-cased, to its alias. */
  readonly aliases: Map<string, string>;
  /** The CSS written for each alias, so a changed face is written again. */
  readonly written: Map<string, string>;
  next: number;
}

const registries = new WeakMap<Document, Registry>();

function registryOf(doc: Document): Registry {
  let registry = registries.get(doc);
  if (registry === undefined) {
    registry = { aliases: new Map(), written: new Map(), next: 1 };
    registries.set(doc, registry);
  }
  return registry;
}

/**
 * A family's alias in a document, made the first time it is asked for. A
 * name some site face has is skipped, so an alias can never be a site font's.
 */
function aliasOf(
  doc: Document,
  family: string,
  faces: readonly FontFaceDef[]
): string {
  const registry = registryOf(doc);
  const key = family.toLowerCase();
  const known = registry.aliases.get(key);
  if (known !== undefined) return known;
  const taken = new Set(faces.map(face => face.family.toLowerCase()));
  let alias = `${ALIAS_PREFIX}${String(registry.next)}`;
  while (taken.has(alias)) {
    registry.next += 1;
    alias = `${ALIAS_PREFIX}${String(registry.next)}`;
  }
  registry.next += 1;
  registry.aliases.set(key, alias);
  return alias;
}

/**
 * The `@font-face` rules for one family under its alias: the site's faces
 * of that family, as the engine writes them for the page, so a face the page
 * would not load (an address on another server) is not written here either.
 */
function aliasedFaceCss(
  family: string,
  alias: string,
  faces: readonly FontFaceDef[]
): string {
  const key = family.toLowerCase();
  // Each face once, though both the page and the site's code list it.
  const seen = new Set<string>();
  const own = faces
    .filter(face => face.family.toLowerCase() === key)
    .filter(face => {
      const id = JSON.stringify(face);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map(face => ({ ...face, family: alias }));
  return emitFontFaces(own).css;
}

/** Write a family's faces into the document, once, or again when they change. */
function writeFaces(doc: Document, alias: string, css: string): void {
  const registry = registryOf(doc);
  const head = doc.head as HTMLHeadElement | null;
  if (head === null) return;
  let sheet = head.querySelector<HTMLStyleElement>(`style[${SHEET_MARKER}]`);
  // Written already, and the sheet still there: nothing to do. A sheet taken
  // out of the document is written again whole.
  if (registry.written.get(alias) === css && sheet !== null) return;
  registry.written.set(alias, css);
  if (sheet === null) {
    sheet = doc.createElement("style");
    sheet.setAttribute(SHEET_MARKER, "");
    head.append(sheet);
  }
  sheet.textContent = [...registry.written.values()].join("");
}

/** What a preview draws: its stack, and the families it needs written. */
export interface PanelFontPlan {
  /** The stack to draw with, or `undefined` to draw as the row would. */
  readonly stack: string | undefined;
  /** Each family the site hosts in the stack, with its alias. */
  readonly hosted: readonly { family: string; alias: string }[];
}

/**
 * How a font stack is drawn in a preview. Each family the site hosts is drawn
 * by its alias, in its place, so a font listed before it still wins as it
 * does on the page; the stack's closing generic families give way to the
 * builder's own font, so a site face that fails draws as the row would. A
 * stack of fonts the site does not host, such as "Georgia, serif", is drawn
 * as written: the browser has those itself. A stack that only resolves on
 * the page (`var()`) draws as the row would.
 */
export function panelFontPlan(
  doc: Document,
  stack: string | undefined,
  faces: readonly FontFaceDef[]
): PanelFontPlan {
  if (stack === undefined || stack.trim() === "") {
    return { stack: undefined, hosted: [] };
  }
  const read = readFamilyList(stack);
  if (read.kind !== "families") return { stack: undefined, hosted: [] };
  const reading = readStack(stack, faces);
  const hosted: { family: string; alias: string }[] = [];
  const drawn = read.parts.map((entry, at) => {
    if (reading.families[at]?.source !== "hosted") return entry;
    const alias = aliasOf(doc, entry.part.name, faces);
    hosted.push({ family: entry.part.name, alias });
    return { ...entry, part: { ...entry.part, raw: `"${alias}"` } };
  });
  if (hosted.length === 0) return { stack, hosted };
  // The closing generic families are the page's last resort; the builder's
  // own font is the preview's.
  let end = drawn.length;
  while (end > 0 && drawn[end - 1]?.kind === "generic") end -= 1;
  const kept = drawn.slice(0, end).map(entry => entry.part.raw);
  return { stack: [...kept, CHROME_FALLBACK].join(", "), hosted };
}

/** The faces the canvas loads, as Design's host gives them. */
const NO_FACES: readonly FontFaceDef[] = [];

/** The site's faces Design knows of: the page's and those its code supplies. */
function usePanelFaces(): readonly FontFaceDef[] {
  const fonts = React.useContext(FontChoicesContext);
  return React.useMemo(
    () =>
      fonts === undefined
        ? NO_FACES
        : [...(fonts.faces ?? NO_FACES), ...fonts.fromCode],
    [fonts]
  );
}

/**
 * The `font-family` a preview draws `stack` in: see {@link panelFontPlan}.
 * The family's faces are written into the builder's document once the
 * preview is drawn, not before.
 */
export function usePanelFont(
  stack: string | undefined,
  /** Faces the caller holds, beside Design's host's. */
  given?: readonly FontFaceDef[]
): string | undefined {
  const known = usePanelFaces();
  // Every face the site has, so an alias is never one of their names and a
  // family's faces are written the same whichever preview asks first.
  const faces = React.useMemo(
    () => (given === undefined ? known : [...known, ...given]),
    [known, given]
  );
  const doc = typeof document === "undefined" ? undefined : document;
  const plan = React.useMemo(
    () =>
      doc === undefined
        ? { stack: undefined, hosted: [] }
        : panelFontPlan(doc, stack, faces),
    [doc, stack, faces]
  );
  React.useEffect(() => {
    if (doc === undefined) return;
    for (const { family, alias } of plan.hosted) {
      writeFaces(doc, alias, aliasedFaceCss(family, alias, faces));
    }
  }, [doc, plan, faces]);
  return plan.stack;
}

/**
 * A preview's inline style with its font drawn as {@link usePanelFont}
 * draws it, for a preview whose style is worked out elsewhere.
 */
export function usePanelFontStyle<T extends { fontFamily?: string }>(
  style: T
): T {
  const family = usePanelFont(style.fontFamily);
  return React.useMemo(() => {
    if (style.fontFamily === undefined) return style;
    const { fontFamily: _written, ...rest } = style;
    return (family === undefined ? rest : { ...rest, fontFamily: family }) as T;
  }, [style, family]);
}
