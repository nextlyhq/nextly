/**
 * Every content entity an install has registered, as slugs to be authorized.
 *
 * The candidate list for any read decision that spans the whole installation
 * rather than one named collection: the dashboard's readable-resources scope
 * asks it, and so does the `system:versions` widget source, which has to bound
 * a cross-document read by what its caller may see.
 *
 * 🔴 Candidates, not an answer. Nothing here decides anything -- each slug still
 * goes to `canReadEntity`, which is what makes the set agree with what a row
 * read would give. Filtering these names by permission SLUGS instead is the
 * mistake `readableEntities` documents: a collection REFUSED in code still has
 * the row a slug filter admits it on, since a code rule only narrows the grant.
 *
 * A registry that cannot be reached contributes NOTHING rather than an unbounded
 * list. An empty candidate set admits nothing, which is visible and reportable;
 * the alternative is a surface that widens when the container is degraded.
 *
 * @module services/lib/registered-content-slugs
 */

import type { EntityKindRead } from "../../auth/access/removed-with-plugin";
import { container } from "../../di/container";

/** A registry's slugs, and whether they are all of them. */
export interface RegistryRead {
  slugs: string[];
  reachable: boolean;
}

/**
 * One registry's slugs, separating "there is no such registry" from "it could
 * not answer".
 *
 * 🔴 Two failures that look identical and mean opposite things. A registry that
 * is NOT REGISTERED describes an install with none of that kind of content:
 * contributing nothing is the COMPLETE answer, and a caller that refuses on a
 * floor must not refuse here or it refuses forever. A registry that is
 * registered and then FAILS has told us nothing about how much it holds, so its
 * empty result is a floor — and a caller counting or authorizing against it
 * would otherwise treat a transient dependency failure as "there is nothing
 * here", which is the direction that admits unauthorized rows.
 *
 * 🔴 `has` decides absence, and a throw from a REGISTERED service is a floor —
 * both halves matter, and each was wrong on its own first. `Container.get`
 * invokes the factory, so a lazy singleton whose construction throws propagates
 * from `get` exactly as an unregistered name does, while `has` is true: catching
 * around `get` alone reports a failed dependency as an intentionally absent one.
 * Reading `has` alone is no better — it answered before the factory ever ran, so
 * a container that resolves a name it does not report emptied the candidate set
 * for every caller rather than only the one asking about degradation. Ask `has`
 * for absence, then let anything after it count as failure.
 */
async function registryRead(service: string): Promise<RegistryRead> {
  // Absent: this install registers no content of that kind, and that is a whole
  // answer rather than a shortfall.
  if (!container.has(service)) return { slugs: [], reachable: true };
  try {
    // The slug-only projection, not the records. Every caller here wants the
    // names as candidates and nothing else, and the full read deserializes
    // each record's fields JSON -- the whole registry materialized to learn
    // what it is called.
    const registry = container.get<SlugRegistry>(service);
    const slugs = await registry.getAllSlugs();
    return { slugs: slugs.map(slug => String(slug)), reachable: true };
  } catch {
    // Registered and unable to answer -- a construction failure inside the
    // factory included. Contribute nothing, and SAY that it is a floor.
    return { slugs: [], reachable: false };
  }
}

/** The one method a registry needs for this: its names, and nothing else. */
interface SlugRegistry {
  getAllSlugs: () => Promise<string[]>;
}

/** The registered collection slugs, or none when the registry is unreachable. */
function collectionSlugs(): Promise<RegistryRead> {
  return registryRead("collectionRegistryService");
}

/** The registered single slugs, or none when the registry is unreachable. */
function singleSlugs(): Promise<RegistryRead> {
  return registryRead("singleRegistryService");
}

/**
 * The slugs of ONE kind, with whether that registry answered.
 *
 * For a caller that lists a single kind and must fail closed only when the
 * registry it lists from is the one that could not be reached: a collections
 * outage is not a reason to hide every single.
 */
export function registeredSlugsOfKind(
  kind: "collection" | "single"
): Promise<RegistryRead> {
  return kind === "single" ? singleSlugs() : collectionSlugs();
}

/**
 * The collections and singles this install has registered.
 *
 * Both registries, because a `scopeKind` of `single` names a slug that lives in
 * the second one -- enumerating collections alone would drop every single's
 * documents from a cross-entity read while reporting a smaller number as if it
 * were the whole answer.
 */
export async function registeredContentSlugs(): Promise<string[]> {
  return [...(await registeredContentKinds()).keys()];
}

