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
 * A header & footer set names its components in a relationship rather than
 * in blocks, so no index records it: the sets are read live, as the
 * component delete guard reads them, and a set naming a component the walk
 * reached is listed apart from the pages, since it shows the form on every
 * page it wraps.
 *
 * Titles are read with the asker's rights, so a document they may not open
 * is counted and never named. A Single is counted, not named. While the
 * index is still being filled for a site's older pages, or a read was cut
 * short, the answer says it is a floor (`complete: false`).
 *
 * @module forms/placements
 */
import type {
  FormAccess,
  FormLayoutPlacement,
  FormPlacement,
  FormPlacementCount,
  FormPlacements,
} from "@nextlyhq/plugin-sdk/blocks";

import type { HostFinder, HostRef } from "../fields/blocks-composition-setup";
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
  /** The form index's rows of published content only. */
  publishedRows: () => UsageRowReader;
  /** What is known about the form index as a whole. */
  health: () => Promise<UsageIndexHealth>;
  /** Who places a component, from the component index. */
  hosts: () => HostFinder;
  /** Who places a component in their published content only. */
  publishedHosts: () => HostFinder;
  /** The components collection, as this site installed it. */
  componentsSlug: () => string;
  /** Every header & footer set, by the components it names, read as the system. */
  layoutSets: () => Promise<LayoutSets>;
  /** The set the site's default names, or `null` where none is set. */
  siteDefault: () => Promise<string | null>;
  /** The sets collection, as this site installed it. */
  layoutsSlug: () => string;
  /** Where an author edits set `id` in the admin. */
  layoutEditHref: (id: string) => string;
  /** The entries `ids` of `collection` the asker may read: id, title, status. */
  readable: (
    collection: string,
    ids: readonly string[],
    access: FormAccess
  ) => Promise<readonly ReadableEntry[]>;
}

/** One header & footer set, by the components its stored forms name. */
export interface LayoutSet {
  readonly id: string;
  /** The components its published version names. */
  readonly published: ReadonlySet<string>;
  /** Every component any form of it names: a draft, or an unpublished edit. */
  readonly named: ReadonlySet<string>;
}

/** The sets read, and whether every one was. */
export interface LayoutSets {
  readonly sets: readonly LayoutSet[];
  readonly complete: boolean;
}

/** A set placing the form, and whether its published version does. */
interface SetPlaced {
  readonly id: string;
  readonly published: boolean;
}

