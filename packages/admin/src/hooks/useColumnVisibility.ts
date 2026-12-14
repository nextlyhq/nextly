"use client";

/**
 * Column Visibility Hook
 *
 * React hook for managing column visibility with localStorage persistence.
 * Its state has the shape of TanStack Table's column visibility.
 *
 * @module hooks/useColumnVisibility
 * @since 1.0.0
 */

import { useState, useEffect, useCallback, useMemo, useRef } from "react";

import {
  recallPreference,
  rememberPreference,
} from "@admin/lib/device-memory/device-memory";

/**
 * Which columns are shown, by column id: `false` hides one, and a column not
 * named is shown. The shape TanStack Table calls `VisibilityState`, stated
 * here so the hook needs no table library for one type.
 */
type VisibilityState = Record<string, boolean>;

// ============================================================================
// Constants
// ============================================================================

/**
 * LocalStorage key prefix for column visibility settings.
 * Format: `nextly-column-visibility-{collectionSlug}`
 */
const STORAGE_KEY_PREFIX = "nextly-column-visibility-";

// ============================================================================
// Types
// ============================================================================

/**
 * Options for the useColumnVisibility hook.
 */
export interface UseColumnVisibilityOptions {
  /** The collection slug to persist visibility for */
  collectionSlug: string;
  /** All available column IDs in the table */
  availableColumns: string[];
  /** Default visible columns (from collection config or all columns) */
  defaultVisible?: string[];
}

/**
 * Return type of the useColumnVisibility hook.
 */
export interface UseColumnVisibilityReturn {
  /** Current column visibility state for TanStack Table */
  columnVisibility: VisibilityState;
  /** Callback for TanStack Table's onColumnVisibilityChange */
  onColumnVisibilityChange: (
    updaterOrValue:
      | VisibilityState
      | ((prev: VisibilityState) => VisibilityState)
  ) => void;
  /** Array of currently visible column IDs */
  visibleColumns: string[];
  /** Toggle a specific column's visibility */
  toggleColumn: (columnId: string) => void;
  /** Show a specific column */
  showColumn: (columnId: string) => void;
  /** Hide a specific column */
  hideColumn: (columnId: string) => void;
  /** Set visible columns to a specific array */
  setColumns: (columnIds: string[]) => void;
  /** Reset to default visibility */
  resetToDefault: () => void;
  /** Check if a column is currently visible */
  isColumnVisible: (columnId: string) => boolean;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Convert array of visible column IDs to TanStack Table VisibilityState.
 * VisibilityState is an object where keys are column IDs and values are booleans.
 * By default, all columns are visible, so we only need to set hidden columns to false.
 */
function toVisibilityState(
  visibleColumns: string[],
  allColumns: string[]
): VisibilityState {
  const state: VisibilityState = {};
  for (const col of allColumns) {
    // Only set false for hidden columns (TanStack defaults to true)
    if (!visibleColumns.includes(col)) {
      state[col] = false;
    }
  }
  return state;
}

/**
 * Convert TanStack Table VisibilityState to array of visible column IDs.
 */
function toVisibleColumns(
  state: VisibilityState,
  allColumns: string[]
): string[] {
  return allColumns.filter(col => state[col] !== false);
}

/**
 * Get the storage key for a collection's column visibility.
 */
function getStorageKey(collectionSlug: string): string {
  return `${STORAGE_KEY_PREFIX}${collectionSlug}`;
}

/**
 * Simple hash of default columns for staleness detection.
 * When the code changes default columns, stored preferences are invalidated.
 */
function hashDefaults(defaults: string[]): string {
  return defaults.slice().sort().join(",");
}

/**
 * Load visibility state from localStorage.
 * Returns null if nothing stored, stale, or on error.
 *
 * Stores both the visible columns and a hash of the defaults they were
 * based on. When defaults change (e.g., "title" added), the stale stored
 * state is discarded so users get the updated defaults.
 */
function loadFromStorage(
  collectionSlug: string,
  availableColumns: string[],
  defaultColumns?: string[]
): string[] | null {
  try {
    // Through the device memory, which reads storage that throws as nothing.
    const stored = recallPreference(getStorageKey(collectionSlug));
    if (!stored) return null;

    const parsed = JSON.parse(stored);

    // Support new format: { columns: string[], defaultsHash: string }
    // Fall back to legacy format: string[] (no hash — always stale)
    let columns: string[];
    let storedHash: string | undefined;

    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.columns)
    ) {
      columns = parsed.columns;
      storedHash = parsed.defaultsHash;
    } else if (Array.isArray(parsed)) {
      // Legacy format — no hash, treat as stale if defaults are provided
      columns = parsed;
      storedHash = undefined;
    } else {
      return null;
    }

