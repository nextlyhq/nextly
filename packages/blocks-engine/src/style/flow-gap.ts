/**
 * A block's own gap in block flow: how a gap set on a container whose blocks
 * flow one under another spaces them, without the container changing layout.
 *
 * CSS `gap` lays out flex, grid and multi-column containers only; a block
 * container ignores it. A container type already spaces its blocks in flow
 * with a top margin on every child after the first (`childGap`, the rule in
 * `compile-page`), the pattern block themes use for the same job. A gap set on
 * the container, by its type's look, a ★ look, a shared style or the block
 * itself, now feeds that same margin.
 *
 * It does so through one custom property, {@link FLOW_GAP_PROPERTY}, so that
 * the container's display and its gap each follow their own cascade. Both can
 * be set at any breakpoint and state, by any tier: a literal margin per tier
 * could not say "the gap in force here, unless the container is flex or grid
 * here" without the compiler solving the breakpoint cascade itself. With the
 * property the browser does:
 *
 * - the flow margin reads `var(--nx-pb-gap, <the type's gap>)`;
 * - each gap sets `--nx-pb-gap` on the same children, at its own breakpoint
 *   and state, in tier order;
 * - a flex or grid display still writes the margin as `0`, and the container's
 *   own `gap` spaces its children there, as before.
 *
 * Custom properties inherit, so a value set on one container's children would
 * reach the children of a container nested inside it. The type's flow rule
 * therefore resets the property on every child it spaces before any gap sets
 * it, so each container's gap reaches its own children and no deeper.
 *
 * A gap written beside a flex or grid display, at the same breakpoint and
 * state, stays that layout's gap and spaces nothing in flow: it is what the
 * panel wrote while a gap could only work there, so a page stored then draws
 * as it did, at every size. The variable form is written only for the
 * container types on a page where some style states a gap that spaces flow
 * ({@link statesFlowGap}); every other page compiles to the stylesheet it
 * compiled to before.
 *
 * Every rule here is keyed on {@link CHILD_GAP_CLASS}, as the type's own gap
 * rules are, so taking that one class off still takes the whole gap out of the
 * cascade: the canvas reads whose space a block's margin is by doing exactly
 * that. An author's margin on a child still outranks the gap.
 *
 * @module style/flow-gap
 */
import {
  type BlockNode,
  MAX_CLASSES_PER_NODE,
  STYLE_STATES,
  type StyleState,
} from "../document";
import { isPlainRecord } from "../plain-record";

import { childGapForms } from "./child-gap";
import type { BreakpointContext } from "./compile-page-breakpoints";
import { displayAt, spacesWithGap } from "./compile-page-nodes";
import { asciiLower, decodeIdentifier } from "./css-identifier";
import { isCssWideKeyword, parseValue } from "./css-value-syntax";
import { compileStyleValues, type Declaration } from "./declarations";
import { CHILD_GAP_CLASS } from "./node-class";
import { flowChildren, type PartRoute } from "./part-routing";
import type { CssRule } from "./serialize";

/** The property a gap sets on the blocks its container spaces in flow. */
export const FLOW_GAP_PROPERTY: `--${typeof CHILD_GAP_CLASS}` = `--${CHILD_GAP_CLASS}`;

/**
 * What the type's flow rule writes on each child it spaces once the type's
 * blocks take their own gap: the property reset, so nothing inherited from an
 * outer container is read, then the margin read through it, the type's gap
 * where no gap of the container's own is in force.
 */
export function flowWithOwnGap(flow: readonly Declaration[]): Declaration[] {
  return [
    { property: FLOW_GAP_PROPERTY, value: "initial" },
    ...flowReadingOwnGap(flow),
  ];
}

/** The flow margin read through the property, the type's gap its fallback. */
export function flowReadingOwnGap(flow: readonly Declaration[]): Declaration[] {
  return flow.map(declaration => ({
    ...declaration,
    value: `var(${FLOW_GAP_PROPERTY}, ${declaration.value})`,
  }));
}

