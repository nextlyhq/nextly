"use client";

/**
 * The Content panel's pins: the collections and Singles a person keeps at the
 * top of the panel, kept for them on the server, so they follow the person
 * to every device.
 *
 * One store with the dashboard's pins (`useDashboardPins`): a Single pinned
 * in either place shows in both, and every kind counts toward one limit. A
 * whole collection is pinned as `collection-list`; a Single as `single`, the
 * same pin the dashboard keeps. The pins this device kept before they moved
 * to the server are moved there once (`moveDevicePinsOnce`).
 *
 * @module hooks/useSidebarPins
 */
import { useQueryClient } from "@tanstack/react-query";
import React from "react";

import { openAllPins } from "@admin/components/features/dashboard/all-pins";
import { toast } from "@admin/components/ui";
import {
  invalidatePins,
  type PinTarget,
  useDashboardPins,
  useSetPinned,
} from "@admin/hooks/queries/useDashboardPins";
import { isApiError } from "@admin/lib/api/parseApiError";
import { protectedApi } from "@admin/lib/api/protectedApi";
import {
  DEVICE_PIN_KEYS,
  type DevicePinKey,
  moveDevicePinsOnce,
  type PinAnswer,
} from "@admin/lib/device-memory/move-device-pins";

interface UseSidebarPinsOptions {
  /**
   * Which of the panel's pins: the key they were once kept under on the
   * device, which names their kind (collections or Singles).
   */
  storageKey: string;
}

/** The kind a panel key's pins are kept as on the server. */
function kindOf(storageKey: string): "collection-list" | "single" {
  return storageKey in DEVICE_PIN_KEYS
    ? DEVICE_PIN_KEYS[storageKey as DevicePinKey]
    : "collection-list";
}

/** The pin a slug of `kind` is, as the server takes it. */
function targetOf(kind: "collection-list" | "single", slug: string): PinTarget {
  return { targetType: kind, targetSlug: slug };
}

/**
 * How the server answered one moved pin: a refusal that will not change on a
 * retry (what it names is gone or not readable, or the person is at their
 * limit) settles it; any other failure is thrown, so the move is tried again.
 */
async function pinOnServer(target: PinTarget): Promise<PinAnswer> {
  try {
    await protectedApi.post("/dashboard/pins", target);
    return "kept";
  } catch (reason) {
    if (
      isApiError(reason) &&
      (reason.status === 404 || reason.status === 409)
    ) {
      return "refused";
    }
    throw reason;
  }
}

/**
 * A pin or unpin the server did not save, said in a toast naming what was not
 * saved: in the server's words where it answered, or a word to try again
 * where it could not be reached. The limit (a conflict) offers "View all
 * pins", where a pin can be removed to make room. The row keeps no state of
 * its own: the pins are read again once the write settles, so it shows what
 * the server holds.
 */
function showNotSaved(name: string, pinned: boolean, error: unknown): void {
  const what = `${name} was not ${pinned ? "pinned" : "unpinned"}.`;
  const why = isApiError(error) && error.message ? error.message : "Try again.";
  const message = `${what} ${why}`;
  if (isApiError(error) && error.status === 409) {
    toast.error(message, {
      action: {
        label: "View all pins",
        onClick: event => {
          // Kept open, so focus can come back to it when the dialog closes.
          event.preventDefault();
          openAllPins();
        },
      },
    });
    return;
  }
  toast.error(message);
}

/** The move of this device's pins, once per page however many panels ask. */
let moving: Promise<unknown> | null = null;

/**
 * The panel's pins of one kind, from the server: which slugs are pinned, in
 * the order they were pinned, and a way to pin or unpin one.
 */
export function useSidebarPins({ storageKey }: UseSidebarPinsOptions): {
  /** The pinned slugs, oldest pin first. */
  pinned: Set<string>;
  isPinned: (itemId: string) => boolean;
  /**
   * Pin or unpin `itemId`; `name`, what the person reads it as, names it in
   * the toast when the server does not save the choice.
   */
  togglePin: (itemId: string, name?: string) => void;
  /**
   * Whether the pins have been read: before then none reads as pinned. A
   * reader that decides by the pins (where Content lands) waits for this.
   */
  isLoaded: boolean;
} {
  const kind = kindOf(storageKey);
  const pins = useDashboardPins();
  const setPinned = useSetPinned();
  const queryClient = useQueryClient();

  // This device's old pins, moved to the server once. Once any of them is
  // saved, finished or not, the pins are read again with the dashboard's
  // cards: Continue where you left off draws pins from its own answer, and
  // either may have been read before the move.
  React.useEffect(() => {
    if (moving !== null) return;
    let saved = false;
    moving = moveDevicePinsOnce(async target => {
      const answer = await pinOnServer(target);
      if (answer === "kept") saved = true;
      return answer;
    }).then(result => {
      // Tried again on the next load, when the server could not answer.
      if (result === "later") moving = null;
      return saved ? invalidatePins(queryClient) : undefined;
    });
  }, [queryClient]);

  // The server lists pins newest first; the panel shows them in pin order.
  const shown = pins.data?.shown;
  const pinned = React.useMemo(
    () =>
      new Set(
        (shown ?? [])
          .filter(pin => pin.targetType === kind)
          .map(pin => pin.targetSlug)
          .reverse()
      ),
    [shown, kind]
  );

  const { mutate } = setPinned;
  const togglePin = React.useCallback(
    (itemId: string, name: string = itemId): void => {
      const wanted = !pinned.has(itemId);
      mutate(
        { target: targetOf(kind, itemId), pinned: wanted },
        { onError: error => showNotSaved(name, wanted, error) }
      );
    },
    [mutate, kind, pinned]
  );

  const isPinned = React.useCallback(
    (itemId: string): boolean => pinned.has(itemId),
    [pinned]
  );

  return {
    pinned,
    isPinned,
    togglePin,
    // A read that failed counts as read, so a reader waiting on the pins is
    // not held up forever: it decides without them.
    isLoaded: pins.data !== undefined || pins.isError,
  };
}
