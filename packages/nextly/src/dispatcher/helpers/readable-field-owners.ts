/**
 * The stored field lists a request's reader may learn about: what a field group's own editor lists
 * as its users, and who a Schema Builder save's refused move into or out of a field group names.
 *
 * @module dispatcher/helpers/readable-field-owners
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type {
  FieldOwner,
  ReadableOwnerSlugs,
} from "../../domains/collections/services/collection-dependents";
import {
  checkMove,
  definitionRefusal,
  type FieldMoveRequest,
  type MoveEntity,
} from "../../domains/schema/field-moves/check-move";
import type { FieldGroupMoves } from "../../domains/schema/field-moves/held-field-groups";
import type { RefusedMove } from "../../domains/schema/field-moves/moves-road";
import type { TableUse } from "../../domains/schema/ownership/table-uses";
import { NextlyError } from "../../errors";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import { readableSlugsOfKind } from "../../services/lib/readable-slug-allowlist";
import { readAccessCallerForDispatch } from "../handlers/read-access-caller";

import { readAuthenticatedUser } from "./authenticated-user";

/**
 * Every stored field list this reader may learn about, for where a field
 * group is used and how often. A collection or Single the reader may not read
 * is left out, by the same decision their own lists are scoped by
 * (`readableSlugAllowlist`), so neither answer names or counts one those
 * lists hide. A delete's refusal reads every field list instead: it must know
 * every use, whoever asks.
 */
export async function readableFieldOwners(adapter: DrizzleAdapter): Promise<{
  owners: FieldOwner[];
  /** Every stored field list, the hidden ones among them: to decide by, never to name from. */
  every: FieldOwner[];
  /**
   * Whether the reader may read every collection and Single there is. Decided by the reader alone,
   * as the field-group list's counts are, and never by the field group asked about: a flag that
   * followed the field group would tell a reader that a collection or Single hidden from them
   * uses it.
   */
  complete: boolean;
}> {
  const { ownersReadableBy, readFieldOwners } = await import(
    "../../domains/collections/services/collection-dependents"
  );
  const [slugs, owners] = await Promise.all([
    readableOwners(),
    readFieldOwners(adapter),
  ]);
  const readable = ownersReadableBy(owners, slugs);
  // Every collection and Single is an owner, so dropping any means the
  // reader may not read all of them.
  return {
    owners: readable,
    every: owners,
    complete: readable.length === owners.length,
  };
}

/**
 * The collections and Singles this request's reader may read, by the decision their own lists are
 * scoped by, for an answer that may name one: none left out where there is no reader.
 */
export async function readableOwners(): Promise<ReadableOwnerSlugs> {
  const reader = readAuthenticatedUser();
  const caller = reader ? readAccessCallerForDispatch(reader) : undefined;
  const [collection, single] = await Promise.all([
    readableOwnerSlugs(caller, "collection"),
    readableOwnerSlugs(caller, "single"),
  ]);
  return { collection, single };
}

/** What a delete's answer calls an entity or field, or null where the reader may not know of it. */
export type NamedUse = { kind: string; slug: string; field?: string } | null;

/** The tables of a delete's collections that something outside it names too, as the service says. */
export interface SharedTables {
  tablesLeft?: ReadonlyArray<{ table: string; usedBy: TableUse }>;
  tablesAlsoNamed?: ReadonlyArray<{ table: string; namedBy: TableUse }>;
}

/**
 * Those tables as the delete's answer tells this request's reader of them: what uses or names one
 * is named only where they may read it. The delete is done by then, so a reader whose lists cannot
 * be read is told of the tables alone rather than of a failure.
 */
export async function sharedTablesForReader(
  { tablesLeft, tablesAlsoNamed }: SharedTables,
  /** What the reader may read, where the caller has asked already. */
  known?: ReadableOwnerSlugs
): Promise<{
  tablesLeft?: { table: string; usedBy: NamedUse }[];
  tablesAlsoNamed?: { table: string; namedBy: NamedUse }[];
}> {
  if (tablesLeft === undefined && tablesAlsoNamed === undefined) return {};
  const [{ isReadableBy }, readable] = await Promise.all([
    import("../../domains/collections/services/collection-dependents"),
    known ?? readableOwners().catch(() => ({ collection: [], single: [] })),
  ]);
  const named = (use: TableUse): NamedUse => {
    const { entityType: kind, entitySlug: slug, field } = use;
    if (!isReadableBy(use, readable)) return null;
    return { kind, slug, ...(field === undefined ? {} : { field }) };
  };
  return {
    ...(tablesLeft === undefined
      ? {}
      : {
          tablesLeft: tablesLeft.map(({ table, usedBy }) => ({
            table,
            usedBy: named(usedBy),
          })),
        }),
    ...(tablesAlsoNamed === undefined
      ? {}
      : {
          tablesAlsoNamed: tablesAlsoNamed.map(({ table, namedBy }) => ({
            table,
            namedBy: named(namedBy),
          })),
        }),
  };
}

