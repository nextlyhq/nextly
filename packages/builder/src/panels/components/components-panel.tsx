"use client";

/**
 * The Components panel: the site's components by name, a search, and placing
 * one where the Add panel would place a block.
 *
 * ## One placement path
 *
 * Every insert goes through the Add panel's own offers ({@link useInsertOffers})
 * with the components the host hands that panel, so a component placed from
 * here lands where its tile in Add would, refused where that tile is refused,
 * and by the same op. A drag starts through {@link beginEntryDrag}, the
 * function Add's tiles start theirs with. Two panels that inserted differently
 * would leave an author unable to predict either.
 *
 * ## A list of rows, not a listbox
 *
 * Add is a grid of tiles in a listbox. A component row also carries its ⋯
 * menu, and a button cannot sit inside a listbox: its owned elements are
 * options and groups only, so the button would be invalid there and
 * unreachable from the arrow keys that move a listbox's highlight. Each row is
 * therefore two buttons in a list, reached with Tab. The arrow keys move
 * between rows as a shortcut, and Enter in the search places the first match,
 * as it does in Add.
 *
 * ## The ⋯ menu
 *
 * Edit, Rename, Duplicate, Where it's used and Delete, each the host's,
 * because it knows the component's own view, the store, and what this author
 * may do. An item the host does not give is not offered, and a row given none
 * has no menu, so placing one is all the panel does.
 *
 * A component is deleted only while nothing uses it. Where the host knows on
 * how many pages a component is used (`pagesUsing`, the count the component
 * lists show), a used one's Delete says so and opens where it is used
 * instead. The count is a hint: the host's delete checks again, and refuses a
 * used component whatever this panel offered.
 *
 * @module components-panel
 */

import type { ComponentLookup, NestingSource } from "@nextlyhq/blocks-engine";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nextlyhq/ui";
import { CornerDownRight, Ellipsis } from "lucide-react";
import * as React from "react";

import { EDITOR_WORDS } from "../../glossary/editor-words";
import {
  PANEL_EMPTY_WORDS,
  PANEL_HELP_WORDS,
} from "../../glossary/panel-help-words";
import {
  COMPONENT_MENU_WORDS,
  COMPONENT_TAB_WORDS,
  pagesWords,
} from "../../glossary/words";
import { BlockIconMark, ReuseMark } from "../../shared/block-icon";
import type { EditorState } from "../../store/editor-state";
import {
  COMPONENT_USE_TABS,
  componentRows,
  type ComponentUseTab,
} from "../add/component-rows";
import {
  beginEntryDrag,
  InsertAnnouncement,
  LibraryNotices,
  placementWords,
  tileAside,
  useInsertOffers,
  type EntryOffer,
  type InsertPanelProps,
  type LibraryTierState,
} from "../add/insert-panel";
import { componentReach } from "../add/insert-panel-tiles";
import {
  unplaceableComponentEntries,
  type ComponentInsertEntry,
  type SavedComponent,
} from "../add/inserter";
import {
  firstStepOf,
  PanelEmpty,
  PanelHead,
  type FirstStepHost,
} from "../panel-help";

/**
 * How many pages use a component, as the component lists count them: the
 * pages placing it, directly or inside another component, and the pages
 * drawing it as their header or footer.
 */
export interface ComponentPageUse {
  readonly count: number;
  /** False when the count is a floor ("at least"). */
  readonly complete: boolean;
}

/**
 * What a component row's ⋯ menu offers beside Edit, each the host's, called
 * with the row's component id. An item whose callback is absent is not
 * offered.
 */
export interface ComponentRowActions {
  readonly onRename?: (componentId: string) => void;
  readonly onDuplicate?: (componentId: string) => void;
  /** Opens the list of the pages that use it. */
  readonly onWhereUsed?: (componentId: string) => void;
  /** Deletes it, where nothing uses it; the host checks that again. */
  readonly onDelete?: (componentId: string) => void;
  /**
   * How many pages use each component, where the host knows; `undefined`
   * while it does not. A hint for the menu and the row: the host's delete
   * decides.
   */
  readonly pagesUsing?: (componentId: string) => ComponentPageUse | undefined;
}

