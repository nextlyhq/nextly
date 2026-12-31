"use client";

/**
 * "Find a setting" and "Set here" at the top of the block panel: the
 * search and filter state, the row they are typed in, and what every tab asks
 * of them to draw only the settings that match.
 *
 * The query and the toggle are panel state, kept while the author selects one
 * block after another, until cleared. So is whether the row is open: the
 * search button in the block's header (and "/") opens it with the field
 * focused, and it stays open while it holds a query or "Set here" is on, so
 * a filter in force is always in view. What they keep is read from the
 * settings index (`settings-index`) once per selection; each tab then hides
 * the rows and sections with no match, and opens the ones with one, without
 * touching the folds the author left.
 *
 * @module settings-filter
 */
import { Search, X } from "lucide-react";
import * as React from "react";

import { isElement } from "../canvas/dom-kind";
import { PANEL_TOP_WORDS, SET_HERE_WORDS } from "../glossary/editor-words";
import type { ParentArrangement } from "../styles/plain-layout";

import type { BlockFamily } from "./inspector-sections";
import {
  filterSettings,
  filtering,
  resultsAnnouncement,
  SETTING_TABS,
  tabCounts,
  TAB_WORDS,
  type SettingEntry,
  type SettingsFilter,
  type SettingTab,
} from "./settings-index";
import type { WidthPlace } from "./style-inspector/plain-parent-controls";
import type { StyleSection } from "./style-inspector/style-inspector";

/** The search and the toggle, and their setters. */
interface FilterState extends SettingsFilter {
  readonly setQuery: (query: string) => void;
  readonly setOnlyChanged: (on: boolean) => void;
  /** Whether the author opened the search row. */
  readonly searchOpen: boolean;
  readonly setSearchOpen: (open: boolean) => void;
  /** Counts each ask to open the row and focus its field. */
  readonly searchAsked: number;
  /** Open the row and focus its field. */
  readonly askSearch: () => void;
}

const NO_FILTER: FilterState = {
  query: "",
  onlyChanged: false,
  setQuery: () => {},
  setOnlyChanged: () => {},
  searchOpen: false,
  setSearchOpen: () => {},
  searchAsked: 0,
  askSearch: () => {},
};

const FilterStateContext = React.createContext<FilterState>(NO_FILTER);

/**
 * Holds the search and the toggle for the panel, above the selection, so both
 * stay while the author selects other blocks.
 */
export function SettingsFilterProvider({
  children,
  initial,
}: {
  children: React.ReactNode;
  /** What the panel opens filtered by; nothing unless said. */
  initial?: Partial<SettingsFilter>;
}): React.JSX.Element {
  const [query, setQuery] = React.useState(initial?.query ?? "");
  const [onlyChanged, setOnlyChanged] = React.useState(
    initial?.onlyChanged ?? false
  );
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchAsked, setSearchAsked] = React.useState(0);
  const askSearch = React.useCallback(() => {
    setSearchOpen(true);
    setSearchAsked(count => count + 1);
  }, []);
  const value = React.useMemo(
    () => ({
      query,
      onlyChanged,
      setQuery,
      setOnlyChanged,
      searchOpen,
      setSearchOpen,
      searchAsked,
      askSearch,
    }),
    [query, onlyChanged, searchOpen, searchAsked, askSearch]
  );
  return (
    <FilterStateContext.Provider value={value}>
      <SearchFoldsProvider active={filtering(value)}>
        {children}
      </SearchFoldsProvider>
    </FilterStateContext.Provider>
  );
}

/** The panel's search and toggle. */
export function useFilterState(): FilterState {
  return React.useContext(FilterStateContext);
}

/** What the filter keeps for the selected block. */
export interface SettingsMatch {
  /** Whether anything is filtered: a query typed, or Set here on. */
  readonly active: boolean;
  /** The query, as typed, so a tab's opened sections follow it. */
  readonly query: string;
  readonly onlyChanged: boolean;
  /** Each tab's kept settings, by id. */
  readonly kept: ReadonlyMap<SettingTab, ReadonlySet<string>>;
  /** Each tab's sections holding a kept setting, by key. */
  readonly sections: ReadonlyMap<SettingTab, ReadonlySet<string>>;
  readonly counts: Readonly<Record<SettingTab, number>>;
}

const NO_MATCH: SettingsMatch = {
  active: false,
  query: "",
  onlyChanged: false,
  kept: new Map(),
  sections: new Map(),
  counts: { content: 0, style: 0, advanced: 0 },
};

