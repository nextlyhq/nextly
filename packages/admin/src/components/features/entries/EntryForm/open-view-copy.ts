"use client";

/**
 * Ties the version a save names to the document view drawn over the form.
 *
 * A view may keep its own copy of what it edits: the page builder reads its
 * field once, as it opens, and hands its copy to the form before every save,
 * edited or not. When the form took a newer version while the view went on
 * showing the older one, the save named the newer version over the older
 * content, and the server had no conflict to see: a colleague's work was
 * replaced with nothing asked.
 *
 * So under an open view a read moves the version only where it left the
 * view's content as it stood at the version being named (`version-base`),
 * compared with what the view began from and not with what it shows, since an
 * edited view never shows what was read. That is how the author's own writes
 * from elsewhere on the page are told, publishing chosen parts or a plugin's
 * panel, which name no version this view's copy was judged by.
 *
 * @module components/features/entries/EntryForm/open-view-copy
 */
import { useLayoutEffect, useRef } from "react";
import type { UseFormReturn } from "react-hook-form";

import type { VersionConflictState } from "./useVersionConflict";

type Values = Record<string, unknown>;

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
 * The names of the fields whose unsaved edits stay in the form over a read:
 * those it holds another value in than it last took.
 */
export function unsavedFields(form: UseFormReturn<Values>): string[] {
  const taken = (form.formState.defaultValues ?? {}) as Values;
  const now = form.getValues();
  return Object.keys(now).filter(
    name => JSON.stringify(now[name]) !== JSON.stringify(taken[name])
  );
}

/**
 * Call it where the view is mounted, so each fresh view is a fresh copy.
 *
 * `pathIn` says where the view's field sits in a copy of the values; a view
 * of the whole document has none, and every field the form holds is its
 * content. One of them withheld or missing leaves the whole unread.
 */
export function useOpenViewCopy(
  version: Pick<VersionConflictState, "viewOpened">,
  form: UseFormReturn<Values>,
  pathIn: ((values?: Values) => string | undefined) | undefined,
  /** Whether the editor's claim on the document stands now. */
  held: boolean
): void {
  const latest = useRef({ form, pathIn, held });
  latest.current = { form, pathIn, held };
  // Once held and then not, whoever took it or whatever ended it: anybody may
  // have written meanwhile, so from then on only a fresh view starts over.
  const claim = useRef({ stood: held, lost: false });
  if (held) claim.current.stood = true;
  else if (claim.current.stood) claim.current.lost = true;
  const { viewOpened } = version;
  useLayoutEffect(
    () =>
      viewOpened({
        of: values => {
          const { form: shown, pathIn: placed } = latest.current;
          if (placed === undefined) {
            const names = Object.keys(shown.getValues());
            return names.some(name => values[name] === undefined)
              ? undefined
              : names.map(name => [name, values[name]]);
          }
          const path = placed(values);
          // A row that is not in that copy is not the one the view shows.
          return path === undefined ? undefined : valueAt(values, path);
        },
        heldThroughout: () => latest.current.held && !claim.current.lost,
      }),
    [viewOpened]
  );
}
