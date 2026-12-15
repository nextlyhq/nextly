/**
 * The site's own breakpoints, offered as preview viewports.
 *
 * ## Why this lives in the plugin
 *
 * A site's breakpoints are page-builder data: they are stored in this plugin's
 * `site-style` single, they are author-named, and there are up to seven of them
 * per axis. Core does not know that slug and the admin package depends on
 * neither this plugin nor `blocks-engine`, so neither can read them — and
 * neither should, because a site that does not use the page builder has none
 * and would be offered widths its stylesheet never breaks at.
 *
 * So the plugin supplies them through the surface core already reads. This is
 * the same shape as `previewUrlFromTemplate`: an application composes it into
 * its own collection config, and core evaluates it without knowing where the
 * answer came from.
 *
 * ## Why a function rather than a list
 *
 * Breakpoints are edited in the page builder, so a list captured when the
 * config was defined goes stale the moment an author changes one — and a stale
 * preset sizes the frame to a width the site no longer uses, which is the exact
 * failure preset widths exist to avoid. The function is evaluated per mint, on
 * the server, where the current value is readable.
 *
 * ## Why a device is offered at a typical width, not at its bound
 *
 * As the editor's canvas previews it: a sample, not a limit. Tablet is offered
 * at 820 and Mobile at 390 with the built-in sizes, never at 1024 and 640, the
 * widest screens of each range, where a phone preview hides what a real phone
 * shows. The width is always inside the device's own range, so the frame
 * shows the layout the label names.
 *
 * @module preview-viewports
 */
import type { BreakpointContext, BreakpointSet } from "@nextlyhq/blocks-engine";
import { breakpointContexts } from "@nextlyhq/blocks-engine";
import type { PreviewViewport } from "nextly/config";

import { siteBreakpoints, type SiteStyleOptions } from "./site-style";
import { loadSiteStyle, type SiteStyleReader } from "./site-style-storage";

/**
 * Map a site's viewport breakpoints onto preview viewports.
 *
 * Read through `breakpointContexts` rather than off the stored array, because
 * that reader is what decides which definitions the STYLE COMPILER accepts — it
 * drops a definition whose bound it cannot use and claims each id once. Reading
 * the raw array instead would let the preview offer a width the compiled sheet
 * has no rule for, so the frame would sit at a tier the site never renders.
 */
export function siteStyleViewports(
  breakpoints: BreakpointSet | undefined
): PreviewViewport[] {
  if (breakpoints === undefined) return [];

  /*
   * The label comes from the stored definition and the width from the reader,
   * joined on BOTH, because the id alone does not identify a definition.
   *
   * Two definitions can claim one id — config defaults never pass through
   * `checkStoredBreakpoints`, so nothing upstream refuses them — and the two
   * sides then pick different ones: `breakpointContexts` sorts width-descending
   * and keeps the first claim, while a map built over the raw array keeps the
   * last. The result is a preset carrying one tier's name at another's width,
   * which is worse than dropping either: the author reads a label they wrote
   * and gets a frame the compiled sheet has no rule for under that name.
   *
   * `BreakpointContext` carries no label — it is the compiler's view — so this
   * is the one place the two have to be brought together. Keying on the width
   * as well makes it a lookup for the definition that SURVIVED rather than a
   * second guess at which one that was: `breakpointContexts` copies `maxWidth`
   * from the definition verbatim, so wherever two rows differ in either field
   * the pair identifies the survivor exactly, and no tie-break of the
   * compiler's is restated here to drift out of step with it.
   *
   * Where two rows repeat BOTH, the pair stops separating them, and the only
   * thing left to match on is the order they were read in.
   */
  const labels = new Map<string, string>();
  for (const def of breakpoints.viewport) {
    const key = labelKey(def.id, def.maxWidth);
    // FIRST wins, as `breakpointContexts` keeps the first id it claims. Built
    // by overwriting, this would keep the LAST label while the compiler emitted
    // the first — the same mispairing the key exists to prevent, surviving in
    // the one case the key cannot tell apart. The label is not interchangeable
    // just because the width is: an author reads the name, and it should belong
    // to the row that survived.
    if (!labels.has(key)) labels.set(key, def.label);
  }

  const contexts = breakpointContexts(breakpoints);
  const bounds = contexts.flatMap(context =>
    context.axis === "viewport" && typeof context.maxWidth === "number"
      ? [context.maxWidth]
      : []
  );
  return contexts
    .map(context => offerableViewport(context, labels, bounds))
    .filter((viewport): viewport is PreviewViewport => viewport !== null);
}

