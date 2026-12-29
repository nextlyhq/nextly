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
 * The companion also lends its question about the site's other waiting
 * design changes, so the page's question asks it after its own and
 * publishes both answers once, when both are in: called off at either,
 * nothing is published. The page's question tells it which changes it
 * named (`pageStyleItems` of its answer), and it asks about every other
 * one: a change the page's question never named, its read having failed,
 * is asked about there.
 *
 * Light on purpose: it imports no module, only types, so the question loads
 * nothing of the site's design until a page is published.
 *
 * @module admin/page-style-question
 */
import type { ComponentLookup } from "@nextlyhq/blocks-engine";

import type { DesignChangeItem } from "./editor/design/design-changes";

/**
 * A waiting change the page's styles cannot go live without, and why: the
 * server refuses them without it. Listed beside them, each by its reason.
 */
export interface NeededDesignChange extends DesignChangeItem {
  /**
   * `"variable"`: it makes a variable they name that the live site does not
   * define. `"starred"`: it takes the default ★ from the live style of a
   * block type one of them is the ★ of now, since a block type has one.
   */
  readonly because: "variable" | "starred";
}

/** The design changes waiting on the shared styles a page draws with. */
export interface PageStyleChanges {
  /** The changes, each a shared style's, in the list's order. */
  readonly items: readonly DesignChangeItem[];
  /**
   * The changes those styles need to go live, in the list's order: those
   * making the variables they name that the live site does not define, and
   * those taking the default ★ from the live style of a block type one of
   * them takes ★ over. Named beside the styles and published with them,
   * never apart, since the server refuses the styles without them.
   */
  readonly needs: readonly NeededDesignChange[];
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
   * fresh once every Design save still held is written, the components they
   * place that `components` lacks included; rejects when they cannot be read.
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

/** The site's other waiting design changes an author chose, and how to publish them. */
export interface OtherDesignChanges {
  /** Those chosen to go live: none where none waits, or the author left them. */
  readonly items: readonly DesignChangeItem[];
  readonly publish: (items: readonly DesignChangeItem[]) => Promise<void>;
}

/** The question about the site's other waiting design changes, lent to the page's. */
export interface OtherDesignChangesQuestion {
  /**
   * Asks about the waiting design changes but those the page's own question
   * named (`asked`), and answers those chosen; rejects with an `AbortError`
   * where the author calls the publish off, and with the read's words where
   * it fails.
   */
  readonly ask: (
    asked: readonly DesignChangeItem[]
  ) => Promise<OtherDesignChanges>;
}

const readers = new WeakMap<object, PageStyleReader>();
const sources = new WeakMap<object, PageSource>();
const others = new WeakMap<object, OtherDesignChangesQuestion>();

/** No components, for a page whose editor has read none: the reader reads them. */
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

/** Lends the question about the site's other design changes for `form`'s document. */
export function lendOtherDesignChanges(
  form: object,
  question: OtherDesignChangesQuestion
): () => void {
  return lend(others, form, question);
}

/**
 * Asks the question about the site's other waiting design changes, where one
 * was lent for `form`'s document, leaving out those the page's question
 * named (`asked`), and answers those chosen; null where none was lent.
 * Rejects as the question does.
 */
export async function askOtherDesignChanges(
  form: object | undefined,
  asked: readonly DesignChangeItem[]
): Promise<OtherDesignChanges | null> {
  const question = form === undefined ? undefined : others.get(form);
  return question === undefined ? null : question.ask(asked);
}

/**
 * Every design change the page's question names, and so publishes when its
 * design changes go too: the styles', then the changes they need. None
 * where it names none. The one list the publish and the site-wide question
 * both read, so what goes and what is left to the other question agree.
 */
export function pageStyleItems(
  changes: PageStyleChanges | null
): readonly DesignChangeItem[] {
  return changes === null ? [] : [...changes.items, ...changes.needs];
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
