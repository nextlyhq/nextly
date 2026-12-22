/**
 * What the site's content route asks the address store: who holds the path
 * a visitor requested, and which addresses are held, to pre-render.
 *
 * Offered as a plugin service, so the route reaches it through the Direct API
 * it already holds and never computes a claim key itself: the store's keys
 * and its reading of a path stay this plugin's alone.
 *
 * @module address-claims/content-addresses
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { pathOf, servedAddress, type ServedAddress } from "./claim-key";
import {
  committedAddresses,
  committedClaims,
  committedHolderAtWithHome,
  isRootAddress,
  type Claims,
} from "./claim-store";

/** The plugin service the content route reads addresses through. */
export const CONTENT_ADDRESS_SERVICE = "contentAddresses";

/**
 * How many entries' paths one read of the store asks: the published page's
 * own batch, and well within the page any dialect's store answers whole.
 */
const PATHS_PER_READ = 100;

/** The document a path is served from. */
export interface ContentAddressHolder {
  /** The collection holding the address: the pages, or an entry's. */
  readonly collection: string;
  /** The holding document's id. */
  readonly id: string;
  /**
   * `"address"` when the document is served at the path itself, `"space"`
   * when the path is a later page of the document's paginated list.
   */
  readonly kind: "address" | "space";
  /**
   * Set where the holder is the homepage and the path is its own address
   * rather than the site's root: the route answers it with a redirect to
   * the root.
   */
  readonly home?: true;
}

