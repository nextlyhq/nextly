"use client";

/**
 * The Pages panel with no page yet: what it has none of, and New page, the
 * first step, beside it, as every builder panel's empty state teaches its
 * first use. Drawn with the builder's empty-state classes, so it reads as
 * the other panels' do.
 *
 * @module pages-empty
 */
import { Button } from "@nextlyhq/ui";
import type * as React from "react";

/** The empty Pages group's words: what is missing, and the button. */
const PAGES_EMPTY_WORDS = {
  title: "No pages yet.",
  newPage: "New page",
} as const;

/**
 * New page for the empty state's button: the New page dialog, opened for
 * the collection the panel's own New page makes pages in; none while there
 * is no such collection.
 */
export function newPageOf(
  collection: string | undefined,
  open: (collection: string) => void
): (() => void) | undefined {
  return collection === undefined ? undefined : () => open(collection);
}

/** No page yet, and the New page that makes the first. */
export function PagesEmpty({
  onNewPage,
}: {
  onNewPage: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <div className="nx-panel-empty" data-empty="pages">
      <p className="nx-panel-empty__title">{PAGES_EMPTY_WORDS.title}</p>
      {onNewPage === undefined ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="nx-panel-empty__action"
          onClick={onNewPage}
        >
          {PAGES_EMPTY_WORDS.newPage}
        </Button>
      )}
    </div>
  );
}
