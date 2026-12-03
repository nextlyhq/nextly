/**
 * The site's home page: which page `/` serves, recorded where the site's
 * content route reads it, the address store.
 *
 * The home page holds the site's root (`/`) in every language the site
 * serves, beside its own address. That claim IS the choice: the content
 * route answers `/` from whoever holds it, a link to the page names the
 * root, and the page's own address redirects there. Nothing else records it,
 * so what is checked is what is served, and a choice refreshes the cached
 * `/` through the store's own cache tags, as every move of an address does.
 *
 * A page's own fields never name the root, so reconciling a page's claims
 * never gives it up (`claim-store`): only a choice made here moves it, and
 * the page's delete is refused while it holds it (`page-claims-hook`).
 * Unpublishing the home page keeps the root, so `/` answers not found until
 * it is published again or another page is chosen.
 *
 * @module home-page/service
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { servedAddress, type ServedAddress } from "../address-claims/claim-key";
import {
  claimAddress,
  committedHolderAt,
  lockHolder,
  releaseClaims,
  rootHolders,
  rootLocalesHeld,
  type Claims,
  type DescribeHolder,
  type Holder,
  type Tx,
} from "../address-claims/claim-store";

import {
  HOME_IN_CODE_REFUSAL,
  HOME_PAGE_NOT_PUBLISHED,
  HOME_ROOT_HELD,
} from "./words";

/** What choosing the home page reads and writes through. */
export interface HomePageDeps {
  readonly claims: Claims;
  /** The Pages collection's slug, as the host named it. */
  readonly pages: string;
  /** The languages the site serves, each holding its own root. */
  readonly locales: () => readonly string[];
  /** The site's default language, the one a read naming none is made in. */
  readonly defaultLocale: () => string;
  /** The page `id` as stored, read on `tx`, or null when there is none. */
  readonly readPage: (
    tx: Tx,
    id: string
  ) => Promise<Readonly<Record<string, unknown>> | null>;
  readonly withTransaction: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
  /** How a refusal names the document in the way. */
  readonly describe: (tx: Tx) => DescribeHolder;
  /**
   * Tell the site's record of who holds each public address what the pages
   * `ids` hold now that the root has moved, on `tx`: answered with whether
   * one was refused, an address another page holds there. The root is that
   * page's public address while it is the homepage (`siteRoot`), so the
   * sitemap and its canonical link follow the choice.
   */
  readonly recheck?: (tx: Tx, ids: readonly string[]) => Promise<boolean>;
  /**
   * Whether a choice's transaction ended on a conflict a new attempt can get
   * past (a deadlock, a serialization failure): see {@link chooseHomePage}.
   */
  readonly retryable?: (error: unknown) => boolean;
  /** Wait `ms` between attempts; a timer unless a test stands in for it. */
  readonly pause?: (ms: number) => Promise<void>;
}

/** The site's root in each of `locales`. */
function rootsIn(locales: readonly string[]): ServedAddress[] {
  return locales.flatMap(locale => {
    const root = servedAddress(locale, "/");
    return root === null ? [] : [root];
  });
}

/**
 * The page holding the site's root in its default language, as last
 * committed, or null when no page is the home page.
 */
export function homePageId(deps: HomePageDeps): Promise<string | null> {
  // The one reading of the root every surface shares: the admin's choice, a
  // page's canonical link and the sitemap never disagree about the homepage.
  return rootPageIn(deps.claims, deps.pages, deps.defaultLocale());
}

/** What a choice changed: the page now home, and the one before it. */
export interface HomePageChange {
  readonly page: string | null;
  readonly previous: string | null;
}

/**
 * Make the page `id` the site's home page, or, with null, leave the site with
 * none: in one transaction, the root is given up by whoever holds it and
 * claimed by the page in every language the site serves.
 *
 * Only a published page may be chosen, as only a published page can be
 * served: a page that does not exist is not found, and one that is not
 * published is refused, saying to publish it first. Both are checked under
 * the page's own claims lock, which a save of the page takes too, so a
 * page unpublished meanwhile is either seen unpublished here or its save
 * waits for this choice and then keeps the root, as an unpublished home page
 * does.
 */
async function chooseHomePage(
  deps: HomePageDeps,
  id: string | null
): Promise<HomePageChange> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await chooseOnce(deps, id);
    } catch (error) {
      if (attempt >= CHOICE_ATTEMPTS || deps.retryable?.(error) !== true) {
        throw error;
      }
      await (deps.pause ?? sleep)(retryDelay(attempt));
    }
  }
}

/**
 * How many times a choice is attempted. It holds the root's claims and then
 * tells the site's address record, which a save of the same page locks in
 * the other order (the record at core's address check, then the claims), so
 * a save of the homepage at the same moment can end one of the two as a
 * deadlock. The database picks which; where it picks the choice, the choice
 * runs again, as a new transaction that reads what the save committed. A
 * save it picks answers its own "save it again".
 */
const CHOICE_ATTEMPTS = 3;

/** The wait before attempt `attempt + 1`: growing, with jitter. */
function retryDelay(attempt: number): number {
  return attempt * 25 + Math.floor(Math.random() * 25);
}

/** A timer of `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** One attempt of {@link chooseHomePage}, in one transaction. */
async function chooseOnce(
  deps: HomePageDeps,
  id: string | null
): Promise<HomePageChange> {
  const roots = rootsIn(deps.locales());
  return deps.withTransaction(async tx => {
    if (id === null) {
      const current = await rootHolders(deps.claims, tx, roots);
      await giveUpRootsBut(deps, tx, current, null);
      const previous = previousPage(deps, current);
      await recheckPages(deps, tx, [previous]);
      return { page: null, previous };
    }
    const next: Holder = { collection: deps.pages, id };
    await requirePublishedPage(deps, tx, next);
    const current = await rootHolders(deps.claims, tx, roots);
    await giveUpRootsBut(deps, tx, current, next);
    await takeRoot(deps, tx, next, roots);
    const previous = previousPage(deps, current);
    await recheckPages(deps, tx, [previous, id]);
    return { page: id, previous };
  });
}

