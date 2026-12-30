/**
 * The road a save that moves fields must take. A moved field's values are kept only by the
 * statements its migration file carries (`planEntityMoves`): a push would add and drop columns
 * from the definitions alone and lose them. So a save with moves takes the file, and one that the
 * same reasons would send to the push instead is refused before anything runs, the moves never
 * dropped in silence.
 *
 * Which saves go to the push is the caller's one answer (`PushReason`), the same one that picks
 * the road for every other save, so the refusal narrows as that answer does. A save that turns
 * translation on or off is refused whichever road it takes: it changes where each language's text
 * is kept, or how each language publishes, while its moves are planned where that text is now.
 *
 * @module domains/schema/field-moves/moves-road
 */
import { NextlyError } from "../../../errors/nextly-error";

import type { FieldMoveRequest } from "./check-move";

/**
 * Why a save goes to the push rather than its migration file: a change whose values only the push
 * carries; or a Single's or a field group's save outside development, which the push applies at
 * once while the file waits for the deploy. Null when it takes the file.
 */
export type PushReason = "carries-values" | "applied-directly" | null;

/** The kind of entity a save changes, as its refusals name it. */
export type MovingEntityKind = "collection" | "single" | "fieldGroup";

const ENTITY_WORDS: Record<MovingEntityKind, string> = {
  collection: "collection",
  single: "Single",
  fieldGroup: "field group",
};

/**
 * The refusal of a save's moves where the same save turns translation on or off for its entity, on
 * every road that writes a move: the Schema Builder's and `migrate:create`'s.
 */
export function translationTurnsRefusal(kind: MovingEntityKind): string {
  return `Translation is turned on or off for this ${ENTITY_WORDS[kind]} in the same save. Save that change first, then move the field.`;
}

const MESSAGES = {
  "carries-values":
    "Moving a field keeps its values only through the migration file, and this save also makes a change that needs a direct apply. Save the move on its own.",
  "applied-directly":
    "Moving a field keeps its values only through its migration file, which the Schema Builder runs only in development. Make the move in development, then deploy its migration.",
  "no-writer":
    "Moving a field keeps its values only through a migration file, and this app writes none for the Schema Builder.",
} as const;

/** A move the save refuses, and the words for it. */
export interface RefusedMove {
  path: string;
  message: string;
}

/**
 * Refuses a save's moves when it would not take its migration file: `writes` is whether the app
 * writes one at all, and `pushReason` asked only when there are moves to keep.
 *
 * Where the save is refused for its road, `refusedFirst` is asked first: a move that can never be
 * made as it is (a field kept unique, moved into a group) is told so rather than that it waits. A
 * move `checkMove` allows is refused as the road says, with the words it always had.
 */
export async function refuseMovesOffTheFile(args: {
  moves: readonly FieldMoveRequest[];
  writes: boolean;
  /** The kind of entity the save changes, which its refusal names. */
  kind: MovingEntityKind;
  /** Whether the save turns translation on or off for its entity. */
  translationChanges: boolean;
  pushReason: () => Promise<PushReason>;
  /** Asked of the moves that travel, before the road's own refusal. */
  refusedFirst?: (
    moves: readonly FieldMoveRequest[]
  ) => Promise<RefusedMove | undefined>;
}): Promise<void> {
  // A field moved into or out of a group with no name keeps its path and its column: nothing of
  // it travels, so it needs no file.
  const travelling = args.moves.filter(
    move =>
      move.from.length !== move.to.length ||
      move.from.some((segment, at) => segment !== move.to[at])
  );
  const [first] = travelling;
  if (first === undefined) return;
  const reason = !args.writes
    ? "no-writer"
    : args.translationChanges
      ? "translated"
      : await args.pushReason();
  if (reason === null) return;
  const refused = await args.refusedFirst?.(travelling);
  const message =
    reason === "translated"
      ? translationTurnsRefusal(args.kind)
      : MESSAGES[reason];
  throw NextlyError.validation({
    errors: [
      {
        path: refused?.path ?? first.to.join("."),
        code: "FIELD_MOVE_REFUSED",
        message: refused?.message ?? message,
      },
    ],
    logContext: { reason, moves: args.moves.length },
  });
}
