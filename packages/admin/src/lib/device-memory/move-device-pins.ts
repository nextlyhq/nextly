/**
 * The one-time move of the panel's pins kept on this device to the person's
 * pins on the server.
 *
 * The panel used to keep its pinned collections and Singles in this browser.
 * They are now kept on the server, so each one this device still holds is
 * pinned there once, and then forgotten here. Safe to run in two tabs at once
 * and after a failure part of the way through: pinning what is already pinned
 * keeps the one pin on the server, and the device's pins are forgotten, and
 * the move marked done, only once the server has answered for every one. A
 * pin the server has no room for (the person is at their limit) is not lost:
 * it stays on this device as a leftover, and is moved on a later load into
 * whatever room the person's pins then leave.
 * A move stops where the signed-in person changes on its way: what is left
 * is the earlier person's, forgotten with them, and never the next one's.
 *
 * @module lib/device-memory/move-device-pins
 */
import {
  deviceMemorySession,
  forgetPreference,
  recallPreference,
  rememberPreference,
} from "./device-memory";
import {
  DEVICE_PIN_KEYS,
  DEVICE_PINS_LEFT_KEY,
  DEVICE_PINS_MOVED_KEY,
  devicePinKeys,
  type DevicePinKey,
} from "./device-pins";

/** One pin as the server takes it. */
export interface MovedPin {
  targetType: (typeof DEVICE_PIN_KEYS)[DevicePinKey];
  targetSlug: string;
}

/**
 * How the server answered one pin: kept; refused for good (what it names is
 * gone or no longer readable), which settles it; or full (the person is at
 * their limit), which leaves it on this device. Anything else is thrown, and
 * the move is tried again on a later load.
 */
export type PinAnswer = "kept" | "refused" | "full";

/** The slugs kept under `key` on this device, or none. */
function devicePins(key: DevicePinKey): string[] {
  const raw = recallPreference(key);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Move this device's pins to the server, once: each through `pin`, in the
 * order they were kept. With `room`, the move of leftovers: no more than that
 * many are taken, and none is sent once the server says there is no room.
 * Resolves "left" when pins stay on this device for want of room, marking
 * them as leftovers rather than the move as done. Resolves without forgetting anything when a pin's
 * answer fails, so a later load tries again; the server keeps one pin of
 * each target however often it is asked. Resolves the same way once the
 * signed-in person changes (another tab signed out, or in as someone else):
 * no pin is sent after it, since the session would save the earlier person's
 * choices to the next person's account, and nothing is marked done. A caller
 * that waited for something first gives the `session` it began in.
 */
export async function moveDevicePinsOnce(
  pin: (target: MovedPin) => Promise<PinAnswer>,
  room?: number,
  session: number = deviceMemorySession()
): Promise<"moved" | "left" | "nothing" | "later"> {
  if (recallPreference(DEVICE_PINS_MOVED_KEY) === "1") return "nothing";
  const keys = devicePinKeys();
  const held = keys.flatMap(key =>
    devicePins(key).map(slug => ({
      key,
      target: { targetType: DEVICE_PIN_KEYS[key], targetSlug: slug },
    }))
  );
  // The pins are the person's alone whose session this is.
  const sameSession = () => deviceMemorySession() === session;
  // The slugs left on the device for want of room, by the key they were kept
  // under. A first move sends every pin, since one already on the server is
  // kept even at the limit; a move of leftovers stops at its room.
  const unplaced = new Map<DevicePinKey, string[]>();
  const leave = (key: DevicePinKey, slug: string) =>
    unplaced.set(key, [...(unplaced.get(key) ?? []), slug]);
  let taken = 0;
  let full = false;
  try {
    for (const { key, target } of held) {
      if (room !== undefined && (full || taken >= room)) {
        leave(key, target.targetSlug);
        continue;
      }
      if (!sameSession()) return "later";
      const answer = await pin(target);
      if (answer === "kept") taken += 1;
      if (answer === "full") {
        full = true;
        leave(key, target.targetSlug);
      }
    }
  } catch {
    // Not answered: the device keeps its pins, and the next load moves them.
    return "later";
  }
  // Forgetting the person already removed what was left of theirs; marking
  // the move done now would mark it for the next person.
  if (!sameSession()) return "later";
  for (const key of keys) {
    const left = unplaced.get(key);
    if (left === undefined) forgetPreference(key);
    else rememberPreference(key, JSON.stringify(left));
  }
  if (unplaced.size > 0) {
    rememberPreference(DEVICE_PINS_LEFT_KEY, "1");
    return "left";
  }
  forgetPreference(DEVICE_PINS_LEFT_KEY);
  rememberPreference(DEVICE_PINS_MOVED_KEY, "1");
  return held.length === 0 ? "nothing" : "moved";
}
