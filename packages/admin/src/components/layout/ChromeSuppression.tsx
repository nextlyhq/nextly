"use client";

import React from "react";

import {
  resolveSuppressedChrome,
  type AdminChromeLayer,
  type ChromeSuppressionRequest,
} from "./lib/chrome-suppression";
import { useMountRegistry } from "./lib/mount-registry";

// What is hidden, and how to ask, are two contexts: a surface that asks
// re-renders only when its own request changes, and the frame that reads what
// is hidden re-renders only when that changes.
const HiddenChromeContext = React.createContext<Set<AdminChromeLayer>>(
  new Set()
);
const ChromeRequestContext = React.createContext<
  (request: ChromeSuppressionRequest) => () => void
>(() => () => {});

/** Whether two sets hold the same layers. */
function sameLayers(
  a: ReadonlySet<AdminChromeLayer>,
  b: ReadonlySet<AdminChromeLayer>
): boolean {
  if (a.size !== b.size) return false;
  for (const layer of a) if (!b.has(layer)) return false;
  return true;
}

export function ChromeSuppressionProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { entries: requests, register } =
    useMountRegistry<ChromeSuppressionRequest>();

  // The same set for as long as the same layers are hidden: a request that
  // comes and goes without changing them re-renders nothing that reads it.
  const kept = React.useRef<Set<AdminChromeLayer>>(new Set());
  const hidden = React.useMemo(() => {
    const resolved = resolveSuppressedChrome(requests);
    return sameLayers(resolved, kept.current) ? kept.current : resolved;
  }, [requests]);
  useRegistrationEffect(() => {
    kept.current = hidden;
  }, [hidden]);

  return (
    <ChromeRequestContext.Provider value={register}>
      <HiddenChromeContext.Provider value={hidden}>
        {children}
      </HiddenChromeContext.Provider>
    </ChromeRequestContext.Provider>
  );
}

export function useSuppressedChrome(): Set<AdminChromeLayer> {
  return React.useContext(HiddenChromeContext);
}

/**
 * Ask for admin chrome to be hidden for as long as this component is mounted.
 *
 * Mount-scoped on purpose: the request is released on unmount, so navigating
 * away restores the chrome with nothing to remember to undo. That is also why
 * there is no route list — the surface that wants the window is the one that
 * knows, and it only claims it while it is on screen.
 *
 * `canExit` must be the truth about whether this surface renders a way back,
 * derived from the affordance rather than declared beside it. Passing `true`
 * from a surface with no exit is how an author gets stranded, and the resolver
 * cannot detect the lie — it can only withhold the rail when told `false`.
 */
export function useSuppressAdminChrome(options: {
  layers: readonly AdminChromeLayer[];
  canExit: boolean;
}): void {
  const register = React.useContext(ChromeRequestContext);
  const { canExit } = options;
  // Joined so a caller passing a fresh array literal each render — which is the
  // natural way to call this — does not re-register on every render.
  const key = options.layers.join(",");

  useRegistrationEffect(() => {
    // A request that hides nothing is not made: registering it would change
    // the registry, and re-render the frame, for no change of what it shows.
    if (key === "") return undefined;
    const layers = key.split(",") as AdminChromeLayer[];
    return register({ layers, canExit });
  }, [key, canExit, register]);
}

/**
 * A LAYOUT effect on the client, because the chrome this releases is on screen
 * until the request lands.
 *
 * Registering in a passive effect means the first paint shows the full admin
 * frame — both sidebars, the header, the page padding — which is then removed on
 * the following frame. The editor is the widest thing in the admin, so that is a
 * whole-layout reflow visible as a flash on every open.
 *
 * Falls back to a passive effect where there is no DOM. A layout effect during a
 * server render warns and cannot run, and nothing has painted there anyway.
 */
const useRegistrationEffect =
  typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;
