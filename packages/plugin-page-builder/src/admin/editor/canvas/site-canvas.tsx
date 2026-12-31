"use client";

/**
 * The canvas inside the site's own layout: the frame source for the site's
 * canvas route, what stands in the page's place while that route loads, and
 * what the editor says when it cannot use it.
 *
 * The route is the site's (`PageBuilderCanvas`, mounted at the plugin's
 * `canvasPath`), so the editor learns its path from the plugin's client
 * config. Without one, the canvas draws on the editor's blank page and says
 * nothing: that is every site that has not opted in, and a note there would
 * never go away. When a site has set the route and it cannot be shown, a note
 * above the canvas says so, because the page is then drawn without the site's
 * stylesheets and can differ from the published one, and offers to try the
 * route again.
 *
 * @module admin/editor/canvas/site-canvas
 */
import {
  CANVAS_ROUTE_DOCS_HREF,
  type CanvasFrameFallback,
  type CanvasFrameSource,
  type SiteChromeDrawn,
} from "@nextlyhq/builder/shell";
import { useDocumentLocale } from "@nextlyhq/plugin-sdk/admin";
import { Button } from "@nextlyhq/ui";
import { useCallback, useMemo, useState, type JSX } from "react";

import {
  CANVAS_MOUNT_ATTRIBUTE,
  CANVAS_READY_ATTRIBUTE,
} from "../../../canvas/attributes";
import type { SiteHeaderFooter } from "../../../site-header-footer";
import { readSiteHeaderFooter } from "../header-footer/double-header-notice";

/** The mount point, once the site's page has hydrated it. */
const READY_MOUNT = `[${CANVAS_MOUNT_ATTRIBUTE}][${CANVAS_READY_ATTRIBUTE}]`;

/**
 * The frame source for the site's canvas route at `path`.
 *
 * Ready once the route's mount point says the site's React root has hydrated
 * it, and read again whenever that changes, since the site's root can replace
 * the mount point.
 */
export function siteCanvasSource(path: string): CanvasFrameSource {
  return {
    src: path,
    served: doc => doc.querySelector(`[${CANVAS_MOUNT_ATTRIBUTE}]`) !== null,
    ready: doc => doc.querySelector(READY_MOUNT) !== null,
    mountPoint: doc => doc.querySelector<HTMLElement>(READY_MOUNT),
    watch: (doc, changed) => {
      const Mutations = doc.defaultView?.MutationObserver;
      if (Mutations === undefined) return () => undefined;
      const readiness = new Mutations(changed);
      readiness.observe(doc.documentElement, {
        subtree: true,
        attributes: true,
        attributeFilter: [CANVAS_READY_ATTRIBUTE],
      });
      return () => readiness.disconnect();
    },
  };
}

/**
 * The canvas route's path from the plugin's client config, read defensively:
 * the config is JSON that crossed a process boundary.
 */
export function readCanvasPath(
  clientConfig: Record<string, unknown> | undefined
): string | undefined {
  const path = clientConfig?.canvasPath;
  return typeof path === "string" && path !== "" ? path : undefined;
}

/** @internal */
export interface SiteCanvas {
  /** The site's canvas route, or `undefined` for the editor's blank page. */
  readonly canvasSource: CanvasFrameSource | undefined;
  /**
   * Why the canvas shows the blank page in place of the site's canvas route,
   * or `null` when it shows the route, or the site has none.
   */
  readonly canvasFallback: CanvasFrameFallback | null;
  /** What the frame calls when it falls back from the route, or recovers. */
  readonly onCanvasFallback: (reason: CanvasFrameFallback | null) => void;
  /**
   * Load the route again, as a source of its own, so the frame holds no
   * refusal against it.
   */
  readonly retryCanvas: () => void;
  /**
   * The direction of the language being edited, for the frame's root, where
   * the page is in a language of its own; `undefined` for a page that is not
   * translated, which the frame then writes in its own words' direction.
   */
  readonly canvasDir: "ltr" | "rtl" | undefined;
  /** Where the site's own layout draws around the page, as the frame says. */
  readonly siteChrome: SiteChromeDrawn;
  /** What the frame calls when that changes. */
  readonly onSiteChrome: (drawn: SiteChromeDrawn) => void;
  /** Who the site says draws its header and footer. */
  readonly siteHeaderFooter: SiteHeaderFooter;
}

/** Nothing drawn around the page, until the frame says otherwise. */
const NO_SITE_CHROME: SiteChromeDrawn = { before: false, after: false };

/** Where a canvas path names the language being edited. */
const LOCALE_PLACEHOLDER = "{locale}";

/**
 * The canvas route's path for the language being edited: `{locale}` replaced
 * by its code, or by nothing for the site's default language, which most
 * localized sites serve unprefixed. Repeated slashes the removal leaves are
 * collapsed, so a path never starts with two, which a browser would read as
 * another host.
 */
export function canvasPathFor(path: string, code: string | null): string {
  if (!path.includes(LOCALE_PLACEHOLDER)) return path;
  const filled = path
    .split(LOCALE_PLACEHOLDER)
    .join(code === null ? "" : encodeURIComponent(code));
  return filled.replace(/\/{2,}/g, "/");
}

