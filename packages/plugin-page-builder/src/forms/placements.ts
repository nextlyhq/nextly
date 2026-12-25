/**
 * Where a provider's form is placed, read from the form usage index: the
 * `placementsOf` and `countPlacements` reads of the `forms` service.
 *
 * A document places a form when one of its Form blocks names it, or when it
 * places a component whose own blocks do: the form index records a form
 * inside a component against the component's document, and who places that
 * component is the component index's to answer, a few levels deep for a
 * component inside a component.
 *
 * The answer's header & footer sets (`layouts`) are always empty: the sets
 * were dropped, and the keys stay so a reader of the answer keeps its shape.
 *
 * Titles are read with the asker's rights, so a document they may not open
 * is counted and never named; a Single is named by its label. While the
 * index is still being filled for a site's older pages, or a read was cut
 * short, the answer says it is a floor (`complete: false`).
 *
 * @module forms/placements
 */
import type {
  FormAccess,
  FormPlacement,
  FormPlacementCount,
  FormPlacements,
} from "@nextlyhq/plugin-sdk/blocks";

import { componentUsageIndex } from "../component-usage";
import { formRefOf, formUsageIndex } from "../form-usage";
import {
  listDocumentsUsingEach,
  type DocumentsUsing,
  type UsageRowReader,
} from "../usage-count";
import type { UsageIndexHealth } from "../usage-index-health";

/** How many documents an answer names; the rest are counted. */
const MOST_NAMED = 100;

/** How many components deep a placement through components is followed. */
const MOST_COMPONENT_LEVELS = 5;

/** What the placements reads are made with. */
export interface PlacementReads {
  /** The form index's rows, read as stored. */
  rows: () => UsageRowReader;
  /** What is known about the form index as a whole. */
  health: () => Promise<UsageIndexHealth>;
  /** The component index's rows, read as stored. */
  componentRows: () => UsageRowReader;
  /** What is known about the component index as a whole. */
  componentHealth: () => Promise<UsageIndexHealth>;
  /** The components collection, as this site installed it. */
  componentsSlug: () => string;
  /** The Singles `slugs` the asker may read, by label (`id` is the slug). */
  readableSingles: (
    slugs: readonly string[],
    access: FormAccess
  ) => Promise<readonly ReadableEntry[]>;
  /** The entries `ids` of `collection` the asker may read: id, title, status. */
  readable: (
    collection: string,
    ids: readonly string[],
    access: FormAccess
  ) => Promise<readonly ReadableEntry[]>;
}

interface Placements {
  readonly placed: readonly Placed[];
  readonly complete: boolean;
}

/** An entry as the asker may read it. */
export interface ReadableEntry {
  readonly id: string;
  readonly title: string;
  readonly published: boolean;
}

/** A document that places a form: an entry, or a Single (`id` empty). */
interface Placed {
  readonly collection: string;
  readonly id: string;
  readonly single: boolean;
}

function keyOf(placed: Placed): string {
  return `${placed.single ? "single" : "entry"}\u0000${placed.collection}\u0000${placed.id}`;
}

/** The documents one listing names, each once; `complete` false where one cannot be placed. */
function placedIn(listing: DocumentsUsing): {
  placed: Placed[];
  complete: boolean;
} {
  const placed: Placed[] = [];
  let complete = listing.complete;
  for (const group of listing.collections) {
    for (const document of group.documents) {
      if (group.single === true) {
        placed.push({ collection: group.collection, id: "", single: true });
      } else if (document === null) {
        complete = false;
      } else {
        placed.push({
          collection: group.collection,
          id: document,
          single: false,
        });
      }
    }
  }
  return { placed, complete };
}

/** One form's walk: pages found, components followed, and whether that is all. */
interface Following {
  readonly pages: Map<string, Placed>;
  readonly seen: Set<string>;
  next: Set<string>;
  complete: boolean;
}

