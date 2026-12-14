/**
 * lazyRoute(loader) — a page whose chunk is fetched when the route renders,
 * and fetched AGAIN when the visitor asks.
 *
 * Not React.lazy, on purpose: a lazy component caches a rejected import, so
 * one failed fetch would rethrow on every later render and leave the route
 * broken for the session. This wrapper holds the fetch in state — the first
 * render shows the route's loading state, a failure shows its recoverable
 * error with a retry that issues a fresh import(), and a resolved module
 * renders as the page. The resolved module is remembered, so returning to a
 * route whose chunk already arrived starts at the page, not the spinner.
 * The shell and navigation live outside the page, so all three states leave
 * them untouched.
 *
 * A route can also be fetched ahead with `preload()`, which a link calls on
 * hover or focus: the visit then joins that fetch rather than starting its
 * own, so the click doesn't wait for the download.
 */

import { Button } from "@nextlyhq/ui";
import { type ComponentType, useContext, useEffect, useState } from "react";

import { Loader2 } from "@admin/components/icons";
import { useRetryableModule } from "@admin/hooks/useRetryableModule";
import { retryableModule } from "@admin/lib/retryable-module";
import type { PageProps } from "@admin/lib/routing";

import { RouteLoadingOutline } from "./route-loading-outline";

export type RouteModule = { default: ComponentType<PageProps> };

/** How long a fetch runs before its spinner is drawn. */
const SPINNER_DELAY_MS = 200;

/**
 * The loading state: announced at once, drawn only once the fetch has taken
 * 200 ms, so a chunk that arrives quickly (from cache, or fetched ahead)
 * shows no flash of a spinner. The space is held from the start, so the
 * page doesn't move when the spinner appears.
 */
function RouteLoading() {
  const outline = useContext(RouteLoadingOutline);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  // The screen's outline, as the frame drew it, is hidden from assistive
  // technology; the wait is said beside it, at once, as below. After the
  // outline and out of the flow, so the frame it draws is unchanged.
  if (outline !== null) {
    return (
      <>
        {outline}
        <span role="status" aria-live="polite" className="sr-only">
          Loading
        </span>
      </>
    );
  }
  return (
    <div
      role="status"
      className="flex h-full min-h-64 w-full items-center justify-center"
      data-testid="route-loading"
    >
      {slow ? (
        <Loader2
          className="h-6 w-6 animate-spin text-muted-foreground"
          aria-hidden="true"
          data-testid="route-spinner"
        />
      ) : null}
      <span className="sr-only">Loading</span>
    </div>
  );
}

function RouteLoadError({
  onRetry,
  exhausted,
}: {
  onRetry: () => void;
  exhausted: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex h-full min-h-64 w-full flex-col items-center justify-center gap-4 p-8 text-center"
      data-testid="route-load-error"
    >
      <p className="text-sm text-muted-foreground">
        {exhausted
          ? "This page still could not be loaded. Reload to start over."
          : "This page could not be loaded. Check your connection and try again."}
      </p>
      {exhausted ? (
        <Button variant="outline" onClick={() => window.location.reload()}>
          Reload the page
        </Button>
      ) : (
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A lazily fetched route, and the way to fetch it ahead of a visit. */
export type LazyRouteComponent = ComponentType<PageProps> & {
  /**
   * Starts fetching the page's code if nothing has yet, and the page's first
   * read where it has one; never throws.
   */
  preload: () => void;
};

/**
 * A route whose page loads with its code. `firstRead`, where given, starts
 * the read the page makes first (its list's first page, say) whenever the
 * route is preloaded, as a click or a tab opening on its address does, so it
 * goes out in the same round as the page's code rather than once the code has
 * arrived. The page takes that read's answer through its own data layer;
 * `firstRead` decides whether the read is needed at all.
 */
export function lazyRoute(
  load: () => Promise<RouteModule>,
  firstRead?: () => void
): LazyRouteComponent {
  // One fetch shared by a preload and a visit, the page it delivered kept for
  // a later visit, and a failure forgotten so a retry fetches afresh: the
  // fetch, held apart from React.lazy (see `retryableModule`).
  const page = retryableModule(() => load().then(module => module.default));

  function LazyRoute(props: PageProps) {
    const { state, attempt, retry } = useRetryableModule(
      page,
      "This page's code"
    );

    if (state.status === "loading") return <RouteLoading />;
    // One retry covers a blipped fetch. Past it, the recovery becomes a reload
    // (`useRetryableModule` says why).
    if (state.status === "error")
      return <RouteLoadError exhausted={attempt > 0} onRetry={retry} />;

    const Page = state.value;
    return <Page {...props} />;
  }

  // The route table's entries are ComponentType<PageProps>; the wrapper takes
  // the same props and renders nothing but the page once loaded.
  const preload = (): void => {
    page.preload();
    if (!firstRead) return;
    try {
      firstRead();
    } catch {
      // The page then makes its read itself once it has loaded, as it would
      // without one: a first read that cannot start costs only its head start.
    }
  };
  return Object.assign(LazyRoute, { preload });
}
