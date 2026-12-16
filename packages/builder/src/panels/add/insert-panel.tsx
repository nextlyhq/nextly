"use client";

/**
 * The inserter: what an author can add, and adding it.
 *
 * **Draws what `inserter` decides and decides nothing itself.** Every question
 * with an answer worth testing — what may be offered here, what a query
 * matches, where the block lands, what node to build — lives in that module,
 * where it can be asserted without a DOM. This file is the surface: focus,
 * keyboard, markup and the words an author reads.
 *
 * **Interaction is composed from `@nextlyhq/ui`'s command primitives rather
 * than rebuilt.** They already own the roving focus, the ARIA listbox wiring
 * and the type-ahead that the command palette uses, so an inserter with its own
 * keyboard handling would be a second implementation of the same widget that
 * drifts from it the first time either is corrected — and the two sit one panel
 * apart in the same editor.
 *
 * `shouldFilter={false}` is the load-bearing half of that composition. cmdk
 * filters by default, so leaving it on would put a SECOND filter beside
 * `filterEntries` — two answers to "does this row match", disagreeing about
 * block names and keywords, with the tested one silently overruled.
 *
 * ## The layout is two-dimensional and the KEYBOARD is not
 *
 * Tiles sit in a grid, and Down still moves to the next tile rather than the
 * one below. That reads as an oversight and is a deliberate retreat from the
 * opposite, which was built and removed.
 *
 * The primitives publish a `listbox`, whose keyboard model is one-dimensional
 * by definition: a screen reader announces "option 4 of 18" and Down means the
 * next option. Moving by a ROW instead makes the announcement a lie — Down
 * silently skips two — so a grid keyboard is only honest alongside a grid
 * accessibility tree, with rows, cells and coordinates.
 *
 * That tree is not something this file can add on top. `aria-activedescendant`
 * and the scroll-into-view are driven from the primitives' own navigation, and
 * a controlled `value` set from outside updates neither: the highlight and
 * this panel's popover would follow while the announced option and the scroll
 * position stayed where they were. Owning them instead means owning roving
 * focus and the ARIA wiring — the second implementation of this widget that
 * the paragraphs above exist to refuse.
 *
 * So the grid is a LAYOUT. Reading order is left to right and then down, which
 * is the order the primitives already move in, and search is what makes a long
 * palette reachable without arrowing at all.
 *
 * ## A refused tile stays, and stays reachable
 *
 * A tile the place refuses — by the placement rule or by a lock — is drawn
 * greyed with its reason, rather than left out: an author who cannot see a
 * block has no way to learn where it would go. It is NOT the primitives'
 * `disabled`, and carries no `aria-disabled`, because the primitives skip
 * every item marked so when the arrow keys move: a keyboard author could then
 * never reach the reason. It is marked `data-refused` for the eye, its reason
 * leads its accessible description, and choosing it inserts nothing.
 *
 * ## Where the parts live
 *
 * This module is the panel and the entry for the rest: its props are in
 * `insert-panel-types.ts`, the notices about its libraries in
 * `insert-panel-notices.tsx`, its tiles in `insert-panel-tiles.tsx`, and what
 * it offers at a place in `insert-panel-offers.ts`. Every name it exported, it
 * still exports.
 *
 * @module insert-panel
 */

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nextlyhq/ui";
import { X } from "lucide-react";
import * as React from "react";

import { isElement } from "../../canvas/dom-kind";
import { entryContentRefusal } from "../../canvas/entry-content-rules";
import { usePreviewedCollection } from "../../canvas/previewed-entry";
import { EMPTY_SELECTION } from "../../canvas/selection";
import { EDITOR_WORDS } from "../../glossary/editor-words";
import {
  PANEL_EMPTY_WORDS,
  PANEL_HELP_WORDS,
} from "../../glossary/panel-help-words";
import {
  ADD_COMPONENTS_LINE_WORDS,
  componentsMatch,
  REUSE_FAMILY_WORDS,
  VERB_WORDS,
} from "../../glossary/words";
import { commitOnEnter } from "../../inspector/commit-on-enter";
import { BlockIconMark, ReuseMark } from "../../shared/block-icon";
import { firstStepOf, PanelEmpty, PanelHead } from "../panel-help";

import { componentRows } from "./component-rows";
import {
  LibraryNotices,
  SliderNotice,
  type LibraryTier,
} from "./insert-panel-notices";
import {
  offerFor,
  useInsertOffers,
  type EntryOffer,
  type PlaceSwitchFacts,
} from "./insert-panel-offers";
import { useSummonAnswer } from "./insert-panel-summon";
import {
  beginEntryDrag,
  clickedOffer,
  familyOf,
  GRID_COLUMNS,
  InsertAnnouncement,
  movesTheHighlight,
  PlacementLine,
  tileWhere,
  TilePopover,
  TouchGestureHint,
  useAltAdds,
  type TilePick,
} from "./insert-panel-tiles";
import type {
  ComponentsOpenPlace,
  InsertPanelProps,
} from "./insert-panel-types";
import { recordInsert, useInsertUsage } from "./insert-usage";
import {
  categoryHeading,
  paletteGroups,
  UNCATEGORISED,
  type InsertEntry,
} from "./inserter";
import { searchEntries } from "./inserter-palette";
import type { PlaceChoice } from "./insertion-candidates";

