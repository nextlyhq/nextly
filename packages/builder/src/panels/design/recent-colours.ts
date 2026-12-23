/**
 * Recent colours: the last colours an author applied, newest first, offered
 * by every colour picker in the builder under its search. The site's colour
 * variables are among them, kept as the variable rather than the colour it
 * gives today, so one picked again from Recent stays connected. A
 * convenience of the author's own, never part of the site: the host keeps it
 * in its store for that author, provided here once, so a block's picker and
 * a variable's picker read the one list.
 *
 * Eight, each once, newest first, written as the Icon control writes its
 * recent icons. Unlike that list there is no copy held for the session: the
 * host's store holds the list for the page itself where storage refuses.
 *
 * @module recent-colours
 */
import {
  isRawColour,
  isTokenRef,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import {
  readRecentIcons,
  rememberIcon,
} from "../../inspector/content/recent-icons";
import type { PreferenceStore } from "../../shell-state";

/**
 * Where the host keeps this author's Recent colours. Absent, the pickers show
 * an empty list and remember nothing.
 */
export const RecentColoursStore: React.Context<PreferenceStore | undefined> =
  React.createContext<PreferenceStore | undefined>(undefined);

/**
 * How a variable is kept in the list beside raw colours: its identity after
 * this mark, which no colour starts with, so a raw colour and a variable can
 * never be read as each other.
 */
const VARIABLE_MARK = "variable:";

/**
 * The entry to remember for a value written: a raw colour as it was written,
 * so a recent colour is stored in the form the author typed it, or a
 * variable by its identity. `undefined` for anything else: `var()`, a
 * keyword that borrows a colour, `transparent`, or nothing.
 */
function rememberable(value: unknown): string | undefined {
  const written = value as StyleValue | undefined;
  if (isTokenRef(written)) return `${VARIABLE_MARK}${written.$token}`;
  if (typeof value !== "string" || !isRawColour(value)) return undefined;
  return value.trim();
}

/** A remembered entry as the value it writes: a raw colour, or a variable. */
function rememberedValue(entry: string): StyleValue | undefined {
  if (entry.startsWith(VARIABLE_MARK)) {
    const identity = entry.slice(VARIABLE_MARK.length);
    return identity === "" ? undefined : { $token: identity };
  }
  return isRawColour(entry) ? entry : undefined;
}

/*
 * Who is drawing each store's list, so a colour remembered in one picker
 * reaches every other on screen at once.
 */
const watchers = new WeakMap<PreferenceStore, Set<() => void>>();

function watch(
  store: PreferenceStore | undefined,
  onChange: () => void
): () => void {
  if (store === undefined) return () => undefined;
  const set = watchers.get(store) ?? new Set<() => void>();
  watchers.set(store, set);
  set.add(onChange);
  return () => {
    set.delete(onChange);
  };
}

/** The stored text, or `null` for none or a store that refuses to read. */
function storedText(store: PreferenceStore | undefined): string | null {
  try {
    return store?.read() ?? null;
  } catch {
    return null;
  }
}

/**
 * Remember a value just written, as the newest of the author's Recent
 * colours, and redraw every picker reading the list. Anything but a raw
 * colour or a variable, and any value without a store, is ignored.
 */
export function rememberColour(
  store: PreferenceStore | undefined,
  value: unknown
): void {
  const colour = rememberable(value);
  if (store === undefined || colour === undefined) return;
  rememberIcon(store, readRecentIcons(store), colour);
  for (const onChange of watchers.get(store) ?? []) onChange();
}

/** A store that reads back one text, for reading a snapshot by the same rules. */
const textStore = (text: string | null): PreferenceStore => ({
  read: () => text,
  write: () => undefined,
});

/** The stored list as it stands, redrawn whenever any picker remembers one. */
function useStoredList(store: PreferenceStore | undefined): readonly string[] {
  // The stored text is the snapshot: a string compares by value, so a picker
  // redraws only when the list changed.
  const raw = React.useSyncExternalStore(
    React.useCallback(
      (onChange: () => void) => watch(store, onChange),
      [store]
    ),
    () => storedText(store),
    () => null
  );
  return React.useMemo(() => readRecentIcons(textStore(raw)), [raw]);
}

/**
 * The author's Recent choices, newest first, as the values they write: raw
 * colours and the site's variables alike, for a picker that can apply
 * either. A variable the site no longer has is still listed here; the
 * picker leaves out what it cannot draw.
 */
export function useRecentChoices(): readonly StyleValue[] {
  const list = useStoredList(React.useContext(RecentColoursStore));
  return React.useMemo(
    () =>
      list.flatMap(entry => {
        const value = rememberedValue(entry);
        return value === undefined ? [] : [value];
      }),
    [list]
  );
}

/**
 * The author's raw Recent colours, newest first, and a way to remember a
 * value just written; a variable in the list is left out, for a field that
 * can hold a colour only, such as a variable's own value.
 */
export function useRecentColours(): readonly [
  readonly string[],
  (value: unknown) => void,
] {
  const store = React.useContext(RecentColoursStore);
  const list = useStoredList(store);
  // Read by the rule it was written by, so nothing else under the key is
  // offered as a colour.
  const colours = React.useMemo(
    () =>
      list.filter(
        colour => !colour.startsWith(VARIABLE_MARK) && isRawColour(colour)
      ),
    [list]
  );
  const remember = React.useCallback(
    (value: unknown) => rememberColour(store, value),
    [store]
  );
  return [colours, remember] as const;
}
