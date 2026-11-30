/**
 * What the "Use light text" hint knows, with no React: which text blocks
 * have just landed (added, pasted or moved), and the one edit that makes a
 * just-landed block readable on the dark container it sits in.
 *
 * Judged by the page check's own rule (`contrastAt`), so the hint beside a
 * block and Page checks never disagree about it. The edit sets the text color
 * of the container that paints the dark background, so every block inside
 * inherits it; it is offered only where it actually makes the block pass,
 * re-judged on the document it would make, and nothing changes until the
 * author asks.
 *
 * @module canvas/light-text-fix
 */
import {
  applyOps,
  blockDefaultsOf,
  getBlock,
  tokenIdentity,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
  type NamedClass,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import { contrastAt, type ContrastPage } from "../page-checks/contrast-check";
import { BASE_BREAKPOINT } from "../styles/breakpoints";
import { colourHexOf, contrastOf } from "../styles/style-colour";
import { styleWriteOp } from "../styles/style-values";

/** The blocks that draw text an author types, which the hint looks after. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  "core/text",
  "core/heading",
  "core/rich-text",
  "core/list",
  "core/quote",
]);

/** What the hint reads of the site: its variables and its block styles. */
export interface LightTextSite {
  readonly tokens?: SiteTokenSet;
  readonly classes?: readonly NamedClass[];
}

/** The edit that makes a block readable, and the container it changes. */
export interface LightTextFix {
  /** The block that landed. */
  readonly nodeId: string;
  /** The container that paints the background, whose text color changes. */
  readonly painter: string;
  /** The one edit to apply. */
  readonly op: BuilderOp;
}

/** The site's own Background color, tried first. */
const SITE_BACKGROUND: StyleValue = { $token: "color.background" };

/** Every block of the document, and its parent's id (`null` at the top). */
function indexOf(
  document: BlockDocument
): Map<string, { readonly node: BlockNode; readonly parent: string | null }> {
  const found = new Map<
    string,
    { readonly node: BlockNode; readonly parent: string | null }
  >();
  const visit = (nodes: readonly BlockNode[], parent: string | null): void => {
    for (const node of nodes) {
      found.set(node.id, { node, parent });
      for (const slot of Object.values(node.slots ?? {})) {
        if (Array.isArray(slot)) visit(slot, node.id);
      }
    }
  };
  visit(document.nodes, null);
  return found;
}

/**
 * Whether two documents are one page at two moments: of one kind, and
 * sharing a block or the earlier one had none. Two that share nothing, or a
 * page and a header's component, are different documents, as when the
 * editor switches from the page to its header and back.
 */
export function samePage(before: BlockDocument, after: BlockDocument): boolean {
  if (before.kind !== after.kind) return false;
  const was = indexOf(before);
  if (was.size === 0) return true;
  const now = indexOf(after);
  return [...was.keys()].some(id => now.has(id));
}

/**
 * The text blocks that have landed between two documents: new on the page
 * (added, or pasted, inside a container or not), or under a different parent
 * (moved), in the order the page draws them.
 */
export function landedTextBlocks(
  before: BlockDocument,
  after: BlockDocument
): string[] {
  const was = indexOf(before);
  const now = indexOf(after);
  // Compared by the whole line of containers above, so text moved together
  // with the box around it has landed too.
  return [...now].flatMap(([id, { node }]) =>
    TEXT_TYPES.has(node.type) &&
    (!was.has(id) || !sameLine(ancestryOf(was, id), ancestryOf(now, id)))
      ? [id]
      : []
  );
}

/**
 * The ids above a block, nearest first. Kept as a list: an id may hold any
 * character, a space included, so no joined string can stand for it.
 */
function ancestryOf(index: ReturnType<typeof indexOf>, id: string): string[] {
  const line: string[] = [];
  for (
    let parent = index.get(id)?.parent ?? null;
    parent !== null;
    parent = index.get(parent)?.parent ?? null
  ) {
    line.push(parent);
  }
  return line;
}

/** Whether two lines of containers are the same, id by id. */
function sameLine(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, at) => id === b[at]);
}

/** Whether `id` is `ancestor` or sits somewhere inside it. */
export function contains(
  document: BlockDocument,
  ancestor: string,
  id: string
): boolean {
  if (ancestor === id) return true;
  return ancestryOf(indexOf(document), id).includes(ancestor);
}

