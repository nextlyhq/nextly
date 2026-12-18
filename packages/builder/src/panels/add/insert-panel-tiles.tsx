"use client";

/**
 * The Add panel's tiles: the touch hint, the highlighted tile, its popover and
 * placement line, the words beside a tile, and a drag that begins on one.
 *
 * @module insert-panel-tiles
 */

import {
  COMPONENT_INSTANCE_TYPE,
  type BlockDocument,
  type NestingSource,
} from "@nextlyhq/blocks-engine";
import { Popover, PopoverAnchor, useCommandHighlight } from "@nextlyhq/ui";
import { CornerDownRight } from "lucide-react";
import * as React from "react";

import { isElement } from "../../canvas/dom-kind";
import { withEntryContentField } from "../../canvas/entry-content-rules";
import {
  usePublishInsertionPreview,
  type InsertionPreview,
} from "../../canvas/insertion-preview";
import {
  COMPONENT_MENU_WORDS,
  propertiesCount,
  REUSE_FAMILY_WORDS,
  type ReuseFamily,
} from "../../glossary/words";
import { BuilderPopoverContent } from "../../popups/builder-popover";
import { BlockIconMark, ReuseMark } from "../../shared/block-icon";
import { exposedFields, exposedSlotIds } from "../components/component-fields";

import {
  offerFor,
  type EntryOffer,
  type PlaceSwitchFacts,
} from "./insert-panel-offers";
import { cardAnchor, NOWHERE, type Measurable } from "./insert-panel-summon";
import type { InsertPanelProps } from "./insert-panel-types";
import {
  EndOfPageLink,
  PlaceSwitch,
  placementSentence,
  placementWords,
  placeWords,
} from "./insert-placement-words";
import {
  nodeForComponentEntry,
  nodeForEntry,
  type InsertGroup,
  type InsertionCandidate,
  type InsertEntry,
} from "./inserter";
import { choiceOf, otherPlace, type PlaceChoice } from "./insertion-candidates";

/**
 * How many tiles sit in a row: two, each a mark in a soft square beside a
 * name the tile is wide enough to read without breaking a word.
 *
 * A CONSTANT rather than a count derived from the panel's measured width:
 * measuring would need the layout to have happened before anything could read
 * it, and a count that followed the width would REFLOW the grid while the
 * author drags the panel's edge, moving a tile out from under the cursor.
 *
 * LAYOUT ONLY. No keyboard behaviour derives from it, and that is deliberate
 * rather than an omission: arrow keys stepping by a row would contradict the
 * listbox semantics the palette announces.
 */
export const GRID_COLUMNS = 2;

/**
 * What a press does, for the pointer that has no other way to ask.
 *
 * A press moves the highlight, so the popover beside the panel describes the
 * tile under the finger before it lifts. That is the affordance a touch author
 * could not discover: on a pointer that cannot hover, the only way to read a
 * tile looked like the way to take it.
 *
 * WHAT IT DOES NOT CLAIM. An earlier wording offered "slide off to cancel",
 * and that is not reliably true: the canvas sits beside this panel and IS a
 * drop target, so a finger sliding horizontally out of the tile can start a
 * palette drag and insert on release. Only a release over nothing declines,
 * and which regions those are depends on the layout the host mounted. Both
 * clauses here hold wherever the panel is mounted — pressing reads, lifting
 * commits — and an author who knows lifting commits can hold and think.
 *
 * SHOWN FROM THE POINTER THAT WAS ACTUALLY USED, not from a media query.
 * `(pointer: coarse)` describes the PRIMARY pointer, so a touchscreen laptop
 * driven by its trackpad reports `fine` and hides this from the author the
 * moment they reach up and touch the screen. The pointer type on the event is
 * the input in hand rather than the one the device is classified by, and it
 * has the side benefit of appearing exactly when it is relevant: after the
 * first press, which is when the question arises.
 *
 * `aria-hidden`, deliberately. It describes a POINTER gesture, and a screen
 * reader on a touch device does not activate a control by lifting a finger
 * from it — the guidance would be wrong for exactly the people an accessible
 * name is for. The block's description reaches them through each tile's own
 * `aria-describedby` regardless.
 */
