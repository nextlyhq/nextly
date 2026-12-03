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
 * Titles are read with the asker's rights, so a document they may not open
 * is counted and never named. A Single is counted, not named. While the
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
  /** What is known about the form index as a whole. */
  health: () => Promise<UsageIndexHealth>;
  /** Who places a component, from the component index. */
  hosts: () => HostFinder;
  /** The components collection, as this site installed it. */
  componentsSlug: () => string;
  /** The entries `ids` of `collection` the asker may read: id, title, status. */
  readable: (
    collection: string,
    ids: readonly string[],
    access: FormAccess
  ) => Promise<readonly ReadableEntry[]>;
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
): Promise<{ placed: Placed[]; complete: boolean }> {
  const following: Following = {
    pages: new Map(),
    seen: new Set(),
    next: new Set(),
  };
  for (const document of placed) file(following, componentsSlug, document);
  let complete = true;
  for (let level = 0; following.next.size > 0; level += 1) {
    if (level >= MOST_COMPONENT_LEVELS)
      return { placed: [...following.pages.values()], complete: false };
    const components = [...following.next];
    following.next = new Set();
    for (const id of components) following.seen.add(id);
    const answer = await hosts.placing(components);
    complete &&= answer.complete;
    for (const host of answer.hosts) {
      file(following, componentsSlug, placedHost(host));
    }
  }
  return { placed: [...following.pages.values()], complete };
}

/** The documents placing each of `refs`, components followed through. */
async function placedEach(
  reads: PlacementReads,
  provider: string,
  refs: readonly string[]
): Promise<Map<string, { placed: Placed[]; complete: boolean }>> {
  const keys = refs.map(ref => formRefOf(provider, ref));
  const [health, hosts] = [await reads.health(), reads.hosts()];
  const listings = await listDocumentsUsingEach({
    index: formUsageIndex,
    rows: reads.rows(),
    referenceIds: keys,
    health,
  });
  const answers = new Map<string, { placed: Placed[]; complete: boolean }>();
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
    answers.set(ref, {
      placed: followed.placed,
      complete: direct.complete && followed.complete,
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
    counts.set(ref, { count: answer.placed.length, complete: answer.complete });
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
  const pages: FormPlacement[] = [];
  // The public never sees what an author's pages are called.
  if (access.as === "user") {
    const byCollection = new Map<string, string[]>();
    for (const document of answer.placed) {
      // A Single is counted, not named.
      if (document.single) continue;
      byCollection.set(document.collection, [
        ...(byCollection.get(document.collection) ?? []),
        document.id,
      ]);
    }
    for (const [collection, ids] of byCollection) {
      for (const entry of await reads.readable(collection, ids, access)) {
        pages.push({ collection, id: entry.id, ...titled(entry) });
      }
    }
  }
  pages.sort((a, b) => a.title.localeCompare(b.title));
  const named = pages.slice(0, MOST_NAMED);
  return {
    pages: named,
    hidden: answer.placed.length - named.length,
    complete: answer.complete,
  };
}

function titled(
  entry: ReadableEntry
): Pick<FormPlacement, "title" | "published"> {
  return { title: entry.title, published: entry.published };
}
