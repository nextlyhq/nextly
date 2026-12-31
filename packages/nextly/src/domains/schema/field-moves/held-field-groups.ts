/**
 * Moves within a field group's own definition, refused where the field group is held inside a
 * group or a repeater. Placed at an entity's own level, a field group's values are rows of its own
 * table, which a move's statements rewrite. Placed inside a named group or a repeater, they are part
 * of that container's JSON, on the row of whoever holds the container, and no statement of the field
 * group's table reaches them: the move would leave each value where the definition no longer looks.
 *
 * Judged by where the field group is placed, never by whether an entry holds a value there: the
 * definition answers the same on every database, and a migration file is also run on databases the
 * save never saw.
 *
 * @module domains/schema/field-moves/held-field-groups
 */
import { NextlyError } from "../../../errors/nextly-error";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import {
  fieldGroupUsesAmong,
  type FieldOwner,
} from "../../collections/services/collection-dependents";
import { fieldGroupPlacements } from "../../field-groups/storage/field-group-placements";
import {
  fieldGroupUserNames,
  type FieldGroupUserNamed,
} from "../../field-groups/storage/field-group-users-clause";

import {
  definitionRefusal,
  label,
  placeOf,
  type FieldMoveRequest,
} from "./check-move";
import { samePath } from "./plan-moves";

/** A field group's definition before and after a change, and the moves that change makes. */
export interface FieldGroupMoves {
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
  moves: readonly FieldMoveRequest[];
}

/** One move that takes its field's values to another place, and what its messages call the field. */
interface CarriedMove {
  request: FieldMoveRequest;
  field: string;
}

/**
 * The moves that take values held in a container's JSON somewhere else. Left out: a move that keeps
 * the field's path, as into or out of a group with no name, whose key stays where it is; and one the
 * planner refuses whatever holds the field group, for a place that is not there or a reason its
 * definition alone gives (`definitionRefusal`), whose own words say more.
 *
 * The path is compared as written. Two spellings of a group (`seoMeta`, `seo_meta`) are one column
 * of the field group's own table, where the planner moves nothing, but two keys of a container's
 * JSON, which holds each name as it was when the value was stored.
 */
export function carriedMoves({
  before,
  after,
  moves,
}: FieldGroupMoves): CarriedMove[] {
  return moves.flatMap(request => {
    if (samePath(request.from, request.to)) return [];
    const to = placeOf(after, request.to);
    if (to === null || placeOf(before, request.from) === null) return [];
    if (definitionRefusal(before, after, request) !== undefined) return [];
    return [{ request, field: label(to.field) }];
  });
}

/**
 * Everyone among `owners` whose group or repeater holds values of the field group `slug`: each
 * placing it there, then each placing there a field group that brings it along, directly or through
 * others, marked with that chain (`via`). A field group that holds it counts as a collection does:
 * its own row keeps the container.
 */
export function heldFieldGroupPlaces(
  owners: readonly FieldOwner[],
  slug: string
): FieldGroupUserNamed[] {
  // The field groups whose values bring this one's along, each with the chain from it down to here.
  const chains = new Map<string, readonly string[]>([[slug, []]]);
  for (const use of fieldGroupUsesAmong(owners, slug)) {
    if (use.entityType !== "fieldGroup" || chains.has(use.entitySlug)) continue;
    chains.set(use.entitySlug, [use.entitySlug, ...(use.via ?? [])]);
  }
  const held = owners.map(owner => ({
    owner,
    slugs: new Set(
      fieldGroupPlacements(owner.fields)
        .filter(placement => !placement.direct)
        .flatMap(placement => placement.slugs)
    ),
  }));
  return [...chains].flatMap(([placed, via]) =>
    held
      .filter(({ slugs }) => slugs.has(placed))
      .map(({ owner: { entityType, entitySlug } }) => ({
        entityType,
        entitySlug,
        ...(via.length === 0 ? {} : { via }),
      }))
  );
}

/**
 * Refuses the first move that would take a held field group's values somewhere else, naming who
 * holds it, before anything is written.
 *
 * @param args.owners every stored field list, which decides the refusal whoever asks
 * @param args.readable the field lists the reader may learn about, and whether those are all there
 *   are (`readableFieldOwners`): the only ones named. Every owner where absent.
 */
export function refuseMovesWhereHeld(
  args: FieldGroupMoves & {
    slug: string;
    owners: readonly FieldOwner[];
    readable?: { owners: readonly FieldOwner[]; complete: boolean };
  }
): void {
  const [first] = carriedMoves(args);
  if (first === undefined) return;
  const { slug, owners } = args;
  if (heldFieldGroupPlaces(owners, slug).length === 0) return;
  const readable = args.readable ?? { owners, complete: true };
  const names = fieldGroupUserNames(
    heldFieldGroupPlaces(readable.owners, slug)
  ).join(", ");
  const places = readable.complete
    ? names
    : names === ""
      ? "places you may not read"
      : `${names}, and others you may not read`;
  throw NextlyError.validation({
    errors: [
      {
        path: first.request.to.join("."),
        code: "FIELD_MOVE_REFUSED",
        message: `${first.field} cannot be moved: the field group ${slug} is placed inside a group or repeater in ${places}, whose stored values this move would not carry. This is not available yet.`,
      },
    ],
    logContext: {
      reason: "field-group-held-inline",
      slug,
      from: first.request.from,
      to: first.request.to,
    },
  });
}