/**
 * The slugs of `kind` the reader may read, or `undefined` for no reader.
 * A registry that cannot be enumerated rejects rather than answering none:
 * leaving out a whole kind would claim the field group is used less, or not
 * at all, when that is not known. The caller turns the rejection into its
 * own "could not be read".
 */
async function readableOwnerSlugs(
  caller: ReturnType<typeof readAccessCallerForDispatch> | undefined,
  kind: "collection" | "single"
): Promise<string[] | undefined> {
  if (!caller) return undefined;
  const { slugs, reachable } = await readableSlugsOfKind(caller, kind);
  if (!reachable) {
    throw NextlyError.serviceUnavailable({
      logContext: { reason: "readable-owners-unreachable", kind },
    });
  }
  return slugs;
}

/**
 * Who uses each field group, as this reader may know them, for a save that moves fields: a move
 * into or out of a field group is refused naming them (`checkMove`). Read only where `checkMove`
 * refuses one of the save's moves for a field group, the one refusal that names them, so no other
 * save reads every field list or depends on reading them; none otherwise.
 *
 * @param fields the entity's fields before the save and after it, as the moves are checked against
 */
export async function fieldGroupUsersForMoves(
  adapter: DrizzleAdapter | undefined,
  moves: readonly FieldMoveRequest[],
  fields: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
  }
): Promise<MoveEntity["fieldGroupUsers"]> {
  if (adapter === undefined) return undefined;
  const refusedForFieldGroup = moves.some(move => {
    const checked = checkMove(fields.before, fields.after, move);
    return !checked.ok && checked.reason === "field-group";
  });
  if (!refusedForFieldGroup) return undefined;
  const { fieldGroupUsersOf } = await import(
    "../../domains/schema/field-moves/field-group-users"
  );
  const { owners, complete } = await readableFieldOwners(adapter);
  return fieldGroupUsersOf(owners, complete);
}

/**
 * The first of a save's moves that can never be made as it is (`definitionRefusal`), and the words
 * for it, asked where the save's road is about to refuse every move it makes (`refuseMovesOffTheFile`):
 * told why it can never be kept, rather than that it waits for a road it waits on no longer. None
 * where each move is one `checkMove` allows, and the road answers. Where the users of a field group
 * a move crosses cannot be read, its refusal names none of them here and the road answers instead.
 *
 * @param fields the entity's fields before the save and after it, and whether it is translated
 */
export async function movesRefusedFirst(
  adapter: DrizzleAdapter | undefined,
  moves: readonly FieldMoveRequest[],
  fields: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
    localized?: boolean;
  }
): Promise<RefusedMove | undefined> {
  const { before, after, localized } = fields;
  const fieldGroupUsers = await fieldGroupUsersForMoves(
    adapter,
    moves,
    fields
  ).catch(() => undefined);
  for (const move of moves) {
    const message = definitionRefusal(before, after, move, {
      ...(localized === undefined ? {} : { localized }),
      ...(fieldGroupUsers === undefined ? {} : { fieldGroupUsers }),
    });
    if (message !== undefined) return { path: move.to.join("."), message };
  }
  return undefined;
}

/**
 * Refuses a field group's save, or its review, that moves a field whose values a group or repeater
 * holds (`refuseMovesWhereHeld`): decided by every stored field list, and naming only those this
 * reader may read. The lists are read only for a save whose moves take values somewhere else, and
 * one that cannot be read refuses it, as whether values would be left behind is then not known.
 */
export async function refuseHeldFieldGroupMoves(
  adapter: DrizzleAdapter,
  change: FieldGroupMoves & { slug: string },
  /** The refusal where the field lists cannot be read, from the failure that stopped it. */
  unreadable: (cause: unknown) => NextlyError
): Promise<void> {
  if (change.moves.length === 0) return;
  const { carriedMoves, refuseMovesWhereHeld } = await import(
    "../../domains/schema/field-moves/held-field-groups"
  );
  if (carriedMoves(change).length === 0) return;
  const { every, owners, complete } = await readableFieldOwners(adapter).catch(
    (cause: unknown) => {
      throw unreadable(cause);
    }
  );
  refuseMovesWhereHeld({
    ...change,
    owners: every,
    readable: { owners, complete },
  });
}
