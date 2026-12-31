/**
 * What the site's one content route needs from the page builder to answer
 * every path: who holds the path (a page, or a collection's entry), the
 * addresses to pre-render, and each collection's published template.
 *
 * `@nextlyhq/blocks-react/next` serves pages and entries but cannot import
 * this plugin to learn who holds an address, so the route takes a provider
 * and this is the plugin's. It answers from the address store, the same
 * store every save's collision check writes, so what is checked is what is
 * served.
 *
 * @module page-content
 */
import type { ReactNode } from "react";

import {
  CONTENT_ADDRESS_SERVICE,
  type ContentAddressHolder,
  type ContentAddressService,
} from "./address-claims/content-addresses";
import {
  entryDesignKey,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_CONTENT_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_PICKS_SLUG,
  TEMPLATES_SLUG,
} from "./collections/templates";
import { PAGE_BUILDER_PLUGIN_NAME } from "./library-contract";
import { drawingDesign } from "./templates/entry-designs";
import {
  PICK_ENTRY_FIELD,
  PICK_TEMPLATE_FIELD,
} from "./templates/template-picks-contract";

export type { ContentAddressHolder } from "./address-claims/content-addresses";

/** The Direct API reads the provider makes. */
export interface PageBuilderContentDirectApi {
  /** The installed plugins' services, where the address store is offered. */
  readonly plugins?: unknown;
  find(args: Record<string, unknown>): Promise<{ items: readonly unknown[] }>;
}

/**
 * Options for {@link pageBuilderContent}. Every one defaults.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export interface PageBuilderContentOptions {
  /**
   * The instance to read through. Defaults to the process's Nextly,
   * resolved per read. It must offer the installed plugins' services, as a
   * booted instance does.
   */
  readonly nextly?: PageBuilderContentDirectApi;
  /** The templates collection's slug, where the host renamed it. */
  readonly templatesCollection?: string;
  /**
   * The slug entries' picks of an alternate template are kept under, where
   * the host renamed it.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly templatePicksCollection?: string;
  /**
   * The site's per-request nonce, where its policy uses one: read once per
   * page and handed to the page's own code in both places, as a site hands
   * it to `<SiteCode>`. Reading it makes the page dynamic, which a
   * nonce-based policy already does.
   *
   * @experimental Settles with page code.
   */
  readonly nonce?: () => string | undefined | Promise<string | undefined>;
}

/**
 * A published template the route draws an entry with: its collection's, or
 * the entry's own design.
 */
export interface PageBuilderContentTemplate {
  readonly id: string;
  /** The template's block document. */
  readonly document: unknown;
  /** Set where this is the entry's own design, not its collection's. */
  readonly own?: true;
}

/**
 * The paths many documents of `collection` are served at in `locale`, in one
 * read of the address store.
 */
type StoreEntryPaths = (
  collection: string,
  ids: readonly string[],
  locale: string | undefined
) => Promise<ReadonlyMap<string, string | null>>;

/**
 * What the content route takes from the page builder.
 *
 * Structurally the route's own config, stated here rather than imported so
 * this entry stays free of the renderer's Next-coupled subpath; a route that
 * is handed this is type-checked against the real one.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export interface PageBuilderContentProvider {
  /**
   * What the route draws around every page and entry it serves: the page's
   * own code (`<PageCode>`), its head's before the page and its end of
   * body's after it, from the page's own stored document. Restated rather
   * than imported, so this plugin's root never depends on the route's
   * package.
   *
   * @experimental Settles with page code.
   */
  readonly around: (args: {
    readonly document: unknown;
    /**
     * The entry the page was read as, where the route gives it: page code is
     * drawn for a published read only (`isDraftRead`).
     */
    readonly entry?: unknown;
  }) => Promise<{ readonly before?: ReactNode; readonly after?: ReactNode }>;
  readonly resolveAddress: (
    locale: string | undefined,
    path: string
  ) => Promise<ContentAddressHolder | null>;
  readonly addresses: (
    locale: string | undefined,
    limit: number,
    under: readonly string[]
  ) => Promise<readonly (readonly string[])[]>;
  readonly addressCollections: () => Promise<readonly string[]>;
  readonly entryPath: (
    collection: string,
    id: string,
    locale: string | undefined
  ) => Promise<string | null>;
  /**
   * The paths many documents of `collection` are served at, in one read of
   * the store, as `entryPath` answers each. It names that `entryPath`
   * (`batchOf`), so a site that spreads this and passes its own `entryPath`
   * has its links asked of its own rather than of the store.
   *
   * @experimental
   */
  readonly entryPaths: StoreEntryPaths & {
    readonly batchOf: PageBuilderContentProvider["entryPath"];
  };
  readonly templates: {
    readonly collection: string;
    readonly read: (
      collection: string,
      locale: string | undefined
    ) => Promise<PageBuilderContentTemplate | null>;
    /**
     * The entry's own published design, else the published alternate
     * template it picked, else its collection's published default template,
     * else null, as the public reads them.
     *
     * @experimental Settles with entries' own designs.
     */
    readonly readFor: (
      collection: string,
      id: string,
      locale: string | undefined
    ) => Promise<PageBuilderContentTemplate | null>;
    /**
     * The collections besides the templates whose writes change what
     * `readFor` answers: where entries' picks are kept, so a pick refreshes
     * the entry's cached page.
     *
     * @experimental Settles when collection templates ship.
     */
    readonly readForCollections: readonly string[];
  };
}

