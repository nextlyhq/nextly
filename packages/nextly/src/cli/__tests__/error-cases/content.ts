/**
 * The content codes' cases: each builds the refusal as a save of content throws it
 * (`operations/core/content/write.ts`, and `domains/versions/draft-hold.ts` for the save itself),
 * for a recipe changed from the command line.
 *
 * @module cli/__tests__/error-cases/content
 */
import { NextlyError } from "../../../errors/nextly-error";
import { CONTENT_INPUT_REFUSED } from "../../errors/areas/content";

import type { ErrorCases } from "./types";

export const CONTENT_CASES = {
  CONTENT_TEXT_NOT_KEPT: () =>
    NextlyError.validation({
      errors: [
        {
          path: "richText.body",
          code: "TEXT_NOT_KEPT",
          message:
            "A draft somebody left waiting would be written over here, and its text couldn't be had back.",
          needs:
            "edits that leave the rest of it as it is; to do it all the same, --replace-for-good, given at a terminal on the site's own machine",
        },
      ],
      logContext: { reason: CONTENT_INPUT_REFUSED },
    }),
  CONTENT_INPUT_NOT_VALID: () =>
    NextlyError.validation({
      errors: [
        {
          path: "fields.title",
          code: "TOO_LONG",
          message: "Must be at most 60 characters.",
        },
        {
          path: "fields.servings",
          code: "INVALID_TYPE",
          message: "This is text, and the field takes a number.",
          needs: "a number, such as 4",
        },
      ],
      logContext: { reason: CONTENT_INPUT_REFUSED },
    }),
  STALE_VERSION: () =>
    new NextlyError({
      code: "STALE_VERSION",
      publicMessage:
        "This change was made from revision 12. Sara changed it at 2026-12-28 09:14 UTC, and its revision is 13 now.",
      logContext: { reason: "content-update-stale" },
    }),
  VERSION_REQUIRED: () =>
    new NextlyError({
      code: "VERSION_REQUIRED",
      publicMessage:
        "Read it with draft first and give its _rev as rev, so that no later change of somebody else is overwritten.",
      logContext: { reason: "content-update-without-rev" },
    }),
  CONTENT_OPEN_IN_ADMIN: () =>
    NextlyError.conflict({
      reason: "state",
      message:
        "Sara has it open in the admin since 2026-12-28 09:14 UTC. Try later, or ask them to close it.",
      data: { draftRefusal: "open-in-admin" },
      logContext: { reason: "locked" },
    }),
  CONTENT_WOULD_GO_LIVE: () =>
    NextlyError.conflict({
      reason: "state",
      message:
        "This would change what visitors see, and only a draft can be saved here. Nothing was saved.",
      data: { draftRefusal: "would-go-live" },
      logContext: { reason: "save-would-go-live" },
    }),
  CONTENT_FOR_GOOD_NEEDS_PERSON: () =>
    new NextlyError({
      code: "FORBIDDEN",
      publicMessage:
        "A text is written over for good (--replace-for-good) only at a terminal on the site's own machine, where the command line asks first, and not where a coding tool says that it runs the command. Nothing was saved. Change parts of the text with richText and its edits instead, or change it in the admin.",
      publicData: { draftRefusal: "for-a-person" },
      logContext: { reason: "content-replace-for-good-not-at-a-terminal" },
    }),
  CONTENT_SAVE_NOT_ALLOWED: () =>
    NextlyError.forbidden({
      publicData: { draftRefusal: "not-allowed" },
      logContext: { reason: "content-save-not-allowed" },
    }),
} satisfies ErrorCases;
