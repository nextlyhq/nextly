/**
 * What a published page route needs to draw each page's header and footer.
 *
 * `@nextlyhq/blocks-react/next` draws the regions but cannot import this
 * plugin to learn where the site's default header and footer are kept, so the
 * route takes a provider and this is the plugin's. It reads the defaults the
 * way every other path reads them, through `readLayoutSettings`, and names the
 * Single it read so a change of default reaches the pages that use it.
 *
 * The header & footer sets were dropped, so the provider names no default set
 * (`readDefault` answers `null`) and its `collection` is the name the sets
 * were kept under, where nothing is read. Both stay so a route typed against
 * the provider keeps compiling.
 *
 * @module page-layouts
 */
import type { StoredSiteParts } from "@nextlyhq/blocks-engine";

import { PAGE_PART_NONE_FIELDS } from "./default-layout/part-fields";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./default-layout/settings-single";
import {
  readLayoutSettings,
  type DefaultLayoutDirectApi,
  type LayoutSettings,
} from "./default-layout/store";

/**
 * Options for {@link pageBuilderLayouts}. Every one defaults.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export interface PageBuilderLayoutsOptions {
  /**
   * The instance to read through, for a route that reads through a reader of
   * its own (a per-tenant setup). Defaults to the process's Nextly, resolved
   * per read.
   */
  readonly nextly?: Pick<DefaultLayoutDirectApi, "findSingle">;
  /**
   * The header & footer sets' collection, where the host renamed it.
   *
   * @deprecated The sets were dropped; it only names the provider's
   * `collection`, where nothing is read.
   */
  readonly layoutsCollection?: string;
  /** The settings Single's slug, where the host renamed it. */
  readonly settingsSingle?: string;
}

/**
 * The provider a blocks page route takes as `layouts`.
 *
 * Structurally the route's `BlocksLayoutsProvider`, stated here rather than
 * imported so this entry stays free of the renderer's Next-coupled subpath; a
 * route that is handed this is type-checked against the real one.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export interface PageBuilderLayoutsProvider {
  /** The site's default header & footer set: always `null`, the sets were dropped. */
  readonly readDefault: () => Promise<string | null>;
  /** The site's default header and default footer, as the settings store them. */
  readonly readPartDefaults: () => Promise<StoredSiteParts>;
  readonly singles: readonly string[];
  readonly collection: string;
  /**
   * Where the page builder's pages store each part's choice. The route reads
   * these only because they are named here, so a collection of another
   * plugin's keeps whatever it means by a `header` field.
   */
  readonly pageFields: {
    readonly header: string;
    readonly noHeader: string;
    readonly footer: string;
    readonly noFooter: string;
  };
}

/**
 * Draw this route's pages with their header and footer, from the page
 * builder's store.
 *
 * ```ts
 * import { pageBuilderLayouts } from "@nextlyhq/plugin-page-builder";
 *
 * createBlocksPage({
 *   collections: ["pages"],
 *   field: "content",
 *   layouts: pageBuilderLayouts(),
 * });
 * ```
 *
 * A Single's route takes the same provider, and draws the Single inside the
 * site's default header and footer, with no choice of its own:
 * `createSinglePage({ slug: "landing-page", field: "content", layouts: pageBuilderLayouts() })`.
 *
 * The default is read as the system, because a visitor reading a public page
 * has no right to read site settings and must still get the site's header.
 * It reads and never writes.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export function pageBuilderLayouts(
  options: PageBuilderLayoutsOptions = {}
): PageBuilderLayoutsProvider {
  const settings = options.settingsSingle ?? PAGE_BUILDER_SETTINGS_SLUG;
  // The name the sets were kept under, which the provider still names.
  const layouts = options.layoutsCollection ?? "layouts";
  // The route may ask for each part's default more than once in the same
  // turn: one read answers them, rather than reading the Single per ask. It
  // is shared within that turn only: a render that starts later reads afresh,
  // so it never joins a read that began before a settings write it should
  // see.
  let inFlight: Promise<LayoutSettings> | undefined;
  const readSettings = (): Promise<LayoutSettings> => {
    inFlight ??= (async () => {
      // Resolved per read rather than captured, through the plugin SDK as
      // the plugin's other paths outside a route resolve it: a route module
      // is loaded before Nextly has booted, and `getCachedNextly` waits for
      // the boot that a captured instance would have raced.
      const nextly =
        options.nextly ??
        (await (await import("@nextlyhq/plugin-sdk")).getCachedNextly());
      return await readLayoutSettings(nextly, { settings });
    })();
    const started = inFlight;
    queueMicrotask(() => {
      if (inFlight === started) inFlight = undefined;
    });
    return started;
  };
  return {
    readDefault: () => Promise.resolve(null),
    readPartDefaults: async () => (await readSettings()).parts,
    singles: [settings],
    collection: layouts,
    // The component a part names is stored under the part's own name.
    pageFields: {
      header: "header",
      noHeader: PAGE_PART_NONE_FIELDS.header,
      footer: "footer",
      noFooter: PAGE_PART_NONE_FIELDS.footer,
    },
  };
}