// The panel's props, its library notices, its tiles and what it offers where
// live in modules of their own beside it; every name this module exported
// still is.
export { LibraryNotices } from "./insert-panel-notices";
// Part of this module's exported names; no importer in the package reads it.
// fallow-ignore-next-line unused-type
export type { LibraryTier } from "./insert-panel-notices";
export {
  type EntryOffer,
  type InsertOffers,
  type InsertOffersInputs,
  useInsertOffers,
} from "./insert-panel-offers";
export {
  beginEntryDrag,
  InsertAnnouncement,
  tileAside,
  placementWords,
} from "./insert-panel-tiles";
export type { InsertPanelProps, LibraryTierState } from "./insert-panel-types";

/** The panel's two tabs: blocks, and the saved sections (patterns). */
type PanelTab = "blocks" | "sections";

/** Each tab's own word, as a sentence reads it, from the editor's words. */
const TAB_WORDS: Readonly<Record<PanelTab, string>> = {
  blocks: EDITOR_WORDS.blocks.toLowerCase(),
  sections: EDITOR_WORDS.sections.toLowerCase(),
};

/** What the search says it searches, per tab. */
const SEARCH_PLACEHOLDERS: Readonly<Record<PanelTab, string>> = {
  blocks: `Search ${TAB_WORDS.blocks}`,
  sections: `Search ${TAB_WORDS.sections}`,
};

/**
 * Which tab an entry is offered in: patterns in Sections, blocks in Blocks,
 * and a component in neither. The Components panel lists the site's
 * components, and listing them here as well showed each one twice; a search
 * here that matches some says so, with a link to that panel.
 */
function tabOf(entry: InsertEntry): PanelTab | null {
  if (entry.kind === "component") return null;
  return entry.kind === "pattern" ? "sections" : "blocks";
}

/**
 * The library tier a tab offers, whose read it reports: the saved sections
 * in Sections. Blocks offers none, since it lists no component.
 */
function tierOf(tab: PanelTab): LibraryTier | null {
  return tab === "sections" ? "patterns" : null;
}

