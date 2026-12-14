/**
 * Which entry the site serves at its home root (`/` in the default language,
 * `/<locale>` in each other one, as the site's language rule forms it), where
 * a plugin decides it for a collection of its own.
 *
 * A collection's template gives every entry its own address; the entry
 * chosen for the home root is served there instead. The choice
 * is the plugin's and kept in its own store, so core asks it, and answers the
 * root as that entry's address wherever it answers one: its canonical link,
 * what it holds on a save, and the sitemap. One plugin may answer, for one
 * collection it contributes and marks as holding the site's content.
 *
 * @module domains/public-addresses/site-root
 * @experimental
 */
import { AsyncLocalStorage } from "node:async_hooks";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../../di";
import type { NextlyServiceConfig } from "../../di/register";
import { NextlyError } from "../../errors/nextly-error";
import { getActiveHookRegistry } from "../../hooks/hook-registry";
import type { HookOwner } from "../../hooks/types";
import { appLocalization } from "../i18n/configured-locales";
import { defaultAddressLanguageOf } from "../i18n/language-addresses";
import { pluginEntitySources } from "../schema/migrate/plugin/plugin-collection-sources";

/**
 * The id of the entry served at the home root of `locale`, or null where
 * none is, read on `tx` where the caller is inside a transaction.
 */
export type SiteRootRunner = (
  locale: string,
  tx: TransactionContext | undefined
) => Promise<string | null>;

/** The registered answer: whose it is, and for which collection. */
interface SiteRoot {
  collection: string;
  owner: HookOwner;
  runner: SiteRootRunner;
}

/**
 * The one registration, kept on `globalThis` as the participant list is, so
 * a module evaluated more than once still reads the one a plugin made.
 */
const shared = globalThis as unknown as {
  __nextly_siteRoot?: { current: SiteRoot | null };
};
shared.__nextly_siteRoot ??= { current: null };
const state = shared.__nextly_siteRoot;

/**
 * A refusal of a registration, made at the boot that registers it: a mistake
 * in a plugin's code, so the remedy goes to the developer's log.
 */
function refused(message: string, logContext: Record<string, unknown>) {
  return NextlyError.configuration({
    logMessage: message,
    logContext: { reason: "site-root-refused", ...logContext },
  });
}

/**
 * Whether `owner` contributes `collection` and marks it as holding the
 * site's content (`siteContent`): only such a collection's entries are pages
 * of the site a plugin may serve at the root.
 */
export function ownsSiteContent(
  config: Pick<NextlyServiceConfig, "plugins" | "collections"> | undefined,
  owner: HookOwner,
  collection: string
): boolean {
  const sources = pluginEntitySources(config?.plugins ?? []);
  if (sources.collections.get(collection) !== owner) return false;
  const declared = (
    (config?.collections ?? []) as readonly {
      slug?: string;
      siteContent?: unknown;
    }[]
  ).find(entity => entity.slug === collection);
  return declared?.siteContent === true;
}

/**
 * Register `runner` as the answer for `collection`, owned by `owner`. Refused
 * where `owner` does not contribute the collection as the site's content, or
 * where another plugin or collection already answers, since the site has one
 * home root. The returned function takes the registration back.
 *
 * @throws NextlyError `CONFIGURATION_ERROR` on a refused registration
 */
export function registerSiteRoot(
  collection: string,
  owner: HookOwner,
  runner: SiteRootRunner,
  config: Pick<NextlyServiceConfig, "plugins" | "collections"> | undefined
): () => void {
  if (!ownsSiteContent(config, owner, collection)) {
    throw refused(
      `Only the plugin that contributes "${collection}" with siteContent: true can choose which of its entries is served at the site's home root.`,
      { owner, collection }
    );
  }
  const current = state.current;
  if (
    current !== null &&
    (current.owner !== owner || current.collection !== collection)
  ) {
    throw refused(
      `The site's home root is already answered for "${current.collection}". A site has one home root, so only one collection can serve it.`,
      { owner, collection, held: current }
    );
  }
  const registration: SiteRoot = { collection, owner, runner };
  state.current = registration;
  return () => {
    if (state.current === registration) state.current = null;
  };
}

/** Forget the registration, as its plugin is torn down with the services. */
export function clearSiteRoot(): void {
  state.current = null;
}

/** The configuration core runs with, where it is registered yet. */
export function runningConfig(): NextlyServiceConfig | undefined {
  return container.has("config")
    ? container.get<NextlyServiceConfig>("config")
    : undefined;
}

/**
 * The id of the entry served at the home root of `locale` (the site's default
 * language where none is named), when `collection` is the one a plugin
 * answers for and its plugin is running; null otherwise. Read on `tx` where
 * one is given, so a save sees its own transaction and takes no second
 * connection.
 */
export async function siteRootIn(
  collection: string,
  locale: string | undefined,
  tx?: TransactionContext
): Promise<string | null> {
  const current = state.current;
  if (current === null || current.collection !== collection) return null;
  // A plugin a config reload switched off answers nothing until it is back,
  // as its participant is not asked meanwhile.
  if (getActiveHookRegistry().getSuspendedOwners().includes(current.owner)) {
    return null;
  }
  const language = locale ?? defaultAddressLanguageOf(appLocalization());
  // Inside a transaction, read on it every time: a save sees its own writes.
  const known = tx === undefined ? rootsKnown.getStore() : undefined;
  if (known === undefined) return current.runner(language, tx);
  const key = `${collection}\u0000${language}`;
  let answer = known.get(key);
  if (answer === undefined) {
    answer = current.runner(language, undefined);
    known.set(key, answer);
    // A failed read is not kept: the next asks again.
    answer.catch(() => known.delete(key));
  }
  return answer;
}

/** The committed roots read while a `withSiteRootsRead` scope runs. */
const rootsKnown = new AsyncLocalStorage<Map<string, Promise<string | null>>>();

/**
 * @experimental Run `work` with the entry served at each home root read once
 * per collection and language, as last committed, however many entries it
 * asks the address of: for a reader of many entries' addresses outside a
 * transaction, such as a sitemap, which would otherwise read the root once
 * an entry. A read on a transaction is never answered from the scope.
 */
export function withSiteRootsRead<T>(work: () => Promise<T>): Promise<T> {
  // A scope inside a scope shares the outer's reads.
  if (rootsKnown.getStore() !== undefined) return work();
  return rootsKnown.run(new Map(), work);
}

/** Whether a plugin answers the home root for `collection`. */
export function hasSiteRoot(collection: string): boolean {
  return state.current?.collection === collection;
}
