/**
 * The widget namespaces core once filled with a card per collection and per
 * Single, and fills no longer; and the core cards retired one by one, by id.
 *
 * Core used to mint `collection/<slug>-<kind>` and `single/<slug>-<kind>` cards
 * from the install's content. Those are gone: a card about one collection is
 * now a core widget (`core/count`, `core/breakdown`, `core/over-time`,
 * `core/recent-entries`) whose Collection setting names it. The namespaces stay
 * spelled here because four doors still answer for them: a saved layout drops
 * a card in one when it is read, a layout write refuses one, the site config
 * may name one only in `hide` (warned of there, refused anywhere else), and
 * the registry registers none.
 *
 * Judged by NAMESPACE, never by a list of the ids core once made: the ids were
 * derived from each install's own collections, so no list could be complete.
 * A core card retired alone had one fixed id, so it is listed by that id
 * ({@link RETIRED_CORE_CARDS}) and answered at the same four doors.
 *
 * Its own module importing only core's widget ids (themselves importing
 * nothing), so the config check, which runs wherever a config is read, the CLI
 * included, reads it without loading the widgets.
 *
 * @module domains/widgets/retired-widget-namespaces
 */

import { CORE_WIDGET_ID } from "./core-widgets/ids";

/** The namespaces of the per-collection and per-Single cards, as `namespace/` prefixes name them. */
export const RETIRED_WIDGET_NAMESPACES = ["collection", "single"] as const;

type RetiredNamespace = (typeof RETIRED_WIDGET_NAMESPACES)[number];

/** A collection a door may name to the person it answers: one they may read. */
export interface NamedCollection {
  slug: string;
  label: string;
}

/**
 * The slug as a retired card's id spelled it: `collection/blog-posts-count`
 * gives `blog-posts`. Each id was `<namespace>/<slug>-<kind>` with a one-word
 * kind, so the slug is all but the last segment; an id of any other shape is
 * taken whole.
 *
 * 🔴 Lossy, so never shown: the cards were minted with each `_` written as
 * `-`, so `customer_notes` and `customer-notes` read back alike. It is only
 * ever compared with a collection's slug written the same way.
 */
function mintedSlug(widgetId: string, namespace: RetiredNamespace): string {
  const rest = widgetId.slice(namespace.length + 1);
  const cut = rest.lastIndexOf("-");
  return cut > 0 ? rest.slice(0, cut) : rest;
}

/**
 * The collection a retired card was for, named by its label, when exactly one
 * of `collections` minted its id; `undefined` when none did or several could
 * have, as `customer_notes` and `customer-notes` both mint `customer-notes`.
 */
function collectionMinted(
  minted: string,
  collections: readonly NamedCollection[]
): string | undefined {
  const matches = collections.filter(
    collection => collection.slug.replaceAll("_", "-") === minted
  );
  return matches.length === 1 ? matches[0]?.label : undefined;
}

/**
 * What a retired card is and what replaced it, said after its id: `"<id>" is a
 * retired card: ...`.
 *
 * 🔴 Each says only what is true of its own namespace. A per-collection card's
 * place is a core widget set to that collection; a Single has no such widget,
 * since those widgets offer collections only, and its edits show in Continue
 * where you left off, so a per-Single card is never told to pick a collection. The widgets
 * are named by their titles here, as a person finds them in the add panel; this
 * module cannot load them (see above), so the titles are spelled out.
 */
const RETIRED_CARD: Record<
  RetiredNamespace,
  (collection: string | undefined) => string
> = {
  collection: collection =>
    `is a retired card: core no longer makes a card per collection. Add Count, Breakdown, Over time or Recent entries and set its Collection to ${collection ?? "the collection this card showed"}.`,
  single: () =>
    `is a retired card: core no longer makes a card per Single. A Single's edits show in Continue where you left off (${CORE_WIDGET_ID.continue}).`,
};

/**
 * Core cards retired by id, each with what took its place, said after its id
 * as a namespace's card is.
 */
const RETIRED_CORE_CARDS: ReadonlyMap<string, string> = new Map([
  [
    "core/quick-create",
    "is a retired card: creating entries now lives in the dashboard header's New button.",
  ],
  [
    "core/content-table",
    "is a retired card: every collection and Single is listed in the Content menu.",
  ],
]);

/** The retired namespace `widgetId` is in, or `undefined`. */
function retiredNamespaceOf(widgetId: string): RetiredNamespace | undefined {
  return RETIRED_WIDGET_NAMESPACES.find(namespace =>
    widgetId.startsWith(`${namespace}/`)
  );
}

/** Whether `widgetId` names a retired card: a retired id, or one in a retired namespace. */
export function isRetiredWidget(widgetId: string): boolean {
  return (
    RETIRED_CORE_CARDS.has(widgetId) ||
    retiredNamespaceOf(widgetId) !== undefined
  );
}

/**
 * What the card `widgetId` names is, as every door that refuses one says it
 * after the id (`"<id>" is a retired card: ...`), or `undefined` for an id
 * that names no retired card.
 *
 * `collections` are the ones this door may name to the person it answers, the
 * ones they may read: the card's collection is named by its label when exactly
 * one of them minted the id, and described otherwise. A door with none in hand
 * (startup, before any is read) describes it.
 */
export function retiredWidgetReplacement(
  widgetId: string,
  collections: readonly NamedCollection[] = []
): string | undefined {
  const retiredCore = RETIRED_CORE_CARDS.get(widgetId);
  if (retiredCore !== undefined) return retiredCore;
  const namespace = retiredNamespaceOf(widgetId);
  return namespace === undefined
    ? undefined
    : RETIRED_CARD[namespace](
        collectionMinted(mintedSlug(widgetId, namespace), collections)
      );
}