/** What one form's walk found. */
interface Walked {
  readonly placed: Placed[];
  /** The components followed: a set naming any of them shows the form. */
  readonly components: ReadonlySet<string>;
  readonly complete: boolean;
}

/** File `document`: a component to follow, once, or a page found. */
function file(following: Following, componentsSlug: string, document: Placed) {
  if (document.single || document.collection !== componentsSlug) {
    following.pages.set(keyOf(document), document);
  } else if (!following.seen.has(document.id)) {
    following.next.add(document.id);
  }
}

/** Where every form's walk goes next: the components any of them follows. */
function frontierOf(walks: Iterable<Following>): string[] {
  const frontier = new Set<string>();
  for (const walk of walks) for (const id of walk.next) frontier.add(id);
  return [...frontier];
}

/** One level of a walk: its frontier's placing documents, filed. */
function step(
  walk: Following,
  listings: ReadonlyMap<string, DocumentsUsing>,
  componentsSlug: string
): void {
  const components = [...walk.next];
  walk.next = new Set();
  for (const id of components) {
    walk.seen.add(id);
    const listing = listings.get(id) ?? { collections: [], complete: true };
    const found = placedIn(listing);
    walk.complete &&= found.complete;
    for (const document of found.placed) {
      file(walk, componentsSlug, document);
    }
  }
}

/**
 * Each form's documents with every document placing one of its components
 * added, a level at a time: a component's own document is not a page, so it
 * is replaced by the documents that place it. Every form is walked together,
 * so a level is one read of the component index however many forms are asked
 * about, and a component two forms share is read once. A listing is whole
 * only while the component index is (`health`).
 */
async function walkAll(
  rows: UsageRowReader,
  health: UsageIndexHealth,
  componentsSlug: string,
  starts: ReadonlyMap<string, readonly Placed[]>
): Promise<Map<string, Walked>> {
  const walks = new Map<string, Following>();
  for (const [ref, placed] of starts) {
    const walk: Following = {
      pages: new Map(),
      seen: new Set(),
      next: new Set(),
      complete: true,
    };
    for (const document of placed) file(walk, componentsSlug, document);
    walks.set(ref, walk);
  }
  for (let level = 0; ; level += 1) {
    const frontier = frontierOf(walks.values());
    if (frontier.length === 0) break;
    if (level >= MOST_COMPONENT_LEVELS) {
      for (const walk of walks.values()) walk.complete &&= walk.next.size === 0;
      break;
    }
    const listings = await listDocumentsUsingEach({
      index: componentUsageIndex,
      rows,
      referenceIds: frontier,
      health,
    });
    for (const walk of walks.values()) step(walk, listings, componentsSlug);
  }
  return new Map(
    [...walks].map(([ref, walk]) => [
      ref,
      {
        placed: [...walk.pages.values()],
        components: walk.seen,
        complete: walk.complete,
      },
    ])
  );
}

/** Each form's documents, read from `rows` of the form index, by ref. */
async function directly(
  rows: UsageRowReader,
  health: UsageIndexHealth,
  provider: string,
  refs: readonly string[]
): Promise<Map<string, { placed: Placed[]; complete: boolean }>> {
  const listings = await listDocumentsUsingEach({
    index: formUsageIndex,
    rows,
    referenceIds: refs.map(ref => formRefOf(provider, ref)),
    health,
  });
  return new Map(
    refs.map(ref => [
      ref,
      placedIn(
        listings.get(formRefOf(provider, ref)) ?? {
          collections: [],
          complete: true,
        }
      ),
    ])
  );
}

/** What every form's walk reads with, read once for the request. */
interface Indexes {
  readonly formHealth: UsageIndexHealth;
  readonly componentHealth: UsageIndexHealth;
  readonly componentsSlug: string;
}