/** The page as the contrast rule reads it, from the stored blocks. */
function contrastPageOf(
  document: BlockDocument,
  site: LightTextSite
): ContrastPage {
  return {
    drawn: document.nodes,
    blocks: getBlock,
    siteLooks: blockDefaultsOf(site.classes ?? []),
    ...(site.tokens === undefined ? {} : { tokens: site.tokens }),
  };
}

/**
 * The colors to try for the container's text, in order: the site's Background
 * color; then the rest of the kit's colors; then the kit's colors as fixed
 * values, the Background's light value first.
 *
 * Each group puts the best contrast on the background the block was judged on
 * first (the worse of light and dark mode, where they differ). The fixed
 * values come last because a variable follows the site into dark mode, which
 * is better wherever it reads there too; on a section whose background is a
 * fixed dark color, a Background that turns dark in dark mode can't, and only
 * a value that stays light can. Only colors this can read, so a pass is never
 * one it couldn't measure.
 */
function candidatesFor(
  ground: StyleValue | undefined,
  tokens: SiteTokenSet | undefined
): StyleValue[] {
  const score = (color: StyleValue): number =>
    Math.min(
      contrastOf(color, ground, tokens, "light")?.ratio ?? 0,
      contrastOf(color, ground, tokens, "dark")?.ratio ?? 0
    );
  const best = (a: StyleValue, b: StyleValue): number => score(b) - score(a);
  const variables = (tokens?.tokens ?? [])
    .filter(token => token.kind === "color")
    .map((token): StyleValue => ({ $token: tokenIdentity(token) }));
  const kit = variables
    .filter(color => !sameToken(color, SITE_BACKGROUND))
    .sort(best);
  const fixed = fixedValuesOf([SITE_BACKGROUND, ...variables], tokens);
  const [backgroundLight, ...otherFixed] = fixed;
  return [
    SITE_BACKGROUND,
    ...kit,
    ...(backgroundLight === undefined ? [] : [backgroundLight]),
    ...otherFixed.sort(best),
  ].filter(color => colourHexOf(color, tokens, "light") !== undefined);
}

/**
 * The kit's colors as fixed values, each mode's once, in the order given:
 * a value that stays put when the site switches mode.
 */
function fixedValuesOf(
  colors: readonly StyleValue[],
  tokens: SiteTokenSet | undefined
): string[] {
  const values = colors.flatMap(color =>
    (["light", "dark"] as const).flatMap(mode => {
      const hex = colourHexOf(color, tokens, mode);
      return hex === undefined ? [] : [hex];
    })
  );
  return [...new Set(values)];
}

/** Whether two values name the same site variable. */
function sameToken(a: StyleValue, b: StyleValue): boolean {
  return (
    typeof a === "object" &&
    a !== null &&
    typeof b === "object" &&
    b !== null &&
    "$token" in a &&
    "$token" in b &&
    a.$token === b.$token
  );
}

/**
 * The edit that makes a just-landed block readable, or none: where it reads
 * already, isn't judged (over a picture, say), sits on no container that
 * paints its background, or keeps its own color, which no container's color
 * reaches. The block is judged as it will be once typed in, so a new, empty
 * block is helped before its first word.
 */
export function lightTextFix(
  document: BlockDocument,
  nodeId: string,
  site: LightTextSite
): LightTextFix | undefined {
  const at = contrastAt(contrastPageOf(document, site), nodeId, {
    wordless: true,
  });
  if (at?.finding === undefined || at.finding.part !== undefined) {
    return undefined;
  }
  const painterId = at.painter;
  const painter =
    painterId === undefined
      ? undefined
      : indexOf(document).get(painterId)?.node;
  if (painterId === undefined || painter === undefined) return undefined;
  // Judged and written at the base width and state only, so nothing is
  // offered where the block, or any other text the painter's color reaches,
  // or a container between them and the painter, sets colors at another
  // width or on hover or press: the help could land on a light background
  // there, or be beaten by a narrower or hovered text color.
  const reached = [nodeId, ...textInside(document, painterId)];
  if (reached.some(id => colourVariesOutsideBase(document, id, painterId))) {
    return undefined;
  }
  // Only colors lighter than the background, so the help is always light
  // text, as its words say; a background where only darker text would read
  // gets none.
  const ground = at.background;
  for (const color of candidatesFor(ground, site.tokens).filter(color =>
    lighterThan(color, ground, site.tokens)
  )) {
    const write = styleWriteOp(
      painterId,
      painter.styles,
      {
        state: "base",
        breakpoint: BASE_BREAKPOINT,
        property: "color",
        path: [],
      },
      color
    );
    if (!write.ok || write.op === null) continue;
    if (passesAfter(document, write.op, nodeId, painterId, site)) {
      return { nodeId, painter: painterId, op: write.op };
    }
  }
  return undefined;
}

