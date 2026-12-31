/**
 * Whether a page could be saved, and everything that stands in the way, with nothing saved: a page
 * of the site as a whole page or a change would leave it, or a whole page by itself.
 *
 * It says nothing of whether somebody has the page open, nor of a revision: those are asked by the
 * save, at the moment it is made.
 *
 * @module page-tools/check-page
 */
import { countNodes, type BlockDocument } from "@nextlyhq/blocks-engine";

import { blocksDocumentOf } from "../composition-route-kit";
import type { Definition } from "../plugin-definition/state";

import { changedPage, patternsAsked, type ChangedPage } from "./change";
import {
  PROBLEMS_TOLD,
  type ChangeAsked,
  type CheckPageInput,
  type CheckPageOutput,
  type PageProblem,
} from "./change-shapes";
import { isError, problemsAlone, problemsOf } from "./judge";
import { byId, sidesOf, toldWithout } from "./shown";
import {
  contentOf,
  documentIn,
  emptyPage,
  isNotTheirs,
  limitsOf,
  pageRow,
  slugsOf,
  storedRow,
  type PlanContext,
} from "./site";

/** The field a pattern keeps its blocks in. */
const PATTERN_BLOCKS = "content";

/** The published patterns among `ids` that the person may read; one that isn't there is left out. */
async function patternsOf(
  context: PlanContext,
  def: Definition,
  ids: readonly string[]
): Promise<Map<string, BlockDocument>> {
  const found = new Map<string, BlockDocument>();
  const collection = slugsOf(def).patterns;
  for (const id of ids) {
    try {
      const row: unknown = await contentOf(context).findByID({
        collection,
        id,
        status: "published",
        depth: 0,
      });
      const document = blocksDocumentOf(row, PATTERN_BLOCKS);
      if (document !== null) found.set(id, document);
    } catch (error) {
      if (!isNotTheirs(error)) throw error;
    }
  }
  return found;
}

/** The page `before`, which a read shows as `shown`, as `asked` would leave it. */
export async function changed(
  context: PlanContext,
  def: Definition,
  { before, shown }: { before: BlockDocument; shown: BlockDocument },
  asked: ChangeAsked
): Promise<ChangedPage> {
  return changedPage(before, asked, {
    blocks: def.blocks,
    limits: limitsOf(def),
    patterns: await patternsOf(context, def, patternsAsked(asked)),
    shown,
  });
}

/** How many blocks a page has but for the `hidden` ones; none said of one too broken to count. */
function blocksIn(
  { nodes }: BlockDocument,
  hidden: ReadonlySet<string>
): number {
  try {
    const there = hidden.size === 0 ? [] : [...byId(nodes).keys()];
    return countNodes(nodes) - there.filter(id => hidden.has(id)).length;
  } catch {
    return 0;
  }
}

/** Checks what `input` would make of a page. */
export async function checkPage(
  context: PlanContext,
  def: Definition,
  input: CheckPageInput
): Promise<CheckPageOutput> {
  const { id, locale } = input;
  let shown = emptyPage();
  let stored: BlockDocument | undefined;
  if (id !== undefined) {
    shown = documentIn(await pageRow(context, def, { id, locale }), def);
    stored = documentIn(await storedRow(context, def, { id, locale }), def);
  }
  const { document, problems: notMade } = await changed(
    context,
    def,
    { before: stored ?? shown, shown },
    input
  );
  const judged: PageProblem[] =
    id === undefined || stored === undefined
      ? await problemsAlone(document, undefined, def)
      : await problemsOf(context, def, { id, locale }, stored, document);
  const { hidden } = sidesOf(stored ?? shown, shown);
  // What stops a save first, so none of it is among those that aren't told.
  const all = toldWithout(hidden, [...notMade, ...judged]);
  const problems = [
    ...all.filter(isError),
    ...all.filter(each => !isError(each)),
  ];
  return {
    valid: !problems.some(isError),
    problems: problems.slice(0, PROBLEMS_TOLD),
    more: Math.max(0, problems.length - PROBLEMS_TOLD),
    blocks: blocksIn(document, hidden),
  };
}
