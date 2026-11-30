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
 * Where the record keeps the groups an author folded, by tab, beside the
 * open ones: a key no tab has, holding an object rather than a list, so a
 * record read for its open groups passes over it.
 */
const FOLDED_KEY = "~folded";

/** What the store keeps: the open groups by tab, and the folded ones. */
interface KeptFolds {
  readonly open: OpenByTab;
  readonly folded: OpenByTab;
}

/**
 * The Design panel's folds for one tab. On a first visit, a tab with nothing
 * kept for it, only `first`, the group drawn first in the tab, is open, so a
 * long kit reads as its group names. Once the author opens or closes a group
 * the open groups of that tab are kept, as many as they like, and the tab
 * opens as they left it. A first group their record has never named, open
 * or folded (a section added to the tab since), follows the first visit's
 * rule and is open. Without a store the same holds for as long as the panel
 * stays mounted.
 */
export function useDesignFolds(
  store: PreferenceStore | undefined,
  tab: string,
  first: FirstGroup
): GroupFolds {
  const [kept, setKept] = React.useState(() => ({
    store,
    ...keptRead(store),
  }));
  // A store arriving after the panel mounted is read then, as for the folds
  // above, so a toggle builds on what it holds.
  if (kept.store !== store) {
    setKept({ store, ...keptRead(store) });
  }
  const { open, folded: closed } =
    kept.store === store ? kept : keptRead(store);
  const shown = open[tab];
  const shut = closed[tab];
  const { shown: drawnFirst, now: firstNow } = first;
  const folded = React.useMemo(
    () => ({
      has: (group: string) => {
        if (shown === undefined) return group !== drawnFirst;
        if (shown.includes(group)) return false;
        // The first group, never named in the record: as on a first visit.
        return group !== drawnFirst || (shut ?? []).includes(group);
      },
    }),
    [shown, shut, drawnFirst]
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
        const shutBefore = (current.folded[tab] ?? []).filter(
          name => name !== group
        );
        const next: KeptFolds = {
          open: { ...current.open, [tab]: after },
          folded: {
            ...current.folded,
            [tab]: fold ? [...shutBefore, group] : shutBefore,
          },
        };
        store?.write(recordText(next));
        return { store, ...next };
      });
    },
    [store, tab, drawnFirst, firstNow]
  );
  return React.useMemo(() => ({ folded, onFold }), [folded, onFold]);
}

/**
 * The open and the folded groups kept by tab, or none: a store that holds
 * nothing, or anything other than a record of lists of names, such as the
 * list of folded groups the panel kept before it opened one group at first.
 */
function keptRead(store: PreferenceStore | undefined): KeptFolds {
  const none: KeptFolds = { open: {}, folded: {} };
  const text = store?.read() ?? null;
  if (text === null) return none;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return none;
    const { [FOLDED_KEY]: folded, ...open } = parsed;
    return {
      open: listsOf(open),
      folded: isRecord(folded) ? listsOf(folded) : {},
    };
  } catch {
    return none;
  }
}

/**
 * The record as stored: the open groups by tab, and the folded ones under
 * their own key only where a tab has some, so a record of open groups alone
 * reads as it always has.
 */
function recordText(kept: KeptFolds): string {
  const folded = Object.fromEntries(
    Object.entries(kept.folded).filter(([, names]) => names.length > 0)
  );
  return JSON.stringify(
    Object.keys(folded).length === 0
      ? kept.open
      : { ...kept.open, [FOLDED_KEY]: folded }
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The lists of names in a record, by key; anything else is passed over. */
function listsOf(record: Record<string, unknown>): OpenByTab {
  const lists: Record<string, readonly string[]> = {};
  for (const [tab, names] of Object.entries(record)) {
    if (!Array.isArray(names)) continue;
    lists[tab] = names.filter(
      (name): name is string => typeof name === "string"
    );
  }
  return lists;
}
