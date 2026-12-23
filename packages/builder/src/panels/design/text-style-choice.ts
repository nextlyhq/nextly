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
  isLook,
  isTextStyle,
  TEXT_STYLE_PROPERTIES,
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
import { sameStyleValue, type BuilderOp } from "../../op-vocabulary";
import { appliedClasses, nodeHasRoom } from "../../styles/class-library";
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

/**
 * The block wearing a text style just made from its own look (`look`): the
 * pick's class write, with the block's own copies of that look taken off at
 * rest, so the style draws it, in one page step. A value changed since the
 * look was read stays, and so does one a shared style the block wears would
 * otherwise win over (a shared style outranks a text style), and one the
 * made style can't say as the page drew it (a narrower screen size against
 * a container size). Every copy of a property one copy of which stays,
 * stays, so a kept wider value never reaches a narrower screen in place of
 * the style. Its other values stay, and so do its values in other states.
 */
export function planWearMadeTextStyle(
  document: BlockDocument,
  nodeId: string,
  library: readonly NamedClass[],
  id: string,
  look: NodeStyles,
  /** The site's screen sizes, widest first, and its container sizes. */
  sizes: {
    readonly order: readonly string[];
    readonly containers: readonly string[];
  } = {
    order: [BASE_BREAKPOINT],
    containers: [],
  },
  view?: LockView
): TextStylePlan {
  const worn = planTextStyle(document, nodeId, library, id, view);
  if (!worn.ok) return worn;
  const node = findNode(document.nodes, nodeId);
  const kept = new Set([
    ...sharedStyleProperties(library, node?.classes ?? []),
    ...containerOverlaps(node?.styles, look, sizes),
  ]);
  const styles =
    node?.styles === undefined
      ? undefined
      : withoutTextLook(node.styles, look, kept);
  const first = worn.ops[0];
  const classes = first?.kind === "update" ? first.patch.classes : undefined;
  const patch = {
    ...(classes === undefined ? {} : { classes }),
    ...(styles === undefined ? {} : { styles }),
  };
  const unset =
    node?.styles !== undefined && styles === undefined ? ["styles"] : [];
  return {
    ok: true,
    ops: [
      {
        kind: "update",
        id: nodeId,
        patch,
        ...(unset.length === 0 ? {} : { unset }),
      } as BuilderOp,
    ],
  };
}

/**
 * The text look's properties a shared style the block wears sets, in any
 * state and on any device: a shared style outranks a text style, so the
 * block's own value is what keeps it from winning.
 */
function sharedStyleProperties(
  library: readonly NamedClass[],
  classIds: readonly string[]
): ReadonlySet<string> {
  const shared = appliedClasses(library, classIds)
    .map(choice => library.find(each => each.id === choice.id))
    .filter(
      (entry): entry is NamedClass =>
        entry !== undefined && !isTextStyle(entry) && !isLook(entry)
    );
  return new Set(shared.flatMap(textLookPropertiesOf));
}

/**
 * The text look's properties a class sets in any state, on any device: a
 * shared style's hover value outranks a text style's too.
 */
function textLookPropertiesOf(entry: NamedClass): string[] {
  return Object.values(entry.styles)
    .flatMap(devices => Object.values(devices ?? {}))
    .flatMap(values => Object.keys(values ?? {}))
    .filter(property => TEXT_STYLE_PROPERTIES.has(property));
}

/**
 * The properties whose order across devices the made style can't keep as
 * the page drew it, so the block keeps its own copies:
 * - those the block sets at a container size: the block's value there
 *   outranked the worn style's at every
 *   narrower container size, which the made style would turn round;
 * - those it sets at a narrower screen size (past the widest) that the
 *   look also sets at a container size or in another state (hover…): the
 *   block's value outranked those wherever both applied, and the made style
 *   writes them after its screen sizes.
 */
function containerOverlaps(
  own: NodeStyles | undefined,
  look: NodeStyles,
  sizes: {
    readonly order: readonly string[];
    readonly containers: readonly string[];
  }
): string[] {
  const atContainers = (styles: NodeStyles | undefined): Set<string> =>
    new Set(
      sizes.containers.flatMap(device =>
        Object.keys(styles?.base?.[device] ?? {})
      )
    );
  const inLook = new Set([...atContainers(look), ...inOtherStates(look)]);
  const narrower = sizes.order
    .slice(1)
    .flatMap(device => Object.keys(own?.base?.[device] ?? {}))
    .filter(property => inLook.has(property));
  return [...atContainers(own), ...narrower];
}

/** The properties a look sets in a state other than rest, on any device. */
function inOtherStates(look: NodeStyles): string[] {
  return Object.entries(look)
    .filter(([state]) => state !== "base")
    .flatMap(([, devices]) => Object.values(devices ?? {}))
    .flatMap(values => Object.keys(values ?? {}));
}

/** The look's values at rest on one device. */
function lookAt(look: NodeStyles, device: string): Record<string, unknown> {
  return look.base?.[device] ?? {};
}

/**
 * The text look's properties a block keeps a copy of: those `kept` names,
 * and those one copy of which differs from the look at its device.
 */
function stayingProperties(
  styles: NodeStyles,
  look: NodeStyles,
  kept: ReadonlySet<string>
): ReadonlySet<string> {
  const staying = new Set(kept);
  for (const [device, values] of Object.entries(styles.base ?? {})) {
    const made = lookAt(look, device);
    for (const [property, value] of Object.entries(values ?? {})) {
      if (!TEXT_STYLE_PROPERTIES.has(property)) continue;
      if (!(property in made) || !sameStyleValue(value, made[property])) {
        staying.add(property);
      }
    }
  }
  return staying;
}

/**
 * Styles without the text look at rest: every copy of a look property
 * unless one copy stays ({@link stayingProperties}). A device left with
 * nothing is taken out; `undefined` where nothing is left.
 */
function withoutTextLook(
  styles: NodeStyles,
  look: NodeStyles,
  kept: ReadonlySet<string>
): NodeStyles | undefined {
  const staying = stayingProperties(styles, look, kept);
  const base: Record<string, Record<string, unknown>> = {};
  for (const [device, values] of Object.entries(styles.base ?? {})) {
    const left = Object.fromEntries(
      Object.entries((values ?? {}) as Record<string, unknown>).filter(
        ([property]) =>
          !TEXT_STYLE_PROPERTIES.has(property) || staying.has(property)
      )
    );
    if (Object.keys(left).length > 0) base[device] = left;
  }
  const { base: _base, ...states } = styles;
  const next = {
    ...(Object.keys(base).length === 0 ? {} : { base }),
    ...states,
  } as NodeStyles;
  return Object.keys(next).length === 0 ? undefined : next;
}

/** Two id lists by value. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, index) => each === b[index]);
}