    // If defaults were provided, check if the stored state is stale
    if (defaultColumns && defaultColumns.length > 0) {
      const currentHash = hashDefaults(defaultColumns);
      if (storedHash !== currentHash) {
        // Defaults changed since last save — discard stale stored state
        return null;
      }
    }

    // Filter to only include columns that still exist
    const validated = columns.filter(col => availableColumns.includes(col));

    // If all stored columns were removed, return null to use defaults
    if (validated.length === 0 && columns.length > 0) return null;

    return validated;
  } catch {
    // Ignore parse errors or localStorage access errors
    return null;
  }
}

/**
 * Save visibility state to localStorage.
 * Includes a hash of the current defaults for staleness detection.
 */
function saveToStorage(
  collectionSlug: string,
  visibleColumns: string[],
  defaultColumns?: string[]
): void {
  try {
    // Kept through the device memory, which keeps nothing where the site
    // turned remembering off.
    rememberPreference(
      getStorageKey(collectionSlug),
      JSON.stringify({
        columns: visibleColumns,
        defaultsHash: defaultColumns ? hashDefaults(defaultColumns) : undefined,
      })
    );
  } catch {
    // Ignore storage errors (e.g., quota exceeded, private browsing)
  }
}

// ============================================================================
// Hook
// ============================================================================

/**
 * Hook for managing column visibility with localStorage persistence.
 *
 * Designed to integrate with TanStack Table v8 by providing:
 * - `columnVisibility` - Pass to table's `state.columnVisibility`
 * - `onColumnVisibilityChange` - Pass to table's `onColumnVisibilityChange`
 *
 * Features:
 * - Persists column visibility per collection to localStorage
 * - Validates stored columns against available columns
 * - Provides reset to default functionality
 * - Compatible with TanStack Table's visibility state format
 *
 * @param options - Hook configuration options
 * @returns Column visibility state and actions
 *
 * @example
 * ```tsx
 * function EntryTable({ collection, columns }) {
 *   const availableColumns = columns.map(c => c.id);
 *   const defaultVisible = collection.admin?.defaultColumns ?? availableColumns;
 *
 *   const {
 *     columnVisibility,
 *     onColumnVisibilityChange,
 *     resetToDefault,
 *   } = useColumnVisibility({
 *     collectionSlug: collection.slug,
 *     availableColumns,
 *     defaultVisible,
 *   });
 *
 *   const table = useReactTable({
 *     // ...
 *     state: { columnVisibility },
 *     onColumnVisibilityChange,
 *   });
 *
 *   return (
 *     <>
 *       <button onClick={resetToDefault}>Reset Columns</button>
 *       <Table table={table} />
 *     </>
 *   );
 * }
 * ```
 */