/**
 * The frame source for the canvas route at `path`, and a way to try it again.
 *
 * One source per path, so the frame loads the route once per language and
 * holds a refusal against the source it was made for. "Try again" makes a
 * new source for the same path, which the frame loads afresh. It is dropped
 * once the path changes, so a language come back to is tried afresh rather
 * than on a source the frame may hold a refusal against.
 */
function useCanvasRouteSource(path: string | undefined): {
  canvasSource: CanvasFrameSource | undefined;
  retry: () => void;
} {
  const firstTry = useMemo(
    () => (path === undefined ? undefined : siteCanvasSource(path)),
    [path]
  );
  const [retried, setRetried] = useState<{
    readonly path: string;
    readonly source: CanvasFrameSource;
  } | null>(null);
  if (retried !== null && retried.path !== path) setRetried(null);
  const retry = useCallback(() => {
    if (path !== undefined) {
      setRetried({ path, source: siteCanvasSource(path) });
    }
  }, [path]);
  return {
    canvasSource:
      retried !== null && retried.path === path ? retried.source : firstTry,
    retry,
  };
}

/**
 * The direction the canvas names for the page: the language being edited,
 * where the page is translated and so written in that language. A page that
 * is not translated has no language of its own (the site's default language
 * says nothing of the words on it: an Urdu page on an English site is still
 * Urdu), so none is named and the frame takes the direction from the page's
 * own words. The admin's own language never decides it.
 */
function canvasDirOf(
  locale: ReturnType<typeof useDocumentLocale>
): "ltr" | "rtl" | undefined {
  if (locale === null || !locale.documentLocalized) return undefined;
  return locale.rtl ? "rtl" : "ltr";
}

/** The canvas's source, its fallback and its direction, for the editor. */
export function useSiteCanvas(
  clientConfig: Record<string, unknown> | undefined
): SiteCanvas {
  const locale = useDocumentLocale();
  const configured = readCanvasPath(clientConfig);
  const path =
    configured === undefined
      ? undefined
      : canvasPathFor(configured, locale?.code ?? null);
  const { canvasSource, retry } = useCanvasRouteSource(path);
  const [refused, setRefused] = useState<CanvasFrameFallback | null>(null);
  const retryCanvas = useCallback(() => {
    // Nothing said about a fallback while the route loads again; the frame
    // says so again if it falls back from this source too.
    setRefused(null);
    retry();
  }, [retry]);
  const [siteChrome, setSiteChrome] = useState<SiteChromeDrawn>(NO_SITE_CHROME);
  return {
    canvasSource,
    canvasFallback: canvasSource === undefined ? null : refused,
    onCanvasFallback: setRefused,
    retryCanvas,
    canvasDir: canvasDirOf(locale),
    // Only the site's own canvas route has a layout around the page; the
    // editor's blank page never does.
    siteChrome: canvasSource === undefined ? NO_SITE_CHROME : siteChrome,
    onSiteChrome: setSiteChrome,
    siteHeaderFooter: readSiteHeaderFooter(clientConfig),
  };
}

/**
 * What stands where the canvas will be while what it draws with is on its
 * way: the site's style and components, and the site's canvas page.
 */
export function CanvasLoading(): JSX.Element {
  return (
    <p className="nx-inspector__note" data-canvas-state="loading">
      Loading this site’s styles and components…
    </p>
  );
}

/**
 * What the note above the canvas says when the site's canvas route cannot be
 * shown. A site that took too long is said as such; for the other reasons it
 * says what the author is looking at. Either way the author can try again,
 * and the Details link takes whoever runs the site to the docs. The reason itself stays on the note as a
 * state, for a test or whoever debugs it.
 */
const FALLBACK_NOTES: Readonly<Record<CanvasFrameFallback, string>> = {
  "not-ready":
    "Showing your blocks without the site’s styles. The site took too long to answer.",
  "not-served":
    "Shown without your site’s header, footer and styles. The site’s canvas page didn’t load.",
  "other-origin":
    "Shown without your site’s header, footer and styles. The site’s canvas page didn’t load.",
};

/**
 * The note above a canvas drawn without the site's layout, or nothing while
 * the site's own page is shown or the site has no canvas route.
 */
export function SiteLayoutNote({
  fallback,
  onRetry,
}: {
  fallback: CanvasFrameFallback | null;
  /** Load the site's canvas route again. */
  onRetry: () => void;
}): JSX.Element | null {
  if (fallback === null) return null;
  return (
    <p
      className="nx-inspector__note"
      role="status"
      data-canvas-state={`site-layout-${fallback}`}
    >
      {FALLBACK_NOTES[fallback]}{" "}
      {/*
        Offered whatever the reason, since any of them can pass: a page too
        slow to answer, one that answered with an error while the site's
        server restarts, or a request that failed outright, which leaves the
        frame a page it cannot reach, just as a page on another origin does.
      */}
      <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
        Try again
      </Button>{" "}
      <a
        href={CANVAS_ROUTE_DOCS_HREF}
        target="_blank"
        rel="noreferrer"
        className="nx-pb-hf-notice__link"
        // The visible word first, so a voice user can say what they see.
        aria-label="Details about the site’s canvas page (opens in a new tab)"
      >
        Details
      </a>
    </p>
  );
}
