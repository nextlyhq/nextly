"use client";

/**
 * A Design row's moves. A colour's ⋯ menu has Move up, Move down, and Move
 * to group…, which lists the site's other named groups. A type size's, a
 * spacing's, a radius's or a shadow's has Move up and Move down within its
 * own list. Its row moves with Alt+Up and Alt+Down too, and can be dragged.
 *
 * Each move writes only display fields: a colour's group and the site's
 * stored order, never a code name, a value or the site's CSS.
 *
 * @module colour-move-items
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@nextlyhq/ui";
import { ArrowDown, ArrowUp, FolderInput } from "lucide-react";
import * as React from "react";

import { DESIGN_ORDER_WORDS } from "../../glossary/editor-words";

import {
  ColourGroupHostContext,
  useColourGroupNames,
  useColourRowDrag,
  useColourRowMove,
} from "./colour-group-ui";
import {
  colourGroups,
  colourOrder,
  laidOut,
  moveColour,
  moveColourToGroup,
  placeColour,
} from "./colour-groups";
import { DesignMenuItem } from "./design-menu-item";
import {
  moveVariable,
  variableList,
  variablePlace,
} from "./tokens-studio-order";

/** Where a colour sits: whether anything is above it, or below it. */
function edgesOf(
  tokens: SiteTokenSet,
  identity: string
): { first: boolean; last: boolean; group: string | undefined } {
  const flat = colourGroups(tokens).flatMap(group =>
    group.identities.map(id => ({ id, group: group.name }))
  );
  const at = flat.findIndex(entry => entry.id === identity);
  return {
    first: at <= 0,
    last: at === -1 || at === flat.length - 1,
    group: flat[at]?.group,
  };
}

/**
 * The set with several colours moved to the end of a group, in the order the
 * site lists them, whatever order they were chosen in: one write, so one
 * Undo. A group none of them is in yet is made. A colour the site no longer
 * has is skipped, and where the order would pass what the site stores, the
 * colour that would pass it stays where it is (`placeColour`).
 */
export function moveColoursToGroup(
  tokens: SiteTokenSet,
  identities: readonly string[],
  group: string
): SiteTokenSet {
  const chosen = new Set(identities);
  return colourOrder(tokens)
    .filter(identity => chosen.has(identity))
    .reduce(
      (set, identity) => placeColour(set, identity, group, undefined),
      tokens
    );
}

/** Where a colour was before a move: its group and the colour after it. */
export interface ColourPlace {
  readonly identity: string;
  readonly group: string;
  /** The colour listed after it in its group then; none where it was last. */
  readonly before: string | undefined;
}

/**
 * What a move's Undo needs: where each moved colour was, and the groups in
 * the order they were listed, so a group the move emptied comes back in its
 * place rather than last.
 */
export interface ColourMoveRecord {
  readonly places: readonly ColourPlace[];
  readonly groups: readonly string[];
}

/** Where each of these colours is listed now, kept for a move's Undo. */
export function placesOf(
  tokens: SiteTokenSet,
  identities: readonly string[]
): ColourMoveRecord {
  const chosen = new Set(identities);
  const groups = colourGroups(tokens);
  return {
    places: groups.flatMap(group =>
      group.identities.flatMap((identity, at) =>
        chosen.has(identity)
          ? [{ identity, group: group.name, before: group.identities[at + 1] }]
          : []
      )
    ),
    groups: groups.map(group => group.name),
  };
}

/**
 * The set with moved colours put back where they were, on the set as it is
 * now, so a change made since to anything else stays. The last is put back
 * first, so each lands before the colour that followed it, which is back
 * already or never moved. A colour removed since is skipped. A group the
 * move emptied comes back after the group it followed then.
 */
export function putBack(
  tokens: SiteTokenSet,
  record: ColourMoveRecord
): SiteTokenSet {
  const placed = [...record.places]
    .reverse()
    .reduce(
      (set, place) =>
        placeColour(set, place.identity, place.group, place.before),
      tokens
    );
  // Only a group the move emptied, and this put back, is placed by the
  // record: after the group it followed then. Every other group keeps the
  // place it has now, a group renamed or moved since included.
  const now = new Set(colourGroups(tokens).map(group => group.name));
  const placedGroups = colourGroups(placed);
  const kept = placedGroups.filter(group => now.has(group.name));
  const back = placedGroups.filter(group => !now.has(group.name));
  if (back.length === 0) return placed;
  const ordered = [...kept];
  for (const group of back) {
    const at = record.groups.indexOf(group.name);
    const after = record.groups
      .slice(0, Math.max(at, 0))
      .reverse()
      .map(name => ordered.findIndex(each => each.name === name))
      .find(index => index !== -1);
    ordered.splice(after === undefined ? 0 : after + 1, 0, group);
  }
  return laidOut(placed, ordered);
}

