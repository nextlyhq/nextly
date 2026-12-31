/**
 * The case for an error no other code anticipated: a driver failure arriving as a plain Error.
 *
 * @module cli/__tests__/error-cases/general
 */
import type { ErrorCases } from "./types";
import { NextlyError } from "../../../errors/nextly-error";
import { refuseWriteOverOthers } from "../../../domains/trash/untrash-for-write";

export const GENERAL_CASES = {
  UNEXPECTED_ERROR: () =>
    new Error("Failed query", {
      cause: new Error("no such column: localized"),
    }),
  // The trash refusing a collection whose `restore-<collection>` another
  // permission holds, as `trash-service.ts` raises it.
  TRASH_PERMISSION_HELD_BY_ANOTHER: () =>
    NextlyError.trashPermissionHeldByAnother({
      permission: "restore-posts",
      collection: "posts",
    }),
  // The restore write's refusal of an entry the trash holds with others its
  // deletion took, as `untrash-for-write.ts` raises it for the write to answer.
  IN_TRASH_WITH_OTHERS: () => {
    try {
      refuseWriteOverOthers({
        item: {
          collection: "authors",
          itemId: "4f3c2b1a-0e9d-4c8b-a7f6-5e4d3c2b1a09",
        },
        records: [{ id: "trash-1", deletedEventId: null }],
        tookOthers: true,
      });
    } catch (error: unknown) {
      return error;
    }
    throw new Error("the restore write did not refuse the entry");
  },
  // A refusal no other code reads, as a check below the CLI raises one.
  INPUT_REFUSED: () =>
    NextlyError.invalidInput({
      message:
        'The block "hero" declares the prop "size" twice. Each prop name may appear once.',
    }),
} satisfies ErrorCases;