export function InsertPanel({
  library,
  categoryOrder,
  blockOrder,
  beginInsertDrag,
  renderPreview,
  renderPicture,
  // A canvas press to answer, handed to the line that answers it.
  summoned,
  onSummoned,
  summonedTab,
  // What it offers, and where: the sources the offers are judged from.
  ...offerInputs
}: InsertPanelProps): React.JSX.Element {
  const { editor, nesting, onInsert } = offerInputs;
  // Where a dragged block's insert is counted, as a clicked one's is.
  const usage = useInsertUsage();
  const [query, setQuery] = React.useState("");
  // Blocks first: what an author adds most. Sections holds the patterns.
  const [tab, setTab] = usePanelTab(summoned, summonedTab);
  /*
   * Whether the author has moved through the tiles, and with what.
   *
   * The primitives mark their first item as current the moment the list
   * draws, so the panel paints that mark — and opens the popover — only once
   * an arrow key or a pointer has moved it. Which of the two is kept because
   * a pointer that leaves the list returns the panel to rest, while the
   * keyboard's highlight stays where the author left it.
   */
  const [moved, setMoved] = React.useState<"pointer" | "keyboard" | null>(null);
  /*
   * Whether a TOUCH has pressed a tile in this panel yet.
   *
   * Set from the pointer that was actually used rather than read from a media
   * query, because `(pointer: coarse)` describes the device's PRIMARY pointer:
   * a touchscreen laptop driven by its trackpad reports `fine`, and the
   * guidance would be hidden from an author the moment they reach up and touch
   * the screen. It also appears exactly when it is relevant — after the first
   * press, which is when the question arises — and never for a pointer that
   * reads a tile by hovering it.
   */
  const [touchPressed, setTouchPressed] = React.useState(false);
  // The tile chosen last, by a click or Enter: its hover card hides until
  // another tile is pointed at, or the pointer leaves the tiles, so it never
  // covers the block just added.
  const [picked, setPicked] = React.useState<TilePick | null>(null);
  // The panel's own element, which the popover anchors inside and treats as
  // "not outside".
  const root = React.useRef<HTMLDivElement | null>(null);
  // The panel answers a canvas press once, here, rather than in the line
  // that shows it: the line is drawn again with the tab a press opens, and
  // the highlight has to last through that.
  const flash = useSummonAnswer(root, summoned, onSummoned);
  // What can be added, where, and the act of adding it: shared with the
  // editor's search, so a row there and a tile here are one answer.
  // Each tile's offer at the Inside / After switch's half, and the add a
  // tile's click or Enter makes there, or with Alt at the other half.
  const {
    catalog,
    rest,
    announcement,
    offersAtRest,
    offers,
    blockSource,
    switchable,
    choice,
    setChoice,
    add,
    alt,
    endOfPage,
    endOfPageChosen,
  } = usePanelOffers(offerInputs, root, summoned);
  // The field a dragged Entry content block draws, as a click places it,
  // and whether it can be known yet.
  const blocksFields = usePreviewedCollection()?.blocksFields;
  const firstBlocksField = blocksFields?.[0]?.name;
  // The tab's share of the catalog, then the query. Refused entries stay, so
  // an empty list means the query matched nothing, or the tab holds nothing.
  // A search for a slider that finds nothing is offered the gallery, under
  // a line that says it is not one (`SliderNotice`).
  const tabEntries = catalog.filter(entry => tabOf(entry) === tab);
  const searched = searchEntries(tabEntries, query);
  const groups = paletteGroups(searched.entries, categoryOrder, blockOrder);
  // Whether the tab's whole library is one group, before a search leaves
  // fewer: the Sections tab then draws its list under no heading.
  const oneGroup =
    paletteGroups(tabEntries, categoryOrder, blockOrder).length === 1;
  const sectionCount = sectionCountOf(offerInputs.patterns, library, catalog);
  // Components opened from here, on the place the switch chose.
  const openComponents = componentsOpener(
    offerInputs.onOpenComponents,
    switchable,
    choice
  );

  /*
   * One opaque TOKEN per catalog entry, standing in for it everywhere the DOM
   * needs a string: the command value, and the id `aria-describedby` points at.
   *
   * Opaque rather than the entry's own id, and that is load-bearing twice over.
   *
   * The command primitives TRIM the value they report, so two variation names
   * differing only in trailing space — both valid, since nothing validates a
   * variation name — collapse to one value. Pointing at the second would then
   * describe and insert the first, silently. A token cannot collapse because
   * it carries no author-supplied text at all.
   *
   * `aria-describedby` is a space-separated list of id REFERENCES, so an id
   * built from `block#wide card` names two ids that do not exist and the tile
   * is announced with no description — also silently, since a reference that
   * resolves to nothing is not an error.
   *
   * Prefixed from `useId` because two inserters can be mounted at once — a
   * panel and a palette, or two editors side by side — and duplicate ids would
   * have every tile in one describe itself with the other's sentence.
   *
   * Built from the CATALOG rather than the filtered groups, so a token belongs
   * to an entry for the life of the mount instead of changing as an author
   * types.
   */
  const idPrefix = React.useId();
  /*
   * Allocated ONCE per entry and never reused, rather than taken from the
   * entry's position.
   *
   * A host may replace `definitions` while the panel is mounted, and inserting
   * one definition shifts the position of every entry after it. Positional
   * tokens would then be reassigned underneath a highlight the palette is
   * still holding: the same string would name a different block, so the
   * popover would describe it and Enter would insert it.
   *
   * The allocation lives in a ref because it must survive re-renders without
   * being one — it is DOM identity, not state, and nothing renders differently
   * because a token was issued. Handing out a token for an id already in the
   * store is what makes this idempotent, so a repeated call cannot renumber
   * anything.
   */
  const issued = React.useRef({ next: 0, byEntry: new Map<string, string>() });
  const tokens = React.useMemo(() => {
    const store = issued.current;
    const byEntry = new Map<string, string>();
    for (const entry of catalog) {
      const existing = store.byEntry.get(entry.id);
      const token = existing ?? `${idPrefix}-b${store.next}`;
      if (existing === undefined) {
        store.next += 1;
        store.byEntry.set(entry.id, token);
      }
      byEntry.set(entry.id, token);
    }
    return byEntry;
  }, [catalog, idPrefix]);

  // The panel's name, and its ⓘ: how a block is added, for whoever asks.
  const header = (
    <PanelHead
      className="nx-insert-panel__title"
      title={EDITOR_WORDS.add}
      help={PANEL_HELP_WORDS.add}
    />
  );
  const firstPlace = rest;
  if (firstPlace === undefined) {
    // Only an explicit place can leave no place: the container an `inside`
    // names is gone from the page, or holds no region a block can be put
    // in. (A gap's `after` lasts only while its block is selected, so it is
    // on the page.)
    return (
      <div className="nx-insert-panel" data-empty="unplaceable">
        {header}
        <p className="nx-insert-panel__note">
          The container chosen to add into is no longer on the page. Select a
          block to add after it, or clear the selection to add at the end of the
          page.
        </p>
      </div>
    );
  }

  /*
   * The palette, drawn inside whichever tab is open.
   *
   * The search, the placement line and the notices belong to it rather than
   * to the frame above, so the tab's panel holds everything a tab switch
   * changes, and the query carries over because it lives in this component.
   */
  const paletteView = (
    <Command
      className="nx-insert-panel__palette"
      shouldFilter={false}
      // The saved sections' list is reached by the words that summon it.
      label={tab === "sections" ? VERB_WORDS.addSavedSection : "Insert a block"}
      onKeyDown={paletteKeys(
        setMoved,
        alt.onPaletteKeyDown,
        componentsOnEnter(groups.length, offerInputs.components, catalog, {
          query,
          openComponents,
        })
      )}
    >
      <PanelSearch
        query={query}
        onQueryChange={setQuery}
        placeholder={SEARCH_PLACEHOLDERS[tab]}
      />
      <PlacementLine
        document={editor.document}
        flash={flash}
        first={firstPlace}
        shown={moved !== null}
        groups={groups}
        tokens={tokens}
        offers={offersAtRest}
        switchable={switchable}
        choice={choice}
        altHeld={alt.held}
        onChoose={setChoice}
        onEndOfPage={endOfPage}
        endOfPageChosen={endOfPageChosen}
      />
      <TabNotices library={library} tab={tab} />
      <SliderNotice shown={searched.sliderAsked} />
      <ComponentsMatchLine
        components={offerInputs.components}
        catalog={catalog}
        query={query}
        onOpenComponents={openComponents}
      />
      <CommandList
        className="nx-insert-panel__list"
        // A pointer that leaves the tiles returns the panel to rest; a
        // keyboard highlight stays where the author left it. At rest, the
        // tile chosen last is no longer the one under the pointer, so the
        // pointer coming back to it is pointing at it anew, and its card
        // shows: hidden for good, the card of a tile that can't be added a
        // second time (one Entry content per template) never said why.
        onPointerLeave={() => {
          if (moved !== "pointer") return;
          setMoved(null);
          setPicked(null);
        }}
      >
        <CommandEmpty>
          {listEmpty(tab, query, library, offerInputs)}
        </CommandEmpty>
        {groups.map(group => (
          <CommandGroup
            key={group.category}
            // The saved sections as one list under no heading when they
            // are one group: a heading over the only list says nothing.
            heading={
              tab === "sections" && oneGroup
                ? undefined
                : groupHeading(group.category, tab)
            }
          >
            {group.entries.map(entry => {
              const offer = offers.get(entry.id);
              const token = tokens.get(entry.id);
              const refusal = offer?.refusal;
              // What the author needs before what the block is: why it
              // cannot go here, or where a click puts it.
              const aside = tileWhere(offer, editor.document);
              // The aside's own id, beside the description's, so the tile
              // is described by the aside first, then what it is.
              const why = token === undefined ? undefined : `${token}-why`;
              // A saved section's picture, drawn in place of the mark.
              const picture = tilePicture(entry, renderPicture);
              // Linked for a component, Copy for a saved section: said on
              // the tile, and to a screen reader after what it is, as part
              // of the tile's name, which holds every word the tile draws
              // (WCAG 2.5.3, label in name).
              const family = familyOf(entry);
              const named =
                family === undefined
                  ? entry.label
                  : `${entry.label}, ${REUSE_FAMILY_WORDS[family]}`;
              return (
                <CommandItem
                  // `value` is what cmdk reports on selection. The entry id is
                  // unique across blocks AND their variations, while a label is
                  // not — two plugins may both label a block "Card".
                  key={entry.id}
                  value={token}
                  // What the tile adds: a component's is drawn in the
                  // component colour, as its mark on the canvas and its row
                  // in Layers are.
                  data-kind={entry.kind}
                  // A tile with a picture is laid out as a preview card.
                  data-insert-tile={
                    picture === null || picture === undefined
                      ? undefined
                      : "picture"
                  }
                  // Added at the switch's half, or with Alt (Option on a
                  // Mac) at the other; the Alt of a click is read as it
                  // arrives, since the primitives' click hands over no event.
                  onSelect={() => {
                    setPicked({ entryId: entry.id });
                    add(entry.id);
                  }}
                  onClickCapture={alt.onTileClickCapture}
                  /*
                   * NAMED by the block and DESCRIBED by its sentence, rather
                   * than named by the two run together.
                   *
                   * An element with no label is named from its CONTENTS, and
                   * that computation trims each node and joins them with no
                   * separator — so a label and a description in adjacent spans
                   * are announced as "TextA paragraph of plain text". Whether
                   * any separator appears depends on the elements' `display`,
                   * which makes the spoken name a property of the stylesheet
                   * rather than of the markup.
                   *
                   * Stating both removes the guess: the block's name, then its
                   * sentence, in that order and as two separate things. The
                   * label is exactly the visible text, the name and its family
                   * mark, so a spoken command still matches what is written
                   * on the tile.
                   */
                  aria-label={named}
                  aria-describedby={[
                    aside === undefined ? undefined : why,
                    token,
                  ]
                    .filter(part => part !== undefined)
                    .join(" ")}
                  // Greyed by the stylesheet. Not `disabled`: see this
                  // module's documentation on why a refused tile stays
                  // reachable.
                  data-refused={refusal === undefined ? undefined : "true"}
                  // Beside `onSelect`, never instead of it. A press stays a
                  // click until it has travelled far enough to mean a drag, so
                  // this does not consume the row's own activation — and a host
                  // that supplies no drag leaves the row exactly as it was.
                  onPointerDown={event => {
                    /*
                     * The input in hand, recorded before anything else in this
                     * handler can return early.
                     */
                    if (event.pointerType === "touch") setTouchPressed(true);
                    /*
                     * Describe this tile on the PRESS, not only on a hover.
                     *
                     * Replayed through the primitives' OWN handler rather
                     * than by setting the highlight directly. They move it on
                     * `pointermove`, which a touch screen never sends before
                     * contact — so without this the popover on touch would
                     * never open, and the tap that finally moves the
                     * highlight is the same tap that inserts.
                     *
                     * Dispatching the event they already listen for keeps the
                     * announced option and the scroll in step, which setting
                     * the value from outside does not. The panel's own
                     * pointer-move handler sees it too, which is what opens
                     * the popover.
                     */
                    event.currentTarget.dispatchEvent(
                      new PointerEvent("pointermove", { bubbles: true })
                    );
                    beginEntryDrag(event, entry, {
                      begin: beginInsertDrag,
                      definitions: blockSource,
                      nesting,
                      // Counted toward the most used, as a click's is.
                      onInserted: node => {
                        if (entry.kind === "block") {
                          recordInsert(usage, entry.blockName);
                        }
                        onInsert?.(node);
                      },
                      entryField: firstBlocksField,
                      refusedEverywhere:
                        entry.kind === "block" &&
                        entryContentRefusal(
                          editor.document,
                          entry.blockName,
                          blocksFields !== undefined
                        ) !== undefined,
                    });
                  }}
                >
                  {picture ?? <BlockIconMark icon={entry.icon} size={20} />}
                  {family === undefined ? (
                    <span className="nx-insert-panel__label">
                      {entry.label}
                    </span>
                  ) : (
                    // The name keeps the tile's width, and the mark sits
                    // under it, or on a saved section's picture.
                    <span className="nx-insert-panel__named">
                      <span className="nx-insert-panel__label">
                        {entry.label}
                      </span>
                      {/* A space between the two words, which the stacked
                          layout does not draw, so their text reads as two
                          words to whatever reads it, as the name says them. */}{" "}
                      <ReuseMark family={family} />
                    </span>
                  )}
                  {/* Kept in the tile and not drawn: `aria-describedby`
                      needs an element to point at, and keeping it here is what
                      stops a tile and the sentence describing it from being
                      rendered apart. */}
                  {aside === undefined ? null : (
                    <span className="nx-insert-panel__description" id={why}>
                      {aside}
                    </span>
                  )}
                  <span className="nx-insert-panel__description" id={token}>
                    {entry.description}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
      <TilePopover
        shown={moved !== null}
        groups={groups}
        tokens={tokens}
        // At rest: the card lays the switch's half and Alt over each offer
        // as the add does, so it says where a click lands.
        offers={offersAtRest}
        switchable={switchable}
        choice={choice}
        altHeld={alt.held}
        picked={picked}
        root={root}
        renderPreview={renderPreview}
        document={editor.document}
        onDismiss={() => setMoved(null)}
      />
      {/*
        Not drawn while nothing is offered: with the search filtered to no
        matches the panel would show "No blocks match" beside an instruction
        about pressing tiles, and spend scarce panel height doing it.
      */}
      <TouchGestureHint shown={touchPressed && groups.length > 0} />
    </Command>
  );

  return (
    <div
      ref={root}
      className="nx-insert-panel"
      /* The column count, handed to the stylesheet rather than spelled again
         in it, so the layout has one source.

         LAYOUT ONLY. Nothing reads it to move a highlight — arrow keys are the
         command primitives' and step by one option, which is what their
         listbox semantics announce. See this module's documentation.

         On the PANEL rather than on each group, because the primitives own the
         element the grid is applied to — their items container — and a
         property set on a wrapper inside it would be inherited by the tiles
         instead of read by the grid. */
      style={
        {
          "--nx-insert-columns": GRID_COLUMNS,
        } as React.CSSProperties
      }
      // The current tile is painted once the author has moved through the
      // tiles, or typed a search whose first match Enter would take.
      data-highlight={
        moved !== null || query.trim() !== "" ? "shown" : undefined
      }
      // A pointer moving over a tile is a pointer pointing at it. Read here,
      // where it bubbles, because the primitives own each tile's own
      // pointer-move handler.
      onPointerMove={event => {
        const target = event.target;
        if (isElement(target) && target.closest("[cmdk-item]")) {
          setMoved("pointer");
        }
      }}
    >
      {header}
      <InsertAnnouncement text={announcement} />
      <Tabs
        value={tab}
        onValueChange={value =>
          setTab(value === "sections" ? "sections" : "blocks")
        }
        className="nx-insert-panel__tabs"
      >
        <TabsList className="nx-insert-panel__tablist">
          <TabsTrigger value="blocks">{EDITOR_WORDS.blocks}</TabsTrigger>
          <SectionsTab count={sectionCount} />
        </TabsList>
        {/* One tab panel per tab, so each trigger controls an element that
            exists. A closed tab panel renders none of its children, so the
            palette is drawn once, in the open one. */}
        <TabsContent value="blocks" className="nx-insert-panel__tab">
          {paletteView}
        </TabsContent>
        <TabsContent value="sections" className="nx-insert-panel__tab">
          {paletteView}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * The tab the panel shows, and the way to change it. A canvas press that
 * names a tab opens it in the very render that answers the press, so the
 * search the answer focuses is that tab's, not one a later render would
 * replace; opened for such a press, the panel starts on that tab.
 */
function usePanelTab(
  summoned: number | undefined,
  summonedTab: PanelTab | undefined
): readonly [PanelTab, (tab: PanelTab) => void] {
  const [tab, setTab] = React.useState<PanelTab>(() =>
    summoned !== undefined && summonedTab !== undefined ? summonedTab : "blocks"
  );
  const [tabbedPress, setTabbedPress] = React.useState(summoned);
  if (tabbedPress !== summoned) {
    setTabbedPress(summoned);
    if (summoned !== undefined && summonedTab !== undefined) {
      setTab(summonedTab);
    }
  }
  return [tab, setTab];
}

/**
 * The palette's search, in a box of its own, with a clear button while it
 * holds a query: emptying it by hand is a run of backspaces, and the cursor
 * goes back to the field so the next search can be typed at once.
 */
function PanelSearch({
  query,
  onQueryChange,
  placeholder,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  placeholder: string;
}): React.JSX.Element {
  // The field, which the clear button hands the cursor back to.
  const field = React.useRef<HTMLInputElement | null>(null);
  const clear = (): void => {
    onQueryChange("");
    field.current?.focus();
  };
  return (
    <div className="nx-insert-panel__search">
      <CommandInput
        ref={field}
        value={query}
        onValueChange={onQueryChange}
        placeholder={placeholder}
      />
      {query === "" ? null : (
        <button
          type="button"
          className="nx-insert-panel__clear"
          aria-label="Clear search"
          onClick={clear}
          // The palette around it takes Enter for its highlighted tile and
          // the arrows for the highlight; on the button they are its own.
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              clear();
            } else if (CLEAR_KEEPS_KEYS.has(event.key)) {
              event.stopPropagation();
            }
          }}
        >
          <X aria-hidden="true" size={14} />
        </button>
      )}
    </div>
  );
}

/** The keys the clear button keeps from the palette's highlight. */
const CLEAR_KEEPS_KEYS: ReadonlySet<string> = new Set([
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
]);

/**
 * A saved section's picture for its tile, or nothing to keep the mark: only
 * a pattern has a document to draw, and a host may answer none for one.
 */
function tilePicture(
  entry: InsertEntry,
  renderPicture: InsertPanelProps["renderPicture"]
): React.ReactNode {
  if (entry.kind !== "pattern" || renderPicture === undefined) return null;
  const picture = renderPicture(entry);
  // A host writing `has(entry) && <Picture />` hands back `false` for none,
  // which draws nothing; the tile keeps its mark for it, as for `null`.
  return typeof picture === "boolean" ? null : picture;
}

/**
 * A group's heading. Patterns that declared no category are the Sections
 * tab's remainder, so they read as more sections rather than more blocks.
 *
 * Every saved sections heading says their family once, as each tile under
 * it does.
 */
function groupHeading(category: string, tab: PanelTab): React.ReactNode {
  const text =
    tab === "sections" && category === UNCATEGORISED
      ? `More ${TAB_WORDS.sections}`
      : categoryHeading(category);
  const family = tab === "sections" ? "copy" : undefined;
  if (family === undefined) return text;
  return (
    <span className="nx-insert-panel__heading">
      <span className="nx-insert-panel__heading-text">{text}</span>
      <ReuseMark family={family} />
    </span>
  );
}

/** The notices about the library read the open tab offers, if any. */
function TabNotices({
  library,
  tab,
}: {
  library: InsertPanelProps["library"];
  tab: PanelTab;
}): React.JSX.Element | null {
  const tier = tierOf(tab);
  return tier === null ? null : (
    <LibraryNotices library={library} tier={tier} />
  );
}

/**
 * How many saved sections the Sections tab lists, said on the tab itself so
 * the tab is noticed; none while they are still being read, or could not be,
 * or where the host offers no saved sections at all.
 */
function sectionCountOf(
  patterns: InsertPanelProps["patterns"],
  library: InsertPanelProps["library"],
  catalog: readonly InsertEntry[]
): number | undefined {
  if (patterns === undefined) return undefined;
  if (library?.patternsReading === true) return undefined;
  if (library?.patterns === "unavailable") return undefined;
  return catalog.filter(entry => entry.kind === "pattern").length;
}

/** The Sections tab, named with how many it holds: "Sections, 3". */
function SectionsTab({ count }: { count: number | undefined }) {
  if (count === undefined) {
    return <TabsTrigger value="sections">{EDITOR_WORDS.sections}</TabsTrigger>;
  }
  return (
    <TabsTrigger
      value="sections"
      // Its name and how many it holds, as a tab with a count is named
      // elsewhere in the admin.
      aria-label={`${EDITOR_WORDS.sections}, ${count}`}
    >
      {EDITOR_WORDS.sections}
      {/* A space between the name and its count, so the tab's text reads
          as two words. */}{" "}
      <span aria-hidden="true" className="nx-panel-tab-count">
        {count}
      </span>
    </TabsTrigger>
  );
}

/**
 * The one line a search shows when it matches components, which Add does not
 * list: "2 components match · Open Components", the link opening the
 * Components panel on the same search. The count is the rows the Components
 * panel lists for that search, so the link opens on exactly them.
 *
 * Always in the page, empty while nothing matches, so a screen reader
 * announces the line as it comes, as the slider notice is.
 */
function ComponentsMatchLine({
  components,
  catalog,
  query,
  onOpenComponents,
}: {
  components: InsertPanelProps["components"];
  catalog: readonly InsertEntry[];
  query: string;
  onOpenComponents: ((query: string) => void) | undefined;
}): React.JSX.Element {
  const count = componentMatches(components, catalog, query);
  const onOpen =
    onOpenComponents === undefined
      ? undefined
      : () => onOpenComponents(query.trim());
  return (
    <p
      role="status"
      className="nx-insert-panel__note nx-insert-panel__components-line"
      data-components-line=""
    >
      {count === 0 ? null : (
        <>
          <span>{componentsMatch(count)}</span>
          {onOpen === undefined ? null : (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                className="nx-insert-panel__link"
                onClick={onOpen}
                // The palette around it takes Enter for its highlighted tile
                // and the arrows for the highlight; on the link they are its
                // own, as on the search's clear button.
                onKeyDown={event => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    event.stopPropagation();
                    onOpen();
                  } else if (CLEAR_KEEPS_KEYS.has(event.key)) {
                    event.stopPropagation();
                  }
                }}
              >
                {ADD_COMPONENTS_LINE_WORDS.open}
              </button>
            </>
          )}
        </>
      )}
    </p>
  );
}

/**
 * How many of the site's components a search matches: the rows the
 * Components panel lists for the same search, so its link opens on them.
 */
function componentMatches(
  components: InsertPanelProps["components"],
  catalog: readonly InsertEntry[],
  query: string
): number {
  if (query.trim() === "") return 0;
  return componentRows(components ?? [], catalog, query).length;
}

/**
 * What Enter in the search does when it matches no tile but matches
 * components: opens Components on the search, as the line's link does, so
 * an author who typed a component's name and pressed Enter, as Add once
 * placed it, is taken to it. Nothing when a tile matches (Enter takes the
 * tile), or nothing could open Components.
 */
function componentsOnEnter(
  tiles: number,
  components: InsertPanelProps["components"],
  catalog: readonly InsertEntry[],
  {
    query,
    openComponents,
  }: { query: string; openComponents: ((query: string) => void) | undefined }
): (() => void) | undefined {
  if (tiles > 0 || openComponents === undefined) return undefined;
  if (componentMatches(components, catalog, query) === 0) return undefined;
  return () => openComponents(query.trim());
}

/**
 * Opens Components on a search, with the place the author flipped the
 * Inside / After switch to: the switch lives in this panel, and Components,
 * opened in its place, would otherwise place at the selection's default.
 */
function componentsOpener(
  onOpenComponents: InsertPanelProps["onOpenComponents"],
  switchable: PlaceSwitchFacts | undefined,
  choice: PlaceChoice | undefined
): ((query: string) => void) | undefined {
  if (onOpenComponents === undefined) return undefined;
  const place = chosenPlaceOf(switchable, choice);
  return query => onOpenComponents(query, place);
}

/** The place the switch chose around the selected block, if it was flipped. */
function chosenPlaceOf(
  switchable: PlaceSwitchFacts | undefined,
  choice: PlaceChoice | undefined
): ComponentsOpenPlace | undefined {
  if (switchable === undefined || choice === undefined) return undefined;
  const { selectedId } = switchable;
  return choice === "inside" ? { inside: selectedId } : { after: selectedId };
}

/**
 * What the list says when it shows nothing: the empty Sections tab says there
 * are none, and to an author who may save one, how, with a button that does
 * the first step; otherwise the plain words.
 *
 * Plain words are returned as a string, not wrapped in an element, so the
 * list hides them from the listbox and says them from its status line.
 */
function listEmpty(
  tab: PanelTab,
  query: string,
  library: InsertPanelProps["library"],
  teach: Pick<InsertPanelProps, "firstStep" | "mayCreatePattern">
): React.ReactNode {
  if (!teachesSections(tab, query, library)) return emptyStateText(tab, query);
  const words = PANEL_EMPTY_WORDS.sections;
  return (
    <PanelEmpty
      kind="sections"
      title={words.title}
      {...(teach.mayCreatePattern === true
        ? {
            line: words.line,
            action: firstStepOf(teach.firstStep, "save-as-pattern"),
          }
        : {})}
    />
  );
}

/**
 * Whether the empty list is the Sections tab with no saved section yet, which
 * teaches how one is made: not while a search narrows it, not while the
 * sections are still being read, and not when they could not be, which the
 * notice above says instead.
 */
function teachesSections(
  tab: PanelTab,
  query: string,
  library: InsertPanelProps["library"]
): boolean {
  return (
    tab === "sections" &&
    query.trim() === "" &&
    library?.patterns !== "unavailable" &&
    library?.patternsReading !== true
  );
}

/** What the list says when it shows nothing: the tab is empty, or the query matched nothing. */
function emptyStateText(tab: PanelTab, query: string): string {
  const searched = query.trim();
  const word = TAB_WORDS[tab];
  if (searched !== "") return `No ${word} match "${searched}".`;
  return tab === "sections"
    ? `No ${word} yet.`
    : `No ${word} can be added here.`;
}

/**
 * What the panel offers, as the editor's search does, with the switch's
 * chosen half and the add it makes laid over it.
 */
function usePanelOffers(
  offerInputs: Parameters<typeof useInsertOffers>[0],
  root: React.RefObject<HTMLElement | null>,
  // The canvas press the panel was last asked for by, which puts the place
  // it names back in charge.
  summoned: number | undefined
) {
  const [atEnd, setAtEnd] = useEndOfPageChoice(offerInputs, summoned);
  const placeInputs = useEndOfPageInputs(offerInputs, atEnd);
  // The Inside / After offers are judged for this panel only, the one
  // surface with the switch.
  const offered = useInsertOffers({ ...placeInputs, choices: true });
  // "End of page" holds for the next add only, like the switch's flip, and
  // stays chosen when nothing was added.
  const insert = (offer: EntryOffer | undefined): boolean => {
    const added = offered.insert(offer);
    if (added) setAtEnd(false);
    return added;
  };
  const placing = usePlaceChoice({
    selectedId: placeInputs.editor.selectedId,
    offersAtRest: offered.offers,
    switchable: offered.switchable,
    insert,
    root,
  });
  // The link leaves with the choice it made, so focus moves on to the
  // search, where the author picks the block, rather than being lost.
  const endOfPage = (): void => {
    setAtEnd(true);
    root.current?.querySelector<HTMLElement>("[cmdk-input]")?.focus();
  };
  return {
    ...offered,
    offersAtRest: offered.offers,
    ...placing,
    endOfPage,
    endOfPageChosen: atEnd,
  };
}

/**
 * Whether the author chose "End of page" on the place line: until the next
 * add, a new selection, or a canvas press that asks for the panel (a "+"),
 * even one naming the same place again.
 */
function useEndOfPageChoice(
  inputs: Parameters<typeof useInsertOffers>[0],
  summoned: number | undefined
): readonly [boolean, (atEnd: boolean) => void] {
  const [atEnd, setAtEnd] = React.useState(false);
  // The last press seen: the host takes each press back (`undefined`) once
  // the panel answers it, and taking it back is not a new press.
  const [press, setPress] = React.useState(summoned);
  if (summoned !== undefined && summoned !== press) setPress(summoned);
  const placedBy = JSON.stringify([
    inputs.editor.selectedId,
    inputs.inside,
    inputs.after,
    inputs.at,
    summoned ?? press,
  ]);
  const [chosenFor, setChosenFor] = React.useState(placedBy);
  if (chosenFor !== placedBy) {
    setChosenFor(placedBy);
    setAtEnd(false);
  }
  return [atEnd, setAtEnd];
}

/**
 * The inputs the offers are judged from with "End of page" chosen: the page
 * as if nothing were selected and no place chosen on the canvas, which is
 * exactly where the end of the page is the one place. The selection itself
 * stays as it is (the inspector keeps showing it); only where the next block
 * goes changes. The editor's stand-in is kept while the editor is, so the
 * offers judged against it are kept too.
 */
function useEndOfPageInputs(
  inputs: Parameters<typeof useInsertOffers>[0],
  atEnd: boolean
): Parameters<typeof useInsertOffers>[0] {
  const { editor } = inputs;
  const unselected = React.useMemo(
    () => ({ ...editor, selectedId: null, selection: EMPTY_SELECTION }),
    [editor]
  );
  if (!atEnd) return inputs;
  const atPageEnd = { ...inputs, editor: unselected };
  delete atPageEnd.inside;
  delete atPageEnd.after;
  delete atPageEnd.at;
  return atPageEnd;
}

/**
 * The half of the Inside / After switch the author flipped it to (it holds
 * for the next add only, and a new selection puts it back), each entry's
 * offer at that half, so the tiles, their descriptions and the hover card say
 * where a click now goes, and the add a tile's click or Enter makes: at the
 * chosen half, or with Alt (Option on a Mac) at the other one.
 */
function usePlaceChoice({
  selectedId,
  offersAtRest,
  switchable,
  insert,
  root,
}: {
  selectedId: string | null;
  offersAtRest: ReadonlyMap<string, EntryOffer>;
  switchable: PlaceSwitchFacts | undefined;
  insert: (offer: EntryOffer | undefined) => boolean;
  root: React.RefObject<HTMLElement | null>;
}) {
  const [choice, setChoice] = useChosenPlace(selectedId);
  const alt = useAltAdds(root);
  const offers = React.useMemo(
    () => offersAt(offersAtRest, choice),
    [offersAtRest, choice]
  );
  const add = (entryId: string): void => {
    const chosen = clickedOffer(
      offersAtRest.get(entryId),
      choice,
      switchable,
      alt.take()
    );
    // The switch goes back to its default after an add, and keeps its flip
    // when nothing was added (a tile the chosen half refuses, or an insert
    // the store refuses).
    if (insert(chosen)) setChoice(undefined);
  };
  return { choice, setChoice, offers, add, alt };
}

/**
 * The half of the switch the author chose, until the next add or a new
 * selection: one add, never a mode an author forgets they set.
 */
function useChosenPlace(
  selectedId: string | null
): readonly [
  PlaceChoice | undefined,
  (choice: PlaceChoice | undefined) => void,
] {
  const [choice, setChoice] = React.useState<PlaceChoice | undefined>();
  const [chosenFor, setChosenFor] = React.useState(selectedId);
  if (chosenFor !== selectedId) {
    setChosenFor(selectedId);
    setChoice(undefined);
  }
  return [choice, setChoice];
}

/** Each offer at the chosen half, or the offers as they are with none chosen. */
function offersAt(
  offers: ReadonlyMap<string, EntryOffer>,
  choice: PlaceChoice | undefined
): ReadonlyMap<string, EntryOffer> {
  if (choice === undefined) return offers;
  const chosen = new Map<string, EntryOffer>();
  for (const [id, offer] of offers) {
    chosen.set(id, offerFor(offer, choice) ?? offer);
  }
  return chosen;
}

/**
 * The palette's own key handling: a key that moves the highlight marks the
 * panel as moved by the keyboard, and Enter notes whether Alt was held for
 * the add it starts, or, where no tile matches and components do, opens
 * Components on the search.
 */
function paletteKeys(
  setMoved: (moved: "keyboard") => void,
  noteAlt: (event: React.KeyboardEvent) => void,
  openComponents: (() => void) | undefined
): (event: React.KeyboardEvent) => void {
  return event => {
    if (movesTheHighlight(event)) setMoved("keyboard");
    noteAlt(event);
    // Not on the Enter an input method composes with: that one confirms
    // the characters being typed.
    if (openComponents !== undefined) commitOnEnter(event, openComponents);
  };
}
