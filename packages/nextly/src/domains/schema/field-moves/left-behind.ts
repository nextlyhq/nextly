/**
 * What a move of text kept for each language leaves at the field's old path. Pending translation
 * suggestions and the records that mark a translation out of date are kept by the path of the field
 * they are of, and a move does not rewrite them: a suggestion stays for a field that is no longer
 * there, so it is never offered again, and a translation marked out of date loses the mark, as the
 * text it was made from is recorded at the old path. No text is lost. The Schema Builder's review
 * and `migrate:create` say how many of each a move leaves, for which field, before it is made.
 *
 * @module domains/schema/field-moves/left-behind
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../schemas/translation-suggestions/table-name";
import { unitProvenancePath } from "../../i18n/pipeline/unit-address";
import { outOfDateCountOf } from "../../i18n/provenance/field-status";

import { checkMove, samePath, type FieldMoveRequest } from "./check-move";

/** Where the records of one moved field's text are kept: its entity, and its path there. */
export interface LeftBehindPlace {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  /** The field's path before the move, from the entity's own fields down. */
  path: readonly string[];
  /** The field's name, as the line about it names it. */
  field: string;
}

/** A collection or Single whose fields may place a field group (`readFieldOwners`). */
export interface PlacingEntity {
  entityType: "collection" | "single" | "fieldGroup";
  entitySlug: string;
  fields: readonly unknown[];
}

/**
 * The paths `fields` places the field group `slug` at: a field group field naming it, at the top
 * level or inside named groups. One inside repeating rows or another field group is kept under
 * each row's or placement's own address, which a path alone does not name, and is not counted.
 */
function placementsOf(
  fields: readonly unknown[],
  slug: string,
  above: readonly string[] = []
): string[][] {
  return fields.flatMap(field => {
    const {
      name,
      type,
      component,
      fields: children,
    } = field as {
      name?: unknown;
      type?: unknown;
      component?: unknown;
      fields?: unknown;
    };
    if (typeof name !== "string" || name === "") {
      // A group with no name is looked through: its fields sit at this level.
      return Array.isArray(children) ? placementsOf(children, slug, above) : [];
    }
    if (type === "component" && component === slug) return [[...above, name]];
    return type === "group" && Array.isArray(children)
      ? placementsOf(children, slug, [...above, name])
      : [];
  });
}

/**
 * The places whose records a save's moves of text kept for each language leave behind: on a
 * collection or Single, each moved field's old path there; on a field group, the same path under
 * each place a collection or Single puts the field group (`owners`).
 */
export function leftBehindPlaces(args: {
  kind: "collection" | "single" | "fieldGroup";
  slug: string;
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
  moves: readonly FieldMoveRequest[];
  /** Whether the entity keeps its values per language. */
  localized: boolean;
  /** Every collection and Single, by its fields, for a field group's places. */
  owners?: readonly PlacingEntity[];
}): LeftBehindPlace[] {
  const moved = args.moves.filter(move => {
    if (samePath(move.from, move.to)) return false;
    const checked = checkMove(args.before, args.after, move, {
      localized: args.localized,
    });
    return checked.ok && checked.move.languages === "per-language";
  });
  return moved.flatMap(move => {
    const field = move.from.at(-1) ?? "";
    if (args.kind !== "fieldGroup") {
      return [
        {
          scopeKind: args.kind,
          scopeSlug: args.slug,
          path: move.from,
          field,
        },
      ];
    }
    return (args.owners ?? []).flatMap(owner =>
      owner.entityType === "fieldGroup"
        ? []
        : placementsOf(owner.fields, args.slug).map(at => ({
            scopeKind: owner.entityType as "collection" | "single",
            scopeSlug: owner.entitySlug,
            path: [...at, ...move.from],
            field,
          }))
    );
  });
}

/** Whether a stored unit address begins with the fields of `path`. */
function addressUnder(address: unknown, path: readonly string[]): boolean {
  const parts = (
    typeof address === "string" ? JSON.parse(address) : address
  ) as unknown;
  if (!Array.isArray(parts) || parts.length < path.length) return false;
  return path.every(
    (name, at) => (parts[at] as { field?: unknown } | null)?.field === name
  );
}

/**
 * One line for each moved field whose old path holds pending suggestions, and one for each whose
 * translations are marked out of date, with how many, read from the database `adapter` reaches.
 * None for a field that has neither.
 */
export async function leftBehindNotices(
  adapter: DrizzleAdapter,
  places: readonly LeftBehindPlace[]
): Promise<string[]> {
  const suggestions = new Map<string, number>();
  const outOfDate = new Map<string, number>();
  const add = (counts: Map<string, number>, field: string, more: number) =>
    counts.set(field, (counts.get(field) ?? 0) + more);
  for (const place of places) {
    const [first = ""] = place.path;
    // A suggestion is kept by the top-level field it is in, and the unit inside it by its address.
    const rows = await adapter.select<{ unitAddress: unknown }>(
      TRANSLATION_SUGGESTIONS_TABLE,
      {
        where: {
          and: [
            { column: "scopeKind", op: "=", value: place.scopeKind },
            { column: "scopeSlug", op: "=", value: place.scopeSlug },
            { column: "fieldPath", op: "=", value: first },
          ],
        },
      }
    );
    add(
      suggestions,
      place.field,
      rows.filter(row => addressUnder(row.unitAddress, place.path)).length
    );
    add(
      outOfDate,
      place.field,
      await outOfDateCountOf(adapter.getDrizzle(), adapter.dialect, {
        scopeKind: place.scopeKind,
        scopeSlug: place.scopeSlug,
        // As the records spell it: a text inside a group is `meta#.subtitle`.
        fieldPath: unitProvenancePath(place.path.map(field => ({ field }))),
      })
    );
  }
  const plural = (count: number, one: string, many: string) =>
    count === 1 ? one : many;
  return [
    ...[...suggestions].flatMap(([field, count]) =>
      count === 0
        ? []
        : [
            `${count} pending translation ${plural(count, "suggestion", "suggestions")} for ${field} ${plural(count, "stays", "stay")} at its old place, where ${plural(count, "it is", "they are")} no longer offered once ${field} moves. No text is lost.`,
          ]
    ),
    ...[...outOfDate].flatMap(([field, count]) =>
      count === 0
        ? []
        : [
            `${count} ${plural(count, "translation", "translations")} of ${field} marked out of date ${plural(count, "loses", "lose")} the mark once ${field} moves: the text each was made from is recorded at its old place. No text is lost.`,
          ]
    ),
  ];
}
