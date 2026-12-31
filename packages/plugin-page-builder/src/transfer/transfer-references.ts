/**
 * What a stored document refers to outside itself, read the way an export
 * needs it: the components it places, the shared styles its blocks wear, the
 * variables its styles and its words name, the breakpoints its styles name,
 * the breakpoints its per-device hide settings name, the media its blocks and
 * placements show, and the block types it uses.
 *
 * One walk over the document, through every slot, a placement's own slot
 * content included. Media is found by the block registry's own word: a prop
 * declared `type: "media"`, the fallback of a binding on such a prop where it
 * holds a media id rather than an image address, and a placement value for an
 * exposure of type `image`, which is the one exposure that holds a media id.
 * A string prop that merely looks like an id is never taken for one. A block
 * style a copy or a variant chooses through a `style` exposure is a shared
 * style the file carries, as one a block wears in its classes is.
 *
 * @module transfer/transfer-references
 */
import {
  bindablePropKind,
  contentWidthTokenOf,
  imageValueOf,
  isComponentInstance,
  isPlainRecord,
  nodeWordVariables,
  variantWordVariables,
  walkNodes,
  type BlockDocument,
  type BlockNode,
  type BlockRegistryReader,
  type ComponentDocument,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";

import { collectStyleTokens, forEachStyleValues } from "../style-token-refs";

/** The references one or more documents make, each kind de-duplicated. */
export interface TransferReferences {
  readonly components: Set<string>;
  readonly classes: Set<string>;
  readonly tokens: Set<string>;
  readonly breakpoints: Set<string>;
  readonly media: Set<string>;
  readonly blockTypes: Set<string>;
}

/** An empty set of references to collect into. */
export function emptyReferences(): TransferReferences {
  return {
    components: new Set(),
    classes: new Set(),
    tokens: new Set(),
    breakpoints: new Set(),
    media: new Set(),
    blockTypes: new Set(),
  };
}

/** What the walk needs to know beyond the document itself. */
export interface ReferenceLookups {
  /** The props a block type declares as media; none for an unknown type. */
  readonly mediaProps: (type: string) => readonly string[];
  /**
   * The ids of a placed component's exposures that hold an image, when its
   * definition is known. A placement whose definition is not known yet
   * contributes no media; collect again once it is read.
   */
  readonly imageExposures?: (componentId: string) => ReadonlySet<string>;
  /**
   * The ids of a placed component's exposures that hold a block style, when
   * its definition is known. A placement whose definition is not known yet
   * contributes no style; collect again once it is read.
   */
  readonly styleExposures?: (componentId: string) => ReadonlySet<string>;
}

/**
 * The props a registered block declares as an image: a `media` prop or an
 * `upload` one, by the same classification the binding rules give a prop
 * (`bindablePropKind`), so every prop whose value, or binding fallback, may
 * hold a media id is the one whose id a transfer carries.
 */
export function registryMediaProps(
  /** The site's block registry. */
  blocks: BlockRegistryReader,
  type: string
): readonly string[] {
  const props = blocks.get(type)?.props;
  if (props === undefined) return [];
  const media: string[] = [];
  for (const [name, schema] of Object.entries(props)) {
    if (bindablePropKind(schema) === "image") media.push(name);
  }
  return media;
}

/** The ids of a definition's exposures that hold an image. */
export function imageExposureIds(
  definition: ComponentDocument
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const exposure of definition.exposed ?? []) {
    if (exposure.type === "image") ids.add(exposure.id);
  }
  return ids;
}

/** The ids of a definition's exposures that hold a block style. */
export function styleExposureIds(
  definition: ComponentDocument
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const exposure of definition.exposed ?? []) {
    if (exposure.type === "style") ids.add(exposure.id);
  }
  return ids;
}

/**
 * Each component's image and block style exposures, by its id, as the
 * lookups a reference walk and an import's rewrite read them.
 */
export function exposureLookups(
  components: Iterable<{
    readonly id: string;
    readonly content: ComponentDocument;
  }>
): {
  readonly imageExposures: (componentId: string) => ReadonlySet<string>;
  readonly styleExposures: (componentId: string) => ReadonlySet<string>;
} {
  const images = new Map<string, ReadonlySet<string>>();
  const styles = new Map<string, ReadonlySet<string>>();
  for (const component of components) {
    images.set(component.id, imageExposureIds(component.content));
    styles.set(component.id, styleExposureIds(component.content));
  }
  const none: ReadonlySet<string> = new Set();
  return {
    imageExposures: id => images.get(id) ?? none,
    styleExposures: id => styles.get(id) ?? none,
  };
}

/**
 * The block style a style value names, or `undefined` for the block's own
 * look (`""`), a cleared value, or anything that is not an id.
 */
