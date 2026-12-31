/**
 * What the entry designs route answers, with no runtime imports, so the admin
 * and the route share one description of it.
 *
 * `GET /templates/entry-designs?collection=<slug>` lists the own designs of a
 * collection's entries, newest edit first, in the list envelope, capped at
 * {@link ENTRY_DESIGNS_MAX}. With `&entry=<id>` it answers that one entry's
 * own design, or none: the lookup a surface asks whether an entry has one,
 * since a capped list cannot say so. With `&entries=<id>,<id>` it answers the
 * own designs of those entries alone, at most {@link ENTRY_DESIGNS_ENTRIES_MAX}
 * of them: the lookup a list asks for the rows on its screen, whose designs
 * may lie past the capped list. Asked with `?template=<id>` instead, it
 * answers for the collection that template draws or, for an entry's own
 * design, for that design's entry alone.
 *
 * Its `meta` carries what every surface needs beside the list: the
 * collection's default template and its alternates, which alternate each
 * entry asked about picked, whether the caller could read templates at all,
 * whether the collection may have one, what the caller may make and pick,
 * and the collection's names. Everything is read as the caller: a caller who may not
 * read the collection or the templates is answered an empty list and no
 * template, and an own design is listed only when the caller may read its
 * entry. `meta.hasNext` says the list may not be the whole: cut at its bound,
 * or stopped before every own design was looked at, so a surface says "and
 * perhaps more" rather than presenting it, or its emptiness, as definitive.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/entry-designs-contract
 */
import type { PaginationMeta } from "@nextlyhq/plugin-sdk";

/** Where the read is served, under the plugin's route prefix. */
export const ENTRY_DESIGNS_ROUTE_PATH = "/templates/entry-designs";

/** The query parameters the read takes. */
export const ENTRY_DESIGNS_PARAMS = {
  collection: "collection",
  entry: "entry",
  entries: "entries",
  template: "template",
  frame: "frame",
  locale: "locale",
} as const;

/**
 * The most own designs one read lists. Own designs are the exception in a
 * collection, so a list this long is already more than a screen shows; past
 * it, or where the read stopped before looking at every own design, as it
 * does for a caller who may read only some of the collection's entries,
 * `meta.hasNext` says the list may not be the whole.
 */
export const ENTRY_DESIGNS_MAX = 500;

/**
 * The most entries one `entries` lookup names: a page of an entry list with
 * room to spare, since the largest page a list offers is 50 rows. A lookup
 * naming more is refused rather than cut, because a cut list answers for
 * entries other than the ones asked about.
 */
export const ENTRY_DESIGNS_ENTRIES_MAX = 100;

/** A template's state, as stored. */
export type TemplateState = "draft" | "published";

/** One entry's own design. */
export interface EntryDesignItem {
  /** The own design's id, in the templates collection. */
  readonly id: string;
  /** The id of the entry it serves. */
  readonly entryId: string;
  /** Its name in the admin: the entry's title when it was given. */
  readonly title: string;
  readonly status: TemplateState;
  /** When it was last saved, or null where the row says not. */
  readonly updatedAt: string | null;
}

/** A collection's template, as the surfaces name it. */
export interface CollectionTemplate {
  readonly id: string;
  readonly title: string;
  readonly status: TemplateState;
}

/**
 * The published design an entry is drawn with on the site, as the page editor
 * draws it around the entry's own design: its frame.
 *
 * @experimental Settles when collection templates ship.
 */
export interface EntryFrame {
  /** The design's id, in the templates collection. */
  readonly id: string;
  /** Its name in the admin. */
  readonly title: string;
  /** Its PUBLISHED block document, as a visitor's page is drawn with it. */
  readonly document: unknown;
  /**
   * The PUBLISHED definitions of the components it places, nested ones
   * included, by id: what a visitor's page draws them with, never a working
   * draft of one.
   */
  readonly definitions?: Readonly<Record<string, unknown>>;
  /** Set where this is the entry's own design, not its collection's. */
  readonly own?: true;
}

