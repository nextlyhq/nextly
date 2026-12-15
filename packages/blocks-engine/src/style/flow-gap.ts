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
 * Written only for the container types on a page where some style states a
 * gap that can reach block flow ({@link statesFlowGap}). Every other page,
 * and every page saved while the panel wrote a gap together with a flex
 * column, compiles to the stylesheet it compiled to before.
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
import { displayAt, FLOW_CHILDREN, spacesWithGap } from "./compile-page-nodes";
import { compileStyleValues, type Declaration } from "./declarations";
import { CHILD_GAP_CLASS } from "./node-class";
import { type PartRoute, routedFlowChildren } from "./part-routing";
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
 * The margin a gap stated at one breakpoint's values spaces flow children by,
 * or nothing. The gap alone: rows and columns set apart are a Grid's, and a
 * Stack offers one gap, so a row gap left from a Grid stays unused in flow, as
 * the catalog says (`applies`). Compiled through both forms a container's gap
 * takes, as the type's own is, so a value only one of them accepts (a
 * negative length, `normal`, a row and a column) spaces nothing in flow.
 */
function flowGapAt(values: unknown, tokenPrefix: string): string | undefined {
  if (!isPlainRecord(values) || !Object.hasOwn(values, "gap")) {
    return undefined;
  }
  const forms = childGapForms(values.gap);
  const spaced = compileStyleValues(forms.spaced, "/gap", tokenPrefix);
  if (spaced.declarations.length === 0) return undefined;
  return compileStyleValues(forms.flow, "/gap", tokenPrefix).declarations.find(
    declaration => declaration.property === "margin-block-start"
  )?.value;
}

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

/** What one breakpoint and state of a style envelope says of flow. */
interface FlowReading {
  /** It states a gap that block flow can take. */
  readonly gap: boolean;
  /** It states a flex or grid display. */
  readonly laidOut: boolean;
  /** It states a display that is neither. */
  readonly flowDisplay: boolean;
}

/** {@link FlowReading} of one breakpoint's values. */
function readFlow(values: unknown, tokenPrefix: string): FlowReading {
  const display = displayAt(values, tokenPrefix);
  const laidOut = display !== undefined && spacesWithGap(display);
  return {
    gap: flowGapAt(values, tokenPrefix) !== undefined,
    laidOut,
    flowDisplay: display !== undefined && !laidOut,
  };
}

/** Each breakpoint and state of a style envelope, read for flow. */
function flowReadings(
  styles: unknown,
  contexts: readonly BreakpointContext[],
  tokenPrefix: string
): FlowReading[] {
  return STYLE_STATES.flatMap(state =>
    contexts.map(context =>
      readFlow(valuesAt(styles, state, context), tokenPrefix)
    )
  );
}

/**
 * Whether a style envelope states a gap that can reach block flow: a gap at
 * some breakpoint and state where it states no flex or grid display, or a gap
 * anywhere while it also states a display that is neither. A gap only ever
 * written together with a flex or grid display, which is what the panel used
 * to write, lays its children out with `gap` wherever it is in force.
 */
function statesFlowGap(
  styles: unknown,
  contexts: readonly BreakpointContext[],
  tokenPrefix: string
): boolean {
  const readings = flowReadings(styles, contexts, tokenPrefix);
  if (!readings.some(reading => reading.gap)) return false;
  return readings.some(
    reading => (reading.gap && !reading.laidOut) || reading.flowDisplay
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
 * The children a container's gap sets the property on: every child after the
 * first, inside the parts that lay out its blocks as well, the same children
 * the type's flow rule spaces and resets.
 */
function gapReaders(
  container: string,
  state: string,
  routes: readonly PartRoute[]
): string[] {
  return [
    `${container}${state} ${FLOW_CHILDREN}`,
    ...routedFlowChildren(container, state, routes),
  ];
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
        selector: `${anchor} :where(${gapReaders(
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