/** Whether the block reads on the document the edit would make. */
function passesAfter(
  document: BlockDocument,
  op: BuilderOp,
  nodeId: string,
  painter: string,
  site: LightTextSite
): boolean {
  let next: BlockDocument;
  try {
    next = applyOps(document, [op]).document;
  } catch {
    // An edit the document refuses is not one to offer.
    return false;
  }
  const page = contrastPageOf(next, site);
  const after = contrastAt(page, nodeId, { wordless: true });
  if (after === undefined || after.finding !== undefined) return false;
  // Every other text inside the container inherits the color too: one that
  // read before (a light card on the dark band, say) must still read.
  const before = contrastPageOf(document, site);
  // Only text already failing a measured check is exempt: text whose
  // reading isn't known (over a picture) must not have its color changed.
  // Each is judged as it will read once typed in, so an empty Text in a
  // pale card is kept readable too.
  // Text whose colors can't be read at all (under a class the site styles)
  // isn't known to read afterwards either, so it refuses the edit too.
  const judged = { wordless: true };
  return textInside(document, painter).every(id => {
    if (id === nodeId) return true;
    const was = contrastAt(before, id, judged);
    const now = contrastAt(page, id, judged);
    if (was?.judged !== true || now?.judged !== true) return false;
    if (was.finding !== undefined && was.finding.part === undefined) {
      return true;
    }
    return now.finding === undefined;
  });
}

/** The style properties that decide a text block's colors. */
const COLOUR_PROPERTIES = ["color", "backgroundColor", "background"] as const;

/**
 * Whether the block, or any container from it up to the painter, sets a
 * color or a background anywhere but the base width in the base state: at
 * another width, or on hover, focus or press.
 */
function colourVariesOutsideBase(
  document: BlockDocument,
  nodeId: string,
  painter: string
): boolean {
  const index = indexOf(document);
  for (
    let id: string | null = nodeId;
    id !== null;
    id = index.get(id)?.parent ?? null
  ) {
    const states = index.get(id)?.node.styles ?? {};
    const varies = Object.entries(states).some(([state, widths]) =>
      Object.entries(widths ?? {}).some(
        ([width, values]) =>
          (state !== "base" || width !== BASE_BREAKPOINT) &&
          COLOUR_PROPERTIES.some(
            property =>
              (values as Readonly<Record<string, unknown>> | undefined)?.[
                property
              ] !== undefined
          )
      )
    );
    if (varies) return true;
    if (id === painter) return false;
  }
  return false;
}

/** The text blocks inside a container, by id. */
function textInside(document: BlockDocument, container: string): string[] {
  const index = indexOf(document);
  return [...index].flatMap(([id, { node }]) =>
    TEXT_TYPES.has(node.type) &&
    id !== container &&
    ancestryOf(index, id).includes(container)
      ? [id]
      : []
  );
}

/** Pure black, the end a color's lightness is measured against. */
const BLACK: StyleValue = "#000000";

/**
 * Whether a color is lighter than the background, in each mode. A mode where
 * either can't be measured fails: dark mode could draw it dark on dark.
 */
function lighterThan(
  color: StyleValue,
  ground: StyleValue | undefined,
  tokens: SiteTokenSet | undefined
): boolean {
  return (["light", "dark"] as const).every(mode => {
    const text = contrastOf(color, BLACK, tokens, mode)?.ratio;
    const under =
      ground === undefined
        ? undefined
        : contrastOf(ground, BLACK, tokens, mode)?.ratio;
    return text !== undefined && under !== undefined && text > under;
  });
}
