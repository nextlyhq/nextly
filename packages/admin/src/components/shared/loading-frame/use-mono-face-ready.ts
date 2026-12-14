"use client";

/**
 * Whether the admin's monospace face has loaded, asked for as soon as an
 * editor starts rather than once the first monospace text is drawn.
 *
 * A browser fetches a face only when text set in it is laid out, and swaps it
 * in when it arrives. An editor draws its address and its ID in the
 * monospace face, the first text on the screen set in it, so the face was
 * fetched only once the editor was drawn, and its arrival changed the width
 * of every monospace line: the address's buttons, placed after its text,
 * moved. Asked for as the editor's outline is drawn, the face loads beside
 * the document's own reads, and the editor's reveal can wait for it as it
 * waits for its parts' reads, briefly at most.
 *
 * @module components/shared/loading-frame/use-mono-face-ready
 */

import { useEffect, useState } from "react";

/** Where the admin's theme publishes its monospace stack. */
const MONO_STACK = "--font-mono";

/** The element whose style the admin's tokens are read from. */
function adminRoot(): Element {
  return document.querySelector(".nextly-admin") ?? document.documentElement;
}

/**
 * Whether the monospace face is loaded, or there is nothing to wait for: no
 * Font Loading API, no stack published, or a load that failed. Never false
 * for good: a face that cannot load still answers, so the editor's reveal
 * goes on.
 */
export function useMonoFaceReady(): boolean {
  const [ready, setReady] = useState(
    () => typeof document === "undefined" || !("fonts" in document)
  );
  useEffect(() => {
    if (ready) return undefined;
    const stack = getComputedStyle(adminRoot())
      .getPropertyValue(MONO_STACK)
      .trim();
    if (stack === "") {
      setReady(true);
      return undefined;
    }
    let live = true;
    const settle = () => {
      if (live) setReady(true);
    };
    // Loads the stack's first family that has a face of its own; a stack of
    // system faces alone answers at once.
    document.fonts.load(`12px ${stack}`).then(settle, settle);
    return () => {
      live = false;
    };
  }, [ready]);
  return ready;
}