/**
 * The row of a gap: the first of a row and a column (`8px 16px`,
 * `calc(8px + 1rem) var(--space)`), else the value. Blocks in flow stack as
 * rows, so the row is what spaces them. Read from the parsed value's
 * top-level components, so a function's own spaces never split it.
 */
function rowOf(gap: unknown): unknown {
  if (typeof gap !== "string") return gap;
  const parsed = parseValue(gap, { positions: true });
  if (parsed === null || parsed.type !== "Value") return gap;
  const parts = [...parsed.children].filter(part => part.type !== "WhiteSpace");
  const row = parts[0]?.loc;
  return parts.length === 2 && row !== undefined
    ? gap.slice(row.start.offset, row.end.offset)
    : gap;
}

/**
 * The margin a gap stated at one breakpoint's values spaces flow children by,
 * or nothing.
 *
 * - A gap written beside a flex or grid display, at the same breakpoint and
 *   state, is that layout's gap and spaces nothing in flow: it is what the
 *   panel wrote while a gap could only work there, so a page stored then
 *   draws as it did wherever that container is in flow.
 * - The gap alone: rows and columns set apart are a Grid's, and a Stack offers
 *   one gap, so a row gap left from a Grid stays unused in flow, as the
 *   catalog says (`applies`).
 * - What CSS `gap` makes of it, in flow: `normal` is no space, as it is on a
 *   flex or grid container, and so is a CSS-wide keyword that resets `gap` to
 *   it (`initial`, `unset`, `revert`); `inherit` reads a parent's gap a margin
 *   cannot, so the type's gap stays; a row and a column space by the row; a
 *   value `gap` refuses (a negative length) spaces nothing, as it lays out
 *   nothing.
 */
function flowGapAt(values: unknown, tokenPrefix: string): string | undefined {
  if (!isPlainRecord(values) || !Object.hasOwn(values, "gap")) {
    return undefined;
  }
  const display = displayAt(values, tokenPrefix);
  if (display !== undefined && spacesWithGap(display)) return undefined;
  const spaced = compileStyleValues({ gap: values.gap }, "/gap", tokenPrefix);
  if (spaced.declarations.length === 0) return undefined;
  // The row first, then what it means: `normal 16px` is no row space.
  const row = rowOf(values.gap);
  if (typeof row === "string") {
    // Decoded as the browser reads it, so `n\6frmal` is `normal`.
    const keyword = asciiLower(decodeIdentifier(row.trim()));
    // `inherit` is the parent's gap, which a margin on this container's
    // blocks cannot read, so the type's gap stays.
    if (keyword === "inherit") return undefined;
    // `normal`, and every other CSS-wide keyword, which resolves to `gap`'s
    // initial value, `normal`: no space between rows.
    if (keyword === "normal" || isCssWideKeyword(keyword)) return "0";
  }
  const margin = compileStyleValues(
    childGapForms(row).flow,
    "/gap",
    tokenPrefix
  ).declarations.find(
    declaration => declaration.property === "margin-block-start"
  )?.value;
  // A calculation can come out below zero, which `gap` treats as no space and
  // a margin would draw as an overlap: held at zero and above. A plain length
  // a gap accepts is never negative, so it is written as it is.
  return margin !== undefined && MATH_FUNCTION.test(margin)
    ? `max(0px, ${margin})`
    : margin;
}