/**
 * The same slugs, each paired with the registry that owns it.
 *
 * 🔴 The kind is not decoration. A Single is read through its own service, so a
 * caller that authorizes one as a collection asks about a table that does not
 * hold the document — and deleting a collection leaves its history behind, so a
 * freed slug that a Single later takes leaves version rows whose own scope kind
 * disagrees with the registry. A surface holding only a slug and a recorded kind
 * needs this to tell a live subject from an orphaned one.
 *
 * A name in NEITHER registry is absent rather than defaulted: guessing a kind
 * for it would send a row to a read path that cannot answer about it. The
 * activity log makes that concrete — it files settings mutations under
 * namespaces that are neither a collection nor a single, and its scope column
 * is free text, so a map that defaulted them would hand a settings row to a
 * content read path with nothing to say about it.
 *
 * Collections are written last, so a slug claimed by both resolves to the
 * collection. The registries do not permit that overlap; stating the precedence
 * keeps this total rather than order-dependent if they ever do.
 */
export async function registeredContentKinds(): Promise<
  Map<string, "collection" | "single">
> {
  return (await registeredContentSnapshot()).kinds;
}

/** What one registry enumeration saw, and whether it saw everything. */
export interface ContentRegistrySnapshot {
  kinds: Map<string, "collection" | "single">;
  /**
   * True when a registry could not be reached, so `kinds` is a FLOOR.
   *
   * 🔴 Reported rather than swallowed, because the two callers of this want
   * opposite things from the same failure. An access decision wants the
   * fail-closed empty set: admitting nothing is safe. A COUNT does not — "no
   * documents have pending edits" is a positive claim, and answering it from a
   * registry that could not be enumerated states as fact something never
   * observed. Both readings stay available; neither is imposed here.
   */
  degraded: boolean;
  /**
   * The slugs both registries hold, where the snapshot read both. `kinds`
   * names one kind for such a slug; an answer keyed by slug alone reads it
   * as both ({@link kindsReadOf}).
   */
  shared?: ReadonlySet<string>;
}

/**
 * The kind each slug of `snapshot` is read as by an answer keyed by slug
 * alone: the one kind its registry names, or `"both"` where a collection and
 * a Single hold it, so a departed entity of either kind is never read as its
 * live namesake. Derived from the snapshot, never enumerated again.
 */
export function kindsReadOf(snapshot: {
  readonly kinds: ReadonlyMap<string, "collection" | "single">;
  readonly shared?: ReadonlySet<string>;
}): (slug: string) => EntityKindRead | undefined {
  return slug =>
    snapshot.shared?.has(slug) === true ? "both" : snapshot.kinds.get(slug);
}

/** The slugs both lists hold. */
export function sharedSlugs(
  collections: Iterable<string>,
  singles: Iterable<string>
): Set<string> {
  const ofSingles = new Set(singles);
  return new Set([...collections].filter(slug => ofSingles.has(slug)));
}

/**
 * The kind each slug is registered as, from the slugs each registry holds: a
 * collection wins a slug both hold. The one place that precedence is decided,
 * for {@link registeredContentSnapshot} and for a caller that has read the
 * registries' records itself and must not enumerate them a second time.
 */
export function contentKinds(
  collections: Iterable<string>,
  singles: Iterable<string>
): Map<string, "collection" | "single"> {
  const kinds = new Map<string, "collection" | "single">();
  for (const slug of singles) kinds.set(slug, "single");
  for (const slug of collections) kinds.set(slug, "collection");
  return kinds;
}

/**
 * One enumeration of both registries, with the kinds and the confidence.
 *
 * Resolved ONCE by a caller that makes several decisions from it. Asking again
 * per page let a transient failure answer differently mid-walk: the pages read
 * before it kept their rows, the page during it silently dropped every row it
 * held, and the walk went on to publish the shortfall as a whole number.
 */
export async function registeredContentSnapshot(): Promise<ContentRegistrySnapshot> {
  const [collections, singles] = await Promise.all([
    collectionSlugs(),
    singleSlugs(),
  ]);
  return {
    kinds: contentKinds(collections.slugs, singles.slugs),
    degraded: !collections.reachable || !singles.reachable,
    shared: sharedSlugs(collections.slugs, singles.slugs),
  };
}

/**
 * Whether the site has no such collection, or no such Single, by its own list
 * of its content: one made in the Visual Schema Builder since the start is in it. A
 * list that couldn't be read whole says nothing of a name it lacks, so it
 * answers `false` then, and whoever asked goes on to ask the document's gates.
 */
export async function siteLacks(
  kind: "collection" | "single",
  slug: string
): Promise<boolean> {
  const { kinds, degraded } = await registeredContentSnapshot();
  return !degraded && kinds.get(slug) !== kind;
}
