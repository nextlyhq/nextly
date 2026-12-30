/**
 * The value held on `globalThis` under `key`, made by the first copy of this
 * package that asks, so every copy in one process reads the same one.
 *
 * A bundler can load a module more than once: an app's instrumentation and its
 * routes are separate entries, so the services the boot builds read one copy
 * while the route handler writes in another. A value of each copy's own then
 * leaves what one copy records unknown to the other.
 *
 * Installed once, not writable and not configurable, so no later copy or code
 * can swap it for another.
 */
export function sharedAcrossCopies<T>(key: string, make: () => T): T {
  const slot = Symbol.for(key);
  if (!Object.prototype.hasOwnProperty.call(globalThis, slot)) {
    Object.defineProperty(globalThis, slot, { value: make() });
  }
  return Reflect.get(globalThis, slot) as T;
}
