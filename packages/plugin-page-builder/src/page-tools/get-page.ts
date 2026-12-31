/**
 * One page as a coding tool reads it before it changes it: its blocks, a part at a time where there
 * are many, with the revision a change is made from.
 *
 * Custom CSS and a page's own code are left out and only said to be there: no tool changes either,
 * and a change keeps both as they are (`./change`).
 *
 * @module page-tools/get-page
 */
import {
  countNodes,
  walkNodes,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { documentVersionOf } from "../document-version";
import type { Definition } from "../plugin-definition/state";
import { pageCodeOf } from "../site-code/page-code";

import {
  partOf,
  settingsShown,
  siblingsFrom,
  THE_PAGE,
  type CutText,
} from "./page-parts";
import type { GetPageInput, PageOutput } from "./reading-shapes";
import {
  adminPathOf,
  documentIn,
  keptPerLanguage,
  limitsOf,
  pageRow,
  textIn,
  type RunContext,
} from "./site";

const hasText = (value: unknown): boolean =>
  typeof value === "string" && value !== "";

/** A block and all in it, without custom CSS. */
function withoutCss(node: BlockNode): BlockNode {
  const { customCss: _css, slots, ...rest } = node;
  if (slots === undefined) return rest;
  return {
    ...rest,
    slots: Object.fromEntries(
      Object.entries(slots).map(([slot, nodes]) => [
        slot,
        nodes.map(withoutCss),
      ])
    ),
  };
}

/** What a page states as a whole, less its custom CSS and its code; none where that is all. */
function shownSettings({ settings }: BlockDocument): {
  told: Pick<PageOutput, "settings">;
  cut: CutText[];
} {
  const { customCss: _css, code: _code, ...rest } = settings ?? {};
  const { settings: shown, cut } = settingsShown(rest);
  return {
    told: Object.keys(shown).length === 0 ? {} : { settings: shown },
    cut,
  };
}

const noSuchBlock = (): NextlyError =>
  NextlyError.validation({
    errors: [
      {
        path: "from",
        code: "UNKNOWN_BLOCK",
        message:
          "The page has no block with this ID now. Read it again without from.",
      },
    ],
  });

/** Reads the page `input` names, or the part of it asked for. */
export async function getPage(
  context: RunContext,
  def: Definition,
  { id, from, locale }: GetPageInput
): Promise<PageOutput> {
  const row = await pageRow(context, def, { id, locale });
  const document = documentIn(row, def);
  const withCss = new Set<string>();
  walkNodes(
    document.nodes,
    node => {
      if (hasText(node.customCss)) withCss.add(node.id);
    },
    { maxNodes: limitsOf(def).maxNodes }
  );
  const page = {
    nodes: document.nodes.map(withoutCss),
    in: null,
  };
  const asked = from === undefined ? page : siblingsFrom(page, from);
  if (asked === undefined) throw noSuchBlock();
  const { nodes, leftOut, cut } = partOf(asked, undefined, withCss);
  const settings = from === undefined ? shownSettings(document) : undefined;
  // The page's own is told with every part, and a block's with the part that shows it.
  const customCss = hasText(document.settings?.customCss) ? [THE_PAGE] : [];
  walkNodes(nodes, ({ id: block }) => {
    if (withCss.has(block)) customCss.push(block);
  });
  const rev = documentVersionOf(row);
  const [title, slug, status] = [row.title, row.slug, row.status].map(textIn);
  return {
    id,
    ...(title === undefined ? {} : { title }),
    ...(slug === undefined ? {} : { slug }),
    ...(status === undefined ? {} : { status }),
    ...(locale === undefined ? {} : { locale }),
    ...(rev === undefined ? {} : { _rev: rev }),
    blocks: countNodes(document.nodes),
    nodes: nodes as unknown as PageOutput["nodes"],
    ...settings?.told,
    leftOut,
    cut: [...(settings?.cut ?? []), ...cut],
    customCss,
    perLanguage: await keptPerLanguage(context, def),
    pageCode: pageCodeOf(document) !== null,
    adminPath: adminPathOf(def, id),
  };
}