/**
 * The key that identifies ONE breakpoint definition.
 *
 * A NUL separator, because ids come from stored data: with a printable joiner,
 * an id containing it could be made to collide with a different id-and-width
 * pair, which is the same mispairing this key exists to prevent.
 */
function labelKey(id: string, maxWidth: number | undefined): string {
  return `${id}\u0000${String(maxWidth)}`;
}

/**
 * One context as an offerable viewport, or `null` where it cannot be one.
 *
 * Separated from the walk above so each reason to decline is a single named
 * condition rather than another branch in a loop that also builds a list.
 */
function offerableViewport(
  context: BreakpointContext,
  labels: ReadonlyMap<string, string>,
  bounds: readonly number[]
): PreviewViewport | null {
  if (context.axis !== "viewport") return null;

  // The BASE tier has no upper bound by construction — it is "everything
  // wider" — so there is no width to offer for it, and the pane's own
  // Responsive option is what covers that case honestly.
  if (typeof context.maxWidth !== "number") return null;

  // An id with no stored label cannot be named to an author, and a control
  // showing a raw id is worse than one option fewer.
  const label = labels.get(labelKey(context.id, context.maxWidth));
  if (label === undefined || label.trim() === "") return null;

  return { label, width: sampleWidth(context.maxWidth, bounds) };
}

/** The widest a phone's screen size reaches; past it, a tablet. */
const PHONE_WIDEST = 640;
/** The widest a tablet's screen size reaches; past it, a computer. */
const TABLET_WIDEST = 1024;
/** A typical phone (about 390px), tablet (about 820px) and computer (1280px). */
const TYPICAL_WIDTH = { phone: 390, tablet: 820, computer: 1280 } as const;

/**
 * The width a device is offered at: the typical width for its kind of screen,
 * brought inside the widths it styles, from one past the next narrower bound
 * up to its own. A Tablet up to 768 is offered at 768, a phone size up to 360
 * at 360.
 *
 * The editor canvas's own rule (`previewWidth` in the builder's
 * `canvas-width.ts`), restated because this runs on the server, where the
 * builder's client entry cannot be imported; `preview-viewports.test.ts`
 * holds the two to the same answers, so the preview and the canvas never
 * show a device at different widths.
 */
function sampleWidth(bound: number, bounds: readonly number[]): number {
  const narrower = Math.max(0, ...bounds.filter(other => other < bound));
  const typical =
    bound <= PHONE_WIDEST
      ? TYPICAL_WIDTH.phone
      : bound <= TABLET_WIDEST
        ? TYPICAL_WIDTH.tablet
        : TYPICAL_WIDTH.computer;
  return Math.min(bound, Math.max(narrower + 1, typical));
}

/**
 * A `breakpoints` declaration that reads this site's own tiers at mint time.
 *
 * Compose it into a collection's preview config:
 *
 * ```typescript
 * admin: {
 *   preview: {
 *     url: previewUrlFromTemplate("/blocks/{slug}"),
 *     breakpoints: previewViewportsFromSiteStyle({
 *       // Dynamic, because a static import of the reader would cycle back
 *       // through the config this collection is declared in.
 *       reader: async () => (await import("../lib/site-content")).siteReader,
 *     }),
 *   },
 * }
 * ```
 */
export function previewViewportsFromSiteStyle(args: {
  /**
   * How to obtain a reader, rather than a reader.
   *
   * A PROVIDER because this is composed into a collection's config, and a
   * reader does not exist at that moment — the one an application builds is
   * assembled from the config itself, so importing it here is a cycle rather
   * than an inconvenience. Measured in the playground: its `siteReader` module
   * imports `nextly.config`, which imports the collection this would be
   * declared on.
   *
   * Deferring it also matches when the answer is needed. This runs per mint, on
   * the server, long after any reader exists.
   */
  reader: () => SiteStyleReader | Promise<SiteStyleReader>;
  /** The site style the site's code states, locks included. */
  defaults?: SiteStyleOptions;
}): () => Promise<PreviewViewport[]> {
  return async () => {
    const nextly = await args.reader();
    const style = await loadSiteStyle({
      nextly,
      ...(args.defaults === undefined ? {} : { defaults: args.defaults }),
    });
    // The site's sizes as the canvas and the published page read them, the
    // built-in ones for a site stating none.
    return siteStyleViewports(siteBreakpoints(style));
  };
}
