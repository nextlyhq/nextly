"use client";

/**
 * The New page dialog's hint under Title: the page URL a page made now would
 * get, "Page URL: /black-friday · change it any time in Page settings". It
 * is never asked for: the URL is made from the title, and changed later in
 * Page settings.
 *
 * Until the read answers for the title as typed, the hint follows the title
 * by the route's own rule (`pageSlugOfTitle`), so it reads right at once and
 * never waits on the network; the read's answer then gives the URL the page
 * would really get, moved on (`-2`) where the one made from the title is in
 * use, and the line under it says so before anything is made.
 *
 * @module admin/new-page/new-page-url
 */
import type { JSX } from "react";

import type { NewPageAddress } from "../../pages-write-contract";

import { fallbackWords, movedOnWords, pageUrlHint } from "./new-page-words";

export interface NewPageUrlHintProps {
  /**
   * The id the Title field is described by; the line saying the URL moved
   * on is `<id>-moved`, read with the field too.
   */
  readonly id: string;
  /** What the read answered, or undefined before its first answer. */
  readonly address: NewPageAddress | undefined;
  /** Whether the read's answer is for the title as typed now. */
  readonly current: boolean;
  /** The URL's part made from the title as typed; "" while it is blank. */
  readonly fromTitle: string;
  /**
   * Whether the title leaves the rule nothing to make the address from, so
   * the page takes the fallback (`/page`): said above the hint, with the
   * address the page will get.
   */
  readonly fallsBack?: boolean;
}

/** Until the first answer: a page served at `/<part>`. */
const NO_ANSWER = { before: "/", after: "" };

/** Where the title's part will go, while there is no title. */
const NO_TITLE_MARK = "…";

export function NewPageUrlHint({
  id,
  address,
  current,
  fromTitle,
  fallsBack = false,
}: NewPageUrlHintProps): JSX.Element {
  const titled = fromTitle !== "";
  // An answer for an earlier title, or one given while the title was blank,
  // says nothing about the URL a page made now would get.
  const answered = current && titled ? address : undefined;
  const around = address ?? NO_ANSWER;
  const path = (part: string) => `${around.before}${part}${around.after}`;
  const part = answered?.slug ?? (titled ? fromTitle : NO_TITLE_MARK);
  const wanted = answered?.wanted;
  return (
    <>
      {/* Said beside the address, so an author whose title has no words for
          it learns the page's address before making it. */}
      <p
        id={`${id}-fallback`}
        className="text-xs text-foreground empty:hidden"
        data-slot="new-page-url-fallback"
      >
        {fallsBack ? fallbackWords(path(part)) : null}
      </p>
      <p
        id={id}
        className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
        data-slot="new-page-url"
      >
        {pageUrlHint(path(part))}
      </p>
      {/* Said before creating, so the URL a page gets is never a surprise. */}
      <p
        id={`${id}-moved`}
        aria-live="polite"
        className="text-xs text-foreground empty:hidden"
        data-slot="new-page-url-moved"
      >
        {wanted === undefined || answered === undefined
          ? null
          : movedOnWords(path(wanted), path(answered.slug))}
      </p>
    </>
  );
}