/** Where one form is placed: the documents, the sets, and whether that is all. */
interface Placements {
  readonly placed: readonly Placed[];
  readonly sets: readonly SetPlaced[];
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

/** Pages found so far, and the components still to follow. */
interface Following {
  readonly pages: Map<string, Placed>;
  readonly seen: Set<string>;
  next: Set<string>;
}

/** File `document`: a component to follow, once, or a page found. */
function file(following: Following, componentsSlug: string, document: Placed) {
  if (document.single || document.collection !== componentsSlug) {
    following.pages.set(keyOf(document), document);
  } else if (!following.seen.has(document.id)) {
    following.next.add(document.id);
  }
}

/** A component's host, as a placed document. */
function placedHost(host: HostRef): Placed {
  return { collection: host.slug, id: host.id, single: host.single === true };
}

/**
 * `placed` with every document placing one of its components added, a level
 * at a time: a component's own document is not a page, so it is replaced by
 * the documents that place it.
 */
async function throughComponents(
  hosts: HostFinder,
  componentsSlug: string,
  placed: readonly Placed[]
): Promise<{ placed: Placed[]; components: Set<string>; complete: boolean }> {
  const following: Following = {
    pages: new Map(),
    seen: new Set(),
    next: new Set(),
  };
  for (const document of placed) file(following, componentsSlug, document);
  // A host the component index has not recorded yet is a page this misses,
  // so following any component is only whole while that index is.
  let complete = following.next.size === 0 || (await hosts.whole());
  for (let level = 0; following.next.size > 0; level += 1) {
    if (level >= MOST_COMPONENT_LEVELS)
      return {
        placed: [...following.pages.values()],
        components: following.seen,
        complete: false,
      };
    const components = [...following.next];
    following.next = new Set();
    for (const id of components) following.seen.add(id);
    const answer = await hosts.placing(components);
    complete &&= answer.complete;
    for (const host of answer.hosts) {
      file(following, componentsSlug, placedHost(host));
    }
  }
  return {
    placed: [...following.pages.values()],
    components: following.seen,
    complete,
  };
}

/**
 * The sets naming any of `components`, each once. A set is published only
 * where its published version names a component whose published content
 * holds the form (`live`), so a form only in a draft somewhere on the way is
 * not said to be on the site.
 */
function setsNaming(
  sets: readonly LayoutSet[],
  components: ReadonlySet<string>,
  live: ReadonlySet<string>
): SetPlaced[] {
  const names = (named: ReadonlySet<string>, among: ReadonlySet<string>) =>
    [...named].some(id => among.has(id));
  return sets
    .filter(set => names(set.named, components))
    .map(set => ({ id: set.id, published: names(set.published, live) }));
}

/** The components whose published content holds form `key`, followed through. */
async function liveComponents(
  reads: PlacementReads,
  key: string,
  health: UsageIndexHealth
): Promise<ReadonlySet<string>> {
  const listings = await listDocumentsUsingEach({
    index: formUsageIndex,
    rows: reads.publishedRows(),
    referenceIds: [key],
    health,
  });
  const listing = listings.get(key) ?? { collections: [], complete: true };
  const followed = await throughComponents(
    reads.publishedHosts(),
    reads.componentsSlug(),
    placedIn(listing).placed
  );
  return followed.components;
}

/** The documents and sets placing each of `refs`, components followed through. */
async function placedEach(
  reads: PlacementReads,
  provider: string,
  refs: readonly string[]
): Promise<Map<string, Placements>> {
  const keys = refs.map(ref => formRefOf(provider, ref));
  const [health, hosts] = [await reads.health(), reads.hosts()];
  const listings = await listDocumentsUsingEach({
    index: formUsageIndex,
    rows: reads.rows(),
    referenceIds: keys,
    health,
  });
  // The sets are read once, and only for a form inside a component.
  let sets: Promise<LayoutSets> | undefined;
  const answers = new Map<string, Placements>();
  for (const ref of refs) {
    const listing = listings.get(formRefOf(provider, ref)) ?? {
      collections: [],
      complete: true,
    };
    const direct = placedIn(listing);
    const followed = await throughComponents(
      hosts,
      reads.componentsSlug(),
      direct.placed
    );
    const read =
      followed.components.size === 0
        ? { sets: [], complete: true }
        : await (sets ??= reads.layoutSets());
    answers.set(ref, {
      placed: followed.placed,
      sets:
        read.sets.length === 0
          ? []
          : setsNaming(
              read.sets,
              followed.components,
              await liveComponents(reads, formRefOf(provider, ref), health)
            ),
      complete: direct.complete && followed.complete && read.complete,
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
      layouts: answer.sets.length,
      complete: answer.complete,
    });
  }
  return counts;
}

/** The documents and sets placing form `ref`, named as `access` may read them. */
export async function placementsOf(
  reads: PlacementReads,
  provider: string,
  ref: string,
  access: FormAccess
): Promise<FormPlacements> {
  const answer = (await placedEach(reads, provider, [ref])).get(ref) ?? {
    placed: [],
    sets: [],
    complete: true,
  };
  // The public never sees what an author's pages or sets are called.
  const pages =
    access.as === "user" ? await namedPages(reads, answer.placed, access) : [];
  const layouts =
    access.as === "user" ? await namedSets(reads, answer.sets, access) : [];
  const named = pages.slice(0, MOST_NAMED);
  return {
    pages: named,
    layouts,
    hidden: answer.placed.length - named.length,
    hiddenLayouts: answer.sets.length - layouts.length,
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
  for (const document of placed) {
    // A Single is counted, not named.
    if (document.single) continue;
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
  return pages.sort((a, b) => a.title.localeCompare(b.title));
}

/** The sets in `sets` the asker may open, in title order, the default said. */
async function namedSets(
  reads: PlacementReads,
  sets: readonly SetPlaced[],
  access: FormAccess
): Promise<FormLayoutPlacement[]> {
  if (sets.length === 0) return [];
  const collection = reads.layoutsSlug();
  const readable = await reads.readable(
    collection,
    sets.map(set => set.id),
    access
  );
  const siteDefault = await reads.siteDefault();
  const byId = new Map(sets.map(set => [set.id, set]));
  return readable
    .map(entry => ({
      collection,
      id: entry.id,
      title: entry.title,
      // Whether the set's published version places it, not the set's own
      // status: a published set may hold the form only in an unpublished edit.
      published: byId.get(entry.id)?.published === true,
      ...(entry.id === siteDefault ? { siteDefault: true as const } : {}),
      editHref: reads.layoutEditHref(entry.id),
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