/** What the service answers. */
export interface ContentAddressService {
  /**
   * Who holds `path` in `locale` (the site's default language when absent),
   * as last committed, or null when nothing does or the path names no
   * address the site serves.
   */
  holderAt(
    locale: string | undefined,
    path: string
  ): Promise<ContentAddressHolder | null>;
  /**
   * The path the document `id` of `collection` is served at in `locale`
   * (the default language when absent), as last committed, or null when it
   * holds none: where a link to it points.
   */
  pathHeldBy(
    locale: string | undefined,
    collection: string,
    id: string
  ): Promise<string | null>;
  /**
   * The paths the documents `ids` of `collection` are served at in
   * `locale`, each as {@link pathHeldBy} answers it, in one read of the
   * store: what a menu of many links to one collection asks. Every id asked
   * is a key of the answer.
   *
   * @experimental
   */
  pathsHeldBy(
    locale: string | undefined,
    collection: string,
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, string | null>>;
  /**
   * Up to `limit` of the addresses collections' entries hold in `locale`,
   * as path segments, from `page` (1 first), with how many there are in all,
   * once any start-up pass over the store still running has finished. Pages'
   * addresses are not among them: the pages route lists its own, with its
   * lists' later pages, so they never take a share of the entries' limit.
   */
  addresses(
    locale: string | undefined,
    options: { readonly limit: number; readonly page?: number }
  ): Promise<{ paths: string[][]; total: number }>;
  /**
   * The collections whose writes change who holds an address: the pages,
   * the templates, the address store itself and every collection given a
   * template address in code. A cached lookup is refreshed by a write to any
   * of them. A collection served at an address set in the admin needs no
   * name here: every write that moves one of its entries writes the store.
   */
  collections(): readonly string[];
}

/** What the service is built over. */
export interface ContentAddressSetup {
  readonly claims: Claims;
  /** The language a lookup naming none is made in. */
  readonly defaultLocale: () => string;
  readonly collections: readonly string[];
  /**
   * The collections whose documents the site serves whatever their
   * templates store: the pages and every collection given a template address
   * in code.
   */
  readonly holders: readonly string[];
  /**
   * Whether `collection`'s template stores an address now, as last
   * committed: asked of a holder not among {@link holders}. A claim held by a
   * collection with no address (one removed from code, not yet swept) serves
   * nothing.
   */
  readonly storesAddress: (collection: string) => Promise<boolean>;
  /**
   * The collections served under a template address now, in code or set in
   * the admin: the holders whose addresses are listed for pre-rendering.
   */
  readonly entryHolders: () => Promise<readonly string[]>;
  /**
   * The start-up passes over the store while they run, or null. The listing
   * of addresses joins it, so what is pre-rendered is the store the passes
   * leave, never one they are still filling or moving. A lookup of one path
   * does not wait: it answers per request, and the passes settle it.
   */
  readonly startup?: () => Promise<unknown> | null;
  /**
   * Why the listing may not answer once the passes it joined have ended: a
   * build whose passes could not settle the claims in two tries, so what it
   * would list is not the store they leave. Null where it may.
   */
  readonly startupRefusal?: () => string | null;
  /**
   * Whether the site's own code serves `/` (`siteHomePage: "code"`): a root
   * a page still holds from before then serves nothing, so the page is
   * neither redirected there nor linked to it.
   */
  readonly homeInCode?: boolean;
}

/** The service over the installed store. */
export function contentAddressService(
  setup: ContentAddressSetup
): ContentAddressService {
  // A root claim serves the homepage unless the site's code serves `/`.
  const rootServed = (address: ServedAddress | null): boolean =>
    setup.homeInCode !== true || !isRootAddress(address);
  const served = async (collection: string): Promise<boolean> =>
    setup.holders.includes(collection) ||
    (await setup.storesAddress(collection));
  const pathsHeldBy: ContentAddressService["pathsHeldBy"] = async (
    locale,
    collection,
    ids
  ) => {
    const wanted = [...new Set(ids)];
    const paths = new Map<string, string | null>(wanted.map(id => [id, null]));
    if (wanted.length === 0 || !(await served(collection))) return paths;
    const language = locale ?? setup.defaultLocale();
    const rows: Awaited<ReturnType<typeof committedClaims>>["rows"][number][] =
      [];
    // In pages a read answers whole, well within the store's own page cap,
    // so no id of a long batch goes unanswered.
    for (let at = 0; at < wanted.length; at += PATHS_PER_READ) {
      const ids = wanted.slice(at, at + PATHS_PER_READ);
      // Each holder has one address per language, and the home page one
      // more, the site's root, so twice the ids asked are the most rows the
      // read can match; the page is that wide.
      const read = await committedClaims(
        setup.claims,
        {
          kind: { equals: "address" },
          holderCollection: { equals: collection },
          holderId: ids.length === 1 ? { equals: ids[0] } : { in: ids },
          locale: { equals: language },
        },
        { limit: ids.length * 2 }
      );
      rows.push(...read.rows);
    }
    // Matched again exactly, as every read of the store is. The home page's
    // own address answers with a redirect to the root, so a link to it
    // names the root: the root wins over the page's own address.
    for (const row of rows) {
      const id = row.holder?.id;
      if (
        row.kind === "address" &&
        row.holder?.collection === collection &&
        id !== undefined &&
        paths.has(id) &&
        rootServed(row.address) &&
        (paths.get(id) === null || isRootAddress(row.address)) &&
        row.address?.locale === language
      ) {
        paths.set(id, pathOf(row.address));
      }
    }
    return paths;
  };
  return {
    holderAt: async (locale, path) => {
      const address = servedAddress(locale ?? setup.defaultLocale(), path);
      if (address === null || !rootServed(address)) return null;
      const held = await committedHolderAtWithHome(setup.claims, address);
      return held === null || !(await served(held.holder.collection))
        ? null
        : {
            collection: held.holder.collection,
            id: held.holder.id,
            kind: held.kind,
            ...(held.home && setup.homeInCode !== true
              ? { home: true as const }
              : {}),
          };
    },
    // One id's path is a batch of one, so a link and a menu of links are
    // answered by the same read.
    pathHeldBy: async (locale, collection, id) =>
      (await pathsHeldBy(locale, collection, [id])).get(id) ?? null,
    pathsHeldBy,
    addresses: async (locale, { limit, page = 1 }) => {
      // The passes never reject, so joining one only waits for it.
      await setup.startup?.();
      // A build prerenders nothing from claims its passes could not settle:
      // an address not settled would answer not found once deployed.
      const refusal = setup.startupRefusal?.() ?? null;
      if (refusal !== null) {
        throw NextlyError.conflict({
          message: refusal,
          logContext: { refusal: "address-claims-unsettled-in-build" },
        });
      }
      const { addresses, total } = await committedAddresses(
        setup.claims,
        locale ?? setup.defaultLocale(),
        { limit, page, holders: await setup.entryHolders() }
      );
      return { paths: addresses.map(at => [...at.segments]), total };
    },
    collections: () => [...setup.collections],
  };
}