export interface ComponentsPanelProps {
  /** The editor whose document this places into, as Add is given it. */
  editor: EditorState;
  /**
   * The site's components this author may read, as the Add panel is handed
   * them: the one catalogue both panels and the editor's search offer.
   */
  components: readonly SavedComponent[];
  /** The lookup the canvas resolves instances against, as Add is handed it. */
  componentDefinitions: ComponentLookup;
  /** Whether the read is still on its way: rows are drawn as placeholders. */
  loading?: boolean;
  /** Where the component read stands, and the retry, as Add says it. */
  library?: {
    readonly components?: LibraryTierState;
    readonly retry?: () => void;
  };
  /**
   * How many of the site's components the host left out because they cannot
   * go in the document being edited: the component itself, and those that
   * place it. With none offered, the panel says that rather than that the
   * site has none.
   */
  withheld?: number;
  /** How nesting is resolved. Defaults to the live registry, as in Add. */
  nesting?: NestingSource;
  /** The container a "+" chose to add inside, as Add is handed it. */
  inside?: string;
  /** The block a gap's "+" chose to add after, as Add is handed it. */
  after?: string;
  /** Any other place the author chose, by position, as Add is handed it. */
  at?: InsertPanelProps["at"];
  /** Begins a drag onto the canvas, as Add's tiles do. */
  beginInsertDrag?: InsertPanelProps["beginInsertDrag"];
  /** Notified after a placement, with the node that was added. */
  onInsert?: InsertPanelProps["onInsert"];
  /**
   * Opens a component alone, in its own view. Absent where this author may
   * not update components, and then no row offers it.
   */
  onEditComponent?: (componentId: string) => void;
  /** The rest of each row's ⋯ menu, as the host offers it. */
  componentActions?: ComponentRowActions;
  /**
   * Whether this author may make a component, so the empty panel can say how.
   */
  mayCreate?: boolean;
  /**
   * What the empty panel's button needs: the block verbs, so it can turn the
   * selection into a component, and a way to open Layers to choose a block
   * while none that may be one is selected. Without it, no button.
   */
  firstStep?: FirstStepHost;
  /**
   * The search the panel opens on: what a search in Add matched, when its
   * line sent the author here. Read as the panel mounts; typing replaces it.
   */
  initialQuery?: string;
  /**
   * Told once the panel has opened on `initialQuery`, so the host can drop
   * it and the panel opened again later starts with an empty search.
   */
  onInitialQueryTaken?: () => void;
}

/** The search and the tab the panel shows, and the tabs' counts. */
function usePanelView(
  props: Pick<ComponentsPanelProps, "initialQuery" | "onInitialQueryTaken">,
  components: readonly SavedComponent[],
  catalog: ReturnType<typeof useInsertOffers>["catalog"],
  unplaceable: readonly ComponentInsertEntry[]
) {
  const [query, setQuery] = React.useState(props.initialQuery ?? "");
  // All, Headers, Footers or Other: the rows of one part of the page.
  const [tab, setTab] = React.useState<ComponentUseTab>("all");
  const counts = useTabCounts(components, catalog, unplaceable);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  useOpenedOnSearch(
    props.initialQuery ?? "",
    props.onInitialQueryTaken,
    searchRef
  );
  return { query, setQuery, tab, setTab, counts, searchRef };
}

/**
 * No blocks, for the offers: this panel offers components only, and judging
 * every registered block at every place would be work nothing shows.
 */
const NO_BLOCKS: NonNullable<InsertPanelProps["definitions"]> = [];

/** How many placeholder rows stand in while the read is on its way. */
const PLACEHOLDER_ROWS = 3;

/**
 * What the panel says of a component with nothing in it that can be placed:
 * one saved without content, or with none the canvas could draw. It is
 * listed so it can be opened and filled, and refused where Add leaves it out.
 */
const NOTHING_TO_PLACE = "Nothing in it can be placed yet.";

/**
 * Each tab's count: how many it holds, whatever the search narrows the list
 * to, so a tab says how many clicking it lists with the search empty.
 */
