/**
 * Releases holding a document of a collection or Single removed from code.
 *
 * Such an entity's registry row says the app's code defines it, and the
 * running configuration no longer declares it. Every write to its entries is
 * refused until it is retired or declared again, a release's own write
 * included, so a release holding one of its documents can never run. Its
 * readiness reports that as a hard problem (`core.removed-from-code`), and
 * the release engine's first run under the configuration that removed the
 * entity stops each scheduled release holding one, before its time, telling
 * its owner, rather than leaving it scheduled to fail at its time.
 *
 * Once a migration retires the entity, its registry row and its tables are
 * gone, and its documents with them: each is a hard problem as any deleted
 * document is (`core.exists`), and the engine's next run stops the releases
 * holding one the same way. A migration may have retired the entity before the
 * engine ever ran under the configuration that removed it, so such an entity is
 * found from what the scheduled releases hold rather than from the registry.
 *
 * Nothing at the server's start does this: a start writes nothing, and the
 * engine's run is the first writer after a deploy.
 *
 * Whether an entity is removed from code is the write guard's own decision
 * (`entityRemovedFromCode`, and `rowRemovedFromCode` for a registry row in
 * hand), asked here rather than decided again, so the
 * check and the refusal it predicts cannot come to disagree.
 *
 * @module domains/releases/removed-entity-releases
 */
import { getService } from "../../di/service-access";
import {
  entityDeclared,
  entityRemovedFromCode,
  rowRemovedFromCode,
} from "../dynamic-collections/services/removed-from-code-writes";

import {
  stopReleasesHoldingOrThrow,
  type EarlyStopOptions,
} from "./early-stop";
import type { ReleaseCheckScope } from "./readiness/check-sources";
import type { ReleaseRecheckTarget } from "./release-recheck";

/**
 * Whether a release member's scope is a collection or Single removed from
 * code. A page is neither, and the rule says nothing about it.
 */
export function scopeRemovedFromCode(
  scope: ReleaseCheckScope
): Promise<boolean> {
  if (scope.scopeKind === "page") return Promise.resolve(false);
  return entityRemovedFromCode(scope.scopeKind, scope.scopeSlug);
}

/**
 * Whether a release member's scope is a collection or Single that is gone:
 * neither registered nor declared. Read from the registry row as stored, past
 * the row cache, since a release is stopped on the answer: a Single another
 * instance has just made must not read as gone. `false` while no configuration is
 * published, as {@link scopeRemovedFromCode} answers there.
 */
export async function scopeEntityGone({
  scopeKind,
  scopeSlug,
}: ReleaseCheckScope): Promise<boolean> {
  if (scopeKind === "page") return false;
  if (entityDeclared(scopeKind, scopeSlug) !== false) return false;
  const row =
    scopeKind === "single"
      ? await getService("singleRegistryService").getSingleForWrite(scopeSlug)
      : await getService("collectionRegistryService").getCollectionBySlug(
          scopeSlug
        );
  return row === null;
}

/**
 * The collections and Singles removed from code, as release scopes.
 *
 * Read from the registries' cached listings and judged by the write guard's
 * decision for rows already in hand (`rowRemovedFromCode`), so it costs no
 * database read and grows with the number of entities a site has, never with
 * its releases or their documents. Empty while no configuration is published,
 * as the guard reads it.
 */
export async function removedEntityScopes(): Promise<ReleaseCheckScope[]> {
  const [collections, singles] = await Promise.all([
    getService("collectionRegistryService").getAllCollectionsForRead(),
    getService("singleRegistryService").getAllSinglesForRead(),
  ]);
  return [
    ...collections
      .filter(row => rowRemovedFromCode("collection", row))
      .map(row => ({ scopeKind: "collection" as const, scopeSlug: row.slug })),
    ...singles
      .filter(row => rowRemovedFromCode("single", row))
      .map(row => ({ scopeKind: "single" as const, scopeSlug: row.slug })),
  ];
}

/**
 * The collections and Singles among `held`, the scopes scheduled releases hold,
 * that are gone: neither registered nor declared, as a retired one is.
 *
 * Judged from the registries' cached listings, so an entity another instance has
 * only just made may be named here too. Nothing is stopped for that: the early
 * stop checks each document against its registry row as stored. One declared and
 * not yet registered is left out, since its documents may be about to be there;
 * and none is named while no configuration is published, as the write guard
 * reads it.
 */
async function goneEntityScopes(
  held: readonly ReleaseCheckScope[]
): Promise<ReleaseCheckScope[]> {
  const undeclared = held.filter(
    ({ scopeKind, scopeSlug }) =>
      scopeKind !== "page" && entityDeclared(scopeKind, scopeSlug) === false
  );
  if (undeclared.length === 0) return [];
  const [collections, singles] = await Promise.all([
    getService("collectionRegistryService").getAllCollectionsForRead(),
    getService("singleRegistryService").getAllSinglesForRead(),
  ]);
  const registered = {
    collection: new Set(collections.map(row => row.slug)),
    single: new Set(singles.map(row => row.slug)),
  };
  return undeclared.filter(
    ({ scopeKind, scopeSlug }) =>
      scopeKind !== "page" && !registered[scopeKind].has(scopeSlug)
  );
}

/**
 * Stop every scheduled release holding a document of an entity removed from
 * code, retired since or not, and tell each one's owner.
 *
 * Asks first which entities are removed, and which that scheduled releases hold
 * are gone, which on almost every pass is none, and then stops nothing. Otherwise the removed entities are handed to the
 * early stop, which finds the scheduled releases' members in them through the
 * members' scope index, checks those members with the hard sources, stops
 * each failing release through the one transition into `blocked` (with its
 * due component, when it is due) and tells its owner once. A release already
 * stopped is no longer scheduled, so a later pass finds no member to check,
 * and stops and tells nothing twice.
 *
 * `outOfTime` bounds it for a caller with a deadline: the early stop judges
 * releases only while it answers no, at least one each call, and stops those
 * it judged; the rest stay scheduled for the next call, which does not find
 * the ones already stopped, so each call advances.
 *
 * A failure reaches the caller, which reports it as this step's.
 * `heldScopes` reads what the scheduled releases hold
 * (`ReleasesRepository.scheduledMemberScopes`), from the repository the pass
 * runs on. `removedScopes` and `stop` are the reads above, injected so the step
 * is testable without a booted runtime.
 */
export async function stopReleasesOfRemovedEntities(
  deps: EarlyStopOptions & {
    heldScopes: () => Promise<readonly ReleaseCheckScope[]>;
    removedScopes?: () => Promise<readonly ReleaseCheckScope[]>;
    stop?: (
      target: ReleaseRecheckTarget,
      options: EarlyStopOptions
    ) => Promise<void>;
  }
): Promise<void> {
  // The two never name one entity: a removed one is registered, a gone one is not.
  const removed = [
    ...(await (deps.removedScopes ?? removedEntityScopes)()),
    ...(await goneEntityScopes(await deps.heldScopes())),
  ];
  if (removed.length === 0) return;
  await (deps.stop ?? stopReleasesHoldingOrThrow)(
    { scopes: removed },
    { outOfTime: deps.outOfTime }
  );
}