export function useColumnVisibility({
  collectionSlug,
  availableColumns,
  defaultVisible,
}: UseColumnVisibilityOptions): UseColumnVisibilityReturn {
  // ---------------------------------------------------------------------------
  // Compute Default Columns
  // ---------------------------------------------------------------------------

  // Use provided defaults or all columns
  const defaultColumns = useMemo(
    () => defaultVisible ?? availableColumns,
    [defaultVisible, availableColumns]
  );

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  // Initialize from localStorage or defaults
  const [visibleColumns, setVisibleColumns] = useState<string[]>(() => {
    const stored = loadFromStorage(
      collectionSlug,
      availableColumns,
      defaultColumns
    );
    return stored ?? defaultColumns;
  });

  // ---------------------------------------------------------------------------
  // Derived State
  // ---------------------------------------------------------------------------

  // Convert to TanStack Table format
  const columnVisibility = useMemo(
    () => toVisibilityState(visibleColumns, availableColumns),
    [visibleColumns, availableColumns]
  );

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  /**
   * Only a user action may write to storage. `availableColumns`/`defaultVisible`
   * are derived from the collection query, so the first render sees just the
   * built-in columns and the data-driven ones arrive later. Persisting on every
   * state change would save that placeholder set over the user's stored choice
   * before the collection ever resolves.
   */
  const userChanged = useRef(false);
  /** The collection `userChanged` refers to; intent does not carry across slugs. */
  const intentSlug = useRef(collectionSlug);

  useEffect(() => {
    // The list re-renders under a new slug rather than remounting, so a ref set
    // on the previous collection is still armed here. Writing now would save
    // that collection's choice — or this one's not-yet-loaded placeholder —
    // under the new slug, which is the same clobber this ref exists to stop.
    if (intentSlug.current !== collectionSlug) {
      intentSlug.current = collectionSlug;
      userChanged.current = false;
      return;
    }
    if (!userChanged.current) return;
    saveToStorage(collectionSlug, visibleColumns, defaultColumns);
  }, [collectionSlug, visibleColumns, defaultColumns]);

  // Re-read the stored choice when the collection (and so its columns) changes.
  useEffect(() => {
    const stored = loadFromStorage(
      collectionSlug,
      availableColumns,
      defaultColumns
    );
    setVisibleColumns(stored ?? defaultColumns);
  }, [collectionSlug, availableColumns, defaultColumns]);

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  /**
   * Handler for TanStack Table's onColumnVisibilityChange.
   * Accepts either a new state object or an updater function.
   */
  const onColumnVisibilityChange = useCallback(
    (
      updaterOrValue:
        | VisibilityState
        | ((prev: VisibilityState) => VisibilityState)
    ) => {
      userChanged.current = true;
      setVisibleColumns(prev => {
        const currentState = toVisibilityState(prev, availableColumns);
        const newState =
          typeof updaterOrValue === "function"
            ? updaterOrValue(currentState)
            : updaterOrValue;
        return toVisibleColumns(newState, availableColumns);
      });
    },
    [availableColumns]
  );

  /**
   * Toggle a specific column's visibility.
   */
  const toggleColumn = useCallback((columnId: string) => {
    userChanged.current = true;
    setVisibleColumns(prev =>
      prev.includes(columnId)
        ? prev.filter(id => id !== columnId)
        : [...prev, columnId]
    );
  }, []);

  /**
   * Show a specific column.
   */
  const showColumn = useCallback((columnId: string) => {
    userChanged.current = true;
    setVisibleColumns(prev =>
      prev.includes(columnId) ? prev : [...prev, columnId]
    );
  }, []);

  /**
   * Hide a specific column.
   */
  const hideColumn = useCallback((columnId: string) => {
    userChanged.current = true;
    setVisibleColumns(prev => prev.filter(id => id !== columnId));
  }, []);

  /**
   * Set visible columns to a specific array.
   * Filters to only include columns that exist in availableColumns.
   */
  const setColumns = useCallback(
    (columnIds: string[]) => {
      const validColumns = columnIds.filter(col =>
        availableColumns.includes(col)
      );
      userChanged.current = true;
      setVisibleColumns(
        validColumns.length > 0 ? validColumns : defaultColumns
      );
    },
    [availableColumns, defaultColumns]
  );

  /**
   * Reset to default visibility.
   * Uses collection's defaultColumns if defined, otherwise shows all columns.
   */
  const resetToDefault = useCallback(() => {
    userChanged.current = true;
    setVisibleColumns(defaultColumns);
  }, [defaultColumns]);

  /**
   * Check if a column is currently visible.
   */
  const isColumnVisible = useCallback(
    (columnId: string) => visibleColumns.includes(columnId),
    [visibleColumns]
  );

  // ---------------------------------------------------------------------------
  // Return
  // ---------------------------------------------------------------------------

  return {
    columnVisibility,
    onColumnVisibilityChange,
    visibleColumns,
    toggleColumn,
    showColumn,
    hideColumn,
    setColumns,
    resetToDefault,
    isColumnVisible,
  };
}
