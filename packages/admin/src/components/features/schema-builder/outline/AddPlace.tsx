"use client";

/**
 * Where a pointer can add a field in the outline: a target between two
 * editable rows, adding before the lower one, which shows on hover and takes
 * no room, so no row moves; and, at the end of each level, "Add field here"
 * with the hint "or type / in a row", as the board draws it.
 *
 * The places inside the tree are for a pointer, so they stay out of the
 * tree's semantics and its tab order: a keyboard adds through "/" on a row and
 * the row's menu, which reach the same places. None is offered beside or
 * inside a read-only row.
 */
import type { JSX } from "react";

import { FIELD_LIST_INDENT } from "@admin/components/field-ui/field-list-row";
import type { VisibleRow } from "@admin/lib/builder/outline/outline-model";
import { isPendingDelete } from "@admin/lib/builder/outline/pending-rows";
import { cn } from "@admin/lib/utils";

/** A row to draw, or a place to add a field. */
export type OutlineItem = { kind: "row"; row: VisibleRow } | AddPlaceItem;

export interface AddPlaceItem {
  kind: "before" | "inside";
  key: string;
  /** The row the place is before, or the container it is at the end of. */
  id: string;
  /** The container the new field goes into; null at the top level. */
  parentId: string | null;
  level: number;
  /** Named in the place's title. */
  label: string;
}

function editableContainer(row: VisibleRow): boolean {
  const { node } = row;
  return (
    node.own &&
    node.readOnly === null &&
    !isPendingDelete(node) &&
    (node.container === "group" || node.container === "repeater")
  );
}

/** The place at the end of an open, editable container. */
function insidePlace(container: VisibleRow): AddPlaceItem {
  return {
    kind: "inside",
    key: `inside:${container.node.id}`,
    id: container.node.id,
    parentId: container.node.id,
    level: container.level + 1,
    label: container.node.field.label || container.node.field.name,
  };
}

/**
 * The place before `row`, between it and the row above it in its container,
 * or null where none is offered: above the first row, inside a read-only
 * container, and beside a read-only row on either side.
 */
function beforePlace(
  row: VisibleRow,
  above: VisibleRow | undefined,
  parent: VisibleRow | undefined
): AddPlaceItem | null {
  // Nor before a deleted row: the builder no longer holds it to add beside.
  const editable =
    row.node.own && row.node.readOnly === null && !isPendingDelete(row.node);
  const parentEditable = parent ? editableContainer(parent) : true;
  if (!above || above.node.readOnly !== null || !editable || !parentEditable) {
    return null;
  }
  return {
    kind: "before",
    key: `before:${row.node.id}`,
    id: row.node.id,
    parentId: row.node.parentId,
    level: row.level,
    label: row.node.field.label || row.node.field.name,
  };
}

/**
 * The rows with the places a field can be added among them, in order. With
 * `enabled` false (a read-only entity, or while finding) only the rows.
 */
export function withAddPlaces(
  rows: readonly VisibleRow[],
  enabled: boolean
): OutlineItem[] {
  if (!enabled) return rows.map(row => ({ kind: "row", row }));
  const byId = new Map(rows.map(row => [row.node.id, row]));
  const items: OutlineItem[] = [];
  // Open editable containers, innermost last: each gets its end place once
  // the rows inside it are drawn.
  const open: VisibleRow[] = [];
  const closeTo = (level: number) => {
    while ((open[open.length - 1]?.level ?? 0) >= level && open.length > 0) {
      items.push(insidePlace(open.pop() as VisibleRow));
    }
  };
  // The row drawn last in each container: the row above the next one there.
  const lastIn = new Map<string, VisibleRow>();

  for (const row of rows) {
    closeTo(row.level);
    const container = row.node.parentId ?? "";
    const parent = row.node.parentId ? byId.get(row.node.parentId) : undefined;
    const place = beforePlace(row, lastIn.get(container), parent);
    lastIn.set(container, row);
    if (place) items.push(place);
    items.push({ kind: "row", row });
    if (!editableContainer(row)) continue;
    if (row.expanded) open.push(row);
    else if (row.node.children.length === 0) items.push(insidePlace(row));
  }
  closeTo(0);
  return items;
}

/**
 * The end of a level: "Add field here", then the hint that "/" in a row adds
 * one there too. At the top level it is a button like any other; inside a
 * container it is for a pointer only, as every place inside the tree is.
 */
export function LevelEnd({
  level,
  onAdd,
  pointerOnly = false,
  title,
  testId,
}: {
  level: number;
  onAdd: () => void;
  pointerOnly?: boolean;
  title?: string;
  testId?: string;
}): JSX.Element {
  return (
    <div
      role="none"
      aria-hidden={pointerOnly ? "true" : undefined}
      data-testid="level-end"
      className="mx-2 mt-2.5 flex items-center gap-2"
      style={{ paddingLeft: (level - 1) * FIELD_LIST_INDENT }}
    >
      <button
        type="button"
        tabIndex={pointerOnly ? -1 : undefined}
        data-testid={testId}
        title={title}
        onClick={onAdd}
        // Its dashed edge at the controls' 3:1 boundary colour: it is a
        // control, and its edge is what shows where it is.
        className="flex h-9 flex-1 items-center justify-center rounded-lg border border-dashed border-control-border bg-background text-sm font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Add field here
      </button>
      <span className="shrink-0 text-xs text-muted-foreground">
        or type{" "}
        <kbd className="rounded bg-muted px-1 font-mono text-foreground">/</kbd>{" "}
        in a row
      </span>
    </div>
  );
}

export function AddPlace({
  place,
  onAdd,
}: {
  place: AddPlaceItem;
  onAdd: (place: AddPlaceItem) => void;
}): JSX.Element {
  if (place.kind === "inside") {
    return (
      <LevelEnd
        level={place.level}
        pointerOnly
        onAdd={() => onAdd(place)}
        title={`Add a field inside ${place.label}`}
        testId={`add-inside-${place.label}`}
      />
    );
  }
  // Between two rows: a line with a "+" laid over the gap, taking no room of
  // its own, so showing it on hover or focus moves no row. It takes the
  // pointer only within the gap between the two rows' items, never over a
  // row, so a click near a row's edge still selects the row; the line and the
  // "+" drawn beyond that band take no clicks. The "+" itself takes a 24px
  // square around its dot, the smallest pointer target the admin draws, so it
  // is not missed; the dot drawn inside it stays the board's size.
  return (
    <div
      role="none"
      aria-hidden="true"
      className="relative h-0"
      style={{ marginLeft: 8 + (place.level - 1) * FIELD_LIST_INDENT + 22 }}
    >
      <button
        type="button"
        tabIndex={-1}
        data-testid={`add-before-${place.label}`}
        title={`Add a field before ${place.label}`}
        onClick={() => onAdd(place)}
        className={cn(
          "pointer-events-none absolute inset-x-2 -top-3 z-10 flex h-6 items-center opacity-0",
          "hover:opacity-100 focus-visible:opacity-100"
        )}
      >
        <span className="pointer-events-auto flex h-1 flex-1 items-center">
          <span className="h-px w-full bg-primary" />
        </span>
        <span
          data-testid={`add-before-target-${place.label}`}
          className="pointer-events-auto flex h-6 w-6 shrink-0 items-center justify-center"
        >
          <span className="flex h-3 w-3 items-center justify-center rounded-full bg-primary text-[10px] leading-none text-primary-foreground">
            +
          </span>
        </span>
        <span className="pointer-events-auto flex h-1 flex-1 items-center">
          <span className="h-px w-full bg-primary" />
        </span>
      </button>
    </div>
  );
}
