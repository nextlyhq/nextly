/**
 * The content this caller may read, as a list rather than a question per slug.
 *
 * A surface that has to DESCRIBE an install rather than read one document needs
 * the coarse answer for every entity at once: which collections and singles are
 * in reach at all. Composed here rather than at each such surface, because the
 * composition is where the mistakes live. The dashboard's own version of it
 * once derived the set by filtering permission slugs, which looked equivalent
 * and was not: an entity REFUSED in code still has the row a slug filter admits
 * it on, since a code rule only narrows the grant.
 *
 * Every part of the answer is already published by the module that owns it. The
 * registry says which entities exist, {@link readAccessCaller} converts the
 * caller once, and {@link entityReadVerdicts} takes the decision per entity
 * through `canReadEntity`. Nothing is decided here; the value of this module is
 * that the three are put together in ONE place, so a second caller cannot
 * assemble them differently.
 *
 * @module auth/readable-content
 */

import {
  kindsReadOf,
  registeredContentSnapshot,
} from "../services/lib/registered-content-slugs";

import { withLookupsThatFail } from "./access/lookup-failures";
import type { AuthenticatedScope } from "./authenticated-scope";
import { entityReadVerdicts, readAccessCaller } from "./entity-read-access";

/**
 * Who is asking, in exactly the fields the decision reads.
 *
 * Narrower than the `ReadCaller` the dashboard passes, deliberately: the
 * decision reads the id and the roles and nothing else, so demanding a whole
 * user context asks callers for fields it will not look at. Two different
 * `UserContext` interfaces exist in this package and they disagree about
 * whether `name` may be null, which a caller holding one of them should not
 * have to resolve to ask an access question.
 *
 * A richer object still satisfies it, so the dashboard's caller passes
 * unchanged.
 */
export interface ReadableContentCaller {
  user: { id: string; roles?: string[] };
  /** Present only for an API key; its presence is what selects the key branch. */
  authenticatedScope?: AuthenticatedScope;
}

/** One entity a caller may read, and which registry owns it. */
export interface ReadableContentEntity {
  slug: string;
  kind: "collection" | "single";
}

/**
 * What a caller may read, and whether that list is the WHOLE answer.
 *
 * The two travel together because a reader that takes the list alone states as
 * fact something that may never have been observed. Describing an install to an
 * agent is a positive claim, not an access decision: an access decision is
 * right to treat an unreachable registry as the empty set, and a description
 * that did the same would tell the agent this install has no content.
 */
export interface ReadableContent {
  entities: ReadableContentEntity[];
  /**
   * False when a registry could not be enumerated, or whether the caller may
   * read an entity could not be told (their roles or permissions could not be
   * read), so `entities` is a FLOOR: everything in it is readable, and there
   * may be more that went unseen.
   */
  complete: boolean;
}

/**
 * @public Which collections and singles this caller may read.
 *
 * Coarse only in WHAT it decides: whether an entity is in reach at all. The
 * per-row rules of whatever query follows still decide which documents come
 * back, and the field-level rules still decide which of their fields do.
 *
 * The kind travels with the slug because a Single is read through its own
 * service. A caller holding the slug alone has to guess, and guessing sends the
 * read to a path that cannot answer about it.
 *
 * Order follows the registry rather than the permission store, so the answer is
 * stable across calls for a caller whose grants did not change.
 */
export async function readableContent(
  caller: ReadableContentCaller
): Promise<ReadableContent> {
  const snapshot = await registeredContentSnapshot();
  const { kinds, degraded } = snapshot;
  // A lookup that fails throws in here, and leaves its entity unanswered:
  // elsewhere it counts as holding nothing, which would say of a caller whose
  // roles could not be read that they may read nothing. Each slug is read as
  // its registry names it, and one a collection and a Single both hold as
  // both, so a departed entity of either kind keeps the slug out of an answer
  // that names it once (`kindsReadOf`).
  const verdicts = await withLookupsThatFail(() =>
    entityReadVerdicts(
      [...kinds.keys()],
      readAccessCaller({
        user: { id: caller.user.id, roles: caller.user.roles },
        ...(caller.authenticatedScope
          ? { authenticatedScope: caller.authenticatedScope }
          : {}),
      }),
      kindsReadOf(snapshot)
    )
  );
  const entities: ReadableContentEntity[] = [];
  let complete = !degraded;
  for (const [slug, kind] of kinds) {
    const verdict = verdicts.get(slug);
    // A rule that could not run ends the request, as in every reader.
    if (verdict?.kind === "rule-could-not-run") throw verdict.error;
    if (verdict?.kind === "readable") entities.push({ slug, kind });
    if (verdict?.kind === "unanswered") complete = false;
  }
  return { entities, complete };
}
