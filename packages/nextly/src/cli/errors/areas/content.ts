/**
 * Codes for the refusals of a save of content, each before anything is saved: values that can't be
 * saved, a change made from an older revision, an entry somebody has open, one that would go live,
 * a text that couldn't be had back, whoever isn't a person asking to write over one, and a person
 * who may not save.
 *
 * Every one is read from an error the operation or the save throws, by what the error itself
 * carries (its code, its problems, why the draft was refused). So a run on a saved site, which
 * sends just that, reads as the same code as a run on this machine (`contentRefusalOf`).
 *
 * @module cli/errors/areas/content
 * @experimental
 */

import type { NextlyError } from "../../../errors/nextly-error";
import type {
  DraftRefusalPublicData,
  ValidationPublicData,
} from "../../../errors/public-data";
import type { CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";

/** One thing wrong with what was given, by its place in the input. */
export type ContentProblem = Pick<
  ValidationPublicData["errors"][number],
  "path" | "code" | "message" | "needs"
>;

/** The reason a save's operation refuses its input for, as `operations/core/content/write.ts` says. */
export const CONTENT_INPUT_REFUSED = "content-input-refused";

/**
 * The places a content save's input has: what a problem of one is told by where the error names no
 * reason, as a site's answer doesn't. A place in a list of field definitions (`fields[0]`) is none.
 */
const INPUT_PLACE = /^(fields\.[A-Za-z_]|(richText|removeRows)[.[])/;

/** The problems an error's data lists; none for one that lists none. */
export const problemsIn = (
  error: Pick<NextlyError, "publicData">
): readonly ContentProblem[] =>
  (error.publicData as Partial<ValidationPublicData> | undefined)?.errors ?? [];

/** The problems of a content save's input that `error` holds; none for any other error. */
export function contentProblemsOf(
  error: NextlyError
): readonly ContentProblem[] {
  const problems = problemsIn(error);
  return error.logContext?.reason === CONTENT_INPUT_REFUSED ||
    problems.some(({ path }) => INPUT_PLACE.test(path))
    ? problems
    : [];
}

const refusedFor =
  (reason: DraftRefusalPublicData["draftRefusal"]) =>
  (error: NextlyError): boolean =>
    (error.publicData as Partial<DraftRefusalPublicData> | undefined)
      ?.draftRefusal === reason;

/** Each problem on a line of its own, with what is needed there. */
const problemLines = (error: NextlyError): string =>
  problemsIn(error)
    .map(
      ({ path, message, needs }) =>
        `${path === "" ? "" : `${path}: `}${message}${needs === undefined ? "" : ` Needs: ${needs}.`}`
    )
    .join("\n");

const OVER_ITS_OWN =
  "A change is saved only over the revision it was made from, so that nobody's later work is overwritten.";
const READ_ANEW =
  "Read it again with `nextly content get` and `--draft`, make your change on that, and give its `_rev` as `--rev`.";

/** What a refused change says itself, with what it means and what to do. */
const said =
  (why: string, next: string) =>
  (error: NextlyError): CliErrorParts => ({
    what: error.publicMessage,
    why,
    next,
    data: error.publicData,
  });

export const CONTENT_CODES = defineCodes({
  CONTENT_TEXT_NOT_KEPT: {
    cause:
      "A new text would be written over one that no version of the entry keeps and that couldn't be had back, so nothing was saved.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: CONTENT_INPUT_REFUSED,
        issue: "TEXT_NOT_KEPT",
        describe: error => ({
          what: "A text would be written over that couldn't be had back. Nothing was saved.",
          why: problemLines(error),
          data: error.publicData,
          next: "Change parts of the text with `richText` and its `edits`, or, at a terminal on the site's own machine, add `--replace-for-good` to write over it all the same.",
        }),
      },
    ],
  },
  CONTENT_INPUT_NOT_VALID: {
    cause:
      "Something in the values given for an entry or a Single can't be saved as it is, so nothing was saved.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: CONTENT_INPUT_REFUSED,
        describe: error => ({
          what: "What was given can't be saved as it is. Nothing was saved.",
          why: problemLines(error),
          data: error.publicData,
          next: "Correct each of these and run the command again. `nextly content describe` says what every field takes.",
        }),
      },
    ],
  },
  STALE_VERSION: {
    cause:
      "A change of an entry or a Single was made from another revision than it has now, so nothing was saved.",
    from: [{ code: "STALE_VERSION", describe: said(OVER_ITS_OWN, READ_ANEW) }],
  },
  VERSION_REQUIRED: {
    cause:
      "A change of an entry or a Single doesn't say which revision it was made from, so nothing was saved.",
    from: [
      { code: "VERSION_REQUIRED", describe: said(OVER_ITS_OWN, READ_ANEW) },
    ],
  },
  CONTENT_OPEN_IN_ADMIN: {
    cause:
      "Somebody has the entry or the Single open in the admin, so nothing was saved.",
    from: [
      {
        code: "CONFLICT",
        when: refusedFor("open-in-admin"),
        describe: said(
          "Whoever has it open would lose their work, or write over this change, if both were saved.",
          "Run the command again once it is closed in the admin."
        ),
      },
    ],
  },
  CONTENT_WOULD_GO_LIVE: {
    cause:
      "A save that may only leave a draft would have changed what visitors see, so nothing was saved.",
    from: [
      {
        code: "CONFLICT",
        when: refusedFor("would-go-live"),
        describe: said(
          "These commands save drafts and never publish. Whether a change waits as a draft is the collection's or the Single's own setting.",
          "Make the change in the admin, or keep drafts with `status: true` and `versions: { drafts: true }`."
        ),
      },
    ],
  },
  CONTENT_FOR_GOOD_NEEDS_PERSON: {
    cause:
      "A text would be written over for good by a run that isn't at a terminal on the site's own machine, or that a known coding tool makes, so nothing was saved.",
    from: [
      {
        code: "FORBIDDEN",
        when: refusedFor("for-a-person"),
        describe: said(
          "What it says now couldn't be had back, so a run with no terminal, one that says a coding tool makes it, an API key's and one through a saved site don't write over it.",
          "Change parts of the text with `richText` and its `edits`, or have a person write over it in the admin, or at a terminal on the site's own machine."
        ),
      },
    ],
  },
  CONTENT_SAVE_NOT_ALLOWED: {
    cause:
      "The person a command runs as may read the entry or the Single, and not save it, so nothing was saved.",
    from: [
      {
        code: "FORBIDDEN",
        when: refusedFor("not-allowed"),
        describe: error => ({
          data: error.publicData,
          what: "You may not save this. Nothing was saved.",
          why: "The permission is there, and the collection's or the Single's own rule on who may create or change it says no.",
          next: "Ask somebody who may change it, or run the command as them.",
        }),
      },
    ],
  },
});

/** Whether `code` is one a refused save of content reads as. */
export const isContentCode = (code: string): boolean =>
  Object.hasOwn(CONTENT_CODES, code);
