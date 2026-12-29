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

/** The path the document shown was loaded at, or nothing the browser can say. */
function loadedAt(): string | undefined {
  const [entry] = performance.getEntriesByType("navigation");
  if (entry === undefined) return undefined;
  try {
    return new URL(entry.name, window.location.origin).pathname;
  } catch {
    return undefined;
  }
}

/**
 * Set on the history entry as its address is loaded as a document: the entry,
 * unlike anything held in memory, is still there after the load. It says that
 * loading this address was tried, whatever became of the document before.
 */
const TRIED = "nextlyLoadedAsDocument";

function wasTried(): boolean {
  const state: unknown = window.history.state;
  return typeof state === "object" && state !== null && TRIED in state;
}

/**
 * What to do with `pathname`:
 * - `draw`: it may be framed, or the document was loaded at it;
 * - `load`: load it as a document of its own first;
 * - `refuse`: the browser can't show that it was loaded there, though that was
 *   tried, so it isn't drawn: nothing would say which headers it was sent.
 */
export function unframedStanding(pathname: string): "draw" | "load" | "refuse" {
  if (!pathname.startsWith(UNFRAMED_PAGES_PREFIX)) return "draw";
  const loaded = loadedAt();
  if (loaded !== undefined && plain(loaded) === plain(pathname)) return "draw";
  return wasTried() ? "refuse" : "load";
}

/** Loads the address the browser is at, as a document of its own. */
export function loadThisAddress(): void {
  // On the browser's own method: the router listens to the patched one, and
  // this changes no address. What the entry already holds stays.
  const held: unknown = window.history.state;
  History.prototype.replaceState.call(
    window.history,
    { ...(typeof held === "object" ? held : {}), [TRIED]: true },
    ""
  );
  window.location.reload();
}