/**
 * Move up and Move down after a line, each grayed at its end of the list
 * with the reason: the one drawing of them, for colours, values and text
 * styles alike.
 */
export function UpAndDown({
  first,
  last,
  onMove,
}: {
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
}): React.JSX.Element {
  return (
    <>
      <DropdownMenuSeparator />
      <DesignMenuItem
        icon={ArrowUp}
        reason={first ? DESIGN_ORDER_WORDS.atTop : undefined}
        onSelect={() => onMove(-1)}
      >
        {DESIGN_ORDER_WORDS.moveUp}
      </DesignMenuItem>
      <DesignMenuItem
        icon={ArrowDown}
        reason={last ? DESIGN_ORDER_WORDS.atBottom : undefined}
        onSelect={() => onMove(1)}
      >
        {DESIGN_ORDER_WORDS.moveDown}
      </DesignMenuItem>
    </>
  );
}

export function ColourMoveItems({
  row,
  tokens,
  onChange,
}: {
  row: { readonly key: string; readonly identity: string };
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
}): React.JSX.Element {
  const { identity } = row;
  const host = React.useContext(ColourGroupHostContext);
  // Each move tells the panel after, so the row keeps the focus where it is
  // drawn now, in another group as well.
  const moved = (next: SiteTokenSet): void => {
    onChange(next);
    host?.onMoved?.(row, next);
  };
  const { first, last, group } = edgesOf(tokens, identity);
  // The groups there are, and any new one no colour is in yet.
  const named = useColourGroupNames();
  const others = (
    named.length > 0
      ? named
      : colourGroups(tokens).map(candidate => candidate.name)
  ).filter(name => name !== group);
  return (
    <>
      <UpAndDown
        first={first}
        last={last}
        onMove={by => moved(moveColour(tokens, identity, by))}
      />
      {others.length === 0 ? null : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="nx-vars__menu-item">
            <FolderInput
              aria-hidden="true"
              size={14}
              className="nx-vars__menu-icon"
            />
            <span className="nx-vars__menu-words">
              {DESIGN_ORDER_WORDS.moveToGroup}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="nx-vars__menu">
            {others.map(name => (
              <DropdownMenuItem
                key={name}
                onSelect={() =>
                  moved(moveColourToGroup(tokens, identity, name))
                }
              >
                {name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
}

/* ------------------------------------------------- values other than colours */

/**
 * What the rows of one Design view share for moving values: which value is
 * being dragged, and what the panel does after a move, which keeps the
 * moved row focused where it is drawn now.
 */
export interface ValueOrderHost {
  /** The set the view shows, and its write for a drop on a list's heading. */
  readonly tokens: SiteTokenSet;
  readonly commit: (next: SiteTokenSet) => void;
  readonly dragging: string | null;
  readonly setDragging: (identity: string | null) => void;
  readonly onMoved: (key: string) => void;
}

export const ValueOrderContext: React.Context<ValueOrderHost | undefined> =
  React.createContext<ValueOrderHost | undefined>(undefined);

/** Whether a row is a colour, which moves by its own rules. */
function isColourRow(row: { readonly kind: string }): boolean {
  return row.kind === "color";
}

/**
 * A value's moves in its ⋯ menu: Move up and Move down within its own list,
 * grayed at either end. Nothing for a colour, which has its own.
 */
export function ValueMoveItems({
  row,
  tokens,
  onChange,
}: {
  row: {
    readonly key: string;
    readonly identity: string;
    readonly kind: string;
  };
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
}): React.JSX.Element | null {
  const move = useValueRowMove(row, tokens, onChange);
  if (move === undefined) return null;
  const { first, last } = variablePlace(tokens, row.identity);
  return <UpAndDown first={first} last={last} onMove={move} />;
}

/**
 * A value's move one place up or down its list, by its menu or by Alt+Up
 * and Alt+Down; `undefined` for a colour. A move past either end changes
 * nothing. The panel is told after, so the row keeps the focus.
 */
function useValueRowMove(
  row: {
    readonly key: string;
    readonly identity: string;
    readonly kind: string;
  },
  tokens: SiteTokenSet,
  onChange: (tokens: SiteTokenSet) => void
): ((by: -1 | 1) => void) | undefined {
  const host = React.useContext(ValueOrderContext);
  if (isColourRow(row)) return undefined;
  return by => {
    const next = moveVariable(tokens, row.identity, { by });
    if (next === undefined) return;
    onChange(next);
    host?.onMoved(row.key);
  };
}

/** Where a drop sends a dragged value: before a row of its list, or last. */
function landValue(
  tokens: SiteTokenSet,
  onChange: (tokens: SiteTokenSet) => void,
  dragged: string,
  before: string | undefined,
  /** The list dropped on, by identity: a drop on another list does nothing. */
  list: readonly string[]
): void {
  if (!list.includes(dragged)) return;
  const next = moveVariable(tokens, dragged, { before });
  if (next !== undefined) onChange(next);
}

/**
 * A row that can be picked up and dragged, by id: one drawing of a drag's
 * start for Design's values and text styles.
 */
export function dragHandle(
  id: string,
  setDragging: (id: string | null) => void
): Pick<
  React.HTMLAttributes<HTMLElement>,
  "draggable" | "onDragStart" | "onDragEnd"
> {
  return {
    draggable: true,
    onDragStart: event => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
      setDragging(id);
    },
    onDragEnd: () => setDragging(null),
  };
}

/**
 * A place a dragged row can be dropped on: `land` is told what was dragged.
 * `own` keeps the drop from reaching a place around this one as well.
 */
export function dropPlace(
  dragging: string | null,
  setDragging: (id: string | null) => void,
  land: (dragged: string) => void,
  own = false
): Pick<React.HTMLAttributes<HTMLElement>, "onDragOver" | "onDrop"> {
  return {
    onDragOver: event => {
      if (dragging === null) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    },
    onDrop: event => {
      event.preventDefault();
      if (own) event.stopPropagation();
      setDragging(null);
      if (dragging !== null) land(dragging);
    },
  };
}

/**
 * A value row's drag: it can be picked up, and a value of its own list
 * dropped on it lands before it. Nothing for a colour, which has its own,
 * or where the row cannot change.
 */
function useValueRowDrag(
  row: { readonly identity: string; readonly kind: string },
  tokens: SiteTokenSet,
  onChange: (tokens: SiteTokenSet) => void,
  changing: boolean
): React.LiHTMLAttributes<HTMLLIElement> {
  const host = React.useContext(ValueOrderContext);
  if (host === undefined || !changing || isColourRow(row)) return {};
  const { identity } = row;
  return {
    ...dragHandle(identity, host.setDragging),
    ...dropPlace(
      host.dragging,
      host.setDragging,
      dragged =>
        landValue(
          tokens,
          onChange,
          dragged,
          identity,
          variableList(tokens, identity)
        ),
      true
    ),
  };
}

/**
 * A row's moves, by its kind: Alt+Up and Alt+Down, and its drag, a colour's
 * in the colour order, any other value's within its own list.
 */
export function useRowMoves(
  row: {
    readonly key: string;
    readonly identity: string;
    readonly kind: string;
  },
  tokens: SiteTokenSet,
  onChange: (tokens: SiteTokenSet) => void,
  changing: boolean
): {
  move: ((by: -1 | 1) => void) | undefined;
  drag: React.LiHTMLAttributes<HTMLLIElement>;
} {
  const colourMove = useColourRowMove(row, tokens, onChange);
  const valueMove = useValueRowMove(row, tokens, onChange);
  const colourDrag = useColourRowDrag(row);
  const valueDrag = useValueRowDrag(row, tokens, onChange, changing);
  return isColourRow(row)
    ? { move: colourMove, drag: colourDrag }
    : { move: valueMove, drag: valueDrag };
}

/**
 * A list heading's drop: a value of that list dropped on it goes to its
 * end. `list` is what the list shows, by identity.
 */
export function useValueListDrop(
  list: readonly string[],
  changing: boolean
): React.HTMLAttributes<HTMLDivElement> {
  const host = React.useContext(ValueOrderContext);
  if (host === undefined || !changing || list.length === 0) return {};
  return dropPlace(host.dragging, host.setDragging, dragged =>
    landValue(host.tokens, host.commit, dragged, undefined, list)
  );
}
