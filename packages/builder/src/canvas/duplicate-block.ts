/**
 * Duplicating a block: the copy, and where it goes.
 *
 * The most-reached-for verb in a page builder after inserting one. An author
 * builds a card the way they want it and then wants three of them, and without
 * this the only route is to insert a fresh block and redo every property by
 * hand — which is also how the second card ends up subtly different from the
 * first.
 *
 * ## The copy is made by the ENGINE, not here
 *
 * `reidSubtree` mints a fresh id for the node and for everything inside it.
 * That is not a detail: ids are the only thing this editor addresses by, so a
 * copy that kept them would give one id two nodes, and every op afterwards
 * would reach whichever the walk found first — an edit to the copy landing on
 * the original, silently.
 *
 * It also drops `cssId` and any `attributes.id`, because those become DOM ids
 * and two elements carrying one id is invalid HTML that breaks every
 * `getElementById` and every in-page anchor. Both rules belong to what a COPY
 * is rather than to what this command does, and restating either here would be
 * a second opinion about the same question.
 *
 * ## What this decides, because the engine deliberately does not
 *
 * **Where it goes** — immediately after the original, in the same parent and
 * slot. An author duplicating a card is building a row of them, and a copy
 * appended to the end of the page is one they then have to go and find.
 *
 * **What it is called.** A name the author typed is theirs, and two rows
 * reading "Hero title" in the layers panel is exactly the confusion naming
 * exists to remove — so a named block's copy is suffixed, and counted the way
 * the editor's other copies are: "Hero title copy", then "Hero title copy 2".
 * An UNNAMED block's
 * copy stays unnamed: it shows its block's label, two rows reading "Heading"
 * are what an author expects from two headings, and inventing "Heading copy"
 * would put a name on a block whose author never gave it one.
 *
 * **The lock travels.** `locked` is copied because it is part of the block
 * being duplicated, and a copy that quietly differed from its original in one
 * field would be a worse surprise than one that matches. The copy is announced,
 * and the layers panel shows the badge, so the author is not left wondering why
 * the new block will not move.
 *
 * @module duplicate-block
 */

import {
  findNode,
  holdsEntryContent,
  locateNode,
  reidSubtree,
  walkNodes,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import { positionOf, type OpPosition } from "../op-vocabulary";
import { layerLabel } from "../panels/layers/layers";

/** The suffix that keeps two copies of a named block apart. */
export const COPY_SUFFIX = " copy";

/** A duplication, ready to apply. */
export interface BlockDuplication {
  /** The re-id'd copy, with its name adjusted. */
  readonly node: BlockNode;
  /** Immediately after the original, in the same parent and slot. */
  readonly at: OpPosition;
  /** What to call the block in an announcement. */
  readonly label: string;
}

/**
 * A " copy" or " copy N" this editor put on the end of a name, so a copy of
 * a copy counts from the original's name rather than stacking the suffix.
 * Only the exact form a copy is given: a name the author ends in a number,
 * "Step 2", has no suffix to take off.
 */
const COUNTED_COPY = new RegExp(`${COPY_SUFFIX}(?: [1-9][0-9]*)?$`);

/** The most copies of one name the count goes to before it stops counting. */
const MAX_COPIES = 999;

/**
 * The copy's name: "<name> copy", or the first of "<name> copy 2",
 * "<name> copy 3"… no block on the page is named, after taking any copy
 * suffix off the name it copies, so "copy" never repeats ("help copy copy").
 *
 * Suffixed only when the author gave a name. The names are the page's as it
 * is now, nested blocks included, compared as Layers shows them, and any
 * named in `alsoTaken`: the copies planned beside this one. Past the
 * last count every name is taken, which no page reaches, and the copy is
 * named with the last count anyway: a copy always gets a name.
 */
function copyName(
  node: BlockNode,
  document: BlockDocument,
  alsoTaken: ReadonlySet<string>
): string | undefined {
  const named = node.name?.trim();
  if (named === undefined || named === "") return undefined;
  // Trimmed again, so "help  copy" comes back as "help", not "help ".
  const base = named.replace(COUNTED_COPY, "").trimEnd();
  const taken = new Set<string>(alsoTaken);
  walkNodes(document.nodes, each => {
    const name = each.name?.trim();
    if (name !== undefined && name !== "") taken.add(name);
  });
  let candidate = `${base}${COPY_SUFFIX}`;
  for (let count = 2; taken.has(candidate) && count <= MAX_COPIES; count += 1) {
    candidate = `${base}${COPY_SUFFIX} ${String(count)}`;
  }
  return candidate;
}

/**
 * What duplicating the selected block would do, or `null` when it cannot.
 *
 * `null` for no selection and for an id the document no longer holds — which an
 * undo produces routinely — for a block holding an Entry content block, which
 * a template holds one of, and for a node whose parent has no named slot,
 * because that is a position the op vocabulary cannot express and therefore one
 * an insert could not be undone from.
 *
 * `alsoTaken` names the copies already planned beside this one, when several
 * blocks are copied at once, so no two copies share a name.
 */
export function blockDuplication(
  document: BlockDocument,
  selectedId: string | null,
  alsoTaken: ReadonlySet<string> = new Set()
): BlockDuplication | null {
  if (selectedId === null) return null;

  const original = findNode(document.nodes, selectedId);
  if (original === undefined) return null;
  // A template holds one Entry content block, so a copy of one, or of a
  // block around one, is refused as the save would refuse it.
  if (holdsEntryContent(original)) return null;

  const location = locateNode(document.nodes, selectedId);
  if (location === undefined) return null;

  let at: OpPosition;
  try {
    const here = positionOf(location);
    at = { ...here, index: here.index + 1 };
  } catch {
    // `positionOf` refuses a parent with no named slot. That refusal is about
    // the selected node's surroundings rather than anything the author did, so
    // it is reported as "no answer" rather than raised at them — the same
    // reading the inserter gives it.
    return null;
  }

  const copy = reidSubtree(original);
  const name = copyName(original, document, alsoTaken);
  return {
    node: name === undefined ? copy : { ...copy, name },
    at,
    label: layerLabel(original),
  };
}
