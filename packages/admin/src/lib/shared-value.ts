/**
 * One value held outside React and read alike wherever it is drawn: the pair
 * `useSyncExternalStore` takes, and a way to replace the value.
 *
 * @module lib/shared-value
 */

export interface SharedValue<T> {
  /** The value now. */
  read: () => T;
  /** Replace the value whole, and draw its readers again. */
  replace: (next: T) => void;
  /** Hear of each change, until the returned function is called. */
  subscribe: (listener: () => void) => () => void;
}

export function sharedValue<T>(initial: T): SharedValue<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    replace: next => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
