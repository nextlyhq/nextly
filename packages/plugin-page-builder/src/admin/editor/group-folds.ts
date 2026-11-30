/**
 * The folded groups of a panel, kept per author: the Design panel's groups
 * and the Pages panel's each fold the same way, read from and written to the
 * author's own preference store.
 *
 * @module group-folds
 */
import type { PreferenceStore } from "@nextlyhq/builder";
import type { GroupFolds } from "@nextlyhq/builder/shell";
import * as React from "react";

/**
 * The folded groups, read from and written to the author's own store, so a
 * group stays folded across reloads. Without a store every group is open,
 * and folding lasts only as long as the panel.
 */
export function useGroupFolds(store: PreferenceStore | undefined): GroupFolds {
  const [kept, setKept] = React.useState(() => ({
    store,
    folded: foldsRead(store),
  }));
  // A store arriving after the panel mounted, as once the author is known,
  // is read then, so a toggle builds on the folds it holds rather than
  // writing over them.
  if (kept.store !== store) {
    setKept({ store, folded: foldsRead(store) });
  }
  const folded = kept.store === store ? kept.folded : foldsRead(store);
  const onFold = React.useCallback(
    (group: string, fold: boolean) => {
      setKept(current => {
        const next = new Set(current.folded);
        if (fold) next.add(group);
        else next.delete(group);
        store?.write(JSON.stringify([...next]));
        return { store, folded: next };
      });
    },
    [store]
  );
  return React.useMemo(() => ({ folded, onFold }), [folded, onFold]);
}

/** The stored folds, or none: a store that holds nothing or no list of names. */
function foldsRead(store: PreferenceStore | undefined): ReadonlySet<string> {
  const text = store?.read() ?? null;
  if (text === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(text);
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === "string")
        : []
    );
  } catch {
    return new Set();
  }
}

/**
 * A tab's first group, by the id its fold is kept under: as last drawn in
 * the open tab (`shown`), and as the tab draws it at the moment it is asked
 * (`now`), for a change made before the tab's drawing has been looked at.
 */
export interface FirstGroup {
  readonly shown: string | undefined;
  readonly now: () => string | undefined;
}

/**
 * The groups an author has open in each Design tab, by tab: a tab with no
 * entry is one whose groups they have never opened or closed.
 */
type OpenByTab = Readonly<Record<string, readonly string[]>>;

/**
 * The Design panel's folds for one tab. On a first visit, a tab with nothing
 * kept for it, only `first`, the group drawn first in the tab, is open, so a
 * long kit reads as its group names. Once the author opens or closes a group
 * the open groups of that tab are kept, as many as they like, and the tab
 * opens as they left it. Without a store the same holds for as long as the
 * panel stays mounted.
 */
export function useDesignFolds(
  store: PreferenceStore | undefined,
  tab: string,
  first: FirstGroup
): GroupFolds {
  const [kept, setKept] = React.useState(() => ({
    store,
    open: openRead(store),
  }));
  // A store arriving after the panel mounted is read then, as for the folds
  // above, so a toggle builds on what it holds.
  if (kept.store !== store) {
    setKept({ store, open: openRead(store) });
  }
  const open = kept.store === store ? kept.open : openRead(store);
  const shown = open[tab];
  const { shown: drawnFirst, now: firstNow } = first;
  const folded = React.useMemo(
    () => ({
      has: (group: string) =>
        shown === undefined ? group !== drawnFirst : !shown.includes(group),
    }),
    [shown, drawnFirst]
  );
  const onFold = React.useCallback(
    (group: string, fold: boolean) => {
      setKept(current => {
        // The first visit's view is where the author's first change starts:
        // the tab's first group as it is drawn now.
        const opening = firstNow() ?? drawnFirst;
        const before =
          current.open[tab] ?? (opening === undefined ? [] : [opening]);
        const after = fold
          ? before.filter(name => name !== group)
          : before.includes(group)
            ? before
            : [...before, group];
        const next = { ...current.open, [tab]: after };
        store?.write(JSON.stringify(next));
        return { store, open: next };
      });
    },
    [store, tab, drawnFirst, firstNow]
  );
  return React.useMemo(() => ({ folded, onFold }), [folded, onFold]);
}

/**
 * The open groups kept by tab, or none: a store that holds nothing, or
 * anything other than a record of lists of names, such as the list of
 * folded groups the panel kept before it opened one group at first.
 */
function openRead(store: PreferenceStore | undefined): OpenByTab {
  const text = store?.read() ?? null;
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const open: Record<string, readonly string[]> = {};
    for (const [tab, names] of Object.entries(parsed)) {
      if (!Array.isArray(names)) continue;
      open[tab] = names.filter(
        (name): name is string => typeof name === "string"
      );
    }
    return open;
  } catch {
    return {};
  }
}
