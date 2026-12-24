/**
 * Where the page's publish question finds the design changes waiting on the
 * shared styles the page draws with.
 *
 * Two parts of one document editor meet here, by the document's form (its
 * `control`): the companion that reads the site's design changes
 * (`DesignChangesOffer`), which lends how to read the ones a page's
 * documents draw with and how to publish them; and the page's publish
 * question (`usePublishOffer`), which lends the documents it publishes and
 * the components they place. Neither draws inside the other, so neither can
 * hand the other a context; the form is the one thing both are given.
 *
 * Light on purpose: it imports no module, only types, so the question loads
 * nothing of the site's design until a page is published.
 *
 * @module admin/page-style-question
 */
import type { ComponentLookup } from "@nextlyhq/blocks-engine";

import type { DesignChangeItem } from "./editor/design/design-changes";

/** The design changes waiting on the shared styles a page draws with. */
export interface PageStyleChanges {
  /** The changes, each a shared style's, in the list's order. */
  readonly items: readonly DesignChangeItem[];
  /** Whether this author may publish them (Design's update). */
  readonly mayPublish: boolean;
  /**
   * Publishes `items`, as listed: where someone changed one since, nothing
   * is published and it rejects with the server's words, saying who.
   */
  readonly publish: (items: readonly DesignChangeItem[]) => Promise<void>;
}

/** How the site's design changes are read for a page's documents. */
export interface PageStyleReader {
  /**
   * The waiting changes to the shared styles `documents` draw with, read
   * fresh once every Design save still held is written; rejects when they
   * cannot be read.
   */
  readonly read: (
    documents: readonly unknown[],
    components: ComponentLookup
  ) => Promise<PageStyleChanges>;
}

/** What the page's publish question publishes, read when it is asked. */
export interface PageSource {
  /** The block documents the publish stores. */
  readonly documents: () => readonly unknown[];
  /** The components they place, as the editor has read them. */
  readonly components: () => ComponentLookup;
}

const readers = new WeakMap<object, PageStyleReader>();
const sources = new WeakMap<object, PageSource>();

/** No components, for a page whose editor has read none. */
const NO_COMPONENTS: ComponentLookup = new Map();

/** Lends `value` under `form` in `map`; the returned function takes it back. */
function lend<T extends object>(
  map: WeakMap<object, T>,
  form: object,
  value: T
): () => void {
  map.set(form, value);
  return () => {
    // Only its own: a later lender's stays.
    if (map.get(form) === value) map.delete(form);
  };
}

/** Lends the design changes' reader for the document whose form is `form`. */
export function lendPageStyleReader(
  form: object,
  reader: PageStyleReader
): () => void {
  return lend(readers, form, reader);
}

/** Lends what the publish question of `form`'s document publishes. */
export function lendPageSource(form: object, source: PageSource): () => void {
  return lend(sources, form, source);
}

/** What the publish question of `form`'s document publishes, where it lent it. */
export function pageSourceOf(form: object): PageSource | undefined {
  return sources.get(form);
}

/**
 * The waiting changes to the shared styles the documents `documents` reads
 * draw with, or null where none waits, or where they cannot be read: a
 * check that cannot be made publishes as before, as the publish question's
 * own check does. The documents are read only where a reader was lent.
 */
export async function askPageStyles(
  form: object | undefined,
  documents: () => readonly unknown[]
): Promise<PageStyleChanges | null> {
  const reader = form === undefined ? undefined : readers.get(form);
  if (form === undefined || reader === undefined) return null;
  try {
    const changes = await reader.read(
      documents(),
      sources.get(form)?.components() ?? NO_COMPONENTS
    );
    return changes.items.length === 0 ? null : changes;
  } catch {
    return null;
  }
}