export function TouchGestureHint({
  shown,
}: {
  shown: boolean;
}): React.JSX.Element | null {
  if (!shown) return null;
  return (
    <p aria-hidden className="nx-insert-panel__gesture-hint">
      Press to read · lift to insert
    </p>
  );
}

/**
 * Which family a tile's entry is in: a component is linked, a saved section
 * a copy. A block is neither, and carries no mark.
 */
export function familyOf(entry: InsertEntry): ReuseFamily | undefined {
  if (entry.kind === "component") return "linked";
  if (entry.kind === "pattern") return "copy";
  return undefined;
}

/**
 * What a component says about its reach, from what the panel already holds:
 * how many pages place it, where the library counted that, and how many
 * properties each copy may change, read from its definition. Nothing for an
 * entry that is not a component.
 */
export function componentReach(entry: InsertEntry): string | undefined {
  if (entry.kind !== "component") return undefined;
  const properties =
    exposedFields(entry.document).length +
    exposedSlotIds(entry.document).length;
  const parts = [
    usedOnWords(entry.usedOn),
    properties === 0 ? undefined : propertiesCount(properties),
  ].filter(part => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/**
 * How many pages place a component, where every page was counted: "Not used"
 * for none, as its ⋯ menu and the components list say, else "Used on 2 pages".
 */
function usedOnWords(usedOn: number | undefined): string | undefined {
  if (usedOn === undefined) return undefined;
  if (usedOn === 0) return COMPONENT_MENU_WORDS.notUsed;
  return `Used on ${usedOn} ${usedOn === 1 ? "page" : "pages"}`;
}

/** The family a hover card names, in one line beside its mark. */
function FamilyLine({ family }: { family: ReuseFamily }): React.JSX.Element {
  return (
    <span className="nx-insert-popover__family">
      <ReuseMark family={family} />
      <span>
        {family === "linked"
          ? REUSE_FAMILY_WORDS.linkedLine
          : REUSE_FAMILY_WORDS.copyLine}
      </span>
    </span>
  );
}

/**
 * The entry a command value names, among those in view, or nothing.
 *
 * Scoped to the GROUPS rather than to the whole catalog, because a filter can
 * remove the highlighted entry between renders, and describing something the
 * author cannot see is worse than describing nothing. No fallback to the first
 * entry: the popover describes a tile the author moved to, never one the
 * primitives happened to mark when the list drew.
 */
function highlightedEntry(
  groups: readonly InsertGroup<InsertEntry>[],
  tokens: ReadonlyMap<string, string>,
  active: string
): InsertEntry | undefined {
  if (active === "") return undefined;
  for (const group of groups) {
    for (const entry of group.entries) {
      if (tokens.get(entry.id) === active) return entry;
    }
  }
  return undefined;
}

export { placementWords }; // For the importers of the panel's words.

/**
 * The tile in the panel carrying a command value.
 *
 * Found by comparing the attribute rather than through a selector, because a
 * value is an id from `useId` and a selector would need it escaped.
 */
function tileElement(
  root: HTMLElement | null,
  token: string | undefined
): HTMLElement | null {
  if (root === null || token === undefined) return null;
  for (const item of root.querySelectorAll<HTMLElement>("[cmdk-item]")) {
    if (item.getAttribute("data-value") === token) return item;
  }
  return null;
}

/**
 * The popover beside the panel, describing the tile the author moved to.
 *
 * Rendered INSIDE the palette, because that is where the highlight lives:
 * `useCommandHighlight` reads the palette's own store, so this follows a
 * pointer, an arrow key and a filter alike without the panel keeping a second
 * copy of which tile is current.
 *
 * Controlled, and open only once the author has moved through the tiles
 * (`shown`): the primitives mark their first item the moment the list draws,
 * and a popover opened on that would describe a tile nobody pointed at.
 *
 * `aria-hidden`, and it never takes focus: everything it says is the tile's
 * own accessible description already, so a screen reader hears it on the
 * tile, and focus has to stay in the search for typing and the arrow keys to
 * keep working. Anchored beside the panel at the tile's height, so it moves
 * down with the highlight and never covers a tile.
 *
 * It always says where a click on the tile puts the block ("Goes after
 * Heading, inside Hero"), read through {@link clickedOffer}, the one answer
 * the add, the place line and the canvas line take: at the switch's half,
 * and at the other one while Alt is held. A tile that can't go there says
 * why instead, drawn in the warning amber.
 *
 * Once the tile is chosen, by a click or Enter, the card hides and stays
 * hidden until the highlight moves to another tile, so it never sits over
 * the block just added beside the panel.
 */
export function TilePopover({
  shown,
  groups,
  tokens,
  offers,
  switchable,
  choice,
  altHeld,
  picked,
  root,
  renderPreview,
  document,
  onDismiss,
}: {
  shown: boolean;
  groups: readonly InsertGroup<InsertEntry>[];
  tokens: ReadonlyMap<string, string>;
  /** Each tile's offer at rest, before the switch's half or Alt is laid over it. */
  offers: ReadonlyMap<string, EntryOffer>;
  /** What the switch is drawn from, while the selection offers a choice. */
  switchable: PlaceSwitchFacts | undefined;
  /** The half the author flipped the switch to, for the next add. */
  choice: PlaceChoice | undefined;
  /** Whether Alt (Option on a Mac) is held: a click adds to the other half. */
  altHeld: boolean;
  /** The tile chosen last, whose card hides until another tile is pointed at. */
  picked: TilePick | null;
  root: React.RefObject<HTMLDivElement | null>;
  renderPreview: InsertPanelProps["renderPreview"];
  document: BlockDocument;
  onDismiss: () => void;
}): React.JSX.Element | null {
  const entry = useCardEntry(shown, groups, tokens, picked);
  const anchor = React.useRef<Measurable>(NOWHERE);
  // Pointed at the tile after the commit has drawn it and BEFORE the anchor's
  // own effect reads it: layout effects run ahead of passive ones, so the
  // popover measures the tile it describes rather than the one before it.
  React.useLayoutEffect(() => {
    const panel = root.current;
    const tile =
      entry === undefined ? null : tileElement(panel, tokens.get(entry.id));
    anchor.current = cardAnchor(panel, tile);
  });
  if (entry === undefined) return null;
  const offer = clickedOffer(offers.get(entry.id), choice, switchable, altHeld);
  const preview = renderPreview?.(entry);
  const family = familyOf(entry);
  const reach = componentReach(entry);
  return (
    <Popover
      open
      // Escape, or a press or focus outside the panel, closes it until the
      // author moves through the tiles again.
      onOpenChange={open => {
        if (!open) onDismiss();
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <BuilderPopoverContent
        side="right"
        align="start"
        sideOffset={8}
        // Never flipped back over the tiles where the right has no room.
        avoidCollisions={false}
        // Placed again beside each tile the highlight moves to.
        anchorKey={entry.id}
        aria-hidden="true"
        className="nx-insert-popover"
        // Focus stays in the search, where typing and the arrow keys work.
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        // A press on a tile is how touch reads one, and focus stays in the
        // search, so nothing inside the panel dismisses the popover.
        onInteractOutside={event => {
          const target = event.target;
          // Asked through dom-kind, which answers for a node from any
          // window, the canvas frame's included.
          if (isElement(target) && root.current?.contains(target)) {
            event.preventDefault();
          }
        }}
      >
        <div className="nx-insert-popover__preview">
          {preview ?? <BlockIconMark icon={entry.icon} size={28} />}
        </div>
        <b className="nx-insert-popover__name">{entry.label}</b>
        {family === undefined ? null : <FamilyLine family={family} />}
        {reach === undefined ? null : (
          <span className="nx-insert-popover__reach">{reach}</span>
        )}
        {entry.description === "" ? null : (
          <span className="nx-insert-popover__description">
            {entry.description}
          </span>
        )}
        <CardWhere entry={entry} offer={offer} document={document} />
      </BuilderPopoverContent>
    </Popover>
  );
}

/**
 * The card's last lines: where a click puts the block ("Goes after Heading,
 * inside Hero") and how to add it, or, for a tile that can't go there, why,
 * marked for the warning amber. A refused tile is not offered "Click to add",
 * which its reason contradicts.
 */
function CardWhere({
  entry,
  offer,
  document,
}: {
  entry: InsertEntry;
  /** The offer a click takes ({@link clickedOffer}). */
  offer: EntryOffer | undefined;
  document: BlockDocument;
}): React.JSX.Element {
  const refusal = offer?.refusal;
  return (
    <>
      {offer?.place === undefined ? null : (
        <span className="nx-insert-popover__place">
          <CornerDownRight aria-hidden="true" size={12} />
          <span>{placementWords("Goes", document, offer.place)}</span>
        </span>
      )}
      <span
        className="nx-insert-popover__hint"
        data-refused={refusal === undefined ? undefined : "true"}
      >
        {refusal ?? howToAdd(entry)}
      </span>
    </>
  );
}

/**
 * The entry the card describes: the tile the author moved to, once they have
 * (`shown`), unless it is the tile just chosen, whose card stays hidden
 * until another tile is pointed at.
 */
function useCardEntry(
  shown: boolean,
  groups: readonly InsertGroup<InsertEntry>[],
  tokens: ReadonlyMap<string, string>,
  picked: TilePick | null
): InsertEntry | undefined {
  const highlighted = useCommandHighlight();
  const pointed = shown
    ? highlightedEntry(groups, tokens, highlighted)
    : undefined;
  const hiddenFor = useHiddenAfterPick(picked, pointed?.id);
  return pointed === undefined || pointed.id === hiddenFor
    ? undefined
    : pointed;
}

/**
 * A tile the author chose, by a click or Enter. A new value for each choice,
 * so choosing the same tile again, once its card is back, hides it again.
 */
export interface TilePick {
  readonly entryId: string;
}

/**
 * The tile whose card stays hidden: the one chosen last, until the highlight
 * moves to another tile. Adjusted while drawing rather than in an effect, so
 * the card is gone in the very render that draws the choice, not one paint
 * later over the block just added.
 */
function useHiddenAfterPick(
  picked: TilePick | null,
  pointedId: string | undefined
): string | undefined {
  const [hidden, setHidden] = React.useState<string | undefined>();
  const [seen, setSeen] = React.useState(picked);
  let current = hidden;
  if (seen !== picked) {
    setSeen(picked);
    current = picked?.entryId;
    setHidden(current);
  }
  // Another tile pointed at, by the pointer or the arrows, brings the card
  // back; no tile pointed at (the pointer off the list) keeps it hidden.
  if (
    current !== undefined &&
    pointedId !== undefined &&
    pointedId !== current
  ) {
    current = undefined;
    setHidden(undefined);
  }
  return current;
}

/**
 * How a tile is added. A pattern cannot be dragged: it is a forest placed as
 * a group, with no one node a drag carries. A block and a component are each
 * one node, a component's an instance pointing at its definition.
 */
function howToAdd(entry: InsertEntry): string {
  return entry.kind === "pattern"
    ? "Click to add"
    : "Click to add · drag to place";
}

/**
 * The line under the search that says where the next block goes: where the
 * highlighted tile goes, or at rest where a content block goes ("Adding
 * inside Hero, at the end"), the place an author expects. Following the
 * highlight names a place before the click wherever a tile goes elsewhere: a
 * layout block after a selected Section, or past a region that refuses it.
 *
 * A polite live region at rest, because it changes with every selection and
 * an assertive one would interrupt a screen reader mid-sentence each time.
 * Not while it follows the highlight: the highlighted tile's own description
 * already says where it goes, so announcing the line too would say it twice
 * on every arrow key. The block is named as Layers names it, an author's own
 * name first, so the line agrees with the tree beside it.
 *
 * While a tile is highlighted the line names it, "Heading goes inside Hero,
 * at the end", and hands that place and those words to the canvas, which
 * draws its insertion line there (`insertion-preview`).
 *
 * With a block that holds blocks selected, the line is the Inside / After
 * switch instead ({@link PlaceSwitch}), pressed where the highlighted tile
 * (or at rest, a content block) goes, or where the author flipped it. The
 * canvas line follows the same half, and the other one while Alt is held.
 *
 * Given `onEndOfPage`, the line offers "End of page" beside it while it names
 * any other place ({@link EndOfPageLink}); where it already says the end of
 * the page, it offers nothing.
 */
export function PlacementLine({
  document,
  flash,
  first,
  shown,
  groups,
  tokens,
  offers,
  switchable,
  choice,
  altHeld,
  onChoose,
  onEndOfPage,
  endOfPageChosen = false,
}: {
  document: BlockDocument;
  /** The canvas press the panel answered, while its line is highlighted. */
  flash: number | undefined;
  first: InsertionCandidate;
  shown: boolean;
  groups: readonly InsertGroup<InsertEntry>[];
  tokens: ReadonlyMap<string, string>;
  offers: ReadonlyMap<string, EntryOffer>;
  /** What the switch is drawn from, while the selection offers a choice. */
  switchable: PlaceSwitchFacts | undefined;
  /** The half the author flipped the switch to, for the next add. */
  choice: PlaceChoice | undefined;
  /** Whether Alt (Option on a Mac) is held: the next click adds to the other half. */
  altHeld: boolean;
  onChoose: (choice: PlaceChoice) => void;
  /** Sends the next block to the end of the page; no link without it. */
  onEndOfPage?: (() => void) | undefined;
  /** Whether "End of page" was chosen and holds for the next add. */
  endOfPageChosen?: boolean;
}): React.JSX.Element {
  const highlighted = useCommandHighlight();
  const entry = shown
    ? highlightedEntry(groups, tokens, highlighted)
    : undefined;
  const raw = entry === undefined ? undefined : offers.get(entry.id);
  const pressed = shownChoiceOf(raw, choice, switchable);
  const { own, lead, preview } = linePlace(
    document,
    entry,
    clickedOffer(raw, choice, switchable, altHeld)
  );
  usePublishInsertionPreview(preview);
  const named = own ?? first;
  const line =
    switchable !== undefined && pressed !== undefined ? (
      <PlaceSwitch
        document={document}
        selectedId={switchable.selectedId}
        shown={pressed}
        refusals={halfRefusals(raw, switchable)}
        status={restStatus(document, switchable, choice, first)}
        flash={flash}
        onChoose={onChoose}
      />
    ) : (
      <PlaceWords
        flash={flash}
        // Quiet while "End of page" holds: the row's own region says it, as
        // the line itself is drawn anew when it replaces the switch.
        following={entry !== undefined || endOfPageChosen}
        words={placementWords(lead, document, named)}
      />
    );
  // Read from the resting place, so the link does not come and go as the
  // highlight moves; with a selection that place is never the page's end.
  return (
    <WithEndOfPage
      line={line}
      atEnd={first.kind === "document-end"}
      onEndOfPage={onEndOfPage}
      chosenStatus={
        endOfPageChosen ? `Adding ${placeWords(document, first)}` : ""
      }
    />
  );
}

/**
 * The place line, with "End of page" beside it while it names another place,
 * given the panel's `onEndOfPage`; the line alone without it.
 */
function WithEndOfPage({
  line,
  atEnd,
  onEndOfPage,
  chosenStatus,
}: {
  line: React.JSX.Element;
  atEnd: boolean;
  onEndOfPage: (() => void) | undefined;
  /**
   * What the row's polite region says once "End of page" is chosen. The
   * region is there before the choice, so a screen reader hears it even
   * where the choice replaces the Inside / After switch, whose own region
   * goes with it.
   */
  chosenStatus: string;
}): React.JSX.Element {
  if (onEndOfPage === undefined) return line;
  return (
    <div className="nx-insert-panel__place-row">
      {line}
      {atEnd ? null : <EndOfPageLink onChoose={onEndOfPage} />}
      <span
        className="nx-sr-only"
        aria-live="polite"
        data-end-of-page-status=""
      >
        {chosenStatus}
      </span>
    </div>
  );
}

/** The place line as words, for a selection that offers no choice. */
function PlaceWords({
  flash,
  following,
  words,
}: {
  flash: number | undefined;
  /** Whether it follows a highlighted tile, which says its place itself. */
  following: boolean;
  words: React.ReactNode;
}): React.JSX.Element {
  return (
    <p
      className="nx-insert-panel__placement"
      data-flash={flash === undefined ? undefined : ""}
      aria-live={following ? "off" : "polite"}
    >
      <CornerDownRight aria-hidden="true" size={14} />
      <span>{words}</span>
    </p>
  );
}

/**
 * The highlighted tile's own place, from the offer a click takes, and the
 * line's lead. Named only where it has a place of its own: a tile refused
 * here leaves the line at the resting place, which it does not take.
 */
function linePlace(
  document: BlockDocument,
  entry: InsertEntry | undefined,
  clicked: EntryOffer | undefined
): {
  own: InsertionCandidate | undefined;
  lead: string;
  /** What the canvas draws: the tile's own place, in the line's words. */
  preview: InsertionPreview | null;
} {
  const own = entry === undefined ? undefined : clicked?.place;
  if (entry === undefined || own === undefined) {
    return { own, lead: "Adding", preview: null };
  }
  const lead = `${entry.label} goes`;
  return {
    own,
    lead,
    preview: { at: own.at, words: `${lead} ${placeWords(document, own)}` },
  };
}

/**
 * Why each half of the switch can't take the pointed tile, or, with none
 * pointed, can't take a content block.
 */
function halfRefusals(
  offer: EntryOffer | undefined,
  switchable: PlaceSwitchFacts
): Readonly<Partial<Record<PlaceChoice, string>>> {
  const alternatives = offer?.alternatives;
  if (alternatives === undefined) return switchable.refusals;
  const refusals: Partial<Record<PlaceChoice, string>> = {};
  for (const half of ["inside", "after"] as const) {
    const refusal = alternatives[half].refusal;
    if (refusal !== undefined) refusals[half] = refusal;
  }
  return refusals;
}

/**
 * What the switch's live region says: the place a content block takes at the
 * half the switch rests on (flipped, or its default). It speaks of the
 * switch's own state, never of each tile, whose description says that.
 */
function restStatus(
  document: BlockDocument,
  switchable: PlaceSwitchFacts,
  choice: PlaceChoice | undefined,
  first: InsertionCandidate
): string {
  const place = switchable.places[choice ?? switchable.rest] ?? first;
  return `Adding ${placeWords(document, place)}`;
}

/**
 * The half of the switch shown for an entry: the one the author flipped it
 * to, else the half the entry's own place is (or, with no entry or no place
 * for it, the half a content block takes at rest). Nothing while the
 * selection offers no choice.
 */
function shownChoiceOf(
  offer: EntryOffer | undefined,
  choice: PlaceChoice | undefined,
  switchable: PlaceSwitchFacts | undefined
): PlaceChoice | undefined {
  if (switchable === undefined) return undefined;
  if (choice !== undefined) return choice;
  return offer?.place === undefined
    ? switchable.rest
    : choiceOf(offer.place, switchable.selectedId);
}

/**
 * The half a click uses: with Alt (Option on a Mac) the other half from the
 * one the switch shows, else the half the author flipped it to, if any. Alt
 * changes nothing while the selection offers no choice.
 */
function clickChoice(
  pressed: PlaceChoice | undefined,
  choice: PlaceChoice | undefined,
  alt: boolean
): PlaceChoice | undefined {
  return alt && pressed !== undefined ? otherPlace(pressed) : choice;
}

/**
 * The offer a tile's click or Enter takes: at the half of the switch shown
 * for it (flipped, or the tile's own default), or with Alt (Option on a Mac)
 * at the other half. The ONE answer for where a tile lands: the add makes it,
 * the place line and the canvas line draw it, and the hover card says it, so
 * none of them can name a place another does not.
 */
export function clickedOffer(
  offer: EntryOffer | undefined,
  choice: PlaceChoice | undefined,
  switchable: PlaceSwitchFacts | undefined,
  alt: boolean
): EntryOffer | undefined {
  const pressed = shownChoiceOf(offer, choice, switchable);
  return offerFor(offer, clickChoice(pressed, choice, alt));
}

/**
 * Alt (Option on a Mac) with a tile's click or Enter: whether it is held now,
 * for the canvas line, and whether the click or Enter being chosen had it,
 * read once by the add it starts.
 *
 * The tile's click is the command primitives', which hand the add no event,
 * so the key is noted as the press arrives (a capture handler on the tile,
 * a key handler on the palette) and taken by the add that follows.
 */
export function useAltAdds(root: React.RefObject<HTMLElement | null>): {
  readonly held: boolean;
  readonly onTileClickCapture: (event: React.MouseEvent) => void;
  readonly onPaletteKeyDown: (event: React.KeyboardEvent) => void;
  readonly take: () => boolean;
} {
  const [held, setHeld] = React.useState(false);
  const next = React.useRef(false);
  React.useEffect(() => {
    const view = root.current?.ownerDocument.defaultView;
    if (view === null || view === undefined) return undefined;
    const read = (event: KeyboardEvent | PointerEvent): void => {
      setHeld(event.altKey);
    };
    // A window left with Alt down never hears it come up.
    const drop = (): void => setHeld(false);
    view.addEventListener("keydown", read);
    view.addEventListener("keyup", read);
    view.addEventListener("pointermove", read);
    view.addEventListener("blur", drop);
    return () => {
      view.removeEventListener("keydown", read);
      view.removeEventListener("keyup", read);
      view.removeEventListener("pointermove", read);
      view.removeEventListener("blur", drop);
    };
  }, [root]);
  return {
    held,
    onTileClickCapture: event => {
      next.current = event.altKey;
    },
    onPaletteKeyDown: event => {
      if (event.key === "Enter") next.current = event.altKey;
    },
    take: () => {
      const alt = next.current;
      next.current = false;
      return alt;
    },
  };
}

/**
 * Where an insert is announced: "Heading added inside Hero, at the end".
 *
 * Polite, so it waits for whatever a screen reader is saying, and hidden from
 * sight, since the block appearing selected on the canvas says it to the eye.
 * No status role: the editor's keyboard region is the one status region an
 * author's moves are read from, and this one speaks only after an insert.
 */
export function InsertAnnouncement({
  text,
  afterClose = false,
}: {
  text: string;
  /**
   * Whether the insert closes a modal dialog this region sits outside (the
   * editor's search). The dialog hides the rest of the page from a screen
   * reader while open, and the insert changes the text in the update that
   * closes it, so the text is set a moment later, once the page is
   * readable again.
   */
  afterClose?: boolean;
}): React.JSX.Element {
  const [shown, setShown] = React.useState(afterClose ? "" : text);
  React.useEffect(() => {
    if (!afterClose) return;
    const timer = setTimeout(() => setShown(text), 0);
    return () => clearTimeout(timer);
  }, [afterClose, text]);
  return (
    <p className="nx-sr-only" aria-live="polite" data-insert-announcement="">
      {afterClose ? shown : text}
    </p>
  );
}

/**
 * Start an entry's drag, when the host has a canvas to drop onto.
 *
 * A block or a component. A drag carries ONE node to a drop target, and a
 * pattern is a forest placed as a group — so there is no node to hand the
 * drag, and offering the gesture would start something that cannot finish.
 *
 * A component lands as the instance node a click writes. The canvas judges
 * a drop by the node the drag builds, resolving an instance through the
 * lookup it draws with, so the drop and the tile judge the same roots.
 *
 * An entry the click places refuse is still dragged. Its tile says where it
 * belongs ("drag this into one"), and where a drop may land is the canvas's
 * question, judged at the destination, not the panel's.
 *
 * Shared by every panel that inserts, so a row is dragged the same way
 * wherever it is offered.
 */
export function beginEntryDrag(
  event: Parameters<NonNullable<InsertPanelProps["beginInsertDrag"]>>[0],
  entry: InsertEntry,
  drag: {
    begin: InsertPanelProps["beginInsertDrag"];
    definitions: Parameters<typeof nodeForEntry>[1];
    nesting: NestingSource | undefined;
    onInserted: InsertPanelProps["onInsert"];
    /**
     * The field an Entry content block draws once placed, as a click
     * places it.
     */
    entryField?: string | undefined;
    /**
     * Why the entry cannot go anywhere in this document, which no drop can
     * change: a template's one Entry content block, already placed. Such an
     * entry is not dragged.
     */
    refusedEverywhere?: boolean;
  }
): void {
  if (drag.refusedEverywhere === true) return;
  if (entry.kind === "component") {
    drag.begin?.(event, {
      blockName: COMPONENT_INSTANCE_TYPE,
      makeNode: () => nodeForComponentEntry(entry),
      onInserted: drag.onInserted,
      // The tile's name and mark, drawn at the pointer while it aims.
      shown: { label: entry.label, icon: entry.icon },
    });
    return;
  }
  if (entry.kind !== "block") return;
  drag.begin?.(event, {
    blockName: entry.blockName,
    makeNode: () =>
      withEntryContentField(
        nodeForEntry(entry, drag.definitions, drag.nesting),
        drag.entryField
      ),
    // The same notification the click path sends, so a host cannot see one
    // kind of insert and miss the other.
    onInserted: drag.onInserted,
    // The tile's name and mark, drawn at the pointer while it aims.
    shown: { label: entry.label, icon: entry.icon },
  });
}

/**
 * What a row says before what it is, where it is drawn: why it cannot go
 * here, or where it goes when that is past the place the placement line
 * names.
 */
export function tileAside(
  offer: EntryOffer | undefined,
  document: BlockDocument
): string | undefined {
  if (offer?.refusal !== undefined) return offer.refusal;
  return offer?.climbed === true
    ? placementSentence("Goes", document, offer.place)
    : undefined;
}

/**
 * What an Add panel tile tells a screen reader before what it is: why it
 * cannot go here, or where a click puts it ("Goes inside Hero, at the
 * end."). Every tile says its place, not only those past the line's, so an
 * author arrowing through the tiles hears where each one lands.
 */
export function tileWhere(
  offer: EntryOffer | undefined,
  document: BlockDocument
): string | undefined {
  if (offer?.refusal !== undefined) return offer.refusal;
  return offer?.place === undefined
    ? undefined
    : placementSentence("Goes", document, offer.place);
}

/**
 * The keys the palette's primitives move the highlight with: the arrows,
 * Home and End, and the Ctrl bindings they also honour. A key outside these
 * leaves the panel at rest.
 */
export function movesTheHighlight(event: React.KeyboardEvent): boolean {
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return true;
  return event.ctrlKey && ["n", "j", "p", "k"].includes(event.key);
}
