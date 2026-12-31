"use client";

/**
 * The top of the inspector: which block this is, before anything it holds.
 *
 * Its icon, its type and the author's own label for it, a one-line description
 * from its definition (on a line under the name, or behind an ⓘ beside it
 * where the panel's head is kept to one line), and a line for each lock that
 * holds it. The panel's own tools end the head (its search, handed in), and
 * one "⋯" menu holds Rename, Lock or Unlock, the block verbs and the panel's
 * own items (handed in), so housekeeping never takes the place at the top of
 * the panel that says what is selected.
 *
 * **Rename** is in the menu and on a double-click of the title. The label is
 * stored on the node as `name` and shown in Layers and here; visitors never
 * see it. One rename is one entry in the history.
 *
 * **A block inside another it belongs to** says so: a picture in a gallery
 * reads "Picture 2 · in Team photos", with "← Back to the gallery" under it,
 * which selects the gallery.
 *
 * **Two kinds of lock, said apart.** The block's own Layers lock is an edit of
 * the page, so the menu offers Unlock to anyone editing it. A lock set by the
 * block this one sits in is the containing block's own rule, written in code,
 * so the card says what it fixes and who sets it, and offers no Unlock.
 *
 * @module block-card
 */

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from "@nextlyhq/ui";
import * as React from "react";

import { useLightTextWarning } from "../canvas/hovered-block";
import { useAskedSharedVerbs } from "../canvas/selection-offer";
import type { ToolbarActionId } from "../canvas/toolbar-actions";
import { LIGHT_TEXT_WORDS, PANEL_TOP_WORDS } from "../glossary/editor-words";
import { PanelInfo } from "../panels/panel-help";
import { BlockIconMark } from "../shared/block-icon";
import type { SharedBlockVerbs } from "../shell/keyboard-actions";

import { layersLockChangeable, type BlockLockStatus } from "./inspector";

/**
 * The block verbs the card's menu runs, handed in by the host: the SAME verbs
 * and verdicts the toolbar, the context menu and the palette use, rather than
 * a second implementation here. A menu that decided for itself whether Delete
 * was allowed is how one surface comes to offer a verb another refuses.
 */
export type CardVerbs = SharedBlockVerbs;

/** The verbs from the shared set that the card's menu offers, in order. */
const CARD_VERBS: readonly ToolbarActionId[] = [
  "duplicate",
  "save-as-shared-style",
  "turn-into-component",
  "detach-component",
  "duplicate-component",
  "delete",
];

export interface BlockCardProps {
  /** The block's icon concept, if it names one. */
  readonly icon: string | undefined;
  /** What the block is: "Heading", "Image". */
  readonly type: string;
  /** The author's own label for this block, empty when there is none. */
  readonly name: string;
  /** One line about the block, from its definition. */
  readonly description: string;
  /** Which locks hold it. */
  readonly lock: BlockLockStatus;
  /** Store a new label, or remove it with an empty one. Omitted withholds Rename. */
  readonly onRename?: ((name: string) => void) | undefined;
  /** Set or lift the Layers lock. Omitted withholds Lock and Unlock. */
  readonly onLock?: ((locked: boolean) => void) | undefined;
  /**
   * Why Lock and Unlock are held here, when they are: shown disabled with
   * this reason rather than left out, so the menu says why.
   */
  readonly lockHeld?: string | undefined;
  /** The shared block verbs, when the host supplies them. */
  readonly verbs?: CardVerbs | undefined;
  /** The id the lock reason takes, so held controls can point at it. */
  readonly reasonId?: string | undefined;
  /**
   * The block it belongs to, where it sits in one that names its children
   * (a picture in a gallery): the title it reads by while it has no name of
   * its own, the words after it, and the way back to the block it is in.
   */
  readonly placedIn?: PlacedIn | undefined;
  /**
   * The region of the page's layout the block is in, while that region is
   * edited in place ("Site header"): the title then reads "Navigation · in
   * Site header", so the author always sees which document they are editing.
   */
  readonly inRegion?: string | undefined;
  /**
   * Set to keep the description behind an ⓘ beside the name ("About this
   * block") rather than on a line under it, so the head is one line.
   */
  readonly descriptionAsHelp?: boolean;
  /** The panel's tools at the end of the head, before "⋯": its search. */
  readonly tools?: React.ReactNode;
  /** The panel's own items, after the block's in its "⋯" menu. */
  readonly panelItems?: React.ReactNode;
}

