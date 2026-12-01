/**
 * What the Style tab's "Text style" picker reads and writes.
 *
 * A text style is a named class with the text role (`textStylesOf`), worn
 * from a block's class list beside its block style and shared style. A block
 * wears one at most: picking one writes or replaces that one entry and
 * leaves the block's other classes where they were, so the document's shape
 * is the one it already had.
 *
 * Pure, so the rules are testable without a DOM; `text-style-picker.tsx`
 * draws them.
 *
 * @module text-style-choice
 */
import {
  BASE_BREAKPOINT,
  findNode,
  inStoredOrder,
  isTextStyle,
  textStylesOf,
  type BlockDocument,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
  type StyleValue,
  type TokenMode,
} from "@nextlyhq/blocks-engine";

import { DESKTOP_PREVIEW_WIDTH } from "../../canvas/canvas-width";
import { designReadOnlyReason, type LockView } from "../../inspector/inspector";
import type { BuilderOp } from "../../op-vocabulary";
import { nodeHasRoom } from "../../styles/class-library";
import { previewTextPx, SAMPLE_CURVE } from "../../styles/fluid-size";
import { sharedStyleName } from "../../styles/shared-style-library";

import { pairWords, valueText } from "./site-text-rows";

/** One text style as the picker lists it. */
export interface TextStyleOption {
  readonly id: string;
  /** Its name, as the author gave it. */
  readonly name: string;
  /** Its size and line height ("12 / 1.4"), its variables read. */
  readonly pair: string;
  /** Its size at Desktop ("12"), its variable read; "" where it sets none. */
  readonly size: string;
  /** What its sample text is drawn with. */
  readonly preview: TextStylePreview;
}

/** The inline style a sample is drawn with: only what could be read. */
export interface TextStylePreview {
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  letterSpacing?: string;
  textTransform?: string;
}

/** A style's values at the widest device, which the preview shows. */
function baseValues(styles: NodeStyles): Readonly<Record<string, StyleValue>> {
  const values: unknown = styles.base?.[BASE_BREAKPOINT];
  return typeof values === "object" && values !== null
    ? (values as Record<string, StyleValue>)
    : {};
}

/**
 * The site's text styles, in the order they override one another, each with
 * its name, pair and preview. Empty while the library is unread, or for a
 * site with none.
 */
export function textStyleOptions(
  library: readonly NamedClass[] | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): TextStyleOption[] {
  if (library === undefined) return [];
  const set = tokens ?? { tokens: [] };
  // In the order the site's authors put them, kept in the site's one stored
  // order under a key no variable's name can have; display only, as the
  // class list, each class's orderIndex and so the CSS stay as they are. A
  // site that never moved one lists them as the library does.
  return inStoredOrder(
    textStylesOf(library),
    style => textStyleOrderKey(style.id),
    set.order
  ).map(style => {
    const values = baseValues(style.styles);
    return {
      id: style.id,
      name: sharedStyleName(style),
      pair: pairWords(
        valueText(values.fontSize, set, mode),
        valueText(values.lineHeight, set, mode)
      ),
      size: pairWords(valueText(values.fontSize, set, mode), undefined),
      preview: textStylePreview(style.styles, set, mode),
    };
  });
}

/**
 * What a text style is kept under in the site's stored order: its id behind
 * a mark no variable's code name can hold (a code name is lowercase letters,
 * digits, dots and dashes), so a text style whose id reads like a variable's
 * is never moved by that variable's move, nor the variable by its.
 */
export function textStyleOrderKey(id: string): string {
  return `text-style:${id}`;
}

/**
 * The inline style a text style's sample is drawn with, at the widest
 * device: its font, weight, letter spacing and case as they are, and its
 * size scaled into a row's bounds so a display size still fits. A value that
 * reads no variable the site has is left out rather than guessed.
 */
export function textStylePreview(
  styles: NodeStyles,
  tokens: SiteTokenSet,
  mode: TokenMode
): TextStylePreview {
  const values = baseValues(styles);
  const read = (property: string): string | undefined =>
    valueText(values[property], tokens, mode);
  const preview: TextStylePreview = {};
  const family = read("fontFamily");
  if (family !== undefined) preview.fontFamily = family;
  const weight = read("fontWeight");
  if (weight !== undefined) preview.fontWeight = weight;
  const spacing = read("letterSpacing");
  if (spacing !== undefined) preview.letterSpacing = spacing;
  const transform = read("textTransform");
  if (transform !== undefined) preview.textTransform = transform;
  const size = read("fontSize");
  // On the curve Default text's samples use, so a larger style always
  // previews larger and still fits; a fluid size at the widest device.
  const px =
    size === undefined
      ? undefined
      : previewTextPx(size, DESKTOP_PREVIEW_WIDTH, SAMPLE_CURVE);
  if (px !== undefined) preview.fontSize = `${String(px)}px`;
  return preview;
}

/**
 * The text style a block wears: the first of its classes that is one of the
 * site's usable text styles, or `undefined`.
 */
export function wornTextStyle(
  library: readonly NamedClass[] | undefined,
  classIds: readonly string[]
): NamedClass | undefined {
  if (library === undefined) return undefined;
  const styles = textStylesOf(library);
  for (const id of classIds) {
    const found = styles.find(style => style.id === id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A plan for the picker's write: the ops, or why there are none. */
export type TextStylePlan =
  | { readonly ok: true; readonly ops: BuilderOp[] }
  | { readonly ok: false; readonly reason: string };

/**
 * The class list a pick leaves on a block: `id` in the place of the text
 * style it wore (or after its classes, where it wore none), and with `null`
 * no text style at all. Every class the library marks as a text style is
 * taken off, an unusable one too, so a block never ends wearing two.
 *
 * Refused for a block whose design is held, for an id that is not one of
 * the site's text styles, and where the block has no room for another class.
 */
export function planTextStyle(
  document: BlockDocument,
  nodeId: string,
  library: readonly NamedClass[],
  id: string | null,
  view?: LockView
): TextStylePlan {
  const held = designReadOnlyReason(document, nodeId, view);
  const node = findNode(document.nodes, nodeId);
  if (held !== undefined || node === undefined) {
    return {
      ok: false,
      reason: held ?? "This block is no longer on the page.",
    };
  }
  if (id !== null && !textStylesOf(library).some(style => style.id === id)) {
    return { ok: false, reason: "That text style is no longer on this site." };
  }
  const classes = node.classes ?? [];
  const isText = (classId: string): boolean =>
    library.some(entry => entry.id === classId && isTextStyle(entry));
  const at = classes.findIndex(isText);
  const kept = classes.filter(classId => !isText(classId));
  // The first text style worn is the place the pick takes: every class
  // before it is kept, so its index in `kept` is the same.
  const next =
    id === null
      ? kept
      : at === -1
        ? [...kept, id]
        : [...kept.slice(0, at), id, ...kept.slice(at)];
  if (sameIds(next, classes)) return { ok: true, ops: [] };
  if (at === -1 && id !== null && !nodeHasRoom(classes)) {
    return {
      ok: false,
      reason: "This block already lists as many styles as the page applies.",
    };
  }
  return {
    ok: true,
    ops: [
      next.length > 0
        ? { kind: "update", id: nodeId, patch: { classes: next } }
        : { kind: "update", id: nodeId, patch: {}, unset: ["classes"] },
    ],
  };
}

/** Two id lists by value. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, index) => each === b[index]);
}
