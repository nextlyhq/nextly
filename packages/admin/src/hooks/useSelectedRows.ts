"use client";

import { useCallback, useMemo, useState } from "react";

import type { DataTableSelection } from "@admin/components/ui/table/data-table";

import type { UseRowSelectionOptions } from "../types/hooks/row-selection";

import { useRowSelection } from "./useRowSelection";

/** What {@link useSelectedRows} takes besides a row selection's own limits. */
export interface UseSelectedRowsOptions<Row> extends UseRowSelectionOptions {
  /** Whether a row can be selected. A stable function; every row unless given. */
  isSelectable?: (row: Row) => boolean;
}

/** A table's selection together with the rows it holds. */
export interface UseSelectedRowsReturn<Row extends object> {
  /** Every selected row, as it read when it was selected, in the order they were. */
  selectedRows: Row[];
  /** How many rows are selected: the length of `selectedRows`. */
  selectedCount: number;
  /** The selection as the table takes it. */
  selection: DataTableSelection<Row>;
  /** Take rows out of the selection by id, as when one was deleted on its own. */
  deselect: (ids: string[]) => void;
  /** Select nothing. */
  clearSelection: () => void;
}

/**
 * A row selection that keeps the rows themselves, not only their ids.
 *
 * A selection outlives the page it was made on: a person selects on one page,
 * turns to another, or searches. A bulk action that looks its ids up among the
 * rows on screen then acts on fewer than the bar counts, and on none while the
 * rows load. Here each row is kept as it was selected, so what the bar counts,
 * what a dialog names and what the action takes are one list.
 */
export function useSelectedRows<Row extends { id: string }>(
  options: UseSelectedRowsOptions<Row> = {}
): UseSelectedRowsReturn<Row> {
  const { isSelectable, ...limits } = options;
  const {
    selectedIds,
    toggleSelection,
    selectAllOnPage,
    deselectAllOnPage,
    clearSelection: clearIds,
  } = useRowSelection(limits);
  // Every row a person toggled since the selection was last cleared. Which of
  // them are selected is `selectedIds`' to say, its limit included.
  const [toggled, setToggled] = useState<ReadonlyMap<string, Row>>(new Map());

  const remember = useCallback((rows: readonly Row[]) => {
    setToggled(known => {
      const next = new Map(known);
      for (const row of rows) next.set(row.id, row);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    clearIds();
    setToggled(new Map());
  }, [clearIds]);

  const selectedRows = useMemo(
    () =>
      selectedIds.flatMap(id => {
        const row = toggled.get(id);
        return row === undefined ? [] : [row];
      }),
    [selectedIds, toggled]
  );

  const selection = useMemo<DataTableSelection<Row>>(
    () => ({
      selectedIds,
      ...(isSelectable === undefined ? {} : { isSelectable }),
      onToggle: row => {
        remember([row]);
        toggleSelection(row.id);
      },
      onToggleAll: (rows, allSelected) => {
        remember(rows);
        const ids = rows.map(row => row.id);
        if (allSelected) deselectAllOnPage(ids);
        else selectAllOnPage(ids);
      },
    }),
    [
      selectedIds,
      isSelectable,
      remember,
      toggleSelection,
      deselectAllOnPage,
      selectAllOnPage,
    ]
  );

  return {
    selectedRows,
    selectedCount: selectedRows.length,
    selection,
    deselect: deselectAllOnPage,
    clearSelection,
  };
}