/** A block named by where it sits, and the way back to what it sits in. */
export interface PlacedIn {
  /** Its title while unnamed: "Picture 2". */
  readonly title: string;
  /** What follows the title: "in Team photos". */
  readonly within: string;
  /** The button's words: "← Back to the gallery". */
  readonly backLabel: string;
  readonly onBack: () => void;
}

export function BlockCard({
  icon,
  type,
  name,
  description,
  lock,
  onRename,
  onLock,
  lockHeld,
  verbs,
  reasonId,
  placedIn,
  descriptionAsHelp,
  tools,
  panelItems,
  // Where it is while a region is edited in place, which only the title reads.
  ...where
}: BlockCardProps): React.JSX.Element {
  const [renaming, setRenaming] = React.useState(false);
  const reading = readingOf(name, type, placedIn, where.inRegion);
  // Rename, from the title's double-click and from the menu alike.
  const startRename =
    onRename === undefined ? undefined : () => setRenaming(true);
  return (
    <div className="nx-block-card" data-block-card="">
      <div className="nx-block-card__head">
        {/* The block's mark on a tile, as the design draws it, so the card
            reads as the block's own header rather than one more row. */}
        <span className="nx-block-card__icon">
          <BlockIconMark icon={icon} size={16} />
        </span>
        <div className={cardTextClass(descriptionAsHelp)}>
          {renaming && onRename !== undefined ? (
            <RenameField
              name={name}
              onDone={next => {
                setRenaming(false);
                if (next !== undefined && next !== name) onRename(next);
              }}
            />
          ) : (
            <CardTitle reading={reading} type={type} onRename={startRename} />
          )}
          <CardDescription text={description} asHelp={descriptionAsHelp} />
        </div>
        {tools}
        <CardMenu
          title={reading.own === "" ? type : reading.own}
          locked={lock.layers}
          onRename={startRename}
          onLock={onLock}
          lockHeld={lockHeld}
          verbs={verbs}
          panelItems={panelItems}
        />
      </div>
      {/* Under the head, so the title still says first what is selected. */}
      {placedIn === undefined ? null : <BackButton placedIn={placedIn} />}
      <LockLines lock={lock} reasonId={reasonId} />
      <ContrastWarningLine />
    </div>
  );
}

/**
 * The contrast warning, while the canvas offers "Use light text" for this
 * block: the canvas offers it only while the block is the one selected, which
 * is the block this card is for. In words, as the lock lines are.
 */
function ContrastWarningLine(): React.JSX.Element | null {
  const warned = useLightTextWarning();
  if (warned === null) return null;
  return (
    <ul className="nx-block-card__status">
      <li data-contrast-warning={warned}>{LIGHT_TEXT_WORDS.warning}</li>
    </ul>
  );
}

/** What a card's title reads: the block's own words, and what follows. */
interface TitleReading {
  /** Its name, else where it sits ("Picture 2"), else empty. */
  readonly own: string;
  /** What follows it: its type, or where it sits ("in Team photos"). */
  readonly after: string;
}

/**
 * The block's own name, else where it sits, else nothing but its type. In a
 * region edited in place, its name or its type, then the region it is in.
 */
function readingOf(
  name: string,
  type: string,
  placedIn: PlacedIn | undefined,
  inRegion: string | undefined
): TitleReading {
  if (placedIn === undefined && inRegion !== undefined) {
    return { own: name === "" ? type : name, after: `in ${inRegion}` };
  }
  return {
    own: name === "" ? (placedIn?.title ?? "") : name,
    after: placedIn === undefined ? type : placedIn.within,
  };
}

/** The title: its type alone, or its own words and what follows them. */
function CardTitle({
  reading,
  type,
  onRename,
}: {
  reading: TitleReading;
  type: string;
  onRename: (() => void) | undefined;
}): React.JSX.Element {
  const { own, after } = reading;
  return (
    <h2
      className="nx-block-card__title"
      // Cut short on screen like the description, so the whole name is in
      // its tooltip for a pointer.
      title={wholeTitle(own, type, after)}
      onDoubleClick={onRename}
    >
      {own === "" ? (
        type
      ) : (
        <>
          {own}
          <span className="nx-block-card__type"> · {after}</span>
        </>
      )}
    </h2>
  );
}

