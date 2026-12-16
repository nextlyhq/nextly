"use client";
/**
 * What Page checks knows of the open page beyond its document, from what the
 * editor already reads and counts: the bindings "Bindings to fix" names on
 * this canvas, the page's data count the top bar's meter shows, the parts
 * the publish question would offer, and a header or footer the two-headers
 * notice points out. Each is the same answer its own surface gives, handed
 * to the builder's checks as a fact, so no question is asked twice.
 *
 * @module admin/editor/page-checks/page-check-facts
 */
import {
  resolveComponentInstances,
  walkNodes,
  type BlockDocument,
  type DefinitionsById,
} from "@nextlyhq/blocks-engine";
import { menuLinksOf } from "@nextlyhq/blocks-react";
import type {
  BindingToFix,
  DoubledRegionFact,
  PageDataFact,
  PageFacts,
  UnpublishedPart,
} from "@nextlyhq/builder";
import { readPickedPages, type PickedRef } from "@nextlyhq/builder/shell";
import { useDocumentActions } from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useMemo, useRef, useState } from "react";

import type { LayoutArea } from "../../../collections/areas";
import { usePageBindingsToFix } from "../../bindings-report/page-rows";
import { changeSentence, whereBound } from "../../bindings-report/words";
import { askReadiness } from "../../publish-offer";
import { findSitePagesIn } from "../canvas/site-pages-client";
import {
  pageAsDrawn,
  regionsShownTwice,
  twoRegionsWords,
  type DrawnRegionFacts,
} from "../header-footer/two-regions-notice";

import type { PageDataCount } from "./page-read-meter";
import { usePaused } from "./use-paused";

/** How long editing pauses before the publish question is asked again. */
const ASK_AFTER_PAUSE_MS = 1000;

/** What the facts are read from. */
export interface PageCheckFactsInputs {
  /** The field the editor is open on, which the bindings are read in. */
  readonly field: string;
  /** The page's own document, never a header edited in place. */
  readonly document: BlockDocument;
  /** The page with its conditions applied, while "Preview as visitor" is on. */
  readonly applied: { readonly document: BlockDocument } | undefined;
  /** The header and footer sets drawn around the page. */
  readonly regionCards: readonly DrawnRegionFacts[];
  readonly areaOf: (componentId: string) => LayoutArea | undefined;
  /** The page being edited, or null for any other document. */
  readonly currentPage: { readonly id: string } | null;
  /** The page's data count; null where the document has none. */
  readonly pageData: PageDataCount | null;
  /** The Layout the page names, as the publish question asks about it. */
  readonly layout: {
    readonly layout: string | null;
    readonly siteDefault: boolean;
  };
  /** The header and footer drawn around the page, whose menus are read too. */
  readonly regions?: readonly {
    readonly document: BlockDocument;
    readonly definitions?: DefinitionsById;
  }[];
  /** The language being edited, which pages are read in. */
  readonly locale?: string | undefined;
  /**
   * The definitions the page's own component placements are drawn from, so
   * a Menu inside a component the page places is read as the checks read it.
   */
  readonly definitions?: DefinitionsById | undefined;
}

/** The Menu block's type, as stored on its node. */
const MENU_TYPE = "core/menu";

/**
 * Every page the menus of these documents pick, each once: the page's own
 * and those its header and footer draw, read through their components.
 */
export function menuPicksOf(
  documents: readonly {
    readonly document: BlockDocument;
    readonly definitions?: DefinitionsById;
  }[]
): PickedRef[] {
  const picks = new Map<string, PickedRef>();
  for (const { document, definitions } of documents) {
    const drawn =
      definitions === undefined
        ? document
        : resolveComponentInstances(document, definitions).document;
    walkNodes(drawn.nodes, node => {
      if (node.type !== MENU_TYPE) return;
      for (const link of menuLinksOf(node.props.links).flatMap(each => [
        each,
        ...each.children,
      ])) {
        if (link.entryCollection === undefined || link.entryId === undefined)
          continue;
        picks.set(`${link.entryCollection}\u0000${link.entryId}`, {
          collection: link.entryCollection,
          id: link.entryId,
        });
      }
    });
  }
  return [...picks.values()];
}

/**
 * Where the pages the page's menus pick stand, read once for the whole page
 * whenever the set of them changes, and kept with the other facts: every
 * check run reads this one answer. `undefined` while unread or where the
 * read failed, and the checks then judge no picked page.
 */
export function useLinkedPages(
  picks: readonly PickedRef[],
  locale: string | undefined
): PageFacts["linkedPages"] {
  const set = picks
    .map(pick => `${pick.collection}\u0000${pick.id}`)
    .sort()
    .join("\u0001");
  // The language with the pages: an answer read in one language never
  // stands in for another, whose titles may differ.
  const key = set === "" ? "" : `${locale ?? ""}\u0002${set}`;
  const latest = useRef(picks);
  latest.current = picks;
  const [read, setRead] = useState<{
    readonly key: string;
    readonly pages: NonNullable<PageFacts["linkedPages"]>;
  }>();
  useEffect(() => {
    if (key === "") return;
    const controller = new AbortController();
    readPickedPages(
      findSitePagesIn(locale),
      latest.current,
      controller.signal
    ).then(
      pages => {
        if (!controller.signal.aborted) setRead({ key, pages });
      },
      () => undefined
    );
    return () => controller.abort();
  }, [key, locale]);
  if (key === "") return undefined;
  return read?.key === key ? read.pages : undefined;
}

