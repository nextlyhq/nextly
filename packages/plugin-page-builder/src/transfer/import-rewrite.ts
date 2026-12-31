/**
 * A transfer file's documents with the source site's references swapped for
 * the destination's: components, shared styles, variables, breakpoints and
 * media, each through its own map.
 *
 * Every reference the export reads (`transfer-references`) is one this
 * rewrites, in the same places: a placement's `componentId` and its image
 * values, a node's classes, styles and hide settings, a document's own styles
 * and asset list (completed with every media id the document shows), a media
 * prop and the media id its binding falls back to, and a component's
 * variants. A breakpoint the
 * import drops takes its styles and hide settings with it, and so does one the
 * file does not define, since the source drew nothing under it either; what is
 * kept is only ever written under a breakpoint the destination defines.
 *
 * A variable is named two ways, and both follow it: a `$token` by its
 * identity, and a `var()` of its custom property in any CSS text (a style
 * value, a shared style's, a page's or a block's custom CSS), which the source
 * site wrote under its own prefix. One remap per import, the engine's, points
 * both at the identity the variable takes here, under this site's prefix. Words
 * in a site colour name it by its identity too, in a block's props, a
 * placement's values, a variant's and a binding's fallback, and are pointed
 * with them.
 *
 * Nothing else changes: node ids, exposure ids and variant keys are the
 * document's own, so a variant keeps its stable id and a placement's values
 * keep addressing the exposures they were set for.
 *
 * @module transfer/import-rewrite
 */
import {
  CONTENT_WIDTH_PROP,
  contentWidthTokenOf,
  BASE_BREAKPOINT,
  blockStyleIndex,
  findNode,
  isComponentInstance,
  mapForest,
  remapTokenReferences,
  remapWordColours,
  styleIconIssue,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type NamedClass,
  type NodeStyles,
  type TokenRemap,
} from "@nextlyhq/blocks-engine";

import {
  collectDocumentReferences,
  emptyReferences,
  fallbackMediaIdOf,
  imageExposureIds,
  mediaIdOf,
  styleExposureIds,
  styleIdOf,
} from "./transfer-references";

/** The destination's id for each source reference, one map per kind. */
export interface ReferenceMaps {
  readonly components: ReadonlyMap<string, string>;
  readonly classes: ReadonlyMap<string, string>;
  /**
   * The variables: each one's identity here, and the prefixes their custom
   * properties are written under there and here.
   */
  readonly tokens: TokenRemap;
  /** Kept breakpoints only; a breakpoint absent here is dropped. */
  readonly breakpoints: ReadonlyMap<string, string>;
  readonly media: ReadonlyMap<string, string>;
}

/** What the rewrite needs to read beyond the maps. */
export interface RewriteLookups {
  /** The props a block type declares as media. */
  readonly mediaProps: (type: string) => readonly string[];
  /** The image exposures of a component by its SOURCE id. */
  readonly imageExposures: (sourceComponentId: string) => ReadonlySet<string>;
  /** The block style exposures of a component by its SOURCE id. */
  readonly styleExposures?: (sourceComponentId: string) => ReadonlySet<string>;
  /**
   * The block style a component gives the block one of its style exposures
   * drives, by the component's SOURCE id and the exposure's id: a style's
   * SOURCE id, or `""` for the block's own look. What a copy holding a style
   * the file does not carry is given instead.
   */
  readonly ownStyle?: (sourceComponentId: string, exposureId: string) => string;
}

/**
 * The block style each component in a file gives the block each of its
 * style exposures drives ({@link RewriteLookups.ownStyle}), read by the
 * engine's own rule over the styles the file carries (`blockStyleIndex`), as
 * the source's inspector and page read it: a style's id, or `""` for the
 * block's own look.
 */
