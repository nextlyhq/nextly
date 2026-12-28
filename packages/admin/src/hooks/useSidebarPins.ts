"use client";

import React from "react";

import {
  recallPreference,
  rememberPreference,
} from "@admin/lib/device-memory/device-memory";

interface UseSidebarPinsOptions {
  storageKey: string;
}

function loadPinnedItems(storageKey: string): string[] {
  if (typeof window === "undefined") return [];

  try {
    // Through the device memory, which reads storage that throws as nothing.
    const raw = recallPreference(storageKey);
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function savePinnedItems(storageKey: string, pinnedItems: string[]): void {
  if (typeof window === "undefined") return;

  try {
    // Kept through the device memory, which keeps nothing where the site
    // turned remembering off.
    rememberPreference(storageKey, JSON.stringify(pinnedItems));
  } catch {
    // Ignore localStorage write errors (private mode, quota, etc.)
  }
}

/**
 * Shared localStorage-backed pin manager for sidebar lists.
 */
export function useSidebarPins({ storageKey }: UseSidebarPinsOptions): {
  pinned: Set<string>;
  isPinned: (itemId: string) => boolean;
  togglePin: (itemId: string) => void;
  /**
   * Whether the stored pins have been read: they are read after the first
   * render, so before then none reads as pinned. A reader that decides by
   * the pins (where Content lands) waits for this.
   */
  isLoaded: boolean;
} {
  const [pinned, setPinned] = React.useState<Set<string>>(new Set());
  const [isLoaded, setIsLoaded] = React.useState(false);

  React.useEffect(() => {
    setPinned(new Set(loadPinnedItems(storageKey)));
    setIsLoaded(true);
  }, [storageKey]);

  const togglePin = React.useCallback(
    (itemId: string): void => {
      setPinned(prev => {
        const next = new Set(prev);
        if (next.has(itemId)) {
          next.delete(itemId);
        } else {
          next.add(itemId);
        }

        savePinnedItems(storageKey, Array.from(next));
        return next;
      });
    },
    [storageKey]
  );

  const isPinned = React.useCallback(
    (itemId: string): boolean => pinned.has(itemId),
    [pinned]
  );

  return {
    pinned,
    isPinned,
    togglePin,
    isLoaded,
  };
}