/** A CSS math function, whose result the value only knows when drawn. */
const MATH_FUNCTION = /\b(?:calc|min|max|clamp)\(/i;

/** One breakpoint's values of a style envelope, own keys only. */
function valuesAt(
  styles: unknown,
  state: StyleState,
  context: BreakpointContext
): unknown {
  if (!isPlainRecord(styles) || !Object.hasOwn(styles, state)) return undefined;
  const byBreakpoint = styles[state];
  if (!isPlainRecord(byBreakpoint)) return undefined;
  return Object.hasOwn(byBreakpoint, context.id)
    ? byBreakpoint[context.id]
    : undefined;
}

/**
 * Whether a style envelope states a gap that spaces block flow at some
 * breakpoint and state ({@link flowGapAt}). A gap only ever written together
 * with a flex or grid display, which is what the panel used to write, never
 * does.
 */
function statesFlowGap(
  styles: unknown,
  contexts: readonly BreakpointContext[],
  tokenPrefix: string
): boolean {
  return STYLE_STATES.some(state =>
    contexts.some(
      context =>
        flowGapAt(valuesAt(styles, state, context), tokenPrefix) !== undefined
    )
  );
}

/** What the page offers that a container's gap can come from. */
export interface FlowGapSources {
  /** The document's blocks. */
  readonly nodes: readonly { readonly node: BlockNode }[];
  /** Whether a block type spaces its blocks in flow (declares a `childGap`). */
  readonly spaces: (type: string) => boolean;
  /** Each block type's defaults, its own look included. */
  readonly bases: Readonly<Record<string, unknown>>;
  /** The site's classes as the compile reads them: shared styles and looks. */
  readonly library: readonly unknown[];
  readonly contexts: readonly BreakpointContext[];
  readonly tokenPrefix: string;
}

/**
 * The container types on this page whose blocks take a gap of their own in
 * block flow: those a type default, a look, a shared style worn here or a
 * block's own values give a gap that can reach flow. Read wide rather than
 * exact (a look counts for its type whether or not a block wears it): a type
 * read in needlessly only writes its flow margin through the property, which
 * draws the same.
 */
export function typesWithOwnFlowGap(sources: FlowGapSources): Set<string> {
  const { nodes, spaces, bases, library, contexts, tokenPrefix } = sources;
  const reaches = (styles: unknown) =>
    statesFlowGap(styles, contexts, tokenPrefix);
  const types = new Set(
    Object.keys(bases).filter(type => spaces(type) && reaches(bases[type]))
  );
  const gapClasses = library.filter(
    (cls): cls is Readonly<Record<string, unknown>> =>
      isPlainRecord(cls) && reaches(cls.styles)
  );
  for (const cls of gapClasses) {
    if (typeof cls.blockType === "string" && spaces(cls.blockType)) {
      types.add(cls.blockType);
    }
  }
  const gapIds = new Set(gapClasses.map(cls => cls.id));
  for (const { node } of nodes) {
    if (typeof node.type !== "string" || !spaces(node.type)) continue;
    if (!types.has(node.type) && spacedByOwnGap(node, gapIds, reaches)) {
      types.add(node.type);
    }
  }
  return types;
}

/** Whether a block wears a class whose gap reaches flow, or states one. */
function spacedByOwnGap(
  node: BlockNode,
  gapIds: ReadonlySet<unknown>,
  reaches: (styles: unknown) => boolean
): boolean {
  const worn = Array.isArray(node.classes)
    ? node.classes.slice(0, MAX_CLASSES_PER_NODE)
    : [];
  return (
    worn.some(id => typeof id === "string" && gapIds.has(id)) ||
    reaches(node.styles)
  );
}

/**
 * The rules a style envelope's gap writes for the flow children of
 * `container`: one per state and breakpoint that states a gap, state outside
 * and breakpoint inside, the order `layoutModeRules` writes a display in, at
 * the defaults' weight, so a tier written later wins as its display does.
 */
export function flowGapRules(
  styles: unknown,
  container: string,
  contexts: readonly BreakpointContext[],
  anchor: string,
  tokenPrefix: string,
  stateSelectors: Readonly<Record<StyleState, string>>,
  routes: readonly PartRoute[] = []
): CssRule[] {
  if (!isPlainRecord(styles)) return [];
  const rules: CssRule[] = [];
  for (const state of STYLE_STATES) {
    for (const context of contexts) {
      const value = flowGapAt(valuesAt(styles, state, context), tokenPrefix);
      if (value === undefined) continue;
      rules.push({
        ...(context.atRule === undefined ? {} : { atRule: context.atRule }),
        // The children the same container's display rules decide the margin
        // of (`layoutModeRules`), so a gap reaches exactly the blocks whose
        // flow margin it is.
        selector: `${anchor} :where(${flowChildren(
          container,
          stateSelectors[state],
          routes
        ).join(", ")})`,
        declarations: [{ property: FLOW_GAP_PROPERTY, value }],
      });
    }
  }
  return rules;
}
