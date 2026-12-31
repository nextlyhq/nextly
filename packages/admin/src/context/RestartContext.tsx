"use client";

// Context for managing the schema apply overlay state.
// Shows a brief overlay while schema changes are being applied,
// then invalidates caches and shows success/error toast.
"use client";

// Restart notifications go through @nextlyhq/ui's toast so they land in the
// same sonner instance as the mounted Toaster; importing sonner directly here
// would queue them in admin's bundled copy, where nothing is listening.
import { toast } from "@nextlyhq/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type JSX,
} from "react";

import { DASHBOARD_LAYOUT_KEY } from "@admin/hooks/queries/useDashboardLayout";
import { ADMIN_META_KEY } from "@admin/hooks/useSchemaUpdateInvalidation";

import { invalidateContentCaches } from "../hooks/schema-change-invalidation";

interface RestartContextValue {
  isRestarting: boolean;
  statusMessage: string;
  statusDetail: string;
  startRestart: () => void;
  stopRestart: (success: boolean, message?: string) => void;
}

const RestartContext = createContext<RestartContextValue | null>(null);

export function useRestart(): RestartContextValue {
  const ctx = useContext(RestartContext);
  if (!ctx) {
    throw new Error("useRestart must be used within RestartProvider");
  }
  return ctx;
}

// What: overlay is forced to stay visible for at least this many milliseconds.
// Why: apply operations often complete in 50-100ms for metadata-only changes.
// Without a floor, React batches the isRestarting false -> true -> false
// transition in the same render cycle and the overlay never paints. Users
// need to see SOMETHING happened. 800ms is long enough to register
// visually but short enough not to feel sluggish.
const MIN_OVERLAY_DISPLAY_MS = 800;

export function RestartProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const [isRestarting, setIsRestarting] = useState(false);
  const [statusMessage, setStatusMessage] = useState("Applying schema changes");
  const [statusDetail, setStatusDetail] = useState(
    "Updating tables and refreshing..."
  );
  // The two timers one apply may leave running: the 30 s safety hide, set
  // when the apply starts, and the hide that waits out the minimum display,
  // set when it stops. Each is kept so it can be cleared: a timer left from an
  // earlier apply would hide a later apply's overlay, or report it as timed
  // out, and one left after the provider unmounts sets state on a tree that
  // has gone.
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks when startRestart was called so stopRestart can enforce the minimum
  // display time regardless of how fast the underlying apply completes.
  const startedAtRef = useRef<number | null>(null);
  const queryClient = useQueryClient();

  const clearTimers = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current);
      hideTimeoutRef.current = null;
    }
  }, []);

  // Nothing the provider started outlives it.
  useEffect(() => clearTimers, [clearTimers]);

  const startRestart = useCallback(() => {
    // A new apply owns the overlay from here: an earlier apply's pending
    // hide or safety timeout must not end it.
    clearTimers();
    setIsRestarting(true);
    setStatusMessage("Applying schema changes");
    setStatusDetail("Updating tables and refreshing...");
    startedAtRef.current = Date.now();

    // Safety timeout: hide overlay after 30s if stopRestart was never called
    timeoutRef.current = setTimeout(() => {
      setIsRestarting(false);
      startedAtRef.current = null;
      toast.error("Schema apply timed out. Check your terminal for errors.");
    }, 30000);
  }, [clearTimers]);

  const stopRestart = useCallback(
    (success: boolean, message?: string) => {
      // The apply has answered, so its safety timeout, and any hide still
      // pending from an earlier stop, no longer apply.
      clearTimers();

      const elapsed =
        startedAtRef.current !== null ? Date.now() - startedAtRef.current : 0;
      const remaining = Math.max(0, MIN_OVERLAY_DISPLAY_MS - elapsed);

      // The toast + cache invalidation happen immediately on result so the
      // user sees the outcome quickly. Only the overlay hide is delayed.
      if (success) {
        toast.success(message ?? "Schema changes applied successfully");
        // Invalidate the content caches so UI refetches fresh data
        invalidateContentCaches(queryClient);
        // The workspace payload carries the widget declarations, including the
        // cards core derives per collection. Without it the picker offers a new
        // collection's card under its raw id and the grid cannot draw it.
        void queryClient.invalidateQueries({ queryKey: ADMIN_META_KEY });
        // And the dashboard layout, which answers which cards are placed and
        // which are offered. Both go stale for the same reason and neither is
        // reachable from the other's key.
        void queryClient.invalidateQueries({ queryKey: DASHBOARD_LAYOUT_KEY });
      } else {
        toast.error(message ?? "Failed to apply schema changes");
      }

      if (remaining === 0) {
        setIsRestarting(false);
        startedAtRef.current = null;
      } else {
        hideTimeoutRef.current = setTimeout(() => {
          hideTimeoutRef.current = null;
          setIsRestarting(false);
          startedAtRef.current = null;
        }, remaining);
      }
    },
    [clearTimers, queryClient]
  );

  return (
    <RestartContext.Provider
      value={{
        isRestarting,
        statusMessage,
        statusDetail,
        startRestart,
        stopRestart,
      }}
    >
      {children}
    </RestartContext.Provider>
  );
}