export function ownStylesIn(
  components: readonly {
    readonly id: string;
    readonly content: ComponentDocument;
  }[],
  classes: readonly NamedClass[]
): (sourceComponentId: string, exposureId: string) => string {
  const styles = blockStyleIndex(classes);
  const byComponent = new Map(components.map(item => [item.id, item.content]));
  return (componentId, exposureId) => {
    const definition = byComponent.get(componentId);
    const exposure = definition?.exposed?.find(
      entry => entry.id === exposureId
    );
    if (definition === undefined || exposure === undefined) return "";
    const node = findNode(definition.nodes, exposure.nodeId);
    if (node === undefined) return "";
    return styles.worn(node.classes, node.type) ?? "";
  };
}

/** A document with every reference mapped, as the docblock describes. */
export function rewriteDocument<T extends BlockDocument>(
  document: T,
  maps: ReferenceMaps,
  lookups: RewriteLookups
): T {
  const rewritten: BlockDocument = {
    ...document,
    nodes: mapForest(document.nodes, node => rewriteNode(node, maps, lookups)),
  };
  if (document.settings !== undefined) {
    const styles = rewriteStyles(document.settings.styles, maps);
    const settings = { ...document.settings };
    delete settings.styles;
    if (settings.customCss !== undefined) {
      settings.customCss = rewriteTokens(settings.customCss, maps);
    }
    rewritten.settings =
      styles === undefined ? settings : { ...settings, styles };
  }
  if (document.assets?.mediaIds !== undefined) {
    rewritten.assets = {
      ...document.assets,
      mediaIds: rewrittenMediaIndex(document, maps, lookups),
    };
  }
  if (document.kind === "component") {
    const definition = rewritten as ComponentDocument;
    if (definition.variants !== undefined) {
      definition.variants = remapWordColours(definition.variants, maps.tokens);
    }
    const own = {
      images: imageExposureIds(document as ComponentDocument),
      styles: styleExposureIds(document as ComponentDocument),
    };
    if (
      definition.variants !== undefined &&
      own.images.size + own.styles.size > 0
    ) {
      definition.variants = Object.fromEntries(
        Object.entries(definition.variants).map(([key, variant]) => [
          key,
          {
            ...variant,
            overrides: rewriteValues(variant.overrides, own, maps),
          },
        ])
      );
    }
  }
  return rewritten as T;
}

/**
 * A document's media index under the destination's ids, derived from the
 * export's own reference walk (`collectDocumentReferences`): every id the
 * stored index lists, and every media id the document shows, a binding's
 * fallback included. The media usage record reads only the index of a
 * document that has one, so an id left out of it would read as unused here.
 */
function rewrittenMediaIndex(
  document: BlockDocument,
  maps: ReferenceMaps,
  lookups: RewriteLookups
): string[] {
  const references = emptyReferences();
  collectDocumentReferences(document, references, lookups);
  return [...new Set([...references.media].map(id => mapped(maps.media, id)))];
}

/** A shared style with its variables and breakpoints mapped. */
export function rewriteClass(
  entry: NamedClass,
  id: string,
  slug: string,
  orderIndex: number,
  maps: ReferenceMaps
): NamedClass {
  return {
    id,
    slug,
    orderIndex,
    // A look stays bound to its block type, so it keeps its place in the
    // cascade and stays a look where looks are kept apart.
    ...(entry.blockType === undefined ? {} : { blockType: entry.blockType }),
    styles: rewriteStyles(entry.styles, maps) ?? {},
    // A block style's icon and its place, as the file carries them, where
    // the site can store them; a file from another site may carry anything.
    ...(styleIconIssue(entry) === undefined
      ? {
          ...(entry.icon === undefined ? {} : { icon: entry.icon }),
          ...(entry.iconPlace === undefined
            ? {}
            : { iconPlace: entry.iconPlace }),
        }
      : {}),
  };
}