function useTabCounts(
  components: readonly SavedComponent[],
  catalog: ReturnType<typeof useInsertOffers>["catalog"],
  unplaceable: readonly ComponentInsertEntry[]
): Record<ComponentUseTab, number> {
  return React.useMemo(
    () =>
      Object.fromEntries(
        COMPONENT_USE_TABS.map(each => [
          each,
          componentRows(components, catalog, "", each, unplaceable).length,
        ])
      ) as Record<ComponentUseTab, number>,
    [components, catalog, unplaceable]
  );
}

/** Whether the tabs' counts are known: the read answered, and did not fail. */
function countsKnown(
  loading: boolean,
  listed: number,
  library: ComponentsPanelProps["library"]
): boolean {
  if (loading && listed === 0) return false;
  return library?.components !== "unavailable";
}

/**
 * Opened on a search from Add's link: the host is told the search is in
 * hand, so it can let it go, and the search takes focus, since the link
 * that had it is gone with Add and the next step is reading the rows.
 */
function useOpenedOnSearch(
  initialQuery: string,
  onInitialQueryTaken: (() => void) | undefined,
  searchRef: React.RefObject<HTMLInputElement | null>
): void {
  const opened = React.useRef({
    onSearch: initialQuery !== "",
    taken: onInitialQueryTaken,
  });
  React.useEffect(() => {
    const { onSearch, taken } = opened.current;
    taken?.();
    if (onSearch) searchRef.current?.focus();
  }, [searchRef]);
}

/**
 * The tabs All, Headers, Footers and Other, each named with its count once
 * the counts are known, as the admin's Components list names them:
 * "Headers, 2".
 */
function ComponentTabList({
  counts,
}: {
  counts: Record<ComponentUseTab, number> | undefined;
}): React.JSX.Element {
  return (
    <TabsList
      className="nx-insert-panel__tablist nx-components-panel__tablist"
      aria-label={COMPONENT_TAB_WORDS.tabsName}
    >
      {COMPONENT_USE_TABS.map(each => {
        const label = COMPONENT_TAB_WORDS[each];
        const count = counts?.[each];
        return (
          <TabsTrigger
            key={each}
            value={each}
            aria-label={count === undefined ? label : `${label}, ${count}`}
          >
            {label}
            {count === undefined ? null : (
              <>
                {/* A space between the name and its count, so the tab's
                    text reads as two words. */}{" "}
                <span aria-hidden="true" className="nx-panel-tab-count">
                  {count}
                </span>
              </>
            )}
          </TabsTrigger>
        );
      })}
    </TabsList>
  );
}

/** The tab a tab primitive's value names, All for one it does not. */
function tabNamed(value: string): ComponentUseTab {
  return COMPONENT_USE_TABS.find(each => each === value) ?? "all";
}

/** Move focus to the row before or after `from`, or back to the search. */
function moveFocus(
  list: HTMLElement | null,
  search: HTMLElement | null,
  from: HTMLElement | null,
  step: 1 | -1
): void {
  const rows = Array.from(
    list?.querySelectorAll<HTMLElement>("[data-component-row-place]") ?? []
  );
  const at = from === null ? -1 : rows.indexOf(from);
  const next = at + step;
  if (next < 0) {
    search?.focus();
    return;
  }
  rows[Math.min(next, rows.length - 1)]?.focus();
}

