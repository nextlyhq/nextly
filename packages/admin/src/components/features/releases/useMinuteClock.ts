"use client";

/**
 * The current time, moved on once a minute.
 *
 * Shared by the release screens that say something about "now": the list's
 * relative times ("in 3 minutes") and the calendar's today, which must move
 * to the next day for a page left open across midnight.
 *
 * @module components/features/releases/useMinuteClock
 */
import { useEffect, useState } from "react";

/** How often the clock moves on. */
const CLOCK_TICK_MS = 60_000;

/** How old the held time may be when the screen is drawn for another reason. */
const REREAD_AFTER_MS = 1_000;

/**
 * The time, moved on once a minute while `ticking`, and read again when the
 * screen is drawn for another reason and the time held is a second or more
 * old. Held still, with no timer, while it is not ticking: a part that shows
 * no time keeps the screen from being drawn again every minute for nothing.
 * It reads the time at once when it starts.
 *
 * One value is held between reads, never a fresh one at every draw: callers
 * build query keys from it, and a key that changed at every draw would add a
 * cache entry each time.
 */
export function useMinuteClock(ticking = true): number {
  const [now, setNow] = useState(() => Date.now());
  const [wasTicking, setWasTicking] = useState(ticking);
  // Started again: the time read now, in the same render, rather than the
  // one held while it stood still.
  if (ticking !== wasTicking) {
    setWasTicking(ticking);
    if (ticking) setNow(Date.now());
  } else if (ticking) {
    // Drawn again between two ticks, as when a release that just ran comes
    // back with its new state: the time held from the last tick would still
    // be before it ran, and its time would read as still to come. Read once
    // more, and held; the draw this causes finds it fresh and keeps it.
    const read = Date.now();
    if (read - now >= REREAD_AFTER_MS) setNow(read);
  }
  useEffect(() => {
    if (!ticking) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, [ticking]);
  return now;
}