/** The page's data count as a fact: counted, still counting, or failed. */
export function pageDataFact(
  count: Pick<PageDataCount, "report" | "retry"> | null
): PageDataFact | undefined {
  if (count === null) return undefined;
  if (count.report !== undefined) {
    return { state: "counted", report: count.report };
  }
  return count.retry === undefined
    ? { state: "counting" }
    : { state: "failed" };
}

/** The bindings on this canvas, in the chip's words. */
function useBindingFacts(field: string): readonly BindingToFix[] | undefined {
  const { item, rows } = usePageBindingsToFix(field);
  return useMemo(
    () =>
      item === undefined
        ? undefined
        : rows.map(row => ({
            nodeId: row.nodeId,
            prop: row.prop,
            where: whereBound(row),
            change: changeSentence(row, item.collectionLabel),
          })),
    [item, rows]
  );
}

/**
 * The parts the page uses that aren't live, as the publish question asks
 * about them: asked when the page opens, after each save, and after each
 * pause in editing. None known while it could not be asked.
 */
function useUnpublishedParts(
  document: BlockDocument,
  { layout, siteDefault }: PageCheckFactsInputs["layout"],
  asks: boolean
): readonly UnpublishedPart[] | undefined {
  const storedAt = useDocumentActions()?.storedAt ?? null;
  const edited = usePaused(document, ASK_AFTER_PAUSE_MS);
  const [parts, setParts] = useState<readonly UnpublishedPart[] | undefined>();
  // The page as it stands when asked, without asking on every keystroke.
  const latest = useRef(document);
  latest.current = document;
  useEffect(() => {
    if (!asks) {
      setParts(undefined);
      return;
    }
    let live = true;
    void askReadiness({
      documents: [latest.current],
      layout,
      ...(siteDefault ? { siteDefault: true } : {}),
    }).then(answer => {
      if (!live) return;
      setParts(
        answer?.dependencies.map(({ kind, id, title, mayPublish }) => ({
          kind,
          id,
          title,
          mayPublish,
        }))
      );
    });
    return () => {
      live = false;
    };
  }, [asks, layout, siteDefault, storedAt, edited]);
  return parts;
}

/** A header or footer the page shows twice, as the notice says it. */
function doubledRegionFacts(
  inputs: Pick<
    PageCheckFactsInputs,
    "document" | "applied" | "regionCards" | "areaOf" | "currentPage"
  >
): readonly DoubledRegionFact[] | undefined {
  if (inputs.currentPage === null) return undefined;
  return regionsShownTwice(
    pageAsDrawn(inputs.document, inputs.applied),
    inputs.regionCards,
    inputs.areaOf
  ).map(({ region }) => ({
    area: region.area,
    nodeIds: region.nodeIds,
    said: twoRegionsWords(region.area),
  }));
}

/** Every fact Page checks reads of the open page. */
export function usePageCheckFacts(inputs: PageCheckFactsInputs): PageFacts {
  const bindingsToFix = useBindingFacts(inputs.field);
  // Asked of a page only: a component is published with the pages using it.
  const unpublished = useUnpublishedParts(
    inputs.document,
    inputs.layout,
    inputs.document.kind === "page"
  );
  const { document, applied, regionCards, areaOf, currentPage, pageData } =
    inputs;
  const { regions, locale, definitions } = inputs;
  const picks = useMemo(
    () =>
      menuPicksOf([
        { document, ...(definitions === undefined ? {} : { definitions }) },
        ...(regions ?? []),
      ]),
    [document, definitions, regions]
  );
  const linkedPages = useLinkedPages(picks, locale);
  // Read again only when what it is read from changes.
  const doubledRegions = useMemo(
    () =>
      doubledRegionFacts({
        document,
        applied,
        regionCards,
        areaOf,
        currentPage,
      }),
    [document, applied, regionCards, areaOf, currentPage]
  );
  // Read off the count's own answer. The count is a new object with each
  // editor state, since it carries the editor for the meter, and new facts on
  // every click ran every page check again over an unchanged page.
  const counted = pageData !== null;
  const report = pageData?.report;
  const retry = pageData?.retry;
  return useMemo(() => {
    const data = counted ? pageDataFact({ report, retry }) : undefined;
    return {
      ...(bindingsToFix === undefined ? {} : { bindingsToFix }),
      ...(data === undefined ? {} : { pageData: data }),
      ...(unpublished === undefined ? {} : { unpublished }),
      ...(doubledRegions === undefined ? {} : { doubledRegions }),
      ...(linkedPages === undefined ? {} : { linkedPages }),
    };
  }, [
    bindingsToFix,
    counted,
    report,
    retry,
    unpublished,
    doubledRegions,
    linkedPages,
  ]);
}