/** What the read says beside the list. */
export interface EntryDesignsMeta extends PaginationMeta {
  /**
   * The collection's default template, or null where it has none the caller
   * may read: what every entry that picks no alternate is drawn with.
   */
  readonly template: CollectionTemplate | null;
  /**
   * Whether the caller could read templates and the collection, so `template`
   * and the list say what is stored. False, both were withheld: a surface
   * says nothing about the collection's template rather than "it has none".
   */
  readonly templateReadable: boolean;
  /** Whether the collection may have a template at all. */
  readonly templateAllowed: boolean;
  /**
   * Whether the caller may create the collection's template: it may have one,
   * has none, and the caller may create templates.
   */
  readonly mayCreateTemplate: boolean;
  /**
   * The collection's alternate templates the caller may read, by name: the
   * named templates an entry may pick instead of the default (`template`),
   * which the Design section's picker lists after it.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly alternates: readonly CollectionTemplate[];
  /**
   * Which alternate each entry asked about (`entry`, or `entries`) picked,
   * by entry id: an entry not named picked none and is drawn with the
   * default. Only for entries the caller may read; empty for the
   * collection's list.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly picks: Readonly<Record<string, string>>;
  /**
   * Whether the caller may pick the template of the entry asked about, as
   * they may update it; for the collection's list, whether they may update
   * its entries at all.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly mayPick: boolean;
  /**
   * Whether the caller may make an entry's existing own design a template:
   * they may create and update templates.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly mayMakeTemplate: boolean;
  /**
   * Where the site's own code shows the collection's entries rather than the
   * page builder: the collection declares a public address (`publicAddress`)
   * and the page builder has no template address for it, in code or stored
   * on its template. `address` is the asked entry's path there, or null for
   * the collection's list or an entry with no value yet to fill it. Null
   * where the page builder would serve the entries, or nothing declares
   * where they are shown.
   */
  readonly servedBySite: { readonly address: string | null } | null;
  /**
   * Where the page builder serves the collection's entries: the template
   * address declared in code, else the one stored on its template, else
   * null. Without one, no entry of the collection is a page drawn by the
   * page builder, published template or own design alike. Null too where
   * the templates were withheld (`templateReadable` false), as the template
   * itself is.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly address: string | null;
  /**
   * The asked entry's own page where the page builder serves the entries
   * (`address` is set): its path, read as the caller, so only for an entry
   * the caller may read, and only once it has a published version; null
   * where it has none yet, where no single entry was asked about, or where
   * the collection has no address.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly entryPage: string | null;
  /**
   * Whether the collection has pages (`collectionHasPages`): an address
   * declared in code, the page builder's or the site's own, or a template
   * already. Only then is the entry's Design card drawn. False where the
   * templates were withheld, as the template itself is.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly hasPages: boolean;
  /** The one entry the read was asked about, or null for the collection's list. */
  readonly entry: string | null;
  /**
   * Only where the read was asked for it (`frame=1`, with one `entry`): the
   * published design the site draws that entry with, read as a visitor reads
   * it, or null where none is published or the caller may not read the
   * entry. Absent when not asked.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly frame?: EntryFrame | null;
  /** The templates collection's slug as the site resolved it. */
  readonly templatesCollection: string;
  /** The collection's names, for the words every surface uses. */
  readonly names: { readonly singular: string; readonly plural: string };
  /** The collection answered for, by slug; empty when there is none. */
  readonly collection: string;
}

/** The read's answer. */
export interface EntryDesignsResponse {
  readonly items: readonly EntryDesignItem[];
  readonly meta: EntryDesignsMeta;
}

/** The read's path for one collection. */
export function entryDesignsPath(collection: string): string {
  return `${ENTRY_DESIGNS_ROUTE_PATH}?${ENTRY_DESIGNS_PARAMS.collection}=${encodeURIComponent(collection)}`;
}

/** The read's path for one entry's own design, or none. */
export function entryDesignPath(collection: string, entry: string): string {
  return `${entryDesignsPath(collection)}&${ENTRY_DESIGNS_PARAMS.entry}=${encodeURIComponent(entry)}`;
}

/**
 * The read's path for one entry with its frame (`meta.frame`): the published
 * design the site draws it with, in `locale` where given, which the page
 * editor draws around it.
 *
 * @experimental Settles when collection templates ship.
 */
export function entryFramePath(
  collection: string,
  entry: string,
  locale?: string
): string {
  const frame = `${entryDesignPath(collection, entry)}&${ENTRY_DESIGNS_PARAMS.frame}=1`;
  return locale === undefined
    ? frame
    : `${frame}&${ENTRY_DESIGNS_PARAMS.locale}=${encodeURIComponent(locale)}`;
}

/**
 * {@link entryDesignPath} as a template over an entry edit page's ids, which
 * the admin fills in, each URI-component encoded, to start the Design
 * section's read as the page opens: the same path, so the section's own read
 * takes the started one.
 */
export const ENTRY_DESIGN_STARTUP_PATH: string = `${ENTRY_DESIGNS_ROUTE_PATH}?${ENTRY_DESIGNS_PARAMS.collection}={collection}&${ENTRY_DESIGNS_PARAMS.entry}={entryId}`;

/**
 * The read's path for the own designs of some of a collection's entries,
 * named by id in one comma-separated parameter. Each id is encoded on its
 * own, and the caller names none that holds a comma, which the route would
 * read as two.
 */
export function entryDesignsForEntriesPath(
  collection: string,
  entries: readonly string[]
): string {
  const ids = entries.map(id => encodeURIComponent(id)).join(",");
  return `${entryDesignsPath(collection)}&${ENTRY_DESIGNS_PARAMS.entries}=${ids}`;
}

/** The read's path for the collection a template draws, or serves an entry of. */
export function entryDesignsPathForTemplate(template: string): string {
  return `${ENTRY_DESIGNS_ROUTE_PATH}?${ENTRY_DESIGNS_PARAMS.template}=${encodeURIComponent(template)}`;
}
