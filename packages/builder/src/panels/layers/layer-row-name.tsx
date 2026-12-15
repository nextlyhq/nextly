"use client";

/**
 * A Layers row's name, cut in the middle where the row is too narrow, so the
 * end that tells two names apart stays readable.
 *
 * @module layer-row-name
 */
import type * as React from "react";

import { graphemesOf } from "../../shared/graphemes";

/**
 * How much of a name's end stays, in graphemes, when it has no copy's text
 * to keep instead. A name no longer than this is drawn in one piece.
 */
const KEPT_END = 10;

/**
 * A row's name, shortened in the middle where the row is too narrow: its
 * start shrinks under an ellipsis and its end stays, since the end is what
 * tells two names apart. Split whatever its length, since a row's width (a
 * narrow panel, deep nesting, badges, wide letters) is not known from a
 * count. A copy's name is cut where its own text starts ("Category chip ·
 * Excavators"), known from the text itself rather than a search for the
 * joint, which the component's title may also hold; another name keeps its
 * last few graphemes. The whole name is on hover, and is what a screen
 * reader reads.
 *
 * The name takes its direction from its own first letters (`dir="auto"`),
 * so a name an author wrote in Urdu reads right to left, its two parts in
 * that order, in a left-to-right panel; a copy's own text after an English
 * title is set apart in its own direction, so its punctuation stays where
 * its language puts it.
 */
export function RowName({
  id,
  label,
  copyText,
}: {
  id: string;
  label: string;
  copyText?: string | undefined;
}): React.JSX.Element {
  const joined = copyText === undefined ? "" : ` · ${copyText}`;
  const chars = graphemesOf(label);
  // Cut where a copy's own text starts, when the name ends with it.
  const atCopy = joined !== "" && label.endsWith(joined);
  const cut = atCopy
    ? label.length - joined.length
    : chars.length > KEPT_END
      ? label.length - chars.slice(-KEPT_END).join("").length
      : -1;
  if (cut < 0) {
    return (
      <span
        className="nx-layer-row__label"
        data-nx-layer={id}
        title={label}
        dir="auto"
      >
        {label}
      </span>
    );
  }
  // The two parts are flex items, which a screen reader reads as two words
  // ("Offer card 179 6758391650"), so the name is read whole from a copy of
  // its own and the parts are only drawn.
  return (
    <span
      className="nx-layer-row__label"
      data-nx-layer={id}
      title={label}
      dir="auto"
    >
      <span className="nx-sr-only">{label}</span>
      <span className="nx-layer-row__label-start" aria-hidden="true">
        {label.slice(0, cut)}
      </span>
      <span className="nx-layer-row__label-end" aria-hidden="true">
        {atCopy ? (
          <>
            {" · "}
            <span dir="auto">{copyText}</span>
          </>
        ) : (
          label.slice(cut)
        )}
      </span>
    </span>
  );
}
