"use client";

import { useMemo, useSyncExternalStore } from "react";

import { forgetEntryBehind, recordPushFrom } from "@admin/lib/admin-history";
import {
  loadThisAddress,
  unframedStanding,
} from "@admin/lib/plugins/unframed-document";
import {
  resolveRoute,
  startRouteCode,
  type RouteResult,
} from "@admin/lib/routing";

import { useHydration } from "./useHydration";

interface RouterState {
  route: RouteResult | null;
  outside: boolean;
  pathname: string;
  /**
   * When the browser arrived at `pathname`, in `Date.now()` milliseconds, or
   * `null` before the first route is resolved. A screen's loading states time
   * themselves from here, so a part mounted late in the same visit (the screen
   * once the session is confirmed) continues the wait rather than starting it
   * again. A change of query string alone keeps it.
   */
  routedAt: number | null;
}

/** An address nothing is served at, which answers "not found". */
const NOWHERE = "/admin/alone";

const BEFORE_ROUTING: RouterState = {
  route: null,
  outside: false,
  pathname: "",
  routedAt: null,
};

/**
 * Where the browser is, held once for the whole admin rather than in every
 * component that asks. Each caller used to keep its own copy and patch the
 * history methods again, so one move dispatched a location change per patch
 * and every caller set a fresh state for each: the frame re-rendered a dozen
 * times for one change of screen. Now history is patched once while anything
 * listens, each move is resolved once, and the state is the same object until
 * the address actually changes.
 */
let routerState: RouterState = BEFORE_ROUTING;
let routerSearch = "";
const routerListeners = new Set<() => void>();
let stopRouting: (() => void) | null = null;

/**
 * Read the address into `routerState`. A move that leaves the path and query
 * as they were (a `replaceState` a library makes) changes nothing; `fresh`
 * resolves it all the same, as a router starting to listen does, keeping when
 * the browser arrived at a path it is still on.
 */
function readLocation(fresh = false): void {
  const pathname = window.location.pathname;
  const search = window.location.search;
  const previous = routerState;
  if (
    !fresh &&
    previous.pathname === pathname &&
    routerSearch === search &&
    (previous.outside || previous.route !== null)
  ) {
    return;
  }
  // A page nobody may frame is drawn only in a document loaded at its address,
  // which is what the headers forbidding it came with. A move to it is made one:
  // the screen being left stays until the browser has loaded the page.
  const standing = unframedStanding(pathname);
  if (standing === "load") {
    loadThisAddress();
    return;
  }
  routerSearch = search;

  // Handle non-admin paths
  if (!pathname.startsWith("/admin")) {
    routerState = { route: null, outside: true, pathname, routedAt: null };
  } else {
    // Resolve admin routes (keep full path with /admin)
    const resolved =
      standing === "refuse"
        ? resolveRoute(NOWHERE, "")
        : resolveRoute(pathname, search);
    // The screen's code is fetched from here, beside the session check: a
    // private screen renders only once the server confirms the session, and
    // its page would otherwise start downloading after that answer.
    startRouteCode(resolved);
    // Read here, in the handler, so rendering stays free of the clock.
    const now = Date.now();
    routerState = {
      route: resolved,
      outside: false,
      pathname,
      routedAt:
        previous.pathname === pathname && previous.routedAt !== null
          ? previous.routedAt
          : now,
    };
  }
  for (const listener of routerListeners) listener();
}

/**
 * The mark on a `locationchange` this module's history patch dispatches for a
 * write to history. Such a write that leaves the address as it was changes
 * nothing. A `locationchange` without it is a request to resolve the address
 * again whatever it is: what `usePluginPageRegistration` sends once a plugin's
 * routes arrive or go, so a deep link to a plugin page resolves.
 */
const HISTORY_WRITE = "history-write";

/** Start listening to the browser's moves: once, however many callers. */
function startRouting(): () => void {
  // A start after every caller had gone is a new visit: its clock starts now,
  // even at the address the last visit ended on.
  routerState = BEFORE_ROUTING;
  routerSearch = "";
  const handleLocationChange = (event: Event) =>
    readLocation(
      !(event instanceof CustomEvent && event.detail === HISTORY_WRITE)
    );
  const handlePopState = () => readLocation();
  // A jump through history lands on an entry whose own predecessor the
  // admin never saw, so what lies behind it is no longer known.
  const handleHistoryJump = () => forgetEntryBehind();
  window.addEventListener("popstate", handleHistoryJump);
  window.addEventListener("popstate", handlePopState);
  window.addEventListener("locationchange", handleLocationChange);

  // Patch history API to detect pushState/replaceState
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalPushState = window.history.pushState;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalReplaceState = window.history.replaceState;

  // Defer the locationchange dispatch one microtask so the consequent
  // update doesn't fire inside a caller's `useInsertionEffect`.
  // Style-injection libraries (Sonner, Radix, CSS-in-JS) call replaceState
  // during their insertion phase; React forbids state updates there. The
  // URL is already updated by the time the microtask runs, so route
  // resolution still sees the new address.
  window.history.pushState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null
  ) {
    // The page being left is the entry a push puts behind the new one.
    recordPushFrom(window.location.pathname);
    const result = originalPushState.apply(this, [
      data as Parameters<History["pushState"]>[0],
      unused,
      url,
    ]);
    queueMicrotask(() =>
      window.dispatchEvent(
        new CustomEvent("locationchange", { detail: HISTORY_WRITE })
      )
    );
    return result;
  };

  window.history.replaceState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null
  ) {
    const result = originalReplaceState.apply(this, [
      data as Parameters<History["replaceState"]>[0],
      unused,
      url,
    ]);
    queueMicrotask(() =>
      window.dispatchEvent(
        new CustomEvent("locationchange", { detail: HISTORY_WRITE })
      )
    );
    return result;
  };

  // Initial route resolution once listening
  readLocation(true);

  return () => {
    window.removeEventListener("popstate", handleHistoryJump);
    window.removeEventListener("popstate", handlePopState);
    window.removeEventListener("locationchange", handleLocationChange);

    // Restore original history methods
    window.history.pushState = originalPushState;
    window.history.replaceState = originalReplaceState;
  };
}

function subscribeToRouting(listener: () => void): () => void {
  routerListeners.add(listener);
  stopRouting ??= startRouting();
  return () => {
    routerListeners.delete(listener);
    if (routerListeners.size > 0) return;
    stopRouting?.();
    stopRouting = null;
  };
}

const currentRouting = (): RouterState => routerState;
const routingBeforeHydration = (): RouterState => BEFORE_ROUTING;

export function useRouter(): {
  isHydrated: boolean;
  route: RouteResult | null;
  outside: boolean;
  pathname: string;
  routedAt: number | null;
} {
  const isHydrated = useHydration();
  const routing = useSyncExternalStore(
    subscribeToRouting,
    currentRouting,
    routingBeforeHydration
  );
  // Nothing is routed before hydration, as the server rendered it; the same
  // object for as long as the address and hydration stay as they are.
  const shown = isHydrated ? routing : BEFORE_ROUTING;
  return useMemo(() => ({ ...shown, isHydrated }), [shown, isHydrated]);
}