/** Each form's walk through `rows`: its documents and components followed. */
async function walked(
  reads: PlacementReads,
  indexes: Indexes,
  narrow: (rows: UsageRowReader) => UsageRowReader,
  provider: string,
  refs: readonly string[]
): Promise<{
  direct: Map<string, { placed: Placed[]; complete: boolean }>;
  walks: Map<string, Walked>;
}> {
  const direct = await directly(
    narrow(reads.rows()),
    indexes.formHealth,
    provider,
    refs
  );
  const walks = await walkAll(
    narrow(reads.componentRows()),
    indexes.componentHealth,
    indexes.componentsSlug,
    new Map([...direct].map(([ref, found]) => [ref, found.placed]))
  );
  return { direct, walks };
}

/** Whether one form's answer is all of it: its direct read and its walk. */
function isWhole(
  direct: { complete: boolean } | undefined,
  walk: Walked
): boolean {
  return direct?.complete !== false && walk.complete;
}

/** The documents placing each of `refs`, components followed through. */
async function placedEach(
  reads: PlacementReads,
  provider: string,
  refs: readonly string[]
): Promise<Map<string, Placements>> {
  const indexes: Indexes = {
    formHealth: await reads.health(),
    componentHealth: await reads.componentHealth(),
    componentsSlug: reads.componentsSlug(),
  };
  const all = await walked(reads, indexes, rows => rows, provider, refs);
  const answers = new Map<string, Placements>();
  for (const ref of refs) {
    const walk = all.walks.get(ref);
    if (walk === undefined) continue;
    answers.set(ref, {
      placed: walk.placed,
      complete: isWhole(all.direct.get(ref), walk),
    });
  }
  return answers;
}

/** How many documents place each of `refs`. */
export async function countPlacements(
  reads: PlacementReads,
  provider: string,
  refs: readonly string[]
): Promise<ReadonlyMap<string, FormPlacementCount>> {
  const each = await placedEach(reads, provider, [...new Set(refs)]);
  const counts = new Map<string, FormPlacementCount>();
  for (const [ref, answer] of each) {
    counts.set(ref, {
      count: answer.placed.length,
      layouts: 0,
      complete: answer.complete,
    });
  }
  return counts;
}

/** The documents placing form `ref`, named as `access` may read them. */
export async function placementsOf(
  reads: PlacementReads,
  provider: string,
  ref: string,
  access: FormAccess
): Promise<FormPlacements> {
  const answer = (await placedEach(reads, provider, [ref])).get(ref) ?? {
    placed: [],
    complete: true,
  };
  // The public never sees what an author's pages are called.
  const pages =
    access.as === "user" ? await namedPages(reads, answer.placed, access) : [];
  const named = pages.slice(0, MOST_NAMED);
  return {
    pages: named,
    layouts: [],
    hidden: answer.placed.length - named.length,
    hiddenLayouts: 0,
    complete: answer.complete,
  };
}

/** The documents in `placed` the asker may open, in title order. */
async function namedPages(
  reads: PlacementReads,
  placed: readonly Placed[],
  access: FormAccess
): Promise<FormPlacement[]> {
  const byCollection = new Map<string, string[]>();
  const singles: string[] = [];
  for (const document of placed) {
    if (document.single) {
      singles.push(document.collection);
      continue;
    }
    byCollection.set(document.collection, [
      ...(byCollection.get(document.collection) ?? []),
      document.id,
    ]);
  }
  const pages: FormPlacement[] = [];
  for (const [collection, ids] of byCollection) {
    for (const entry of await reads.readable(collection, ids, access)) {
      pages.push({
        collection,
        id: entry.id,
        title: entry.title,
        published: entry.published,
      });
    }
  }
  // A Single (a homepage, most often) by its label, where the asker may read it.
  for (const entry of await reads.readableSingles(singles, access)) {
    pages.push({
      collection: entry.id,
      id: null,
      title: entry.title,
      published: entry.published,
      single: true,
    });
  }
  return pages.sort((a, b) => a.title.localeCompare(b.title));
}
