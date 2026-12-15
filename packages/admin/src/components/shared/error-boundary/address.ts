"use client";

/**
 * The address a boundary is reset by: an error shown for one screen is not
 * the next screen's, so moving clears it.
 *
 * Read here rather than through the admin's router, which imports every
 * screen, and so every screen's boundary: the boundary importing it back
 * would close that loop.
 *
 * @module components/shared/error-boundary/address
 */
import { useSyncExternalStore } from "react";

/**
 * Hears every move of the address: Back and Forward (`popstate`), and the
 * admin's own moves, which its router announces as `locationchange`.
 */
function subscribeToAddress(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener("locationchange", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("locationchange", onChange);
  };
}

/** The path the browser is at, or nothing on the server. */
export function useAddressPath(): string {
  return useSyncExternalStore(
    subscribeToAddress,
    () => window.location.pathname,
    () => ""
  );
}
