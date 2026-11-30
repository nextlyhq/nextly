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
 * @module canvas/light-text-hint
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

/** Each block's parent id, `null` at the top, by its id. */
function parentsOf(document: BlockDocument): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  const visit = (nodes: readonly BlockNode[], parent: string | null): void => {
    for (const node of nodes) {
      parents.set(node.id, parent);
      for (const slot of Object.values(node.slots ?? {})) {
        if (Array.isArray(slot)) visit(slot, node.id);
      }
    }
  };
  visit(document.nodes, null);
  return parents;
}

/** Every block of the document, by its id. */
function blocksOf(document: BlockDocument): Map<string, BlockNode> {
  const found = new Map<string, BlockNode>();
  const visit = (nodes: readonly BlockNode[]): void => {
    for (const node of nodes) {
      found.set(node.id, node);
      for (const slot of Object.values(node.slots ?? {})) {
        if (Array.isArray(slot)) visit(slot);
      }
    }
  };
  visit(document.nodes);
  return found;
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
  const was = parentsOf(before);
  const now = parentsOf(after);
  const blocks = blocksOf(after);
  return [...now].flatMap(([id, parent]) =>
    TEXT_TYPES.has(blocks.get(id)?.type ?? "") &&
    (!was.has(id) || was.get(id) !== parent)
      ? [id]
      : []
  );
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
 * The colors to try for the container's text: the site's Background color,
 * then the rest of the kit's colors, the best contrast on the container's
 * background first (the worse of light and dark mode, where they differ).
 * Only colors this can read, so a pass is never one it couldn't measure.
 */
function candidatesFor(
  painter: BlockNode,
  tokens: SiteTokenSet | undefined
): StyleValue[] {
  const ground = painter.styles?.base?.[BASE_BREAKPOINT]?.backgroundColor;
  const score = (color: StyleValue): number =>
    Math.min(
      contrastOf(color, ground, tokens, "light")?.ratio ?? 0,
      contrastOf(color, ground, tokens, "dark")?.ratio ?? 0
    );
  const kit = (tokens?.tokens ?? [])
    .filter(token => token.kind === "color")
    .map((token): StyleValue => ({ $token: tokenIdentity(token) }))
    .filter(color => !sameToken(color, SITE_BACKGROUND))
    .sort((a, b) => score(b) - score(a));
  return [SITE_BACKGROUND, ...kit].filter(
    color => colourHexOf(color, tokens, "light") !== undefined
  );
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
    painterId === undefined ? undefined : blocksOf(document).get(painterId);
  if (painterId === undefined || painter === undefined) return undefined;
  for (const color of candidatesFor(painter, site.tokens)) {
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
    if (passesAfter(document, write.op, nodeId, site)) {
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
  site: LightTextSite
): boolean {
  let next: BlockDocument;
  try {
    next = applyOps(document, [op]).document;
  } catch {
    // An edit the document refuses is not one to offer.
    return false;
  }
  const after = contrastAt(contrastPageOf(next, site), nodeId, {
    wordless: true,
  });
  return after !== undefined && after.finding === undefined;
}
