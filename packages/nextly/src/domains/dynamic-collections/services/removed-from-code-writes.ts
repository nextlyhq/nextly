/**
 * Every write to an entry of a collection or Single removed from code is
 * refused, wherever it comes from.
 *
 * Such an entity's registry row says the app's code defines it, or for a Single
 * a plugin, and the running configuration no longer declares it
 * (`isRemovedFromCode`). Its
 * tables are kept until a migration retires it, and its entries stay readable,
 * but nothing the configuration describes writes to them any more: an edit
 * made there would land in storage the next migration drops, or that the app
 * no longer reads. So every write is refused, through every entry point, until
 * the entity is retired or declared again.
 *
 * Two halves:
 *
 * - The slugs the running configuration declares, published by the boot and
 *   by each configuration reload that lands, and cleared when the services are
 *   released. Unpublished, nothing is known about the configuration, so
 *   nothing is refused: a process that never booted from one cannot tell a
 *   removed entity from a Builder one.
 * - {@link refuseWriteIfRemovedFromCode}, which each write path calls before
 *   its work, so a refused write changes nothing and runs no hook.
 *
 * @module domains/dynamic-collections/services/removed-from-code-writes
 */

import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors/nextly-error";

import {
  declaredSlugsOf,
  isRemovedFromCode,
  pluginOfSource,
  type RemovableEntityKind,
} from "./removed-from-code";

export type { RemovableEntityKind } from "./removed-from-code";

/** The slugs a configuration declares, per kind. */
export interface DeclaredEntities {
  readonly collections: ReadonlySet<string>;
  readonly singles: ReadonlySet<string>;
}

/**
 * Kept on `globalThis` so every copy of this module in one process reads the
 * one set the boot published, as the other process-wide published state does.
 */
const globalForDeclared = globalThis as unknown as {
  __nextly_declaredEntities?: DeclaredEntities;
};

/**
 * Publish the entities `config` declares, or clear them with `undefined`, and
 * answer the set it replaces so a reload that does not land can put it back.
 */
export function publishDeclaredEntities(
  config:
    | {
        collections?: ReadonlyArray<{ slug?: string | null }>;
        singles?: ReadonlyArray<{ slug?: string | null }>;
      }
    | undefined
): DeclaredEntities | undefined {
  const previous = globalForDeclared.__nextly_declaredEntities;
  globalForDeclared.__nextly_declaredEntities =
    config === undefined
      ? undefined
      : {
          collections: declaredSlugsOf(config.collections),
          singles: declaredSlugsOf(config.singles),
        };
  return previous;
}

/** Put back a set {@link publishDeclaredEntities} answered. */
export function restoreDeclaredEntities(
  declared: DeclaredEntities | undefined
): void {
  globalForDeclared.__nextly_declaredEntities = declared;
}

/** The registry row's identity, or null when the registry holds none. */
export type RegistryLookup = (
  kind: RemovableEntityKind,
  slug: string,
  executor?: unknown
) => Promise<{ slug?: string | null; source?: string | null } | null>;

/**
 * Read from the registry the services registered. The executor, when given,
 * is the caller's transaction, so a write inside one does not take a second
 * pooled connection for this read.
 */
const readRegistryRow: RegistryLookup = async (kind, slug, executor) =>
  kind === "single"
    ? getService("singleRegistryService").getSingleBySlug(slug, executor)
    : getService("collectionRegistryService").getCollectionBySlug(
        slug,
        executor
      );

/**
 * Refuse the write about to be made to `slug`'s entries when that entity is
 * removed from code.
 *
 * Called first, before any hook or read of the entry, since it is a
 * precondition: a refusal after the work would leave the change made. A slug
 * the configuration declares is answered from the published set alone, so a
 * write to a declared entity reads nothing more. Only a slug it does not
 * declare (a Builder entity, or one removed) costs a registry read.
 *
 * A slug the registry does not hold is left to the write itself, which
 * answers it as it always has.
 */