const MatchContext = React.createContext<SettingsMatch>(NO_MATCH);

/** What the filter keeps of a block's settings. */
export function settingsMatch(
  entries: readonly SettingEntry[],
  filter: SettingsFilter
): SettingsMatch {
  if (!filtering(filter)) return NO_MATCH;
  const kept = filterSettings(entries, filter);
  const byTab = (key: (entry: SettingEntry) => string) =>
    new Map(
      SETTING_TABS.map(tab => [
        tab,
        new Set(kept.filter(entry => entry.tab === tab).map(key)),
      ])
    );
  return {
    active: true,
    query: filter.query,
    onlyChanged: filter.onlyChanged,
    kept: byTab(entry => entry.id),
    sections: byTab(entry => entry.section),
    counts: tabCounts(kept),
  };
}

/** Lends a block's match to every tab. */
export const SettingsMatchProvider: React.Provider<SettingsMatch> =
  MatchContext.Provider;

/** The selected block's match. */
export function useSettingsMatch(): SettingsMatch {
  return React.useContext(MatchContext);
}

/** The tab a row is drawn in, for rows drawn the same way on two tabs. */
export const SettingTabContext: React.Context<SettingTab | undefined> =
  React.createContext<SettingTab | undefined>(undefined);

/** Whether any of a row's settings is kept on its tab. */
export function useSettingShown(
  ids: readonly string[],
  tab?: SettingTab
): boolean {
  const match = useSettingsMatch();
  const drawnOn = React.useContext(SettingTabContext);
  const on = tab ?? drawnOn;
  if (!match.active || on === undefined) return true;
  const kept = match.kept.get(on);
  return ids.some(id => kept?.has(id) === true);
}

/** Whether a section holds a kept setting. */
export function sectionShown(
  match: SettingsMatch,
  tab: string,
  key: string
): boolean {
  if (!match.active) return true;
  return match.sections.get(tab as SettingTab)?.has(key) === true;
}

/**
 * A row the filter may hide. Hidden rather than taken away, so a field's
 * unsaved text and its focus outlive a search typed and cleared. Marked with
 * its settings' ids, so a setting asked for from outside the panel (a page
 * check's fix) finds the row it is drawn in.
 */
export function SettingSlot({
  ids,
  tab,
  children,
}: {
  ids: readonly string[];
  tab?: SettingTab;
  children: React.ReactNode;
}): React.JSX.Element {
  const shown = useSettingShown(ids, tab);
  return (
    <div className="nx-setting" data-setting={ids.join(" ")} hidden={!shown}>
      {children}
    </div>
  );
}

/** Whether a key press is typed into a field rather than sent to the panel. */
function typedIntoField(target: EventTarget | null): boolean {
  if (!isElement(target)) return false;
  if (
    target.closest('[contenteditable="true"], [contenteditable=""]') !== null
  ) {
    return true;
  }
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The panel's "/" shortcut: from anywhere in the panel outside a text field,
 * to "Find a setting", opening its row first where it is closed. With the
 * field, and the header's search button the row's Escape hands focus back to.
 */
export function useFindShortcut(): {
  readonly field: React.RefObject<HTMLInputElement | null>;
  readonly opener: React.RefObject<HTMLButtonElement | null>;
  readonly onKeyDown: (event: React.KeyboardEvent) => void;
} {
  const field = React.useRef<HTMLInputElement | null>(null);
  const opener = React.useRef<HTMLButtonElement | null>(null);
  const { askSearch } = useFilterState();
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "/" || event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (typedIntoField(event.target)) return;
    event.preventDefault();
    askSearch();
  };
  return { field, opener, onKeyDown };
}

/** Whether the search row is drawn: opened, or holding a filter in force. */
function searchShown(state: FilterState): boolean {
  return state.searchOpen || filtering(state);
}

/**
 * The search button in the block's header: opens the search row with its
 * field focused, and closes it again while it holds no filter. A row holding
 * a query or "Set here" stays, so the button then only focuses its field.
 */