/** How many addresses one read of the store takes while pre-rendering. */
const ADDRESS_PAGE = 500;

/**
 * The columns `readFor` reads: which rows they are, and the design. The
 * template's other fields (its title, its address, its lineage) never reach
 * an entry's page.
 */
const DESIGN_SELECT = {
  id: true,
  [TEMPLATE_COLLECTION_FIELD]: true,
  [TEMPLATE_ENTRY_FIELD]: true,
  [TEMPLATE_ALTERNATE_OF_FIELD]: true,
  [TEMPLATE_CONTENT_FIELD]: true,
};

/** A templates row as the route draws an entry with it. */
function drawnWith(row: Record<string, unknown>): PageBuilderContentTemplate {
  const drawn = {
    id: String(row.id),
    document: row[TEMPLATE_CONTENT_FIELD] ?? null,
  };
  const entry = row[TEMPLATE_ENTRY_FIELD];
  return typeof entry === "string" && entry !== ""
    ? { ...drawn, own: true }
    : drawn;
}

/**
 * Whether `entry` was read as a draft rather than as published: a working
 * draft laid over a published page (the read's `_isWorkingDraft`), or a page
 * never published (`status: "draft"`).
 */
function isDraftRead(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const read = entry as { _isWorkingDraft?: unknown; status?: unknown };
  return read._isWorkingDraft === true || read.status === "draft";
}

/**
 * Serve the site's pages and collections' entries from the address store.
 *
 * ```ts
 * import { createContentPage } from "@nextlyhq/blocks-react/next";
 * import { pageBuilderContent } from "@nextlyhq/plugin-page-builder";
 *
 * createContentPage({
 *   pages: { collections: ["pages"], field: "content" },
 *   ...pageBuilderContent(),
 * });
 * ```
 *
 * The holder of a path is read as last committed, as the system: the store
 * holds only published documents' addresses, and a visitor has no right to
 * read it otherwise. A template is read as the public reads it, published
 * only, and so is an entry's own design: a draft one never reaches the
 * public page, which keeps the collection's template until it is published.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export function pageBuilderContent(
  options: PageBuilderContentOptions = {}
): PageBuilderContentProvider {
  const templates = options.templatesCollection ?? TEMPLATES_SLUG;
  const picks = options.templatePicksCollection ?? TEMPLATE_PICKS_SLUG;
  // Resolved per read rather than captured, for the reason
  // `pageBuilderLayouts` gives: a route module is loaded before Nextly has
  // booted, and `getCachedNextly` waits for the boot.
  const nextly = async (): Promise<PageBuilderContentDirectApi> =>
    options.nextly ??
    ((await (
      await import("@nextlyhq/plugin-sdk")
    ).getCachedNextly()) as unknown as PageBuilderContentDirectApi);
  const service = async (): Promise<ContentAddressService> =>
    addressServiceOf(await nextly());
  const entryPath: PageBuilderContentProvider["entryPath"] = async (
    collection,
    id,
    locale
  ) => (await service()).pathHeldBy(locale, collection, id);
  return {
    around: async ({ document, entry }) => {
      // Never on a draft read: a signed-in preview route can serve a working
      // draft, or a page never published, through its draft gate without
      // Next's draft-mode cookie, so `<PageCode>`'s own draft-mode check
      // would let unpublished code run there.
      if (isDraftRead(entry)) return {};
      // Imported at call time: this module is reached from the package
      // root, which a browser bundle imports, and `<PageCode>` reads the
      // request's draft mode.
      const { PageCode } = await import("./site");
      const nonce = await options.nonce?.();
      const withNonce = nonce === undefined ? {} : { nonce };
      return {
        before: await PageCode({ slot: "head", document, ...withNonce }),
        after: await PageCode({ slot: "body", document, ...withNonce }),
      };
    },
    resolveAddress: async (locale, path) =>
      (await service()).holderAt(locale, path),
    addresses: async (locale, limit, under) => {
      const store = await service();
      const paths: string[][] = [];
      for (let page = 1; paths.length < limit; page += 1) {
        const read = await store.addresses(locale, {
          limit: ADDRESS_PAGE,
          page,
        });
        // Only the paths under the route's mount count toward its limit, so
        // addresses elsewhere never crowd out the ones it serves.
        const within = read.paths.filter(path =>
          under.every((part, at) => path[at] === part)
        );
        paths.push(...within.slice(0, limit - paths.length));
        if (page * ADDRESS_PAGE >= read.total || read.paths.length === 0) {
          break;
        }
      }
      return paths;
    },
    addressCollections: async () => (await service()).collections(),
    entryPath,
    entryPaths: Object.assign(
      (async (collection, ids, locale) =>
        (await service()).pathsHeldBy(
          locale,
          collection,
          ids
        )) satisfies StoreEntryPaths,
      { batchOf: entryPath }
    ),
    templates: {
      collection: templates,
      readForCollections: [picks],
      read: async (collection, locale) => {
        const { items } = await (
          await nextly()
        ).find({
          collection: templates,
          where: { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
          status: "published",
          overrideAccess: false,
          limit: 1,
          depth: 0,
          ...(locale === undefined ? {} : { locale }),
        });
        const row = items[0] as Record<string, unknown> | undefined;
        if (row === undefined) return null;
        // Compared again exactly: a database may compare the text loosely.
        if (row[TEMPLATE_COLLECTION_FIELD] !== collection) return null;
        return drawnWith(row);
      },
      readFor: async (collection, id, locale) =>
        readEntryDesign(
          await nextly(),
          { templates, picks },
          { collection, id },
          locale
        ),
    },
  };
}

/**
 * The design an entry is drawn with: its own published design, else the
 * published alternate template it picked, else its collection's published
 * default, each read as the public reads it, or null. The content route and
 * the form receiver both draw an entry through this one read, so a form is
 * found in the design its page shows.
 */
