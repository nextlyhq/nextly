/**
 * The links in some input: each an ID, with its collection where the field takes several.
 *
 * @module domains/schema/describe/input-links
 */
import {
  relationshipTargetSlug,
  type RelationshipKeyField,
} from "../services/relationship-target-slug";

import type { DescribedField } from "./describe-source";
import { problem, type Judging } from "./input-judging";
import { isItem, listed, listOf } from "./input-places";

/** The collection media is linked by, which is no collection of the project's own. */
export const MEDIA = "media";

interface Link {
  readonly collection: string;
  readonly id: string;
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/** A link as a field that takes several collections holds it, to one of `targets`. */
function linkWithTarget(
  value: unknown,
  targets: readonly string[]
): Link | undefined {
  if (!isItem(value)) return undefined;
  const { relationTo: collection, value: id } = value;
  return typeof collection === "string" &&
    targets.includes(collection) &&
    isId(id)
    ? { collection, id }
    : undefined;
}

/** How the links of one field are read, and what one of them needs. */
function linksOf(
  definition: RelationshipKeyField,
  { type, linksTo = [] }: DescribedField
): { needs: string; read: (value: unknown) => Link | undefined } {
  if (Array.isArray(definition.relationTo)) {
    return {
      needs: `{"relationTo": "<collection>", "value": "<ID>"}, the collection one of: ${listed(linksTo)}`,
      read: value => linkWithTarget(value, linksTo),
    };
  }
  // Where no target is stored, media is what an upload links to.
  const collection =
    relationshipTargetSlug(definition) ?? (type === "upload" ? MEDIA : "");
  return {
    needs: `the ID of an entry of ${linksTo[0] ?? "the collection it links to"}, as text`,
    read: value => (isId(value) ? { collection, id: value } : undefined),
  };
}

/** A link, or a list of them, given at `path`: undefined where it can't be used at all. */
export function judgedLinks(
  definition: unknown,
  told: DescribedField,
  given: unknown,
  path: string,
  judging: Judging
): unknown {
  const { needs, read } = linksOf(definition as RelationshipKeyField, told);
  if (Array.isArray(given) !== (told.many === true)) {
    const message = told.many
      ? "This field takes a list."
      : "This field takes one, not a list.";
    problem(judging, path, "INVALID_TYPE", message, listOf(told, needs));
    return undefined;
  }
  const values: unknown[] = Array.isArray(given) ? given : [given];
  values.forEach((value, at) => {
    const where = Array.isArray(given) ? `${path}[${at}]` : path;
    const link = read(value);
    if (link === undefined) {
      problem(judging, where, "INVALID_TYPE", "This isn't a link.", needs);
    } else judging.links.push({ path: where, ...link, needs });
  });
  return given;
}