export function ComponentsPanel({
  editor,
  components,
  componentDefinitions,
  loading = false,
  library,
  withheld = 0,
  nesting,
  inside,
  after,
  at,
  beginInsertDrag,
  onInsert,
  onEditComponent,
  mayCreate = false,
  ...given
}: ComponentsPanelProps): React.JSX.Element {
  const { catalog, rest, announcement, offers, blockSource, insert } =
    useInsertOffers({
      editor,
      definitions: NO_BLOCKS,
      components,
      componentDefinitions,
      nesting,
      inside,
      after,
      at,
      onInsert,
    });
  const unplaceable = React.useMemo(
    () => unplaceableComponentEntries(components, catalog),
    [components, catalog]
  );
  const { query, setQuery, tab, setTab, counts, searchRef } = usePanelView(
    given,
    components,
    catalog,
    unplaceable
  );
  const listed = componentRows(components, catalog, "", "all", unplaceable);
  const entries = componentRows(components, catalog, query, tab, unplaceable);
  const listRef = React.useRef<HTMLUListElement | null>(null);

  // The heading, the placement line and the notes are drawn with Add's own
  // classes, so the two panels on one rail read as one design. The heading
  // says the family once, the line under it what that means in a few words,
  // and its ⓘ the rest.
  const header = (
    <PanelHead
      className="nx-insert-panel__title nx-components-panel__title"
      help={PANEL_HELP_WORDS.components}
      title={
        <>
          {EDITOR_WORDS.components}
          {/* Each row says the family to a screen reader, so the heading's
              name stays. */}
          <span aria-hidden="true" className="flex">
            <ReuseMark family="linked" />
          </span>
        </>
      }
    />
  );
  const firstPlace = rest;
  if (firstPlace === undefined) {
    // Only an `inside` can leave no place, as in Add.
    return (
      <div className="nx-components-panel" data-empty="unplaceable">
        {header}
        <p className="nx-insert-panel__note">
          The container chosen to add into is no longer on the page. Select a
          block to add after it, or clear the selection to add at the end of the
          page.
        </p>
      </div>
    );
  }

  const place = (entry: ComponentInsertEntry) => insert(offers.get(entry.id));
  const drag = (
    event: React.PointerEvent<HTMLElement>,
    entry: ComponentInsertEntry
  ) =>
    beginEntryDrag(event, entry, {
      begin: beginInsertDrag,
      definitions: blockSource,
      nesting,
      onInserted: onInsert,
    });
  const move = (from: HTMLElement | null, step: 1 | -1) =>
    moveFocus(listRef.current, searchRef.current, from, step);
  // The tabs count once the read has answered, and not for a read that
  // failed, which lists nothing it could count.
  const counting = countsKnown(loading, listed.length, library);
  // The search, the placement line, the notices and the rows, drawn inside
  // whichever tab is open, as Add draws its palette in its tabs.
  const view = (
    <>
      <ComponentSearch
        query={query}
        onQuery={setQuery}
        inputRef={searchRef}
        onFirst={() => move(null, 1)}
        onPlaceFirst={() => placeFirst(entries, place)}
      />
      <p className="nx-insert-panel__placement" aria-live="polite">
        <CornerDownRight aria-hidden="true" size={14} />
        <span>{placementWords("Adding", editor.document, firstPlace)}</span>
      </p>
      <LibraryNotices library={library} tier="components" />
      <PanelBody
        loading={loading}
        anyListed={listed.length > 0}
        unavailable={library?.components === "unavailable"}
        query={query}
        tab={tab}
        matches={entries.length}
        empty={
          <EmptyComponents
            withheld={withheld}
            mayCreate={mayCreate}
            firstStep={given.firstStep}
          />
        }
      >
        <ComponentRows
          listRef={listRef}
          entries={entries}
          offers={offers}
          document={editor.document}
          searching={query.trim() !== ""}
          onPlace={place}
          onDrag={drag}
          onMove={move}
          onEdit={onEditComponent}
          actions={given.componentActions}
        />
      </PanelBody>
    </>
  );

  return (
    <div className="nx-components-panel" aria-busy={loading || undefined}>
      {header}
      <InsertAnnouncement text={announcement} />
      <Tabs
        value={tab}
        onValueChange={value => setTab(tabNamed(value))}
        className="nx-components-panel__tabs"
      >
        <ComponentTabList counts={counting ? counts : undefined} />
        {/* One tab panel per tab, so each trigger controls an element that
            exists; a closed one renders nothing, so the list is drawn once. */}
        {COMPONENT_USE_TABS.map(each => (
          <TabsContent
            key={each}
            value={each}
            className="nx-components-panel__tab"
          >
            {each === tab ? view : null}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

/** Places the first row the search leaves, if it leaves any: Enter in the search. */
function placeFirst(
  entries: readonly ComponentInsertEntry[],
  place: (entry: ComponentInsertEntry) => void
): void {
  const first = entries[0];
  if (first !== undefined) place(first);
}

/** The rows of the open tab, as a list. */
function ComponentRows({
  listRef,
  entries,
  offers,
  document,
  searching,
  onPlace,
  onDrag,
  onMove,
  onEdit,
  actions,
}: {
  listRef: React.Ref<HTMLUListElement>;
  entries: readonly ComponentInsertEntry[];
  offers: ReadonlyMap<string, EntryOffer>;
  document: EditorState["document"];
  /** Whether a search is typed, so Enter places the first row. */
  searching: boolean;
  onPlace: (entry: ComponentInsertEntry) => void;
  onDrag: (
    event: React.PointerEvent<HTMLElement>,
    entry: ComponentInsertEntry
  ) => void;
  onMove: (from: HTMLElement, step: 1 | -1) => void;
  onEdit: ((componentId: string) => void) | undefined;
  actions: ComponentRowActions | undefined;
}): React.JSX.Element {
  return (
    <ul
      ref={listRef}
      className="nx-components-panel__list"
      aria-label={EDITOR_WORDS.components}
    >
      {entries.map((entry, index) => (
        <ComponentRow
          key={entry.id}
          entry={entry}
          offer={offers.get(entry.id)}
          document={document}
          firstMatch={searching && index === 0}
          onPlace={() => onPlace(entry)}
          onDrag={event => onDrag(event, entry)}
          onMove={onMove}
          onEdit={onEdit}
          actions={actions}
        />
      ))}
    </ul>
  );
}

/**
 * The search: ArrowDown moves into the rows, and Enter with a query places
 * the first match, as Enter takes the first tile in Add.
 */
function ComponentSearch({
  query,
  onQuery,
  inputRef,
  onFirst,
  onPlaceFirst,
}: {
  query: string;
  onQuery: (query: string) => void;
  inputRef: React.Ref<HTMLInputElement>;
  onFirst: () => void;
  onPlaceFirst: () => void;
}): React.JSX.Element {
  const words = `Search ${EDITOR_WORDS.components.toLowerCase()}`;
  return (
    <div className="nx-components-panel__search">
      <Input
        ref={inputRef}
        type="search"
        value={query}
        onChange={event => onQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            onFirst();
          } else if (event.key === "Enter" && query.trim() !== "") {
            event.preventDefault();
            onPlaceFirst();
          }
        }}
        placeholder={words}
        aria-label={words}
      />
    </div>
  );
}

/**
 * What stands under the placement line: placeholders while the read is on
 * its way, the empty panel, a search that matched nothing, or the rows.
 *
 * A read that failed says so in its notice above and nothing here, since
 * "none yet" beside "could not be loaded" would be false.
 */
function PanelBody({
  loading,
  anyListed,
  unavailable,
  query,
  tab,
  matches,
  empty,
  children,
}: {
  loading: boolean;
  anyListed: boolean;
  unavailable: boolean;
  query: string;
  /** The tab open, which a tab holding none says it is. */
  tab: ComponentUseTab;
  /** How many rows the search leaves. */
  matches: number;
  empty: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element | null {
  if (loading && !anyListed) {
    return (
      <div className="nx-components-panel__body">
        <p role="status" className="nx-sr-only">
          Loading {EDITOR_WORDS.components.toLowerCase()}…
        </p>
        <ul aria-hidden="true" className="nx-components-panel__list">
          {Array.from({ length: PLACEHOLDER_ROWS }, (_, index) => (
            <li key={index} className="nx-components-panel__placeholder" />
          ))}
        </ul>
      </div>
    );
  }
  if (!anyListed) return unavailable ? null : <>{empty}</>;
  if (matches === 0) {
    return (
      <p className="nx-insert-panel__note">
        {query.trim() === ""
          ? COMPONENT_TAB_WORDS.none[tab]
          : `No ${EDITOR_WORDS.components.toLowerCase()} match “${query.trim()}”.`}
      </p>
    );
  }
  return <>{children}</>;
}

/**
 * One component: the button that places it, by click, Enter or a drag, and
 * Edit at the row's end when the host offers it.
 *
 * The button is NAMED by the component and DESCRIBED by where it goes (when
 * past the placement line, or why it cannot go here) and then its sentence,
 * as Add's tiles are, so a screen reader hears the name alone first.
 */
function ComponentRow({
  entry,
  offer,
  document,
  firstMatch,
  onPlace,
  onDrag,
  onMove,
  onEdit,
  actions,
}: {
  entry: ComponentInsertEntry;
  offer: EntryOffer | undefined;
  document: EditorState["document"];
  /** Whether Enter in the search places this row. */
  firstMatch: boolean;
  onPlace: () => void;
  onDrag: (event: React.PointerEvent<HTMLElement>) => void;
  onMove: (from: HTMLElement, step: 1 | -1) => void;
  /** Opens the component in its own view, where the host offers it. */
  onEdit: ((componentId: string) => void) | undefined;
  /** The rest of the ⋯ menu, where the host offers it. */
  actions: ComponentRowActions | undefined;
}): React.JSX.Element {
  const id = React.useId();
  // How many pages use it, where the host knows: the menu and the row say
  // the same number.
  const use = actions?.pagesUsing?.(entry.componentId);
  const menu = rowMenu(entry, onEdit, actions, use);
  // Every entry the catalogue holds has an offer; one without is a component
  // with nothing to place.
  const placeable = offer !== undefined;
  const words = rowWords(
    id,
    placeable ? tileAside(offer, document) : NOTHING_TO_PLACE,
    // The pages the host counts, as the component lists count them, stand
    // in for the library's own count; a floor is left unsaid, as the
    // library leaves one out.
    use === undefined
      ? entry
      : { ...entry, usedOn: use.complete ? use.count : undefined }
  );
  // Each line it draws under its name, then its family, in that order.
  const described = [...words.map(word => word.id), `${id}-family`].join(" ");
  return (
    <li
      className="nx-components-panel__row"
      data-refused={
        placeable && offer.refusal === undefined ? undefined : "true"
      }
      data-first-match={firstMatch ? "true" : undefined}
    >
      <button
        type="button"
        className="nx-components-panel__place"
        data-component-row-place=""
        aria-describedby={described}
        onClick={onPlace}
        onKeyDown={event => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          onMove(event.currentTarget, event.key === "ArrowDown" ? 1 : -1);
        }}
        onPointerDown={onDrag}
      >
        <BlockIconMark icon={entry.icon} size={16} />
        <span className="nx-components-panel__text">
          <span className="nx-components-panel__name">{entry.label}</span>
          {/* Named by the name it draws, not a label over the row, which
              would have to hold these words too; they describe it instead,
              so they are hidden from its name. */}
          {words.map(word => (
            <span
              key={word.id}
              id={word.id}
              className={word.className}
              aria-hidden="true"
            >
              {word.text}
            </span>
          ))}
        </span>
        {/* Described by, not part of, the row's name, as its other words. */}
        <span aria-hidden="true" className="nx-components-panel__mark">
          <ReuseMark family="linked" id={`${id}-family`} />
        </span>
      </button>
      {menu.length === 0 ? null : <RowMenu name={entry.label} items={menu} />}
    </li>
  );
}

/** One item of a row's ⋯ menu. */
interface RowMenuItem {
  readonly key: string;
  readonly label: string;
  readonly onSelect: () => void;
  /** Drawn muted: an item that can't do what its word says, and explains. */
  readonly muted?: boolean;
}

/**
 * A row's ⋯ menu items, in the agreed order, each only where the host gives
 * it. Delete, for a component the host knows is used, says on how many pages
 * and opens where it is used rather than deleting.
 */
function rowMenu(
  entry: ComponentInsertEntry,
  onEdit: ((componentId: string) => void) | undefined,
  actions: ComponentRowActions | undefined,
  use: ComponentPageUse | undefined
): RowMenuItem[] {
  const id = entry.componentId;
  const counted =
    use === undefined ? null : pagesWords(use.count, use.complete);
  const used = use !== undefined && use.count > 0;
  const items: (RowMenuItem | null)[] = [
    onEdit === undefined
      ? null
      : {
          key: "edit",
          label: COMPONENT_MENU_WORDS.edit,
          onSelect: () => onEdit(id),
        },
    actions?.onRename === undefined
      ? null
      : {
          key: "rename",
          label: COMPONENT_MENU_WORDS.rename,
          onSelect: () => actions.onRename?.(id),
        },
    actions?.onDuplicate === undefined
      ? null
      : {
          key: "duplicate",
          label: COMPONENT_MENU_WORDS.duplicate,
          onSelect: () => actions.onDuplicate?.(id),
        },
    actions?.onWhereUsed === undefined
      ? null
      : {
          key: "where-used",
          label: whereUsedLabel(use, counted),
          onSelect: () => actions.onWhereUsed?.(id),
        },
    deleteItem(id, actions, used ? counted : null),
  ];
  return items.filter((item): item is RowMenuItem => item !== null);
}

/**
 * Where it's used, with how many pages where they were counted: "Not used"
 * where every page was counted and none uses it, as the components list's
 * Used on column says; "Where it's used (2 pages)"; or the plain words while
 * nothing was counted.
 */
function whereUsedLabel(
  use: ComponentPageUse | undefined,
  counted: string | null
): string {
  if (use !== undefined && use.complete && use.count === 0) {
    return COMPONENT_MENU_WORDS.notUsed;
  }
  return counted === null
    ? COMPONENT_MENU_WORDS.whereUsed
    : `${COMPONENT_MENU_WORDS.whereUsed} (${counted})`;
}

/**
 * Delete: for a used component, "Delete · used on 2 pages", opening where it
 * is used; otherwise the host's delete, which checks again.
 */
function deleteItem(
  id: string,
  actions: ComponentRowActions | undefined,
  usedOn: string | null
): RowMenuItem | null {
  if (actions?.onDelete === undefined) return null;
  if (usedOn === null) {
    return {
      key: "delete",
      label: COMPONENT_MENU_WORDS.delete,
      onSelect: () => actions.onDelete?.(id),
    };
  }
  const whereUsed = actions.onWhereUsed;
  return {
    key: "delete",
    label: `${COMPONENT_MENU_WORDS.delete} · used on ${usedOn}`,
    muted: true,
    // Where nothing lists the pages, the host's delete says where it is used.
    onSelect: () => (whereUsed ?? actions.onDelete)?.(id),
  };
}

/** The ⋯ button at a row's end and the menu it opens. */
function RowMenu({
  name,
  items,
}: {
  name: string;
  items: readonly RowMenuItem[];
}): React.JSX.Element {
  return (
    // Not modal: a modal menu marks the editor around it aria-hidden while
    // its controls stay focusable (axe: aria-hidden-focus).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="nx-components-panel__edit"
          aria-label={COMPONENT_MENU_WORDS.more(name)}
        >
          <Ellipsis aria-hidden="true" size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map(item => (
          <DropdownMenuItem
            key={item.key}
            onSelect={item.onSelect}
            className={
              item.muted === true ? "text-muted-foreground" : undefined
            }
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The lines a component row draws under its name, each with the id its
 * place button is described by: where it goes (or why it cannot), what it
 * is, and its reach. A line with nothing to say is left out.
 */
function rowWords(
  id: string,
  aside: string | undefined,
  entry: ComponentInsertEntry
): { id: string; className: string; text: string }[] {
  const lines = [
    { id: `${id}-where`, className: "nx-components-panel__aside", text: aside },
    {
      id: `${id}-what`,
      className: "nx-components-panel__description",
      text: entry.description,
    },
    {
      id: `${id}-reach`,
      className: "nx-components-panel__description",
      text: componentReach(entry),
    },
  ];
  return lines.flatMap(line =>
    line.text === undefined || line.text === ""
      ? []
      : [{ ...line, text: line.text }]
  );
}

/**
 * The panel with nothing to offer: that none of the site's components can go
 * in the component being edited, or that the site has none yet, with how the
 * first is made and a button that does the first step, for an author who may
 * make one.
 */
function EmptyComponents({
  withheld,
  mayCreate,
  firstStep,
}: {
  withheld: number;
  mayCreate: boolean;
  firstStep: FirstStepHost | undefined;
}): React.JSX.Element {
  if (withheld > 0) {
    return (
      <p className="nx-insert-panel__note">
        No other component can be placed inside this one.
      </p>
    );
  }
  const words = PANEL_EMPTY_WORDS.components;
  return (
    <PanelEmpty
      kind="none"
      title={words.title}
      {...(mayCreate
        ? {
            line: words.line,
            action: firstStepOf(firstStep, "turn-into-component"),
          }
        : {})}
    />
  );
}