export function styleIdOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A media id as stored: a non-empty string, or a number written as one. */
export function mediaIdOf(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * The media id a binding on a media prop falls back to, when it holds one.
 * Read as the binding's own check and the renderer read an image fallback
 * (`imageValueOf`), so an image address is never taken for an id and an id
 * the page draws is never left behind.
 */
export function fallbackMediaIdOf(
  node: BlockNode,
  prop: string
): string | undefined {
  const bindings: unknown = node.bindings;
  if (!isPlainRecord(bindings) || !Object.hasOwn(bindings, prop)) {
    return undefined;
  }
  const binding = bindings[prop];
  if (!isPlainRecord(binding)) return undefined;
  const image = imageValueOf(binding.fallback);
  return image?.holds === "media" ? image.value : undefined;
}

/** Add everything one document refers to into `into`. */
export function collectDocumentReferences(
  document: BlockDocument,
  into: TransferReferences,
  lookups: ReferenceLookups
): void {
  const mediaProps = lookups.mediaProps;
  collectStyleReferences(document.settings?.styles, into);
  for (const id of document.assets?.mediaIds ?? []) {
    const media = mediaIdOf(id);
    if (media !== undefined) into.media.add(media);
  }
  if (Array.isArray(document.nodes)) {
    walkNodes(document.nodes, node => {
      collectNodeReferences(node, into, mediaProps, lookups);
    });
  }
  if (document.kind === "component") {
    collectVariantMedia(document as ComponentDocument, into);
    collectVariantStyles(document as ComponentDocument, into);
    for (const token of variantWordVariables(document)) into.tokens.add(token);
  }
}

/**
 * Add the variables and breakpoints a style envelope names. The walk is the
 * one the variable usage index records from (`style-token-refs`), so an
 * export carries exactly the variables a removal counts as used.
 */
export function collectStyleReferences(
  styles: NodeStyles | undefined,
  into: TransferReferences
): void {
  forEachStyleValues(styles, (breakpoint, values) => {
    into.breakpoints.add(breakpoint);
    collectStyleTokens(values, into.tokens);
  });
}

/**
 * What a node's look names: the variables and breakpoints in its styles, the
 * variable its own content width names, its shared styles, and the devices it
 * is hidden on.
 */
function collectLookReferences(
  node: BlockNode,
  into: TransferReferences
): void {
  collectStyleReferences(node.styles, into);
  // A container's own content width names a variable the compiler writes.
  const ownWidth = contentWidthTokenOf(node);
  if (ownWidth !== undefined) into.tokens.add(ownWidth);
  for (const id of node.classes ?? []) {
    if (typeof id === "string" && id !== "") into.classes.add(id);
  }
  const devices = node.visibility?.devices;
  if (isRecord(devices)) {
    for (const breakpoint of Object.keys(devices))
      into.breakpoints.add(breakpoint);
  }
}

function collectNodeReferences(
  node: BlockNode,
  into: TransferReferences,
  mediaProps: (type: string) => readonly string[],
  lookups: Pick<ReferenceLookups, "imageExposures" | "styleExposures">
): void {
  collectLookReferences(node, into);
  // The site's colours on its words, a placement's values included.
  for (const token of nodeWordVariables(node)) into.tokens.add(token);
  const props = isRecord(node.props) ? node.props : {};
  if (isComponentInstance(node)) {
    collectPlacement(props, into, lookups);
    return;
  }
  into.blockTypes.add(node.type);
  for (const prop of mediaProps(node.type)) {
    const media = mediaIdOf(props[prop]);
    if (media !== undefined) into.media.add(media);
    // A bound media prop draws its binding's fallback when the bound value is
    // missing, so a media id there is carried as the prop's own is.
    const fallback = fallbackMediaIdOf(node, prop);
    if (fallback !== undefined) into.media.add(fallback);
  }
}

/**
 * A placement's component, the media its image values name, and the block
 * styles its style values choose.
 */
function collectPlacement(
  props: Record<string, unknown>,
  into: TransferReferences,
  lookups: Pick<ReferenceLookups, "imageExposures" | "styleExposures">
): void {
  const componentId = props.componentId;
  if (typeof componentId !== "string" || componentId === "") return;
  into.components.add(componentId);
  if (!isRecord(props.overrides)) return;
  const images = lookups.imageExposures?.(componentId);
  if (images !== undefined) collectImageValues(props.overrides, images, into);
  const styles = lookups.styleExposures?.(componentId);
  if (styles !== undefined) collectStyleValues(props.overrides, styles, into);
}

/** The block styles among values keyed by exposure, for style exposures only. */
function collectStyleValues(
  overrides: Record<string, unknown>,
  styles: ReadonlySet<string>,
  into: TransferReferences
): void {
  for (const [exposure, value] of Object.entries(overrides)) {
    const style = styles.has(exposure) ? styleIdOf(value) : undefined;
    if (style !== undefined) into.classes.add(style);
  }
}

/** The block styles a component's variants choose for its own style exposures. */
function collectVariantStyles(
  definition: ComponentDocument,
  into: TransferReferences
): void {
  const styles = styleExposureIds(definition);
  if (styles.size === 0 || !isRecord(definition.variants)) return;
  for (const variant of Object.values(definition.variants)) {
    const overrides = isRecord(variant) ? variant.overrides : undefined;
    if (isRecord(overrides)) collectStyleValues(overrides, styles, into);
  }
}

/** The media ids among values keyed by exposure, for the image exposures only. */
function collectImageValues(
  overrides: Record<string, unknown>,
  images: ReadonlySet<string>,
  into: TransferReferences
): void {
  for (const [exposure, value] of Object.entries(overrides)) {
    const media = images.has(exposure) ? mediaIdOf(value) : undefined;
    if (media !== undefined) into.media.add(media);
  }
}

/** The media a component's variants set on its own image exposures. */
function collectVariantMedia(
  definition: ComponentDocument,
  into: TransferReferences
): void {
  const images = imageExposureIds(definition);
  if (images.size === 0 || !isRecord(definition.variants)) return;
  for (const variant of Object.values(definition.variants)) {
    const overrides = isRecord(variant) ? variant.overrides : undefined;
    if (isRecord(overrides)) collectImageValues(overrides, images, into);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
