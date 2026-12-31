/**
 * The code for an error no other code anticipated.
 *
 * Every error a command ends with is printed in the same shape, so one nothing else maps still
 * says what it can: where it failed, the error's own words, and how to see more.
 *
 * @module cli/errors/areas/general
 */

import {
  perLanguageMoveNext,
  perLanguageMovesFrom,
  perLanguageMoveWhy,
} from "../../../domains/i18n/per-language-move-guidance";
import { NextlyError } from "../../../errors/nextly-error";
import { CliError, type CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";
import { forTerminal, operatorMessage, sentences } from "../messages";
import { sharedNameWhy } from "../shared-name";

/** An input refusal in the refusing check's own words: its first sentence, then the rest. */
function refusedInput(error: NextlyError): CliErrorParts {
  const [what, ...rest] = sentences(error.publicMessage);
  return {
    what: what ?? error.publicMessage,
    why: rest.join(" ") || "The check that refused it gave no more detail.",
    next: "Correct what the message names, then run the command again; `--verbose` shows where it was refused.",
  };
}

export const GENERAL_CODES = defineCodes({
  INPUT_REFUSED: {
    cause:
      "A command refused something it was given or read as not valid, for the reason its message names.",
    from: [
      {
        // `migrate:create` refusing to move text-like fields to their per-language tables while
        // the config declares no language: the fields named as a move, not a loss, with the two
        // safe ways forward, in the words `nextly migrate` uses for the same move.
        code: "INVALID_INPUT",
        reason: "per-language-seed-language-undeclared",
        describe: error => {
          const moves = perLanguageMovesFrom(error.logContext?.moves);
          if (moves.length === 0) return refusedInput(error);
          return {
            what: "This migration would move existing content into per-language tables, and the config declares no `localization` block to say which language that content is in.",
            why: perLanguageMoveWhy(moves),
            next: perLanguageMoveNext(
              moves,
              "run `nextly migrate:create` again."
            ),
          };
        },
      },
      {
        // The program built from the operation list refusing commands whose words another command
        // already answers to: every one named, since fixing the first alone would only bring the
        // next to light on the following run.
        code: "INVALID_INPUT",
        reason: "operation-words-taken",
        describe: error => {
          const raw = error.logContext?.problems;
          const problems = Array.isArray(raw)
            ? raw.filter((line): line is string => typeof line === "string")
            : [];
          if (problems.length === 0) return refusedInput(error);
          return {
            what:
              problems.length === 1
                ? "A command from the operation list would take words another command already answers to."
                : `${problems.length} commands from the operation list would take words other commands already answer to.`,
            why: `${problems.join(". ")}.`,
            next: "Give one of each pair named other words. Where a plugin declares the command, update the plugin or remove it from `plugins` in `nextly.config.ts`; then run the command again.",
          };
        },
      },
      {
        // A built command's input flags that can't be taken as the operation's input: `--data`
        // that is not one JSON object, a field the input does not take, or one given twice.
        code: "INVALID_INPUT",
        reason: "operation-input-flags",
        describe: error => ({
          what: error.publicMessage,
          why: "A command from the operation list takes its input from `--data` and from a flag per field, and the two together must make one JSON object of fields the operation takes.",
          next: "Correct the input as the message says, then run the command again; its `--help` lists the flags it takes.",
        }),
      },
      {
        // A folder named by a name that several have: the path and ID of each, for the next run.
        code: "INVALID_INPUT",
        reason: "media-folder-name-shared",
        describe: error => {
          const why = sharedNameWhy(error.publicData);
          if (why === undefined) return refusedInput(error);
          return {
            what: "Several folders of the media library have this name.",
            why,
            next: "Run the command again with the ID of the one you mean in place of the name.",
            data: error.publicData,
          };
        },
      },
      {
        // What is left of INVALID_INPUT once every code reading a reason or a shape has had it:
        // still a refusal of the input, never a fault in Nextly.
        code: "INVALID_INPUT",
        describe: refusedInput,
      },
      // A deleted entry a restore refused to put back, its message saying why: the entry stays
      // in the trash, and nothing was written.
      ...[
        "published-with-pending-edits",
        "restore-collection-changed",
        "restore-fields-changed",
        "restore-id-taken",
      ].map(reason => ({
        code: "CONFLICT" as const,
        reason,
        describe: refusedInput,
      })),
      {
        // A trash command named an entry, or a collection, the trash holds nothing of for this
        // caller: one they may not read is answered as one that is not there.
        code: "NOT_FOUND",
        reason: "trash-item-not-found",
        describe: () => ({
          what: "The trash holds no deleted entry by that id, or none of that collection.",
          why: "A deleted entry stays in the trash for 30 days, until it is restored or the trash is emptied.",
          next: "Run `nextly trash list` to see what the trash holds.",
        }),
      },
      {
        // A content read that has nothing to hand this person: no such entry, one they may not
        // read, or a Single with no content yet, all in the same words.
        code: "NOT_FOUND",
        reason: "content-not-found",
        describe: error => ({
          what: error.publicMessage,
          why: "Content that isn't there and content you may not read are answered alike, and only published content is read unless a status is given.",
          next: "Check an entry's ID with `nextly content list --collection <slug>`, and give `--status all` to read drafts too.",
        }),
      },
      {
        // A read of a workflow or a review state that has nothing to hand this person: what it
        // names isn't there, or they may not read it, in the same words.
        code: "NOT_FOUND",
        reason: "review-state-not-found",
        describe: error => ({
          what: error.publicMessage,
          why: "A collection, Single or entry that isn't there and one you may not read are answered alike.",
          next: "Check the name, and an entry's ID with `nextly content list --collection <slug> --status all`, then run the command again.",
        }),
      },
    ],
  },
  IN_TRASH_WITH_OTHERS: {
    cause:
      "An entry written back under its own id is in the trash with other entries its deletion took with it, so it was not written.",
    from: [
      {
        // The restore write's refusal of such an entry (`refuseWriteOverOthers`), one issue on
        // `id`: a run that ends on it names the entry's own id, never the collections of the
        // entries kept with it, which the writer may not read.
        code: "VALIDATION_ERROR",
        issue: "IN_TRASH_WITH_OTHERS",
        describe: () => ({
          what: "An entry written back under its own id is in the trash with other entries its deletion took with it, so it was not written.",
          why: "Writing it back would take its record out of the trash, and with it the copies the trash keeps of the entries deleted with it, without emptying their collections being judged. Nothing of the entry was written.",
          next: "Restore it from the trash with `nextly trash restore <id>`, which brings back the entries deleted with it too, then run the command again.",
        }),
      },
    ],
  },
  TRASH_PERMISSION_HELD_BY_ANOTHER: {
    cause:
      "A trash command was asked to restore or remove deleted entries of a collection whose trash permission's name another permission holds, one the trash did not make, so nothing was changed.",
    from: [
      {
        // The trash service's refusal, naming the permission and its
        // collection in `publicData`.
        code: "TRASH_PERMISSION_HELD_BY_ANOTHER",
        describe: error => {
          const data = error.publicData as
            | { permission?: unknown; collection?: unknown }
            | undefined;
          const permission =
            typeof data?.permission === "string" ? data.permission : "";
          const collection =
            typeof data?.collection === "string" ? data.collection : "";
          return {
            what: `The permission \`${permission}\` was not made by the trash, so deleted entries of "${collection}" cannot be restored or removed for good. Nothing was changed.`,
            why: "The trash asks for `restore-<collection>` and `empty-<collection>`, and uses only the ones it made. A permission of the same name was made another way (by hand through the permissions API, or by a review workflow's step before the trash existed), and its grants stay its own.",
            next: "As a super admin, rename it with `PATCH /admin/api/permissions/{id}` (its grants go with it), or delete it with `DELETE /admin/api/permissions/{id}` once no role holds it. The next start makes the trash's own, which no role holds until it is granted.",
          };
        },
      },
    ],
  },
  UNEXPECTED_ERROR: {
    cause: "The command stopped on an error that no other code describes.",
  },
});

/**
 * Each issue of a validation error, as `path: message`: the words a run stopped by it prints, and
 * a dry run's refusals repeat.
 */
export function issueLines(error: NextlyError): string[] {
  const data = error.publicData as
    | { errors?: Array<{ path?: unknown; message?: unknown }> }
    | undefined;
  return (data?.errors ?? [])
    .filter(issue => typeof issue.message === "string")
    .map(issue =>
      typeof issue.path === "string" && issue.path.length > 0
        ? `${issue.path}: ${String(issue.message)}`
        : String(issue.message)
    );
}

/**
 * `error`, whatever it is, as the catch-all code, keeping its own words and its detail.
 *
 * The Why is what the operator reads: an internal or configuration error's log message (their
 * public messages are generic on purpose), any other error's own message, with the deepest cause
 * after it (`operatorMessage`). The text shape and `--json` both print it, so it is redacted as a
 * log line is, and a path under the home folder is shortened to `~`.
 */
export function unexpectedError(error: unknown): CliError {
  // A validation error's summary is only "Validation failed."; its issues say what failed.
  const issues = NextlyError.is(error) ? issueLines(error) : [];
  return new CliError(
    "UNEXPECTED_ERROR",
    {
      what: "The command stopped on an error Nextly did not expect.",
      why:
        issues.length > 0
          ? forTerminal(issues.join("\n"))
          : operatorMessage(error),
      next: "Run it again with `--verbose` to see the details, and report it at https://github.com/nextlyhq/nextly/issues if it keeps happening.",
    },
    error instanceof Error ? error : undefined
  );
}