function rewriteNode(
  stored: BlockNode,
  maps: ReferenceMaps,
  lookups: RewriteLookups
): BlockNode {
  const node = rewriteWords(stored, maps);
  const next = rewriteLook(node, maps);
  if (isComponentInstance(node)) {
    next.props = rewritePlacement(node.props, maps, lookups);
    return next;
  }
  // A container's own content width names a variable, mapped as a style's is.
  if (contentWidthTokenOf(node) !== undefined) {
    next.props = {
      ...node.props,
      [CONTENT_WIDTH_PROP]: rewriteTokens(node.props[CONTENT_WIDTH_PROP], maps),
    };
  }
  const mediaProps = lookups.mediaProps(node.type);
  if (mediaProps.length === 0) return next;
  const props = { ...next.props };
  for (const prop of mediaProps) {
    const media = mediaIdOf(props[prop]);
    if (media !== undefined) props[prop] = mapped(maps.media, media);
  }
  next.props = props;
  const bindings = rewriteFallbacks(node, mediaProps, maps);
  if (bindings !== undefined) next.bindings = bindings;
  return next;
}

/** A node with the site colours its words take mapped, wherever it holds them. */
function rewriteWords(node: BlockNode, maps: ReferenceMaps): BlockNode {
  const props = remapWordColours(node.props, maps.tokens);
  return node.bindings === undefined
    ? { ...node, props }
    : {
        ...node,
        props,
        bindings: remapWordColours(node.bindings, maps.tokens),
      };
}

/**
 * A node's bindings with each media prop's media-id fallback mapped, as the
 * prop's own id is; `undefined` when none holds one, so the node keeps its
 * bindings as stored. An address fallback is no reference and stays.
 */
function rewriteFallbacks(
  node: BlockNode,
  mediaProps: readonly string[],
  maps: ReferenceMaps
): BlockNode["bindings"] {
  let bindings: BlockNode["bindings"];
  for (const prop of mediaProps) {
    const media = fallbackMediaIdOf(node, prop);
    const binding = node.bindings?.[prop];
    if (media === undefined || binding === undefined) continue;
    bindings ??= { ...node.bindings };
    bindings[prop] = { ...binding, fallback: mapped(maps.media, media) };
  }
  return bindings;
}

/** A node with its styles, classes and hide settings mapped. */
function rewriteLook(node: BlockNode, maps: ReferenceMaps): BlockNode {
  const next: BlockNode = { ...node };
  if (node.customCss !== undefined) {
    next.customCss = rewriteTokens(node.customCss, maps);
  }
  if (node.styles !== undefined) {
    const styles = rewriteStyles(node.styles, maps);
    if (styles === undefined) delete next.styles;
    else next.styles = styles;
  }
  if (node.classes !== undefined) {
    // A class the file does not carry was no class on the source either (a
    // removed one, drawing nothing there), so it is left behind rather than
    // bound to whatever this site holds under the same id.
    next.classes = node.classes.flatMap(id => {
      const to = maps.classes.get(id);
      return to === undefined ? [] : [to];
    });
  }
  if (node.visibility?.devices !== undefined) {
    const kept = rewriteDevices(node.visibility.devices, maps);
    const visibility = { ...node.visibility };
    delete visibility.devices;
    next.visibility =
      kept === undefined ? visibility : { ...visibility, devices: kept };
  }
  return next;
}