export async function refuseWriteIfRemovedFromCode(
  kind: RemovableEntityKind,
  slug: string,
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<void> {
  const row = await removedRow(kind, slug, options);
  if (row === undefined) return;
  const plugin = pluginOfSource(row.source);
  throw NextlyError.removedFromCode({
    kind,
    slug,
    ...(plugin === undefined ? {} : { plugin }),
  });
}

/**
 * Whether `slug` names an entity removed from code, for a path that does
 * something other than refuse: a read that would otherwise write. The one
 * decision {@link refuseWriteIfRemovedFromCode} also makes.
 */
export async function entityRemovedFromCode(
  kind: RemovableEntityKind,
  slug: string,
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<boolean> {
  return (await removedRow(kind, slug, options)) !== undefined;
}

/**
 * Read for a decision about reading: through the registry row cache outside a
 * transaction, which follows the registry's own count of writes, and on the
 * caller's transaction within one. A Single's lookup reads through the cache
 * already.
 */
const readRegistryRowForRead: RegistryLookup = async (kind, slug, executor) =>
  kind === "single" || executor !== undefined
    ? readRegistryRow(kind, slug, executor)
    : getService("collectionRegistryService").getCollectionBySlugForRead(slug);

/**
 * A lookup answering from registry rows a caller already read, for a list
 * that judges each row it read: a row of `kind` it holds is answered as read,
 * and anything else is read by `otherwise`, the registry row cache unless
 * said. A row that does not carry its `source` is read again, so it never
 * reads as kept.
 */
export function registryRowsInHand(
  kind: RemovableEntityKind,
  rows: readonly { slug?: string | null; source?: string | null }[],
  otherwise: RegistryLookup = readRegistryRowForRead
): RegistryLookup {
  const bySlug = new Map<
    string,
    { slug?: string | null; source?: string | null }
  >();
  for (const row of rows) {
    if (typeof row.slug === "string" && row.source !== undefined) {
      bySlug.set(row.slug, row);
    }
  }
  return (asked, slug, executor) => {
    const row = asked === kind ? bySlug.get(slug) : undefined;
    return row === undefined
      ? otherwise(asked, slug, executor)
      : Promise.resolve(row);
  };
}

/**
 * The plugin whose departure left `slug`'s entity removed from code, or
 * `null`: the entity is declared, is no plugin's, or is not removed. The one
 * decision {@link refuseWriteIfRemovedFromCode} makes, narrowed to an entity a
 * plugin contributed, for the access decision about reading it
 * (`withDepartedPlugin`). An entity the app's own code stopped declaring is
 * not among them: the next migration retires it with its data.
 *
 * A declared slug, or a process that published no configuration, reads
 * nothing. Another slug reads its registry row through the registry row
 * cache, so a change made elsewhere is seen within
 * `REGISTRY_ROW_STALENESS_MS`.
 */
export async function departedPluginOf(
  kind: RemovableEntityKind,
  slug: string,
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<string | null> {
  const departure = await departureOf(kind, slug, options);
  return typeof departure === "object" ? departure.plugin : null;
}

/**
 * What the registry says of `slug`'s entity of `kind`, for a read: its plugin
 * left the configuration (`{ plugin }`), it is kept by this configuration or
 * cannot be told apart from one that is (`"kept"`), or the registry holds no
 * entity of that kind under the slug (`"absent"`). A collection and a Single
 * may share a slug, so a way in that does not know the kind it reads asks the
 * other kind only where the first is absent, never past a live entity.
 */
export async function departureOf(
  kind: RemovableEntityKind,
  slug: string,
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<{ readonly plugin: string } | "kept" | "absent"> {
  const slugs = declaredOfKind(kind);
  if (slugs === undefined || slugs.has(slug)) return "kept";
  const row = await (options.lookup ?? readRegistryRowForRead)(
    kind,
    slug,
    options.executor
  );
  if (row === null) return "absent";
  const plugin = registryRowRemovedFromCode(kind, row)
    ? pluginOfSource(row.source)
    : undefined;
  return plugin === undefined ? "kept" : { plugin };
}

/** The registry row of the entity `slug` names, where that is removed from code. */
async function removedRow(
  kind: RemovableEntityKind,
  slug: string,
  options: { executor?: unknown; lookup?: RegistryLookup }
): Promise<{ source?: string | null } | undefined> {
  const slugs = declaredOfKind(kind);
  if (slugs === undefined || slugs.has(slug)) return undefined;
  const row = await (options.lookup ?? readRegistryRow)(
    kind,
    slug,
    options.executor
  );
  return row !== null && registryRowRemovedFromCode(kind, row)
    ? row
    : undefined;
}

/**
 * Whether a registry row already in hand is removed from code under the
 * published configuration: the one decision the write guard makes, for a
 * listing that reads the rows itself. False while no configuration is
 * published, as the guard reads it.
 */
export function registryRowRemovedFromCode(
  kind: RemovableEntityKind,
  row: { slug?: string | null; source?: string | null }
): boolean {
  const declared = globalForDeclared.__nextly_declaredEntities;
  if (declared === undefined) return false;
  return isRemovedFromCode(
    kind,
    row,
    kind === "single" ? declared.singles : declared.collections
  );
}

/**
 * Whether a registry row the caller already holds is of an entity removed
 * from code: the decision {@link entityRemovedFromCode} makes, for a caller
 * that read the rows itself and must not read each one again. `false` while
 * no configuration is published, as there.
 */
export function rowRemovedFromCode(
  kind: RemovableEntityKind,
  row: { slug?: string | null; source?: string | null }
): boolean {
  const slugs = declaredOfKind(kind);
  return slugs !== undefined && isRemovedFromCode(kind, row, slugs);
}

/** The slugs of `kind` the published configuration declares, or `undefined` while none is published. */
function declaredOfKind(
  kind: RemovableEntityKind
): ReadonlySet<string> | undefined {
  const declared = globalForDeclared.__nextly_declaredEntities;
  if (declared === undefined) return undefined;
  return kind === "single" ? declared.singles : declared.collections;
}

/**
 * {@link refuseWriteIfRemovedFromCode} for a write to a document's history: a
 * version's label, a "seen" marker, an autosave, a pin. History is kept for
 * other kinds of document too, which this rule says nothing about, so only a
 * collection's or a Single's is judged.
 */
export async function refuseHistoryWriteIfRemovedFromCode(
  ref: { scopeKind: string; scopeSlug: string },
  options: { executor?: unknown } = {}
): Promise<void> {
  if (ref.scopeKind !== "collection" && ref.scopeKind !== "single") return;
  await refuseWriteIfRemovedFromCode(ref.scopeKind, ref.scopeSlug, options);
}