/** The way back to the block this one sits in. */
function BackButton({ placedIn }: { placedIn: PlacedIn }): React.JSX.Element {
  return (
    <button
      type="button"
      className="nx-block-card__back"
      onClick={placedIn.onBack}
    >
      {placedIn.backLabel}
    </button>
  );
}

/**
 * The label field, in place of the title while renaming.
 *
 * Committed on Enter and on blur, and dropped on Escape. `onDone` answers the
 * new label, or `undefined` when the author backed out.
 */
function RenameField({
  name,
  onDone,
}: {
  name: string;
  onDone: (next: string | undefined) => void;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(name);
  const id = React.useId();
  const hintId = `${id}-hint`;
  // Escape blurs the field on its way out; without this the blur would then
  // commit the draft the author just backed out of.
  const cancelled = React.useRef(false);
  return (
    <div className="nx-block-card__rename">
      <label className="nx-sr-only" htmlFor={id}>
        Label
      </label>
      <Input
        id={id}
        value={draft}
        autoFocus
        placeholder="Label"
        aria-describedby={hintId}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => onDone(cancelled.current ? undefined : draft.trim())}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancelled.current = true;
            event.currentTarget.blur();
          }
        }}
      />
      <p id={hintId} className="nx-block-card__hint">
        Shown in Layers. Visitors never see it.
      </p>
    </div>
  );
}

/**
 * The card's "⋯" menu: Rename, Lock or Unlock, then the shared block verbs,
 * then the panel's own items after a separator.
 */