export async function readEntryDesign(
  api: PageBuilderContentDirectApi,
  stores: { readonly templates: string; readonly picks: string },
  entry: { readonly collection: string; readonly id: string },
  locale: string | undefined
): Promise<PageBuilderContentTemplate | null> {
  const { collection, id } = entry;
  const key = entryDesignKey(collection, id);
  const picked = await pickedBy(api, stores.picks, key);
  // The own design, the picked alternate and the collection's default
  // in one read: the first two are found by unique fields and the
  // alternate by its id, so at most one row answers each, even where
  // the database compares text loosely, and three rows are all there
  // are.
  const { items } = await api.find({
    collection: stores.templates,
    where: {
      or: [
        { [TEMPLATE_ENTRY_FIELD]: { equals: key } },
        { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
        ...(picked === null ? [] : [{ id: { equals: picked } }]),
      ],
    },
    status: "published",
    overrideAccess: false,
    select: DESIGN_SELECT,
    limit: 3,
    depth: 0,
    ...(locale === undefined ? {} : { locale }),
  });
  const rows = items as readonly Record<string, unknown>[];
  // Compared again exactly, as `read` compares: the own design, then
  // the pick where it names an alternate of this collection, then the
  // default.
  const row = await drawingDesign(
    rows.find(found => found[TEMPLATE_ENTRY_FIELD] === key),
    () =>
      rows.find(
        found =>
          picked !== null &&
          String(found.id) === picked &&
          found[TEMPLATE_ALTERNATE_OF_FIELD] === collection
      ),
    () => rows.find(found => found[TEMPLATE_COLLECTION_FIELD] === collection)
  );
  return row === null ? null : drawnWith(row);
}

/**
 * The alternate the entry keyed `key` picked, by id, or null where it picked
 * none. Read as the system: a pick names entries by id, a draft's among them,
 * so no visitor may list picks, and this read answers one template id for an
 * entry the route is already serving. The template itself is then read as
 * the public reads it, published only.
 */
async function pickedBy(
  nextly: PageBuilderContentDirectApi,
  picks: string,
  key: string
): Promise<string | null> {
  const { items } = await nextly.find({
    collection: picks,
    where: { [PICK_ENTRY_FIELD]: { equals: key } },
    overrideAccess: true,
    select: { [PICK_ENTRY_FIELD]: true, [PICK_TEMPLATE_FIELD]: true },
    limit: 1,
    depth: 0,
  });
  const row = items[0] as Record<string, unknown> | undefined;
  // Compared again exactly: a database may compare the key loosely.
  if (row === undefined || row[PICK_ENTRY_FIELD] !== key) return null;
  const template = row[PICK_TEMPLATE_FIELD];
  return typeof template === "string" && template !== "" ? template : null;
}

/**
 * The address service the instance offers, or a refusal saying why there is
 * none: an instance without this plugin installed cannot answer who holds a
 * path, and answering "nobody" would serve every page as not found.
 */
function addressServiceOf(
  nextly: PageBuilderContentDirectApi
): ContentAddressService {
  const service = fieldOf(
    fieldOf(nextly.plugins, PAGE_BUILDER_PLUGIN_NAME),
    CONTENT_ADDRESS_SERVICE
  );
  if (
    typeof service === "object" &&
    service !== null &&
    typeof (service as { holderAt?: unknown }).holderAt === "function"
  ) {
    return service as ContentAddressService;
  }
  throw new Error(
    "[page-builder] the content route reads addresses through the page builder plugin, which this Nextly instance does not have installed."
  );
}

/** One field of a value read as an object, or `undefined` when it is not one. */
function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Readonly<Record<string, unknown>>)[key];
}
