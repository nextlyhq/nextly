"use client";

/**
 * The copy of the document an open document view works from, and the version
 * it belongs to.
 *
 * A view may keep its own copy of what it edits: the page builder reads its
 * field once, as it opens, and hands its copy to the form before every save,
 * edited or not. So the version a save names has to be that copy's. When the
 * form took a newer version while the view went on showing the older one, the
 * save named the newer version over the older content, and the server had no
 * conflict to see: a colleague's work was replaced with nothing asked.
 *
 * The version a save names is therefore the view's: set as the view reads the
 * document, and moved by a save of its own the server accepted, by a fresh
 * view, or by a read that changed nothing the save will send. Any other read
 * is remembered and not named, so the server refuses the save and the author
 * is asked.
 *
 * @module components/features/entries/EntryForm/open-view-copy
 */
import { useLayoutEffect, useRef } from "react";
import type { UseFormReturn } from "react-hook-form";

import type { VersionConflictState } from "./useVersionConflict";

type Values = Record<string, unknown>;

/** How an open view's content is read, from the form and from a document's values. */
export interface ViewContent {
  /** The view's content in the form now: what it reads as it opens. */
  inForm: () => string;
  /** The view's content in a document's values, as the form would hold them. */
  of: (values: Values) => string;
}

/**
 * A value as text two equal contents share: object keys in order, and a key
 * holding nothing left out, so neither the order a document was stored in nor
 * a default the form filled in reads as a change. Anything else that differs
 * is a difference.
 */
export function contentText(value: unknown): string {
  return (
    JSON.stringify(value, (_key, inner: unknown) =>
      inner !== null && typeof inner === "object" && !Array.isArray(inner)
        ? Object.fromEntries(
            Object.entries(inner)
              .filter(([, held]) => held !== null && held !== undefined)
              .sort(([left], [right]) => (left < right ? -1 : 1))
          )
        : inner
    ) ?? "null"
  );
}

/** The value at a dotted form path, if any. */
function valueAt(values: Values, path: string): unknown {
  let at: unknown = values;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Values)[part];
  }
  return at;
}

/**
 * Ties the version a save names to the view drawn now: call it where the view
 * is mounted, so each fresh view is a fresh copy.
 *
 * `pathIn` says where the view's field sits in a copy of the values; a view
 * of the whole document has none, and every field the form holds is its
 * content.
 */
export function useOpenViewCopy(
  version: Pick<VersionConflictState, "viewOpened">,
  form: UseFormReturn<Values>,
  pathIn: ((values?: Values) => string | undefined) | undefined
): void {
  const latest = useRef({ form, pathIn });
  latest.current = { form, pathIn };
  const { viewOpened } = version;
  useLayoutEffect(() => {
    const of = (values: Values): string => {
      const { form: held, pathIn: placed } = latest.current;
      if (placed === undefined) {
        return contentText(
          Object.keys(held.getValues()).map(name => [name, values[name]])
        );
      }
      const path = placed(values);
      // A row that is not in that copy is not the one the view shows.
      return path === undefined
        ? "missing"
        : contentText(valueAt(values, path));
    };
    return viewOpened({
      inForm: () => of(latest.current.form.getValues()),
      of,
    });
  }, [viewOpened]);
}
