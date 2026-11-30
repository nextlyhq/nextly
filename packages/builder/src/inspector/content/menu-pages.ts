"use client";

/**
 * The site's pages as a Menu's panel and its first question read them,
 * through the host's `findSitePages`: where the pages a menu picked stand,
 * the pages to offer when a Menu is added, and the pages under an address
 * for "Add its sub-pages".
 *
 * Every read is one answer of at most `SITE_PAGES_MAX` pages. The pages a
 * menu picked are asked by reference, in chunks of that size, never one
 * request per page; nothing reads every page of the site at once.
 *
 * @module menu-pages
 */
import * as React from "react";

import {
  SITE_PAGES_MAX,
  type SitePage,
  type SitePagesAnswer,
  type SitePagesQuery,
} from "./content-services";
import { refKey } from "./menu-link-edits";

/** The host's read of the site's pages. */
export type FindSitePages = (query: SitePagesQuery) => Promise<SitePagesAnswer>;

/** A page a link picks, by collection and id. */
export interface PickedRef {
  readonly collection: string;
  readonly id: string;
}

/**
 * Where each picked page stands, by {@link refKey}: the page as the host
 * read it, or `null` for one the answer left out (gone, or not one this
 * person may open, which read alike).
 */
export type PickedPages = ReadonlyMap<string, SitePage | null>;

/** `list` in chunks of at most `size`. */
function chunksOf<T>(list: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < list.length; at += size) {
    chunks.push(list.slice(at, at + size));
  }
  return chunks;
}

/** Each ref once, in the order first named. */
function distinct(refs: readonly PickedRef[]): PickedRef[] {
  const seen = new Map<string, PickedRef>();
  for (const ref of refs) {
    const key = refKey(ref.collection, ref.id);
    if (!seen.has(key)) seen.set(key, ref);
  }
  return [...seen.values()];
}

/**
 * Where each of these pages stands, in one read per {@link SITE_PAGES_MAX}
 * of them. Rejects where any read failed, so a page is never said to be
 * gone because a read did not answer.
 *
 * @experimental Settles with the Menu block's panel.
 */
export async function readPickedPages(
  find: FindSitePages,
  refs: readonly PickedRef[],
  signal?: AbortSignal
): Promise<PickedPages> {
  const asked = distinct(refs);
  const answers = await Promise.all(
    chunksOf(asked, SITE_PAGES_MAX).map(chunk =>
      find({ refs: chunk, ...(signal === undefined ? {} : { signal }) })
    )
  );
  const found = new Map(
    answers
      .flatMap(answer => answer.pages)
      .map(page => [refKey(page.collection, page.id), page] as const)
  );
  return new Map(
    asked.map(ref => {
      const key = refKey(ref.collection, ref.id);
      return [key, found.get(key) ?? null] as const;
    })
  );
}

/** Where a menu's picked pages stand, as its panel reads them. */
export type PickedPagesState =
  | { readonly kind: "loading" }
  | { readonly kind: "unknown" }
  | { readonly kind: "ready"; readonly pages: PickedPages };

/**
 * Where the picked pages stand, read again whenever the set of them
 * changes, as one read per chunk; `unknown` where there is no host read or
 * it failed, so no row then claims a page is gone.
 */
export function usePickedPages(
  find: FindSitePages | undefined,
  refs: readonly PickedRef[]
): PickedPagesState {
  // Keyed by the set of pages, so typing a label reads nothing again.
  const key = distinct(refs)
    .map(ref => refKey(ref.collection, ref.id))
    .sort()
    .join("\u0001");
  const latest = React.useRef(refs);
  latest.current = refs;
  const [state, setState] = React.useState<PickedPagesState>({
    kind: "loading",
  });
  React.useEffect(() => {
    if (find === undefined) {
      setState({ kind: "unknown" });
      return;
    }
    if (key === "") {
      setState({ kind: "ready", pages: new Map() });
      return;
    }
    const controller = new AbortController();
    setState(current =>
      current.kind === "ready" ? current : { kind: "loading" }
    );
    readPickedPages(find, latest.current, controller.signal).then(
      pages => {
        if (!controller.signal.aborted) setState({ kind: "ready", pages });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "unknown" });
      }
    );
    return () => controller.abort();
  }, [find, key]);
  return state;
}

/**
 * The pages a new Menu offers to link, published first, each group in the
 * order the host gave them (the Pages panel's).
 */
export function publishedFirst(pages: readonly SitePage[]): SitePage[] {
  return [
    ...pages.filter(page => page.published),
    ...pages.filter(page => !page.published),
  ];
}

/** How many answers "Add its sub-pages" reads at most, before it stops. */
const SUB_PAGES_READS_MAX = 10;

/** How many pages "Add its sub-pages" looks through at most. */
export const SUB_PAGES_LOOKED_THROUGH: number =
  SUB_PAGES_READS_MAX * SITE_PAGES_MAX;

/** The site's pages, read on answer by answer, for "Add its sub-pages". */
export interface SitePagesWalk {
  readonly pages: readonly SitePage[];
  /** Whether it stopped at {@link SUB_PAGES_READS_MAX} with more to read. */
  readonly cut: boolean;
}

/**
 * The site's pages, answer by answer, up to {@link SUB_PAGES_READS_MAX}
 * answers: what "Add its sub-pages" looks through, once, when it is chosen.
 * Pages have no parent, so the pages under an address are found by their
 * addresses, which the host reads only page by page.
 */
export async function walkSitePages(
  find: FindSitePages,
  signal?: AbortSignal
): Promise<SitePagesWalk> {
  const pages: SitePage[] = [];
  let after: string | undefined;
  for (let read = 0; read < SUB_PAGES_READS_MAX; read += 1) {
    const answer = await find({
      ...(after === undefined ? {} : { after }),
      ...(signal === undefined ? {} : { signal }),
    });
    pages.push(...answer.pages);
    after = answer.next;
    if (after === undefined) return { pages, cut: false };
  }
  return { pages, cut: true };
}
