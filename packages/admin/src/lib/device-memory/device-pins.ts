/**
 * Whether this device still keeps pins the Content panel saved in the browser
 * before they moved to the server, and the names they are kept under.
 *
 * Every page of the admin asks this, so it holds nothing of the move itself
 * (`move-device-pins.ts`), which is fetched only where the answer is yes.
 *
 * @module lib/device-memory/device-pins
 */
import { recallPreference } from "./device-memory";

/** The kinds the device's pins become on the server, by the key they were kept under. */
export const DEVICE_PIN_KEYS = {
  "nextly:sidebar:pinned-collections": "collection-list",
  "nextly:sidebar:pinned-singles": "single",
} as const;

/** A key the panel kept its pins under on this device. */
export type DevicePinKey = keyof typeof DEVICE_PIN_KEYS;

/** Marks this device's pins as moved, so the move runs once. */
export const DEVICE_PINS_MOVED_KEY = "nextly:sidebar:pins-moved";

/**
 * Marks that pins are left on this device for want of room: a later move
 * sends only as many as fit, and the person has been told once.
 */
export const DEVICE_PINS_LEFT_KEY = "nextly:sidebar:pins-left";

/** The keys something is kept under, in the order the panel lists them. */
export function devicePinKeys(): DevicePinKey[] {
  return Object.keys(DEVICE_PIN_KEYS) as DevicePinKey[];
}

/** Whether this device keeps pins that have not moved to the server. */
export function holdsDevicePins(): boolean {
  return (
    recallPreference(DEVICE_PINS_MOVED_KEY) !== "1" &&
    devicePinKeys().some(key => recallPreference(key) !== null)
  );
}