/** Per-device hide settings under the destination's breakpoints. */
function rewriteDevices(
  devices: Record<string, boolean>,
  maps: ReferenceMaps
): Record<string, boolean> | undefined {
  const kept: Record<string, boolean> = {};
  for (const [breakpoint, shown] of Object.entries(devices)) {
    const to = breakpointTo(breakpoint, maps);
    if (to !== undefined) kept[to] = shown;
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/** A placement's props with its component and image values mapped. */
function rewritePlacement(
  props: Record<string, unknown>,
  maps: ReferenceMaps,
  lookups: RewriteLookups
): Record<string, unknown> {
  const next = { ...props };
  const source = typeof props.componentId === "string" ? props.componentId : "";
  if (source !== "") next.componentId = mapped(maps.components, source);
  if (isRecord(props.overrides)) {
    next.overrides = rewriteValues(
      props.overrides,
      {
        images: lookups.imageExposures(source),
        styles: lookups.styleExposures?.(source) ?? NO_EXPOSURES,
        ownStyle: id => lookups.ownStyle?.(source, id) ?? "",
      },
      maps
    );
  }
  return next;
}

const NO_EXPOSURES: ReadonlySet<string> = new Set();

/**
 * Values keyed by exposure, with the media an image value names and the
 * block style a style value chooses mapped; every other value as it was.
 *
 * A block style the file does not carry was no style on the source either
 * (a deleted one): there a copy holding it drew its component's own style,
 * its value still taking the place of a variant's. A copy is given that
 * style instead ({@link RewriteLookups.ownStyle}, mapped as any style is), so
 * it draws the same here, ahead of its variant, and never binds to whatever
 * this site holds under the same id. A variant, below which only the
 * component's own style comes, drops the value. The import is never refused
 * for one.
 */
function rewriteValues(
  overrides: Record<string, unknown>,
  exposures: {
    readonly images: ReadonlySet<string>;
    readonly styles: ReadonlySet<string>;
    /** A copy's: the component's own style for one of its style exposures. */
    readonly ownStyle?: (exposureId: string) => string;
  },
  maps: ReferenceMaps
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [exposure, value] of Object.entries(overrides)) {
    const style = exposures.styles.has(exposure) ? styleIdOf(value) : undefined;
    if (style !== undefined) {
      const to =
        maps.classes.get(style) ?? ownStyleTo(exposures, exposure, maps);
      if (to !== undefined) next[exposure] = to;
      continue;
    }
    const media = exposures.images.has(exposure) ? mediaIdOf(value) : undefined;
    next[exposure] = media === undefined ? value : mapped(maps.media, media);
  }
  return next;
}

/**
 * A style envelope under the destination's breakpoints and variables, or
 * `undefined` when nothing in it is kept.
 */
function rewriteStyles(
  styles: NodeStyles | undefined,
  maps: ReferenceMaps
): NodeStyles | undefined {
  if (!isRecord(styles)) return undefined;
  const next: Record<string, Record<string, unknown>> = {};
  for (const [state, byBreakpoint] of Object.entries(styles)) {
    if (!isRecord(byBreakpoint)) continue;
    const kept: Record<string, unknown> = {};
    for (const [breakpoint, values] of Object.entries(byBreakpoint)) {
      const to = breakpointTo(breakpoint, maps);
      if (to !== undefined) kept[to] = rewriteTokens(values, maps);
    }
    if (Object.keys(kept).length > 0) next[state] = kept;
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

/** The destination breakpoint a source one maps to; `base` is everyone's. */
function breakpointTo(
  breakpoint: string,
  maps: ReferenceMaps
): string | undefined {
  if (breakpoint === BASE_BREAKPOINT) return BASE_BREAKPOINT;
  return maps.breakpoints.get(breakpoint);
}

/** A value or CSS text with every variable it names pointed here. */
function rewriteTokens<T>(value: T, maps: ReferenceMaps): T {
  return remapTokenReferences(value, maps.tokens);
}

/** A reference through its map; one the map does not name is kept as stored. */
function mapped(map: ReadonlyMap<string, string>, id: string): string {
  return map.get(id) ?? id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What a copy's uncarried style becomes: the component's own style, as this
 * site will hold it, or the block's own look (`""`) where the file carries
 * none. Nothing for a variant, which drops the value.
 */
function ownStyleTo(
  exposures: { readonly ownStyle?: (exposureId: string) => string },
  exposure: string,
  maps: ReferenceMaps
): string | undefined {
  if (exposures.ownStyle === undefined) return undefined;
  const own = styleIdOf(exposures.ownStyle(exposure));
  return own === undefined ? "" : (maps.classes.get(own) ?? "");
}
