/**
 * Whether the page the browser loaded is the one the address now names, for
 * the pages nobody may frame (`/admin/alone/`).
 *
 * The headers that forbid framing come with the document, and the admin moves
 * between its pages without loading one. A page reached that way would be
 * drawn in a document sent other headers, inside a frame those allow. So such
 * a page is drawn only in a document that was loaded at its own address.
 */
import { UNFRAMED_PAGES_PREFIX } from "nextly/config";

/** A path as both sides are compared: without the slash a host may add. */
const plain = (pathname: string): string =>
  pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

/** How the browser came by the document it shows, or nothing it can say. */
function loadedDocument(): { pathname: string; reloaded: boolean } | undefined {
  const [entry] = performance.getEntriesByType("navigation");
  if (entry === undefined) return undefined;
  try {
    return {
      pathname: new URL(entry.name, window.location.origin).pathname,
      reloaded: (entry as PerformanceNavigationTiming).type === "reload",
    };
  } catch {
    return undefined;
  }
}

/**
 * What to do with `pathname`:
 * - `draw`: it may be framed, or the document was loaded at it;
 * - `load`: load it as a document of its own first;
 * - `refuse`: the browser can't show that it was loaded there, even after a
 *   reload, so it isn't drawn: nothing would say which headers it was sent.
 */
export function unframedStanding(pathname: string): "draw" | "load" | "refuse" {
  if (!pathname.startsWith(UNFRAMED_PAGES_PREFIX)) return "draw";
  const loaded = loadedDocument();
  if (loaded === undefined) return "refuse";
  if (plain(loaded.pathname) === plain(pathname)) return "draw";
  return loaded.reloaded ? "refuse" : "load";
}

/** Loads the address the browser is at, as a document of its own. */
export function loadThisAddress(): void {
  window.location.reload();
}
