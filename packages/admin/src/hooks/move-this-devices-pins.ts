/**
 * The move of this device's old pins, as the Content panel runs it: each pin
 * through the admin's API, the pins and the dashboard's cards read again once
 * any is saved, and a word where some did not fit.
 *
 * Fetched by `useSidebarPins` only where the device still keeps pins
 * (`holdsDevicePins`), so no other page carries it.
 *
 * @module hooks/move-this-devices-pins
 */
import type { QueryClient } from "@tanstack/react-query";

import { toast } from "@admin/components/ui";
import {
  invalidatePins,
  pinLimit,
  type PinTarget,
  type useDashboardPins,
} from "@admin/hooks/queries/useDashboardPins";
import { isApiError } from "@admin/lib/api/parseApiError";
import { protectedApi } from "@admin/lib/api/protectedApi";
import {
  moveDevicePinsOnce,
  type PinAnswer,
} from "@admin/lib/device-memory/move-device-pins";

/** The person's pins, as last read. */
type PinsRead = NonNullable<ReturnType<typeof useDashboardPins>["data"]>;

/** The toast's way to the dialog where a pin can be removed. */
type ToastAction = NonNullable<
  NonNullable<Parameters<typeof toast.warning>[1]>["action"]
>;

/**
 * How the server answered one moved pin: what it names is gone or not
 * readable (refused, for good), or the person is at their limit (full, kept
 * on the device); any other failure is thrown, so the move is tried again.
 */
async function pinOnServer(target: PinTarget): Promise<PinAnswer> {
  try {
    await protectedApi.post("/dashboard/pins", target);
    return "kept";
  } catch (reason) {
    if (isApiError(reason) && reason.status === 404) return "refused";
    if (isApiError(reason) && reason.status === 409) return "full";
    throw reason;
  }
}

/**
 * Said once, when the first move of this device's pins leaves some over: how
 * many did not fit under the person's limit. They stay on this device, and a
 * later load moves them into whatever room there is, without a word.
 */
function showNotMoved(
  count: number,
  limit: number | undefined,
  viewAllPins: ToastAction
): void {
  const what =
    count === 1 ? "1 pin was not moved." : `${count} pins were not moved.`;
  const why =
    limit === undefined
      ? "You have as many pins as you can keep."
      : `You can keep up to ${limit} pins.`;
  toast.warning(`${what} ${why}`, { action: viewAllPins });
}

/**
 * Move this device's pins to the server. With `into`, the pins just read, it
 * moves leftovers of an earlier move: only as many as there is room for, and
 * without a word. Resolves "later" when the server could not answer, so the
 * next load tries again.
 */
export async function moveThisDevicesPins(
  queryClient: QueryClient,
  {
    into,
    session,
    viewAllPins,
  }: {
    into?: PinsRead;
    /** The session the move was asked for in, before this code was fetched. */
    session: number;
    viewAllPins: ToastAction;
  }
): Promise<"moved" | "left" | "nothing" | "later"> {
  let room: number | undefined;
  if (into !== undefined) {
    room =
      into.limit === undefined
        ? 0
        : into.limit - into.shown.length - into.unreadableCount;
    // None is sent while there is no room.
    if (room <= 0) return "left";
  }
  let saved = false;
  let notMoved = 0;
  const result = await moveDevicePinsOnce(
    async target => {
      const answer = await pinOnServer(target);
      if (answer === "kept") saved = true;
      if (answer === "full") notMoved += 1;
      return answer;
    },
    room,
    session
  );
  if (saved) await invalidatePins(queryClient);
  // Said once: on the first move that leaves pins over, never on a move of
  // the leftovers.
  if (result === "left" && into === undefined && notMoved > 0) {
    showNotMoved(notMoved, pinLimit(queryClient), viewAllPins);
  }
  return result;
}
