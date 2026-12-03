"use client";

/**
 * The tree itself: the rows to draw, with the places a field can be added
 * among them, inside the drag context. Every row makes way while a field is
 * dragged, since a field may be dropped beside any of them; where it may go
 * is the move rule's to say.
 */
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { FocusEvent, JSX, KeyboardEvent } from "react";
import { useId, useMemo } from "react";

import type { BuilderFieldError } from "@admin/lib/builder/field-validators";
import type { FieldInsertPosition } from "@admin/lib/builder/insert-field";
import {
  isFieldGroupOwnRow,
  type OutlineNode,
  type VisibleRow,
} from "@admin/lib/builder/outline/outline-model";
import { isPendingDelete } from "@admin/lib/builder/outline/pending-rows";

import { AddPlace, withAddPlaces, type AddPlaceItem } from "./AddPlace";
import type { OutlineActions } from "./outline-types";
import { OutlineRow } from "./OutlineRow";
import { menuMoveRefusal } from "./OutlineRowMenu";
import { offersAddBeside } from "./useOutlineActions";

/** Where a pointer's add place puts the new field. */
function positionOf(place: AddPlaceItem): FieldInsertPosition {
  if (place.kind === "inside") return { parentFieldId: place.id };
  return {
    ...(place.parentId ? { parentFieldId: place.parentId } : {}),
    beforeFieldId: place.id,
  };
}

export function OutlineTree({
  rows,
  addable,
  finding,
  typeLabel,
  errors,
  selectedId,
  tabStopId,
  menuFor,
  actions,
  registerRow,
  onToggle,
  onAddAt,
  onKeyDown,
  onFocus,
  movesDescribedBy,
}: {
  rows: readonly VisibleRow[];
  /** Whether the places a field can be added are offered. */
  addable: boolean;
  finding: boolean;
  typeLabel: (type: string) => string;
  errors: ReadonlyMap<string, BuilderFieldError>;
  selectedId: string | null;
  tabStopId: string | null;
  menuFor: string | null;
  actions: OutlineActions;
  registerRow: (id: string, element: HTMLElement | null) => void;
  onToggle: (path: string) => void;
  onAddAt: (position: FieldInsertPosition) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
  /** The element naming the keys that move a field. */
  movesDescribedBy: string;
}): JSX.Element {
  const ids = useMemo(() => rows.map(row => row.node.id), [rows]);
  // What the keys that add and that open a row's actions do, said once and
  // named by each row's description beside its move keys.
  const addKeysId = useId();
  const menuKeysId = useId();

  return (
    <>
      <p id={addKeysId} hidden>
        / adds a field below it.
      </p>
      <p id={menuKeysId} hidden>
        Shift+F10 or the menu key opens its actions.
      </p>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div
          role="tree"
          aria-label="Fields"
          onKeyDown={onKeyDown}
          onFocus={onFocus}
          // No spacing of the tree's own: each row keeps the board's pitch
          // (a 40 px row, 46 px from one row's top to the next), and the place
          // between two rows takes no room.
        >
          {withAddPlaces(rows, addable).map(item => {
            if (item.kind !== "row") {
              return (
                <AddPlace
                  key={item.key}
                  place={item}
                  onAdd={place => onAddAt(positionOf(place))}
                />
              );
            }
            const { node } = item.row;
            return (
              <OutlineRow
                key={node.id}
                row={item.row}
                typeName={node.typeName ?? typeLabel(node.field.type)}
                error={errors.get(node.id)?.message}
                selected={node.id === selectedId}
                tabStop={node.id === tabStopId}
                draggable={
                  !finding &&
                  !isPendingDelete(node) &&
                  // A field group's own field is dragged too, so a person who tries learns why it
                  // stays: the move rule refuses it for the field group's sake.
                  ((node.own && node.readOnly === null) ||
                    isFieldGroupOwnRow(node))
                }
                movesDescribedBy={movesDescribedBy}
                {...rowKeysDescribedBy(node, addKeysId, menuKeysId)}
                onSelect={actions.select}
                onToggle={onToggle}
                registerRow={registerRow}
                menuOpen={menuFor === node.id}
                // Judged here, where each change to what the rule reads redraws the tree: the row
                // itself is memoized, and its menu would keep what it said when it opened.
                menuMoveRefusal={
                  menuFor === node.id
                    ? menuMoveRefusal(node, actions)
                    : undefined
                }
                actions={actions}
              />
            );
          })}
        </div>
      </SortableContext>
    </>
  );
}

/**
 * What a row's description names besides its move keys: "/", where it adds a
 * field below (`offersAddBeside`), and the keys that open its actions, where
 * it has a menu (a row marked for delete has none until it is back).
 */
function rowKeysDescribedBy(
  node: OutlineNode,
  addKeysId: string,
  menuKeysId: string
): { addDescribedBy?: string; menuDescribedBy?: string } {
  return {
    addDescribedBy: offersAddBeside(node) ? addKeysId : undefined,
    menuDescribedBy: isPendingDelete(node) ? undefined : menuKeysId,
  };
}
