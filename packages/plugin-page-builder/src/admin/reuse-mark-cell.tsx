"use client";

/**
 * The "Reuse" column's cell on the Page Builder's admin lists: every row of
 * Components, Header & footer and Collection templates says "Linked", and
 * every row of Saved sections says "Copy", with the mark the builder draws.
 *
 * One cell per family rather than one that reads the row's collection: the
 * column is declared on each list by the collections it names, which the
 * host may rename, so the cell never has to know a slug.
 *
 * No list draws these any longer: the libraries' lists say "Used on" in their
 * place (`library-lists/UsedOnCell`). They stay exported, deprecated, so an
 * app's component map generated before still builds; regenerating it
 * (`nextly generate:types`) drops them.
 *
 * @deprecated Not drawn on any list; kept for existing component maps.
 * @module admin/reuse-mark-cell
 */
import { ReuseMark, type ReuseFamily } from "@nextlyhq/builder";
import type { JSX } from "react";

/** The mark, in the builder's own look, from its stylesheet's tokens. */
function MarkCell({ family }: { readonly family: ReuseFamily }): JSX.Element {
  return (
    <span className="nx-builder-tokens inline-flex">
      <ReuseMark family={family} />
    </span>
  );
}

/** A linked library's row: a component, a header & footer, a template. */
export function LinkedMarkCell(): JSX.Element {
  return <MarkCell family="linked" />;
}

/** A saved section's row. */
export function CopyMarkCell(): JSX.Element {
  return <MarkCell family="copy" />;
}