/**
 * What the pages `ids` hold, told to the site's address record on `tx`
 * after the root moved: the old homepage its own address again, the new one
 * the root. Refused, the whole choice rolls back, so the store and the record
 * never disagree about who is served at the root.
 */
async function recheckPages(
  deps: HomePageDeps,
  tx: Tx,
  ids: readonly (string | null)[]
): Promise<void> {
  if (deps.recheck === undefined) return;
  const pages = [...new Set(ids.filter((id): id is string => id !== null))];
  if (pages.length === 0) return;
  if (await deps.recheck(tx, pages)) return;
  throw NextlyError.conflict({
    reason: "state",
    message: HOME_ROOT_HELD,
    logContext: { reason: "home-root-held", pages },
  });
}

/**
 * The page `pages` serves at the site's root in `locale`, or null where none
 * does: read on `tx` inside a save, as it holds it, else as last committed.
 * What core asks to answer the root as that page's public address.
 */
export async function rootPageIn(
  claims: Claims,
  pages: string,
  locale: string,
  tx?: Tx
): Promise<string | null> {
  const root = servedAddress(locale, "/");
  if (root === null) return null;
  if (tx !== undefined) {
    const holders = await rootHolders(claims, tx, [root]);
    return holders.find(holder => holder.collection === pages)?.id ?? null;
  }
  const held = await committedHolderAt(claims, root);
  return held !== null &&
    held.kind === "address" &&
    held.holder.collection === pages
    ? held.holder.id
    : null;
}

/** The page that was the homepage, among the root's holders, or null. */
function previousPage(
  deps: HomePageDeps,
  holders: readonly Holder[]
): string | null {
  return holders.find(holder => holder.collection === deps.pages)?.id ?? null;
}

/**
 * Refuse unless `page` is a published page, read under its own claims
 * lock: not found where there is none, and a conflict saying to publish it
 * first where it is not published.
 */
async function requirePublishedPage(
  deps: HomePageDeps,
  tx: Tx,
  page: Holder
): Promise<void> {
  await lockHolder(deps.claims, tx, page);
  const row = await deps.readPage(tx, page.id);
  if (row === null) throw NextlyError.notFound();
  if (row.status === "published") return;
  throw NextlyError.conflict({
    reason: "state",
    message: HOME_PAGE_NOT_PUBLISHED,
    logContext: { reason: "home-page-not-published", page: page.id },
  });
}

/** Each of `holders` but `keep` gives up the site's root. */
async function giveUpRootsBut(
  deps: HomePageDeps,
  tx: Tx,
  holders: readonly Holder[],
  keep: Holder | null
): Promise<void> {
  for (const holder of holders) {
    if (keep === null || !sameHolder(holder, keep)) {
      await giveUpRoot(deps, tx, holder);
    }
  }
}

/**
 * `holder` gives up the site's root in every language it holds it in, under
 * its lock: the site's languages, and any the site has stopped serving. A
 * root left in one of those would still read as home (`withRoot`) and take
 * the root back in every language the next time its claims are settled.
 */
async function giveUpRoot(
  deps: HomePageDeps,
  tx: Tx,
  holder: Holder
): Promise<void> {
  await lockHolder(deps.claims, tx, holder);
  const held = await rootLocalesHeld(deps.claims, tx, holder);
  for (const root of rootsIn(held)) {
    await releaseClaims(deps.claims, tx, holder, {
      address: root,
      kind: "address",
    });
  }
}

/** `page` takes the site's root in each of `roots`, or is refused. */
async function takeRoot(
  deps: HomePageDeps,
  tx: Tx,
  page: Holder,
  roots: readonly ServedAddress[]
): Promise<void> {
  const describe = deps.describe(tx);
  for (const root of roots) {
    await claimAddress(deps.claims, tx, {
      address: root,
      holder: page,
      describe,
    });
  }
}

function sameHolder(a: Holder, b: Holder): boolean {
  return a.collection === b.collection && a.id === b.id;
}

/** The plugin service the homepage is read and set through, by its name. */
export const HOME_PAGE_SERVICE = "homePage";

/**
 * The homepage for server code of the site's own (a script, another
 * plugin's route, the MCP endpoint): which page it is, and setting it.
 *
 * Trusted, as the plugin's other services are: it checks what may be set
 * (a published page, on a site whose `/` is not served by its code), never
 * who is asking. The admin's route is what checks the person.
 *
 * @experimental Settles with the homepage.
 */
export interface HomePageService {
  /** The homepage's id, or null while the site has none. */
  read(): Promise<string | null>;
  /** Set the page `id` as the homepage, or none with null. */
  choose(id: string | null): Promise<HomePageChange>;
}

/** The service over the installed plugin's store. */
export function homePageService(
  deps: () => HomePageDeps,
  mode: "pages" | "code"
): HomePageService {
  return {
    read: async () => (mode === "code" ? null : await homePageId(deps())),
    choose: async id => {
      // Clearing is allowed whatever serves `/`: a site that chose a page
      // before its code took `/` over can still give that page's root up.
      if (mode === "code" && id !== null) {
        throw NextlyError.conflict({
          reason: "state",
          message: HOME_IN_CODE_REFUSAL,
          logContext: { reason: "home-page-in-code" },
        });
      }
      return await chooseHomePage(deps(), id);
    },
  };
}