export function SettingsSearchButton({
  opener,
}: {
  opener: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  const state = useFilterState();
  const shown = searchShown(state);
  return (
    <button
      ref={opener}
      type="button"
      className="nx-settings-search__open"
      aria-label={PANEL_TOP_WORDS.findSetting}
      aria-expanded={shown}
      onClick={() => {
        if (shown && !filtering(state)) state.setSearchOpen(false);
        else state.askSearch();
      }}
    >
      <Search size={14} aria-hidden="true" />
    </button>
  );
}

/** How long typing pauses before the result is announced. */
const ANNOUNCE_AFTER_MS = 600;

/** The announcement, once the author stops typing. */
function useAnnouncement(match: SettingsMatch): string {
  const [said, setSaid] = React.useState("");
  const text = match.active ? resultsAnnouncement(match.counts) : "";
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSaid(text), ANNOUNCE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  return said;
}

/**
 * The search row: "Find a setting", its clear button, and "Set here", which
 * keeps only the values set on the block where it is edited. Under the
 * block's header, on every tab, while it is open or holds a filter.
 */
export function SettingsSearchRow({
  field,
  opener,
}: {
  field: React.RefObject<HTMLInputElement | null>;
  /** The header's search button, which Escape hands focus back to. */
  opener: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element | null {
  const state = useFilterState();
  const { query, onlyChanged, setQuery, setOnlyChanged, setSearchOpen } = state;
  const match = useSettingsMatch();
  const announcement = useAnnouncement(match);
  // Where "Show all settings" leaves focus once it is gone with the filter.
  const toggle = React.useRef<HTMLButtonElement>(null);
  // Each new ask to open the row focuses its field, once it is drawn. Asks
  // made before this row was drawn are not answered again: a panel drawn anew
  // for another block must not take the focus from the canvas.
  const { searchAsked } = state;
  const answered = React.useRef(searchAsked);
  React.useEffect(() => {
    if (searchAsked === answered.current) return;
    answered.current = searchAsked;
    field.current?.focus();
  }, [searchAsked, field]);
  if (!searchShown(state)) return null;
  return (
    <>
      <div className="nx-settings-search" role="search">
        <div className="nx-settings-search__field">
          <Search
            size={14}
            aria-hidden="true"
            className="nx-settings-search__icon"
          />
          <input
            ref={field}
            type="search"
            className="nx-settings-search__input"
            aria-label={PANEL_TOP_WORDS.findSetting}
            placeholder="Find a setting"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== "Escape") return;
              // Kept from the canvas, which would take Escape as leaving the
              // block: a query is cleared, and an empty row closes, its
              // button taking the focus back. With "Set here" on, the row
              // stays drawn for the filter, so the field keeps the focus.
              event.preventDefault();
              event.stopPropagation();
              if (query !== "") {
                setQuery("");
                return;
              }
              setSearchOpen(false);
              if (!onlyChanged) opener.current?.focus();
            }}
          />
          {query === "" ? null : (
            <button
              type="button"
              className="nx-settings-search__clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                field.current?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          ref={toggle}
          type="button"
          className="nx-settings-search__toggle"
          aria-pressed={onlyChanged}
          onClick={() => {
            // Turned off, it may be the last filter keeping the row drawn
            // (Escape closed it in name): the row stays open, so the
            // focused toggle is not taken away under the author.
            if (onlyChanged) setSearchOpen(true);
            setOnlyChanged(!onlyChanged);
          }}
        >
          {SET_HERE_WORDS.setHere}
        </button>
        {/* Polite, and a live region of its own rather than a status: the
          panel's other status lines say what one control is doing. */}
        <p className="nx-sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
      </div>
      <ShowAllSettings toggle={toggle} />
    </>
  );
}

/**
 * The way back to every setting while "Set here" is on, under the search
 * row on every tab: the filter hides every setting the block does not set,
 * and an author who forgets it is on reads a panel with settings missing.
 * Turns the filter off, and focus goes to "Set here", since the line goes
 * with it; the row stays open for it, though the filter was all that kept
 * it drawn. A typed search stays, since it has its own clear.
 */
function ShowAllSettings({
  toggle,
}: {
  toggle: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element | null {
  const { onlyChanged, setOnlyChanged, setSearchOpen } = useFilterState();
  if (!onlyChanged) return null;
  return (
    <p className="nx-settings-note" data-show-all="">
      <button
        type="button"
        className="nx-settings-note__link"
        onClick={() => {
          setSearchOpen(true);
          setOnlyChanged(false);
          toggle.current?.focus();
        }}
      >
        {SET_HERE_WORDS.showAllSettings}
      </button>
    </p>
  );
}

/**
 * What a tab says while the filter keeps nothing on it: where the matches
 * are, with a link to each tab holding some, or that nothing matches.
 */
export function FilterNote({
  tab,
  onChoose,
}: {
  tab: SettingTab;
  onChoose: (tab: SettingTab) => void;
}): React.JSX.Element | null {
  const match = useSettingsMatch();
  if (!match.active || match.counts[tab] > 0) return null;
  const elsewhere = SETTING_TABS.filter(
    each => each !== tab && match.counts[each] > 0
  );
  const searching = match.query.trim() !== "";
  if (elsewhere.length === 0) {
    return (
      <p className="nx-settings-note">
        {searching
          ? "No setting matches. Try another word."
          : SET_HERE_WORDS.nothingSetHere}
      </p>
    );
  }
  return (
    <p className="nx-settings-note">
      {searching ? "No setting matches here." : "Nothing changed here."}{" "}
      {elsewhere.map((each, index) => (
        <React.Fragment key={each}>
          {index === 0 ? null : " · "}
          <button
            type="button"
            className="nx-settings-note__link"
            onClick={() => onChoose(each)}
          >
            {`${String(match.counts[each])} in ${TAB_WORDS[each]}`}
          </button>
        </React.Fragment>
      ))}
    </p>
  );
}

/** A tab's match count, drawn on its label while the filter is on. */
export function TabCount({
  tab,
}: {
  tab: SettingTab;
}): React.JSX.Element | null {
  const match = useSettingsMatch();
  if (!match.active) return null;
  const count = match.counts[tab];
  return (
    <span className="nx-inspector__tab-count">
      <span aria-hidden="true">{count}</span>
      <span className="nx-sr-only">
        {`, ${String(count)} ${count === 1 ? "match" : "matches"}`}
      </span>
    </span>
  );
}

/** A device or state the edited target holds values at, with how many. */
interface ElsewhereLink {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

/**
 * "Also set on Tablet (2) · Hover (1)": while Set here is on in
 * Style, where else the edited target holds values, each a link that shows
 * that device or state.
 */
export function ChangedElsewhere({
  devices,
  states,
  onDevice,
  onState,
}: {
  devices: readonly ElsewhereLink[];
  states: readonly ElsewhereLink[];
  onDevice: ((id: string) => void) | undefined;
  onState: ((id: string) => void) | undefined;
}): React.JSX.Element | null {
  const { onlyChanged } = useFilterState();
  if (!onlyChanged || devices.length + states.length === 0) return null;
  const link = (
    each: ElsewhereLink,
    go: ((id: string) => void) | undefined
  ) => {
    const words = `${each.label} (${String(each.count)})`;
    return go === undefined ? (
      <span key={each.id}>{words}</span>
    ) : (
      <button
        key={each.id}
        type="button"
        className="nx-settings-note__link"
        onClick={() => go(each.id)}
      >
        {words}
      </button>
    );
  };
  const links = [
    ...devices.map(each => link(each, onDevice)),
    ...states.map(each => link(each, onState)),
  ];
  return (
    <p className="nx-settings-note">
      {SET_HERE_WORDS.alsoSetOn}{" "}
      {links.map((each, index) => (
        <React.Fragment key={index}>
          {index === 0 ? null : " · "}
          {each}
        </React.Fragment>
      ))}
    </p>
  );
}

/** The Style tab's sections, as it draws them for the target it edits. */
export interface ReportedStyle {
  readonly nodeId: string;
  readonly sections: readonly StyleSection[];
  /** Whether a shared style is the target, which draws no block shortcuts. */
  readonly shared: boolean;
  /**
   * The target's own styles at every state and device: a shared style's
   * while one is edited, the block's otherwise. What "Also set on" reads.
   */
  readonly styles: unknown;
  /** How the block's parent arranges it, which "Inside its parent" offers by. */
  readonly parent?: ParentArrangement | undefined;
  /**
   * Whether Arrange reads the Layout in plain words (not Custom), so its
   * Space between draws the space properties rather than CSS properties.
   */
  readonly arranges?: boolean | undefined;
  /**
   * What the author added from "Add CSS property" on this block, which keeps
   * a row its family holds out of view where the author added it.
   */
  readonly added?: ReadonlySet<string> | undefined;
  /** The rows kept out of view that stay where they were drawn. */
  readonly kept?: ReadonlySet<string> | undefined;
  /** Where the block's Width field is drawn, so a search finds it there. */
  readonly widthPlace?: WidthPlace | undefined;
  /** The block's family, which decides the Width choices it is found by. */
  readonly family?: BlockFamily | undefined;
}

/**
 * Where the Style tab says what it draws: the sections of the target it is
 * editing, a shared style's while one is chosen, so the filter keeps what
 * the controls show rather than what the block alone holds.
 */
export const StyleReportContext: React.Context<
  ((reported: ReportedStyle | undefined) => void) | undefined
> = React.createContext<
  ((reported: ReportedStyle | undefined) => void) | undefined
>(undefined);

/** What a section set says to the filter: each property, and whether set. */
function sectionsSignature(sections: readonly StyleSection[]): string {
  return sections
    .map(
      section =>
        `${section.key}:${section.properties
          // What the family keeps out of view, too: a reading of what the
          // block draws can fold a row without changing what is set.
          .map(
            property =>
              `${property.property}${property.set ? "+" : "-"}${property.tierShows ? "s" : ""}${property.folded ?? ""}`
          )
          .join(",")}`
    )
    .join("|");
}

/**
 * Tells the panel what the Style tab draws, each time that changes, and that
 * it no longer draws anything once it closes.
 */
export function useReportStyle(
  nodeId: string | undefined,
  sections: readonly StyleSection[] | undefined,
  shared = false,
  styles: unknown = undefined,
  parent: ParentArrangement | undefined = undefined,
  arranges: boolean | undefined = undefined,
  added: ReadonlySet<string> | undefined = undefined,
  kept: ReadonlySet<string> | undefined = undefined,
  widthPlace: WidthPlace | undefined = undefined,
  family: BlockFamily | undefined = undefined
): void {
  const report = React.useContext(StyleReportContext);
  // Told only while the panel is filtered: unfiltered, nothing reads it, and
  // a report would draw the panel a second time for every selection.
  const on = filtering(useFilterState());
  const latest = React.useRef({ sections, styles, added, kept });
  latest.current = { sections, styles, added, kept };
  // The target's other states and devices count too: a value there changes
  // "Also set on" though no section shown here changes.
  const signature =
    sections === undefined || !on
      ? ""
      : `${sectionsSignature(sections)}\u0000${JSON.stringify(styles ?? null)}\u0000${[...(added ?? [])].join(",")}\u0000${[...(kept ?? [])].join(",")}`;
  React.useEffect(() => {
    if (report === undefined || nodeId === undefined) return;
    const now = latest.current;
    report(
      on && now.sections !== undefined
        ? {
            nodeId,
            sections: now.sections,
            shared,
            styles: now.styles,
            parent,
            arranges,
            added: now.added,
            kept: now.kept,
            widthPlace,
            family,
          }
        : undefined
    );
  }, [
    report,
    nodeId,
    signature,
    on,
    shared,
    parent,
    arranges,
    widthPlace,
    family,
  ]);
  React.useEffect(() => () => report?.(undefined), [report]);
}

/**
 * What a tab's sections are while the panel is filtered, apart from the folds
 * the author left: those opened or closed during this search, or all opened
 * or all closed from the panel's menu. None at first: the matches open.
 */
export type SearchFold =
  | {
      readonly kind: "chosen";
      readonly search: string;
      readonly open: readonly string[];
    }
  | { readonly kind: "all"; readonly open: boolean };

/** Each tab's folds while filtered, and how to change one. */
interface SearchFolds {
  readonly folds: Readonly<Record<string, SearchFold | undefined>>;
  readonly set: (tab: string, fold: SearchFold) => void;
}

const NO_SEARCH_FOLDS: SearchFolds = { folds: {}, set: () => {} };

const SearchFoldsContext = React.createContext<SearchFolds>(NO_SEARCH_FOLDS);

/**
 * Holds the filtered folds under the filter, so the panel's menu folds what
 * the filter shows, and drops them once the filter is off: the same search
 * typed again opens its matches afresh, and the author's folds are untouched.
 */
function SearchFoldsProvider({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const [folds, setFolds] = React.useState<
    Readonly<Record<string, SearchFold | undefined>>
  >({});
  React.useEffect(() => {
    if (!active)
      setFolds(current => (Object.keys(current).length === 0 ? current : {}));
  }, [active]);
  const value = React.useMemo<SearchFolds>(
    () => ({
      folds,
      set: (tab, fold) => setFolds(current => ({ ...current, [tab]: fold })),
    }),
    [folds]
  );
  return (
    <SearchFoldsContext.Provider value={value}>
      {children}
    </SearchFoldsContext.Provider>
  );
}

/** The panel's filtered folds. */
export function useSearchFolds(): SearchFolds {
  return React.useContext(SearchFoldsContext);
}