function CardMenu({
  title,
  locked,
  onRename,
  onLock,
  lockHeld,
  verbs,
  panelItems,
}: {
  title: string;
  locked: boolean;
  onRename: (() => void) | undefined;
  onLock: ((locked: boolean) => void) | undefined;
  lockHeld: string | undefined;
  verbs: CardVerbs | undefined;
  panelItems: React.ReactNode;
}): React.JSX.Element | null {
  const offered = (verbs?.actions ?? []).filter(action =>
    CARD_VERBS.includes(action.id)
  );
  /* Set when Rename is chosen, and acted on once the menu has closed. */
  const renameNext = React.useRef(false);
  const ownItems = hasOwnItems(onRename, onLock, offered);
  if (!ownItems && panelItems === undefined) return null;
  // With the panel's items below, every item takes the column "Show CSS
  // names" keeps for its check mark, so all the menu's words start at one
  // edge.
  const inset = panelItems !== undefined;
  return (
    // Not modal: a modal menu marks the editor around it aria-hidden while
    // its controls stay focusable (axe: aria-hidden-focus).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="nx-block-card__menu"
          aria-label={`Actions for ${title}`}
        >
          <span aria-hidden="true">⋯</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={event => {
          if (!renameNext.current) return;
          renameNext.current = false;
          // Opened only now, once the menu has gone: a field mounted while it
          // was closing lost its focus to the trigger the menu hands focus
          // back to, and its blur ended the rename as it began.
          event.preventDefault();
          onRename?.();
        }}
      >
        {onRename === undefined ? null : (
          <DropdownMenuItem
            inset={inset}
            onSelect={() => {
              renameNext.current = true;
            }}
          >
            Rename
          </DropdownMenuItem>
        )}
        {onLock === undefined ? null : (
          <MenuItem
            label={locked ? "Unlock" : "Lock"}
            reason={lockHeld}
            inset={inset}
            onSelect={() => onLock(!locked)}
          />
        )}
        <VerbItems offered={offered} verbs={verbs} inset={inset} />
        <PanelItems items={panelItems} separated={ownItems} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether the card's menu has items of the block's own. */
function hasOwnItems(
  onRename: (() => void) | undefined,
  onLock: ((locked: boolean) => void) | undefined,
  offered: CardVerbs["actions"]
): boolean {
  return onRename !== undefined || onLock !== undefined || offered.length > 0;
}

/** The panel's items, closing the menu after a separator from the block's. */
function PanelItems({
  items,
  separated,
}: {
  items: React.ReactNode;
  separated: boolean;
}): React.JSX.Element | null {
  if (items === undefined) return null;
  return (
    <>
      {separated ? <DropdownMenuSeparator /> : null}
      {items}
    </>
  );
}

/**
 * The shared block verbs in the card's menu, after a separator, as the locks
 * answer them: drawn only while the menu is open, so the locks are asked when
 * it opens.
 */
function VerbItems({
  offered,
  verbs,
  inset,
}: {
  offered: CardVerbs["actions"];
  verbs: CardVerbs | undefined;
  inset: boolean;
}): React.JSX.Element | null {
  const all = useAskedSharedVerbs(verbs);
  if (offered.length === 0 || verbs === undefined) return null;
  const asked = all.filter(action =>
    offered.some(each => each.id === action.id)
  );
  return (
    <>
      <DropdownMenuSeparator />
      {asked.map(action => (
        <MenuItem
          key={action.id}
          label={action.label}
          reason={action.enabled ? undefined : (action.reason ?? "")}
          inset={inset}
          onSelect={() => verbs?.run(action.id)}
        />
      ))}
    </>
  );
}

/**
 * One item of the card's menu, held with its reason when it may not run.
 *
 * The reason is visible text rather than a tooltip, as the context menu does:
 * a disabled menu item takes no pointer and no keyboard focus, so a tooltip
 * there would reach nobody. An empty reason holds the item and says nothing.
 */
function MenuItem({
  label,
  reason,
  inset = false,
  onSelect,
}: {
  label: string;
  /** Why it is held, or `undefined` while it may run. */
  reason: string | undefined;
  /** Set to start its words at the check-mark column of a checkbox item. */
  inset?: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <DropdownMenuItem
      disabled={reason !== undefined}
      inset={inset}
      onSelect={onSelect}
    >
      {label}
      {reason === undefined || reason === "" ? null : (
        <span className="nx-block-card__reason"> — {reason}</span>
      )}
    </DropdownMenuItem>
  );
}

/** The name's box: a column over a description line, or one line with the ⓘ. */
function cardTextClass(descriptionAsHelp: boolean | undefined): string {
  return descriptionAsHelp === true
    ? "nx-block-card__text nx-block-card__text--one-line"
    : "nx-block-card__text";
}

/**
 * The block's one-line description: on a line under the name, cut short on
 * screen with the whole sentence in the element (where a screen reader reads
 * it) and in its title (for a pointer); or, as help rather than a line of
 * the head, behind the ⓘ beside the name, as every panel's background is.
 */
function CardDescription({
  text,
  asHelp,
}: {
  text: string;
  asHelp: boolean | undefined;
}): React.JSX.Element | null {
  if (text === "") return null;
  if (asHelp === true) {
    return (
      <PanelInfo help={{ about: PANEL_TOP_WORDS.aboutBlock, info: text }} />
    );
  }
  return (
    <p className="nx-block-card__description" title={text}>
      {text}
    </p>
  );
}

/** The card's title as one line: its own words and what follows, or the type. */
function wholeTitle(own: string, type: string, after: string): string {
  return own === "" ? type : `${own} · ${after}`;
}

/**
 * One line per lock that holds the block, each saying what it fixes and where
 * it is lifted. Words, never a colour or an icon alone.
 */
function LockLines({
  lock,
  reasonId,
}: {
  lock: BlockLockStatus;
  /** The id the reason a held control points at takes. */
  reasonId?: string | undefined;
}): React.JSX.Element | null {
  const inherited = lock.layers ? undefined : lock.inheritedFrom;
  // The reason held controls point at: the Layers lock when it holds, its own
  // or one around it, which holds everything, and otherwise the slot's.
  const layersHold = lock.layers || inherited !== undefined;
  if (!layersHold && lock.slot === undefined) return null;
  const [layersId, slotId] = layersHold
    ? [reasonId, undefined]
    : [undefined, reasonId];
  return (
    <ul className="nx-block-card__status">
      {lock.layers ? <OwnLockLine lock={lock} reasonId={layersId} /> : null}
      {inherited === undefined ? null : (
        <InheritedLockLine holder={inherited} reasonId={layersId} />
      )}
      {lock.slot === undefined ? null : (
        <li data-lock={lock.slot.lock}>
          {/* Its own element, so the sentence a held control points at is
              exactly the reason. */}
          <span id={slotId}>{lock.slot.reason}</span> That block sets it itself,
          so it can&apos;t be unlocked here.
        </li>
      )}
    </ul>
  );
}

/** The line for a block locked in Layers itself, and where it is lifted. */
function OwnLockLine({
  lock,
  reasonId,
}: {
  lock: BlockLockStatus;
  reasonId: string | undefined;
}): React.JSX.Element {
  return (
    <li data-lock="layers">
      <span id={reasonId}>
        <strong>Locked</strong>: it can&apos;t be moved, deleted or edited.
      </span>
      {layersLockChangeable(lock) ? " Unlock it from the block's menu." : null}
    </li>
  );
}

/**
 * The line for a block inside one locked in Layers, which is locked with it:
 * the sentence names the block that holds the lock, where it is lifted.
 */
function InheritedLockLine({
  holder,
  reasonId,
}: {
  holder: string;
  reasonId: string | undefined;
}): React.JSX.Element {
  return (
    <li data-lock="layers-inherited">
      <span id={reasonId}>
        <strong>Locked by {holder}</strong>: this block is inside it, so it
        can&apos;t be moved, deleted or edited.
      </span>{" "}
      Unlock {holder} to change it.
    </li>
  );
}

/**
 * The card for several selected blocks: how many, and a menu with the one
 * control well defined across a set, the lock.
 */
export function SelectionCard({
  count,
  lock,
  unlocking,
  held,
  onLock,
}: {
  count: number;
  /** The lock across the set; `mixed` when some are locked. */
  lock: "locked" | "unlocked" | "mixed";
  /** Whether the menu unlocks rather than locks. */
  unlocking: boolean;
  /** How many of them sit where their own lock can't change here. */
  held: number;
  /** Lock or unlock the blocks it may change; omitted when there are none. */
  onLock: (() => void) | undefined;
}): React.JSX.Element {
  const title = `${count} blocks`;
  const verb = unlocking ? "Unlock" : "Lock";
  return (
    <div className="nx-block-card" data-block-card="many">
      <div className="nx-block-card__head">
        <h2 className="nx-block-card__title">{title}</h2>
        {/* Not modal, as the single block's card menu above. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="nx-block-card__menu"
              aria-label={`Actions for ${title}`}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <MenuItem
              // "the others" only while some can change and some can't.
              label={
                held === 0 || held === count
                  ? `${verb} all`
                  : `${verb} the others`
              }
              reason={onLock === undefined ? SELECTION_LOCK_HELD : undefined}
              onSelect={() => onLock?.()}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SelectionLockLines lock={lock} held={held} count={count} />
    </div>
  );
}

/** Why the selection's lock item is held: no block in it may change its lock. */
const SELECTION_LOCK_HELD = "The part each sits in fixes this.";

/** The selection's lock state, and how many have their lock fixed by an area. */
function SelectionLockLines({
  lock,
  held,
  count,
}: {
  lock: "locked" | "unlocked" | "mixed";
  held: number;
  count: number;
}): React.JSX.Element | null {
  if (lock === "unlocked" && held === 0) return null;
  return (
    <ul className="nx-block-card__status">
      {lock === "unlocked" ? null : (
        <li data-lock={lock}>
          {lock === "locked"
            ? "All of them are locked."
            : "Some of them are locked."}
        </li>
      )}
      {held === 0 ? null : <li data-lock="held">{heldWords(held, count)}</li>}
    </ul>
  );
}

/** The held line, in words that agree with how many it is about. */
function heldWords(held: number, count: number): string {
  if (held === count) {
    return "Each sits in a part that fixes its lock, so none can be locked or unlocked here.";
  }
  return held === 1
    ? "1 of them sits in a part that fixes its lock, so it can't be locked or unlocked here."
    : `${held} of them sit in parts that fix their lock, so they can't be locked or unlocked here.`;
}
