/**
 * Codes for migration runs: the schema lock, the data-loss consent, the migration files, the
 * ledger `migrate:resolve` repairs, and the checks `migrate:check` makes.
 *
 * @module cli/errors/areas/migrations
 */

import { ANSWER_LANGUAGE_REASON } from "../../../domains/i18n/migration/answer-language-names";
import {
  perLanguageDriftNext,
  perLanguageMoveWhy,
  type PerLanguageMove,
} from "../../../domains/i18n/per-language-move-guidance";
import { builderMigrationRemedy } from "../../../domains/schema/migrate/builder-migration-remedy";
import type { DataLossVerdict } from "../../../domains/schema/migrate/data-loss-consent";
import {
  dialectVariantOf,
  migrationNameOf,
} from "../../../domains/schema/migrate/dialect-variant";
import { shellQuote } from "../../../domains/schema/migrate/drift-error";
import {
  BLANK_FILE_LINE,
  HISTORY_FORKED_REASON,
  MIGRATION_PLACE_STATED_TWICE_REASON,
} from "../../../domains/schema/migrate/history-line-names";
import { PLAN_CHANGED_AFTER_CONSENT } from "../../../domains/schema/migrate/plan-changed-after-consent";
import { UNIQUE_INDEX_NAME_HELD_ADVICE } from "../../../domains/schema/migrate/unique-index-name-advice";
import { UNIQUE_REPEATS_ADVICE } from "../../../domains/schema/migrate/unique-repeats-advice";
import {
  WRITER_HOLD_HELD_REASON,
  WRITER_HOLD_LOST_REASON,
  WRITER_NOT_WRITTEN_REASON,
  WRITER_START_MOVED_REASON,
} from "../../../domains/schema/migrate-create/writer-hold-reasons";
import {
  APPLIED_MIGRATION_FILE_MISSING_REASON,
  APPLIED_SNAPSHOT_INVALID_REASON,
  APPLIED_SNAPSHOT_MISSING_REASON,
  APPLIED_SNAPSHOTS_LOST_REASON,
  MIGRATION_SNAPSHOTS_UNREADABLE_REASON,
  SNAPSHOT_WITHOUT_ENTITIES_REASON,
} from "../../../domains/schema/repair-columns/stop-reasons";
import { NextlyError } from "../../../errors/nextly-error";
import { CliError, type CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";
import {
  asSentence,
  contextParts,
  deepestMessage,
  sentences,
} from "../messages";

/**
 * A command's refusal once what the operator agreed to changed before it could act
 * (`planChangedAfterConsent`). The error's log context names the command and both lists, so the
 * lines say which command to run again and what changed; without the lists, the command's own
 * message stands as the why.
 */
function planChangedParts(error: NextlyError): CliErrorParts {
  const context = error.logContext ?? {};
  const named =
    typeof context.command === "string"
      ? `\`${context.command}\``
      : "the command";
  const listed = (value: unknown): string | undefined =>
    Array.isArray(value)
      ? value.length === 0
        ? "nothing"
        : value.map(String).join("; ")
      : undefined;
  const agreed = listed(context.agreed);
  const current = listed(context.current);
  return {
    what: `What you agreed to changed before ${named} could act on it, so nothing was changed.`,
    why:
      agreed !== undefined && current !== undefined
        ? `You agreed to: ${agreed}.\nIt would act on now: ${current}.`
        : error.publicMessage,
    next: `Run ${named} again to see what it would do now.`,
  };
}

/**
 * The lock's refusal, as its three parts.
 *
 * The refusal already says all three, in order: what did not happen ("`nextly migrate` did not
 * start, and changed nothing: the schema lock is still held."), who holds it, and "Run it again
 * once that finishes." Split rather than reworded, so the CLI and the boot log keep one wording.
 */
function lockRefusal(error: NextlyError): CliErrorParts {
  return refusalParts(error, "Another run holds the schema lock.");
}

/**
 * A refusal over something another run holds, as its three parts: its first
 * sentence is what did not happen, its last says what to run again, and what
 * lies between is why. `why` stands in where the message is not in that shape.
 */
function refusalParts(error: NextlyError, why: string): CliErrorParts {
  const message = error.publicMessage;
  const end = message.indexOf(". ");
  const nextAt = message.lastIndexOf(" Run it again");
  if (end === -1 || nextAt <= end) {
    return {
      what: message,
      why,
      next: "Run it again once that run finishes.",
    };
  }
  return {
    what: message.slice(0, end + 1),
    why: message.slice(end + 2, nextAt),
    next: message.slice(nextAt + 1),
  };
}

/**
 * A change that stopped waiting for a busy table, as its three parts.
 *
 * `tableBusyError` writes its message as one line of what happened, the lines of why (what the
 * outcome left, the wait and its holder, the changes applied before it), and one line of what to
 * do next. Split rather than reworded, so the CLI and the boot log keep one wording.
 */
function tableBusyParts(error: NextlyError): CliErrorParts {
  const lines = error.publicMessage.split("\n");
  if (lines.length < 3) {
    return {
      what: lines[0] ?? error.publicMessage,
      why: "Another database session held a table the change needed, past its bounds.",
      next: "Run it again once the holding session ends.",
    };
  }
  return {
    what: lines[0],
    why: lines.slice(1, -1).join("\n"),
    next: lines[lines.length - 1],
  };
}

/**
 * A data-loss refusal, as its three parts, in the consent's own wording.
 *
 * The verdict's message is a header ("Deleting data needs consent, and nobody can be asked (no
 * terminal, CI, or --non-interactive). This would delete:"), the deletions one per line, then
 * "Nothing was changed. To consent:
 * …". The header's first sentence is what happened, the list and "Nothing was changed." are why,
 * and the consent to give is next.
 */
export function dataLossParts(message: string): CliErrorParts {
  const lines = message.split("\n");
  const header = lines[0] ?? message;
  const CONSENT = /\s(To consent|To delete this too): /;
  // The line the consent is on, known by how the verdict opens it, "Nothing was changed.": the
  // first such line, since each deletion above it is indented. What a run says after it of the
  // database's event triggers names them as the database does, so no later line is read for it.
  // A message with no such line ends on its consent.
  const consentAt = lines.findIndex(
    (line, at) => at > 0 && line.startsWith("Nothing was changed.")
  );
  const lastAt = consentAt === -1 ? lines.length - 1 : consentAt;
  const last = lines.length > 1 ? lines[lastAt] : "";
  // The deletions, one per line; their indent is the message's, and the Why line has its own.
  const list = lines.slice(1, lastAt).map(line => line.trimStart());
  // What the message says after its consent, which is part of why.
  const after = lines.slice(lastAt + 1);
  const marker = CONSENT.exec(last);
  const headerEnd = header.indexOf(". ");
  const what =
    headerEnd === -1
      ? header.replace(/:$/, ".")
      : header.slice(0, headerEnd + 1);
  const rest = headerEnd === -1 ? [] : [header.slice(headerEnd + 2)];
  if (marker === null) {
    return {
      what,
      why: [...rest, ...list, last].filter(Boolean).join("\n"),
      next: "Give the data-loss consent for each deletion listed, or run it where a terminal can ask.",
    };
  }
  return {
    what,
    why: [...rest, ...list, last.slice(0, marker.index), ...after].join("\n"),
    next: last.slice(marker.index + 1),
  };
}

/** `message` cut after its first sentence: that sentence, and the rest ("" when there is none). */
function splitFirst(message: string): [string, string] {
  const end = message.indexOf(". ");
  return end === -1
    ? [message, ""]
    : [message.slice(0, end + 1), message.slice(end + 2)];
}

/** The error `error` wraps, when it wraps one of Nextly's own. */
function wrapped(error: NextlyError): NextlyError | undefined {
  return NextlyError.is(error.cause) ? error.cause : undefined;
}

/** Whether `error` is, or directly wraps, an error with this code and `logContext.reason`. */
function wraps(error: NextlyError, code: string, reason: string): boolean {
  const inner = wrapped(error);
  return inner?.code === code && inner.logContext?.reason === reason;
}

/** The line every failure no narrower code reads ends with. */
const RUN_AGAIN =
  "Fix the cause the Why line names, then run the command again; `--verbose` shows where it failed.";

/**
 * The refusal of a command whose lock was released before its work ran: "The migrate lock was
 * released without …. Nothing was written; retry once no other schema operation is running."
 */
/**
 * A `nextly migrate` refusal over a required column, read from its message: the file and where
 * it was refused as the What (the file in backticks), the reason and what ran as the Why.
 */
function migrationRefusalParts(
  error: NextlyError,
  next: string
): CliErrorParts {
  const source = String(error.logContext?.source);
  const message = error.publicMessage;
  const split = message.indexOf(": ", message.indexOf(" was refused "));
  const what = split === -1 ? message : message.slice(0, split);
  return {
    what: `${what.startsWith(source) ? `\`${source}\`${what.slice(source.length)}` : what}.`,
    why: split === -1 ? message : message.slice(split + 2),
    next,
  };
}

function lockReleasedParts(error: NextlyError): CliErrorParts {
  const [what, rest] = splitFirst(error.publicMessage);
  const semi = rest.indexOf("; ");
  if (semi === -1) {
    return {
      what,
      why:
        rest || "The schema lock was released before the command's work ran.",
      next: "Run the command again once no other schema operation is running.",
    };
  }
  return {
    what,
    why: asSentence(rest.slice(0, semi)),
    next: asSentence(rest.slice(semi + 2)),
  };
}

/**
 * Builder-written files with no snapshot, in `builderMigrationRemedy`'s words: what each is and
 * why it is not applied, then the migration to commit in its place.
 */
function builderSnapshotParts(
  what: string,
  files: readonly string[]
): CliErrorParts {
  const why: string[] = [];
  const next: string[] = [];
  for (const file of files) {
    const remedy = builderMigrationRemedy(file);
    const at = remedy.indexOf(" Replace it with ");
    why.push(at === -1 ? remedy : remedy.slice(0, at));
    if (at !== -1) next.push(remedy.slice(at + 1));
  }
  return {
    what,
    why: why.join("\n"),
    next:
      next.join("\n") ||
      "Replace each file with the migration `nextly migrate:create` writes for its change.",
  };
}

/** The files a refusal of Builder-written files names, from its context. */
function refusedFiles(error: NextlyError): string[] {
  const files = error.logContext?.files;
  return Array.isArray(files)
    ? files.filter((file): file is string => typeof file === "string")
    : [];
}

/**
 * A drift refusal, as `migrationDriftError` lays it out: a header, the migration and its file,
 * the cause, the drift summary, the recovery, and a link. The cause and the summary are why; the
 * recovery, with its commands as printed, is next; the link gives way to the Docs line.
 */
function driftParts(error: NextlyError): CliErrorParts {
  const lines = error.publicMessage.split("\n");
  const migration = error.logContext?.migration;
  const what =
    typeof migration === "string"
      ? `Migration \`${migration}\` cannot be applied: schema drift detected.`
      : asSentence(lines[0] ?? error.publicMessage);
  // The paragraph starting at `from`, up to the next blank line.
  const paragraph = (from: number): string[] => {
    const end = lines.indexOf("", from);
    return lines.slice(from, end === -1 ? undefined : end);
  };
  const fileAt = lines.findIndex(line => line.startsWith("  File:"));
  const summaryAt = lines.findIndex(line => line.startsWith("  Drift summary"));
  const detailsAt = lines.findIndex(line => line.startsWith("  Details:"));
  if (fileAt === -1 || summaryAt === -1) {
    return { what, why: error.publicMessage, next: RUN_AGAIN };
  }
  const cause = paragraph(fileAt + 2)
    .map(line => line.trim())
    .join(" ");
  const summary = paragraph(summaryAt)
    .map((line, i) => (i === 0 ? line.trim() : `  ${line.trim()}`))
    .filter(line => line.trim().length > 0);
  const recoveryFrom = summaryAt + summary.length + 1;
  // The blank lines between its steps are left out: the Next line indents every line it holds,
  // and a blank one would print as trailing spaces.
  const recovery = lines
    .slice(recoveryFrom, detailsAt === -1 ? undefined : detailsAt)
    .filter(line => line.trim().length > 0)
    .map(line => line.replace(/^ {2}/, ""));
  // The message's own "Details:" link is left out: the Docs line names this code's page.
  return {
    what,
    why: [cause, ...summary].join("\n"),
    next: recovery.join("\n"),
  };
}

/**
 * Another run recorded the unit first: "Another run recorded X applied while this one was running
 * it.", then what happened to this run's statements, with what to check when they may have stayed.
 */
function concurrentRunParts(error: NextlyError): CliErrorParts {
  const [what, rest] = splitFirst(error.publicMessage);
  const at = rest.indexOf(": check what ");
  if (at !== -1) {
    return {
      what,
      why: asSentence(rest.slice(0, at)),
      next: asSentence(rest.slice(at + 2)),
    };
  }
  return {
    what,
    why: rest,
    next: "Run `nextly migrate:status` to see what the other run recorded; nothing of this run is left to undo.",
  };
}

/**
 * A pending file refused for what its snapshot does not prove (`refuseUnlessProven`): its message's
 * first sentence says where the database stands, the rest of that line why it was not recorded,
 * the lines after it the statements a recording would have skipped, and the last line the step.
 */
function notProvenParts(error: NextlyError): CliErrorParts {
  const lines = error.publicMessage.split("\n");
  const [what, reasons] = splitFirst(lines[0] ?? error.publicMessage);
  if (lines.length < 3) return { what, why: reasons, next: RUN_AGAIN };
  return {
    what,
    why: [reasons, ...lines.slice(1, -1)].join("\n"),
    next: lines[lines.length - 1],
  };
}

/** How `assertNotPartiallyApplied` ends the sentence that says what it refuses. */
const UNFINISHED_REFUSAL_ENDS = [
  "so it is not recorded as applied without running.",
  "so it is not run again.",
];

/**
 * A unit whose last attempt may have stopped part-way: the attempt, what is refused because of
 * it, then the recovery.
 */
function unfinishedAttemptParts(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  for (const end of UNFINISHED_REFUSAL_ENDS) {
    const at = message.indexOf(end);
    if (at === -1) continue;
    const [what, why] = splitFirst(message.slice(0, at + end.length));
    const next = message.slice(at + end.length).trim();
    return {
      what,
      why,
      next:
        next ||
        "Finish its remaining statements by hand and mark it applied with `nextly migrate:resolve --applied`, or reverse them and run `nextly migrate:resolve --failed-cleanup`.",
    };
  }
  const [what, rest] = splitFirst(message);
  return {
    what,
    why: rest || "Its last attempt may have stopped part-way.",
    next: "Finish its remaining statements by hand and mark it applied with `nextly migrate:resolve --applied`, or reverse them and run `nextly migrate:resolve --failed-cleanup`.",
  };
}

/**
 * A unit run outside a transaction whose statement failed: which one, the database's reason (kept
 * out of the public message and carried as its cause), what stayed applied, and the recovery.
 */
function partialRunParts(error: NextlyError): CliErrorParts {
  const [what, kept] = splitFirst(error.publicMessage);
  const [stayed, advice] = splitFirst(kept);
  const reason = deepestMessage(error.cause);
  return {
    what,
    why: [reason ?? "", stayed].filter(line => line.length > 0).join("\n"),
    next: advice || RUN_AGAIN,
  };
}

/**
 * A unit that left rows referencing rows that do not exist: rolled back whole inside a
 * transaction, or left applied outside one, with the repair the message names.
 */
function danglingReferenceParts(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const [what, rest] = splitFirst(message);
  const marker = "stayed applied: ";
  const at = rest.indexOf(marker);
  if (at !== -1) {
    return {
      what,
      why: asSentence(rest.slice(0, at + marker.length - 2)),
      next: asSentence(rest.slice(at + marker.length)),
    };
  }
  return {
    what,
    why: rest || "Each row it names references a row that does not exist.",
    next: "Remove or repair the rows it leaves without a parent, in the migration or before it runs, then run it again.",
  };
}

/** SQLite's enforcement left on, because another transaction held the connection. */
function enforcementOnParts(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const because = message.indexOf(", because ");
  const semi = message.lastIndexOf("; ");
  if (because === -1 || semi === -1 || semi < because) {
    return {
      what: message,
      why: "Another transaction was open on the connection.",
      next: "Run it again once that transaction has finished.",
    };
  }
  const [cause, nothing] = splitFirst(message.slice(because + 10, semi));
  return {
    what: `${message.slice(0, because)}.`,
    why: [asSentence(cause), asSentence(nothing)].filter(Boolean).join(" "),
    next: asSentence(message.slice(semi + 2)),
  };
}

/** The reasons a core reconcile's refusal lists, one per line. */
function coreReasons(list: string): string {
  return list
    .split("; ")
    .map(reason => reason.trim())
    .filter(reason => reason.length > 0)
    .join("\n");
}

/**
 * A core upgrade's refusal for want of consent: "Bringing Nextly's own tables up to date deletes
 * data: <deletions>. Nothing was changed. To go ahead, give consent: <consent>. <deprecation>", or
 * the shared consent's own listing where a consent was given that leaves something out.
 */
function coreRefusedParts(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const head = "Bringing Nextly's own tables up to date deletes data: ";
  const nothing = message.indexOf(". Nothing was changed. ");
  const give = message.indexOf("To go ahead, give consent: ");
  if (!message.startsWith(head) || nothing === -1 || give < nothing) {
    return {
      what: message,
      why: "A change to Nextly's own tables that deletes data is refused without consent.",
      next: "Give consent for what it deletes: `--accept-data-loss=<table.column,...>` or `NEXTLY_ACCEPT_DATA_LOSS`.",
    };
  }
  return {
    what: "Bringing Nextly's own tables up to date deletes data. Nothing was changed.",
    why: coreReasons(message.slice(head.length, nothing)),
    next: message.slice(give),
  };
}

/** A migration the database refused, or a Builder save's schema change it refused. */
function applyFailedParts(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const reason = deepestMessage(error.cause);
  const named = /^Migration (\S+) failed: ([\s\S]*)$/.exec(message);
  if (named !== null) {
    return {
      what: `Migration \`${named[1]}\` failed.`,
      why: reason ?? named[2],
      next: RUN_AGAIN,
    };
  }
  const [what, rest] = splitFirst(message);
  return {
    what,
    why:
      [reason, rest]
        .filter(line => line !== undefined && line !== "")
        .join("\n") || "The database gave no reason.",
    next: RUN_AGAIN,
  };
}

/** Whether the precondition refusal is the one this message starts with or holds. */
const precondition =
  (test: (message: string) => boolean) => (error: NextlyError) =>
    test(error.publicMessage);

/**
 * A consent the parser could not read, in its own words: what it is, then how to write one, then
 * "Nothing was changed." as the reason it is safe to run again.
 */
function malformedConsentParts(message: string): CliErrorParts {
  const parts = sentences(message);
  const what = parts[0] ?? message;
  const nothing = parts.find(part => part === "Nothing was changed.");
  const next = parts
    .slice(1)
    .filter(part => part !== nothing)
    .join(" ");
  return {
    what,
    why: `Each target is a table or a \`table.column\` pair, separated by commas. ${nothing ?? ""}`.trim(),
    next:
      next.length > 0
        ? next
        : "Name the tables and columns it covers, or give `--accept-data-loss` alone.",
  };
}

/**
 * A forked history, as its three parts: the refusal carries each fork's own
 * (`forkedHistoryError`), one line a fork where there are several.
 */
function forkedHistoryParts(error: NextlyError): CliErrorParts {
  const lines = (error.logContext?.lines ?? []) as CliErrorParts[];
  const part = (key: "what" | "why" | "next") =>
    [...new Set(lines.map(line => line[key]))].join("\n");
  return lines.length === 0
    ? {
        what: error.publicMessage,
        why: "Only one migration can follow another.",
        next: "Run `nextly migrate:create --name record_merge` to record the merge, or delete all but one where they make the same change.",
      }
    : { what: part("what"), why: part("why"), next: part("next") };
}

/**
 * A migration whose files state different places, as the three parts it was built from
 * (`placeStatedTwiceError`); the whole message stands where they are not there.
 */
function placeStatedTwiceParts(error: NextlyError): CliErrorParts {
  return (
    contextParts(error) ?? {
      what: error.publicMessage,
      why: "A migration has one place in the history, and its files state two.",
      next: "Make the `-- Parent:` and `-- Merges:` lines the same in every file of the migration, or keep them in the base file alone.",
    }
  );
}

/**
 * A file whose answers are decided in another language, as the three parts the refusal was built
 * from (`answerLanguageError`); the whole message stands where they are not there.
 */
function answerLanguageParts(error: NextlyError): CliErrorParts {
  return (
    contextParts(error) ?? {
      what: error.publicMessage,
      why: "A migration's answers settle entries by their values in one language, which is not this project's default language.",
      next: "Where no environment has applied it, delete it and make the save again with this project's default language.",
    }
  );
}

/**
 * A refusal over what another owner built on the app's tables, as its three parts: its first
 * sentence says what was refused, its last the step, and those between name each element.
 */
function refusalOverOthersElements(error: NextlyError): CliErrorParts {
  const said = sentences(error.publicMessage);
  return {
    what: said[0] ?? error.publicMessage,
    why: said.slice(1, -1).join(" "),
    next: said.length > 1 ? said[said.length - 1] : "Run it again.",
  };
}

/** A writer of migration files that another overtook, as its three parts. */
function overtakenParts(error: NextlyError): CliErrorParts {
  return refusalParts(error, "Another run wrote a migration meanwhile.");
}

/**
 * A migration a writer took back out, as the three parts it was built from
 * (`notWrittenError`); the whole message stands where they are not there.
 */
function notWrittenParts(error: NextlyError): CliErrorParts {
  return (
    contextParts(error) ?? {
      what: error.publicMessage,
      why: "A file of the migration could not be moved to its name.",
      next: "Check that the migrations folder can be written to, then run it again.",
    }
  );
}

/**
 * What `nextly repair-columns` stopped on in the migration snapshots, as the parts the refusal was
 * built from (`repair-columns/stop-errors`).
 */
function snapshotStopParts(error: NextlyError): CliErrorParts {
  return (
    contextParts(error) ?? {
      what: "The migration snapshots could not be read.",
      why: "They record what the database last had applied, and one of an applied migration could not be used.",
      next: "Restore the migrations folder from version control, then run it again.",
    }
  );
}

export const MIGRATION_CODES = defineCodes({
  NEXTLY_MIGRATE_LOCK_BUSY: {
    cause:
      "Another run holds the schema lock, so the command did not start and changed nothing.",
    from: [{ code: "NEXTLY_MIGRATE_LOCK_BUSY", describe: lockRefusal }],
  },
  MIGRATION_HISTORY_FORKED: {
    cause:
      "Migrations were written without each other, and no migration yet records them together, so the command applied none of them that was not applied already.",
    from: [
      {
        code: "CONFLICT",
        reason: HISTORY_FORKED_REASON,
        describe: forkedHistoryParts,
      },
    ],
  },
  FOREIGN_ELEMENT_REMOVED: {
    cause:
      "A change would remove an element another owner, such as a plugin, built on one of the app's tables, so it was refused and changed nothing.",
    from: [
      {
        code: "CONFLICT",
        reason: "field-change-removes-others-elements",
        describe: refusalOverOthersElements,
      },
    ],
  },
  OWNER_RECORD_UNREADABLE: {
    cause:
      "The record of what other owners built on the app's tables could not be read, so the command changed nothing.",
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: "field-change-removes-others-elements-unreadable",
        describe: refusalOverOthersElements,
      },
    ],
  },
  MIGRATION_PLACE_STATED_TWICE: {
    cause:
      "The files of one migration (its base file and a dialect's variant) state different places in the history, so the command refused and changed nothing.",
    from: [
      {
        code: "CONFLICT",
        reason: MIGRATION_PLACE_STATED_TWICE_REASON,
        describe: placeStatedTwiceParts,
      },
    ],
  },
  MIGRATION_LANGUAGE_DIFFERS: {
    cause:
      "A migration fills or deletes entries by their values in one language, and that language is not recorded as this project's default language, so the command refused it before any of its statements.",
    from: [
      {
        code: "CONFLICT",
        reason: ANSWER_LANGUAGE_REASON,
        describe: answerLanguageParts,
      },
    ],
  },
  MIGRATIONS_WRITER_BUSY: {
    cause:
      "Another run is writing this project's migration files, so the command wrote nothing.",
    // Laid out as the schema lock's refusal is, and split the same way.
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: WRITER_HOLD_HELD_REASON,
        describe: error =>
          refusalParts(
            error,
            "Another run holds this project's migration files."
          ),
      },
    ],
  },
  MIGRATIONS_WRITER_OVERTAKEN: {
    cause:
      "Another run wrote a migration for this project while the command was part-way, so the command wrote no migration and no snapshot.",
    // Two ways to find it out, one cause: the hold was lost to a stall, or
    // the newest snapshot is no longer the one the run read.
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: WRITER_HOLD_LOST_REASON,
        describe: overtakenParts,
      },
      {
        code: "SERVICE_UNAVAILABLE",
        reason: WRITER_START_MOVED_REASON,
        describe: overtakenParts,
      },
    ],
  },
  MIGRATION_NOT_WRITTEN: {
    cause:
      "A migration file could not be moved into place once others of the same migration were there, so the command removed the files it had placed and wrote no migration.",
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: WRITER_NOT_WRITTEN_REASON,
        describe: notWrittenParts,
      },
    ],
  },
  TABLE_BUSY: {
    cause:
      "A schema change waited for a table another database session was using, past its bounds, and stopped.",
    from: [{ code: "NEXTLY_TABLE_BUSY", describe: tableBusyParts }],
  },
  LOCK_HELD_BY_THIS_PROCESS: {
    cause:
      "A write inside a schema change's own SQLite transaction, on another connection to the same database, waited for the lock that transaction holds, so the change stopped without trying again.",
    // Its message is laid out as a busy table's is (what happened, why, what to do next), so it
    // splits the same way and keeps one wording.
    from: [
      { code: "NEXTLY_LOCK_HELD_BY_THIS_PROCESS", describe: tableBusyParts },
    ],
  },
  DATA_LOSS_CONSENT_REQUIRED: {
    cause:
      "The command would delete data, no consent covers it, and nobody can be asked (no terminal, CI, or --non-interactive).",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "data-loss-needs-consent",
        describe: error => dataLossParts(error.publicMessage),
      },
    ],
  },
  DATA_LOSS_CONSENT_NOT_COVERED: {
    cause:
      "The data-loss consent names what may be deleted, and leaves out something the command would delete.",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "data-loss-not-covered",
        describe: error => dataLossParts(error.publicMessage),
      },
    ],
  },
  PLAN_CHANGED_AFTER_CONSENT: {
    cause:
      "What the command was agreed to do changed before it could act on it, so it changed nothing.",
    from: [
      {
        code: "CONFLICT",
        reason: PLAN_CHANGED_AFTER_CONSENT,
        describe: planChangedParts,
      },
      {
        // `nextly migrate` judged what each file deletes from the file as it read it under the
        // lock, and reads the files again to run them: one edited or added in between is the
        // judged plan changing before the run could act on it.
        code: "INVALID_INPUT",
        reason: "file-changed-after-judgement",
        describe: error => {
          const [what, next] = splitFirst(error.publicMessage);
          return {
            what,
            why: "The run judged what each migration file deletes from the file as it read it, and this one was edited or added before it ran, so its deletions were never judged.",
            next,
          };
        },
      },
    ],
  },
  DATA_LOSS_DECLINED: {
    cause:
      "The prompt listing what the command would delete was answered no, so it changed nothing.",
  },
  DATA_LOSS_CONSENT_MALFORMED: {
    cause:
      "The data-loss consent names its targets in a form it cannot read, so the command changed nothing.",
    from: [
      {
        // The consent's parser gives no reason, so its two refusals are known by their opening.
        code: "INVALID_INPUT",
        when: error =>
          /^(--accept-data-loss|NEXTLY_ACCEPT_DATA_LOSS)=.*? (is not a list of tables|names nothing)/.test(
            error.publicMessage
          ),
        describe: error => malformedConsentParts(error.publicMessage),
      },
    ],
  },
  REFUSED_STATEMENT: {
    cause:
      "A migration holds a statement the runner refuses to run where it is, so nothing in it ran.",
    from: [
      {
        // `assertRunnableStatements` names each refused statement and its fix; read by the
        // refusals it lists, not by its wording.
        code: "INVALID_INPUT",
        when: error => Array.isArray(error.logContext?.refusals),
        describe: error => {
          const source = error.logContext?.source;
          const message = error.publicMessage;
          const at = message.indexOf(" was refused, and nothing in it ran. ");
          return {
            what: `${typeof source === "string" ? `\`${source}\`` : "A migration"} was refused, and nothing in it ran.`,
            why:
              at === -1
                ? message
                : message.slice(
                    at + " was refused, and nothing in it ran. ".length
                  ),
            next: "Change each statement as its line above says, then run the command again.",
          };
        },
      },
    ],
  },
  REQUIRED_COLUMN_HAS_NULLS: {
    cause:
      "A migration would make a column required while rows of its table hold no value in it.",
    from: [
      {
        // The migrate refusal names its file (`logContext.source`) and whether it came before any
        // statement or part-way; each column it names is an issue under this code.
        code: "VALIDATION_ERROR",
        issue: "REQUIRED_COLUMN_HAS_NULLS",
        when: error => typeof error.logContext?.source === "string",
        describe: error =>
          migrationRefusalParts(
            error,
            "Give those rows a value in an earlier statement of the migration, or keep the field optional, then run the command again."
          ),
      },
    ],
  },
  REQUIRED_COLUMN_UNCOUNTED: {
    cause:
      "The rows in the way of a column becoming required could not be counted, so that change was refused before it ran.",
    from: [
      {
        // Counted at a statement of `nextly migrate`, after earlier statements ran: the refusal
        // names its file and what of it ran and stayed, which the reading keeps.
        code: "VALIDATION_ERROR",
        issue: "REQUIRED_COLUMN_UNCOUNTED",
        when: error => typeof error.logContext?.source === "string",
        describe: error =>
          migrationRefusalParts(
            error,
            "Check the database connection and that the table can be read, and what the statements that ran before it left, then run the command again."
          ),
      },
      {
        // Named through a qualifier that may reach another schema: nothing was counted, and the
        // fix is the table's unqualified name, not the connection.
        code: "VALIDATION_ERROR",
        issue: "REQUIRED_COLUMN_UNCOUNTED",
        when: error =>
          error.logContext?.reason === "required-column-qualifier-not-read",
        describe: error => {
          const data = error.publicData as
            | { errors?: Array<{ code?: string; message?: string }> }
            | undefined;
          const issue = data?.errors?.find(
            e => e.code === "REQUIRED_COLUMN_UNCOUNTED"
          );
          return {
            what: "A column could not be made required, because its table is named through a qualifier that may reach another schema.",
            why: issue?.message ?? error.publicMessage,
            next: "Write the table's unqualified name in the migration, then run the command again.",
          };
        },
      },
      {
        code: "VALIDATION_ERROR",
        issue: "REQUIRED_COLUMN_UNCOUNTED",
        describe: error => {
          const data = error.publicData as
            | { errors?: Array<{ code?: string; message?: string }> }
            | undefined;
          const issue = data?.errors?.find(
            e => e.code === "REQUIRED_COLUMN_UNCOUNTED"
          );
          return {
            what: "A column could not be made required, because the rows in its way could not be counted.",
            why: issue?.message ?? error.publicMessage,
            next: "Check the database connection and that the table can be read, then run the command again.",
          };
        },
      },
    ],
  },
  UNIQUE_COLUMN_HAS_REPEATS: {
    cause:
      "A migration, or `nextly migrate`'s own step, would make a column unique while its entries repeat a value.",
    from: [
      {
        // The refusal names what was not applied (`logContext.source`: a migration file or the
        // run's own step) in its first sentence, then each column, each line ending in the advice.
        code: "CONFLICT",
        reason: "unique-column-over-repeats",
        describe: error => {
          const [what, rest] = splitFirst(error.publicMessage);
          const source = String(error.logContext?.source);
          return {
            what: what.startsWith(source)
              ? `\`${source}\`${what.slice(source.length)}`
              : what,
            why: rest.split(` ${UNIQUE_REPEATS_ADVICE}`).join("").trim(),
            next: UNIQUE_REPEATS_ADVICE,
          };
        },
      },
    ],
  },
  UNIQUE_INDEX_NAME_TAKEN: {
    cause:
      "`nextly migrate` would make a one-to-one relationship unique under an index name another object already holds.",
    from: [
      {
        // The refusal names the step, then each field with its index name and what holds it.
        code: "CONFLICT",
        reason: "unique-index-name-held",
        describe: error => {
          const message = error.publicMessage;
          const split = message.indexOf(": ");
          const listed =
            split === -1
              ? message
              : message
                  .slice(split + 2)
                  .split(` ${UNIQUE_INDEX_NAME_HELD_ADVICE}`)
                  .join("");
          return {
            what: `${split === -1 ? message : message.slice(0, split)}.`,
            why: listed.trim(),
            next: UNIQUE_INDEX_NAME_HELD_ADVICE,
          };
        },
      },
    ],
  },
  MIGRATION_TAMPERED: {
    cause:
      "A migration recorded as applied has a file that no longer matches its recorded checksum.",
  },
  MIGRATION_MISSING: {
    cause:
      "A migration recorded as applied has no file in the migrations folder.",
  },
  MIGRATION_NOT_PROVEN: {
    cause:
      "A pending migration's schema is already in the database, but its snapshot does not prove everything the file does, so it was not recorded as applied without running.",
    from: [
      {
        code: "NEXTLY_MIGRATION_NOT_PROVEN",
        reason: "not-proven",
        describe: notProvenParts,
      },
    ],
  },
  OLD_BUILDER_FILE_SNAPSHOT_ADDED: {
    cause:
      "A migration file recognised as an old Schema Builder file now has a snapshot beside it, so it would be read as a migration.",
  },
  OLD_BUILDER_FILE_VARIANT_ADDED: {
    cause:
      "A dialect variant now shares the name of a migration file recognised as an old Schema Builder file, so its ledger rows and the Builder's cannot be told apart.",
  },
  BASELINE_LOCK_RELEASED: {
    cause:
      "The schema lock was released before `nextly migrate:baseline` adopted the database, so nothing was written.",
    from: [
      { code: "NEXTLY_BASELINE_LOCK_NOT_HELD", describe: lockReleasedParts },
    ],
  },
  RESOLVE_LOCK_RELEASED: {
    cause:
      "The schema lock was released before `nextly migrate:resolve` changed the migration's record, so nothing was written.",
    from: [
      { code: "NEXTLY_RESOLVE_LOCK_NOT_HELD", describe: lockReleasedParts },
    ],
  },
  BUILDER_MIGRATION_SNAPSHOT_MISSING: {
    cause:
      "A migration file the Schema Builder wrote has no snapshot beside it, so `nextly migrate` does not apply it.",
    from: [
      {
        code: "NEXTLY_MIGRATION_SNAPSHOT_MISSING",
        when: error => refusedFiles(error).length > 0,
        describe: error =>
          builderSnapshotParts(
            splitFirst(error.publicMessage)[0],
            refusedFiles(error)
          ),
      },
    ],
  },
  NEXTLY_MIGRATION_SNAPSHOT_MISSING: {
    cause:
      "`nextly migrate:resolve --applied` has no snapshot to compare the live schema with.",
    from: [
      {
        code: "NEXTLY_MIGRATION_SNAPSHOT_MISSING",
        describe: error => {
          const [what, rest] = splitFirst(error.publicMessage);
          return {
            what,
            why: "`--applied` records a file once the live schema matches the snapshot `migrate:create` wrote beside it in `meta/`, and this file has none.",
            next:
              rest ||
              "Re-run with `--skip-verify` to record it without the comparison.",
          };
        },
      },
    ],
  },
  RESOLVE_FILE_NOT_FOUND: {
    cause:
      "The migration file named to `nextly migrate:resolve` is not in the migrations folder.",
    from: [
      {
        code: "NEXTLY_MIGRATION_FILE_MISSING",
        describe: error => ({
          what: asSentence(error.publicMessage),
          why: "`nextly migrate:resolve` records a file of the project's migrations folder (`db.migrationsDir`), and none has this name.",
          next: "Check the name with `nextly migrate:status`, and pass it as listed there, with or without `.sql`.",
        }),
      },
    ],
  },
  RESOLVE_PLUGIN_MODULE: {
    cause:
      "`nextly migrate:resolve --applied` was given a plugin module, which `nextly migrate` records itself.",
    from: [
      {
        code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
        when: precondition(message => message.includes(" is a plugin module")),
        describe: error => {
          const [why, next] = splitFirst(error.publicMessage);
          const module = why.slice(0, why.indexOf(" is a plugin module"));
          return {
            what: `\`nextly migrate:resolve --applied\` does not mark \`${module}\` applied.`,
            why,
            next,
          };
        },
      },
    ],
  },
  RESOLVE_NOT_APPLIED: {
    cause:
      "`nextly migrate:resolve --rolled-back` was given a migration with no applied run to roll back.",
    from: [
      {
        code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
        when: precondition(message => message.startsWith("Cannot roll back ")),
        describe: error => ({
          what: error.publicMessage,
          why: "`--rolled-back` records that an applied migration was undone, and the ledger holds no applied run of this file.",
          next: "Run `nextly migrate:status` to see the file's state: a file that never ran needs no rollback recorded.",
        }),
      },
    ],
  },
  RESOLVE_NOTHING_TO_CLEAN_UP: {
    cause:
      "`nextly migrate:resolve --failed-cleanup` was given a migration with no failed or unfinished attempt.",
    from: [
      {
        code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
        when: precondition(message =>
          message.startsWith("No failed or unfinished attempt")
        ),
        describe: error => {
          const [what, rest] = splitFirst(error.publicMessage);
          return {
            what: what.replace(/;[^;]*$/, "."),
            why:
              rest ||
              "`--failed-cleanup` clears the attempts that failed or recorded no outcome, and this file has none.",
            next: "Run `nextly migrate:status` to see the file's state; to run it again, use `nextly migrate`.",
          };
        },
      },
    ],
  },
  RESOLVE_SCHEMA_MISMATCH: {
    cause:
      "`nextly migrate:resolve --applied` found the live schema does not match the migration's snapshot.",
    from: [
      {
        code: "NEXTLY_MIGRATION_RESOLVE_DRIFT",
        describe: error => {
          const [what, rest] = splitFirst(error.publicMessage);
          return {
            what,
            why: "`--applied` records a file only once the database stands where the file leaves it, and some table or column differs from its snapshot.",
            next: rest || "Resolve the drift or re-run with --skip-verify.",
          };
        },
      },
    ],
  },
  RESOLVE_MODE_REQUIRED: {
    cause:
      "`nextly migrate:resolve` was given none, or more than one, of `--applied`, `--rolled-back` and `--failed-cleanup`.",
  },
  LEGACY_BOOKKEEPING_FOUND: {
    cause:
      "The database still has the migration bookkeeping tables of an earlier Nextly release.",
    from: [
      {
        code: "NEXTLY_LEGACY_BOOKKEEPING_DETECTED",
        describe: error => {
          const [what, next] = splitFirst(error.publicMessage);
          return {
            what,
            why: "They hold the history an earlier release recorded, which this release keeps in `nextly_schema_events`.",
            next:
              next ||
              "Back up the database, then run `nextly migrate --backup-confirmed` once to move them.",
          };
        },
      },
    ],
  },
  NEXTLY_CORE_DESTRUCTIVE_REFUSED: {
    cause:
      "Bringing Nextly's own tables up to date deletes data, which `nextly migrate` does only with the consent `--accept-data-loss` (or `NEXTLY_ACCEPT_DATA_LOSS`) covering it.",
    from: [
      { code: "NEXTLY_CORE_DESTRUCTIVE_REFUSED", describe: coreRefusedParts },
    ],
  },
  CORE_DESTRUCTIVE_CHANGE_DECLINED: {
    cause:
      "A destructive change to Nextly's own tables was not confirmed at the prompt, so none was made.",
    retired: {
      why: "`nextly upgrade --reconcile-core` no longer confirms each destructive change: it lists what it deletes with the data-loss consent and asks once, and a no ends as `DATA_LOSS_DECLINED`.",
    },
  },
  CORE_DESTRUCTIVE_NEEDS_TERMINAL: {
    cause:
      "`nextly upgrade --reconcile-core` has a destructive change to Nextly's own tables to confirm, and no terminal is attached to ask, so none was made.",
    retired: {
      why: "`nextly upgrade --reconcile-core` now judges what it deletes by the data-loss consent, as `nextly migrate` does: with no terminal it refuses unless `--accept-data-loss` covers each deletion.",
    },
  },
  NEXTLY_CORE_UPGRADE_UNSUPPORTED: {
    cause:
      "This version of Nextly cannot bring Nextly's own tables up to date from this database in one step, so it changed nothing.",
    from: [
      {
        code: "NEXTLY_CORE_UPGRADE_UNSUPPORTED",
        describe: error => {
          const message = error.publicMessage;
          const run = message.indexOf("Run `npx nextly@");
          return {
            what: run === -1 ? message : message.slice(0, run).trim(),
            why: "drizzle-kit cannot plan this upgrade of Nextly's own tables from the database as it stands.",
            next:
              run === -1
                ? "Upgrade through an earlier release first."
                : message.slice(run),
          };
        },
      },
    ],
  },
  NEXTLY_CORE_UPGRADE_INCOMPLETE: {
    cause:
      "A core upgrade ran, but Nextly's own tables still lack a column or table this version declares.",
    from: [
      {
        code: "NEXTLY_CORE_UPGRADE_INCOMPLETE",
        describe: error => {
          const message = error.publicMessage;
          const run = message.indexOf("Run `npx nextly@");
          return {
            what: "The core upgrade ran, but Nextly's own tables are not up to date.",
            why: run === -1 ? message : message.slice(0, run).trim(),
            next:
              run === -1
                ? "Upgrade through an earlier release first."
                : message.slice(run),
          };
        },
      },
    ],
  },
  CORE_SCHEMA_APPLY_FAILED: {
    cause: "The database refused a change to Nextly's own tables.",
    from: [
      {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        when: precondition(message =>
          message.startsWith("Core schema apply failed: ")
        ),
        describe: error => ({
          what: "Core schema apply failed.",
          why: error.publicMessage.slice("Core schema apply failed: ".length),
          next: RUN_AGAIN,
        }),
      },
    ],
  },
  MIGRATION_APPLY_FAILED: {
    cause:
      "The database refused a statement of a migration or of a schema change.",
    from: [
      { code: "NEXTLY_MIGRATION_APPLY_FAILED", describe: applyFailedParts },
    ],
  },
  MIGRATION_DRIFT: {
    cause:
      "The database matches neither the state a migration starts from nor the state it produces.",
    from: [{ code: "NEXTLY_MIGRATION_DRIFT", describe: driftParts }],
  },
  DATABASE_NOT_BASELINED: {
    cause:
      "The database already has tables but no migration history, and the first migration starts from an empty database.",
    from: [
      {
        code: "NEXTLY_MIGRATION_DRIFT",
        when: error => error.logContext?.unadoptedDatabase === true,
        describe: driftParts,
      },
    ],
  },
  NEXTLY_MIGRATION_CONCURRENT_RUN: {
    cause:
      "Another run recorded the same migration while this one was running it.",
    from: [
      { code: "NEXTLY_MIGRATION_CONCURRENT_RUN", describe: concurrentRunParts },
    ],
  },
  NEXTLY_MIGRATION_PARTIALLY_APPLIED: {
    cause:
      "A migration that runs outside a transaction failed part-way, now or in its newest attempt, and the statements before the failure stayed applied.",
    from: [
      {
        code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
        reason: "partially-applied",
        when: error => error.logContext?.failedStatement !== undefined,
        describe: partialRunParts,
      },
      {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        when: error =>
          wraps(
            error,
            "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
            "partially-applied"
          ) && wrapped(error)?.logContext?.failedStatement !== undefined,
        describe: error => partialRunParts(wrapped(error) ?? error),
      },
      {
        code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
        reason: "partially-applied",
        describe: unfinishedAttemptParts,
      },
      {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        when: error =>
          wraps(
            error,
            "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
            "partially-applied"
          ) && wrapped(error)?.logContext?.failedStatement === undefined,
        describe: error => unfinishedAttemptParts(wrapped(error) ?? error),
      },
    ],
  },
  NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION: {
    cause:
      "On SQLite, a migration left rows that reference rows that do not exist, or foreign-key enforcement could not be switched off for it.",
    from: [
      {
        code: "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
        reason: "dangling-reference",
        describe: danglingReferenceParts,
      },
      {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        when: error =>
          wraps(
            error,
            "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
            "dangling-reference"
          ),
        describe: error => danglingReferenceParts(wrapped(error) ?? error),
      },
      {
        code: "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
        reason: "enforcement-still-on",
        describe: enforcementOnParts,
      },
      {
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        when: error =>
          wraps(
            error,
            "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
            "enforcement-still-on"
          ),
        describe: error => enforcementOnParts(wrapped(error) ?? error),
      },
    ],
  },
  MIGRATION_IRREVERSIBLE: {
    cause: "A migration to roll back has no `-- DOWN` section.",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "down-sql-missing",
        describe: error => {
          const [what, next] = splitFirst(error.publicMessage);
          return {
            what,
            why: "`nextly migrate:down` runs a migration's `-- DOWN` section, and this file's is empty.",
            next,
          };
        },
      },
      // A migration whose file's removal was recorded: its down section is
      // gone with the file.
      {
        code: "INVALID_INPUT",
        reason: "down-file-removed",
        describe: error => {
          const [what, next] = splitFirst(error.publicMessage);
          return {
            what,
            why: "`nextly migrate:resolve --removed` recorded its file removed from the folder, so there is no `-- DOWN` section to run.",
            next,
          };
        },
      },
    ],
  },
  PRODUCTION_ROLLBACK_UNCONFIRMED: {
    cause:
      "`nextly migrate:down` was run with `NODE_ENV=production` and without `--yes`.",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "production-needs-yes",
        describe: error => {
          const [what, rest] = splitFirst(error.publicMessage);
          const rerun = rest.lastIndexOf("Re-run with");
          return {
            what,
            why: `\`NODE_ENV\` is \`production\`. ${rerun === -1 ? rest : rest.slice(0, rerun).trim()}`,
            next:
              rerun === -1
                ? "Re-run with --yes to override."
                : rest.slice(rerun),
          };
        },
      },
    ],
  },
  CHECKSUM_MISMATCH: {
    cause:
      "A migration file no longer matches the checksum `migrate:create` recorded in its snapshot.",
  },
  MISSING_SNAPSHOT: {
    cause: "A migration file has no snapshot file beside it in `meta/`.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: APPLIED_SNAPSHOT_MISSING_REASON,
        describe: snapshotStopParts,
      },
      {
        code: "CONFIGURATION_ERROR",
        reason: APPLIED_SNAPSHOTS_LOST_REASON,
        describe: snapshotStopParts,
      },
    ],
  },
  SNAPSHOT_WITHOUT_ENTITIES: {
    cause:
      "The newest applied migration's snapshot, written by an earlier release, records no entities, while an older applied one does.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: SNAPSHOT_WITHOUT_ENTITIES_REASON,
        describe: snapshotStopParts,
      },
    ],
  },
  INVALID_SNAPSHOT: {
    cause:
      "A migration's snapshot file is not valid JSON, or not a snapshot this version of Nextly reads.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: APPLIED_SNAPSHOT_INVALID_REASON,
        describe: snapshotStopParts,
      },
      {
        code: "VALIDATION_ERROR",
        reason: "new-database-history-unreadable",
        describe: error => sentenceParts(error),
      },
    ],
  },
  MISSING_MIGRATION: {
    cause: "A snapshot file in `meta/` has no migration file beside it.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: APPLIED_MIGRATION_FILE_MISSING_REASON,
        describe: snapshotStopParts,
      },
    ],
  },
  MIGRATION_SNAPSHOTS_UNREADABLE: {
    cause: "The migration snapshots are there and could not be read from disk.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: MIGRATION_SNAPSHOTS_UNREADABLE_REASON,
        describe: snapshotStopParts,
      },
    ],
  },
  MIGRATIONS_FOLDER_UNREADABLE: {
    cause:
      "`migrate:check` could not read the migrations folder: it may not list it, or a file stands where the folder should be.",
  },
  MIGRATION_HISTORY_UNVERIFIABLE: {
    cause:
      "A hand-written migration changes the schema and no snapshot accounts for it, so the changes not yet in a migration cannot be listed: `migrate:check` lists none, and `migrate:create` writes nothing.",
  },
  SCHEMA_COMPARISON_FAILED: {
    cause:
      "`migrate:status --schema` could not compare the database's tables with the declared schema: the database could not be read part-way, or the declared schema could not be compiled from the configuration.",
  },
  SCHEMA_DRIFT: {
    cause:
      "The configuration has schema changes that no migration file holds yet.",
  },
  SETTINGS_CHANGE_WITHOUT_MIGRATION: {
    cause:
      "An entity's settings changed in the configuration, and no migration records the change.",
  },
  BUILDER_DEFINITION_IGNORED: {
    cause:
      "The Schema Builder's definition file is one git ignores, so `migrate:check` cannot tell the changes not yet in a migration from what the project commits.",
  },
  DATABASE_BEHIND_MIGRATIONS: {
    cause:
      "The database lacks a table or column that the migrations it records as applied created.",
  },
  FIELD_GROUP_STORAGE_NOT_MIGRATED: {
    cause:
      "A migration on the current field-group names was to be applied or recorded as applied on a database whose field groups are still on the legacy names.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-storage-not-migrated",
        describe: error => sentenceParts(error),
      },
    ],
  },
  FIELD_GROUP_HISTORY_BEHIND_STORAGE: {
    cause:
      "The database's field groups were moved to the current names while the project's migration history is still on the legacy names.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-history-behind-storage",
        describe: error => sentenceParts(error),
      },
    ],
  },
  FIELD_GROUP_HISTORY_NAMES_UNRECORDED: {
    cause:
      "A migration snapshot an earlier release wrote holds field groups under both the current and the legacy names, and records neither.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-history-names-unrecorded",
        describe: error => sentenceParts(error),
      },
    ],
  },
  FIELD_GROUP_ROLLBACK_REFUSED: {
    cause:
      "`nextly migrate:field-groups --down` was run on a database whose applied migration history is on the current field-group names, or that holds a field group created on them.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-rollback-under-current-history",
        describe: error => sentenceParts(error),
      },
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-rollback-groups-not-moved",
        describe: error => sentenceParts(error),
      },
    ],
  },
  FIELD_GROUP_ROLLBACK_HISTORY_UNREADABLE: {
    cause:
      "`nextly migrate:field-groups --down` could not tell which field-group names the database's applied migration history is on.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-rollback-history-unreadable",
        describe: error => sentenceParts(error),
      },
    ],
  },
  FIELD_GROUP_TYPE_COLUMN_NOT_RECORDED: {
    cause:
      "A field-group table an earlier release created after the field groups moved still holds the legacy type column, and the migration history records the current one.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "field-group-type-column-not-recorded",
        describe: error => sentenceParts(error),
      },
    ],
  },
});

/**
 * A refusal written as what happened, then why, then what to do: its first sentence, its second,
 * and the rest.
 */
function sentenceParts(error: NextlyError): CliErrorParts {
  const parts = sentences(error.publicMessage);
  return {
    what: parts[0] ?? error.publicMessage,
    why: parts.slice(1, 2).join(" "),
    next: parts.slice(2).join(" "),
  };
}

/** A refused data-loss verdict as the command's error, under the code for its reason. */
export function dataLossRefusal(
  verdict: Extract<DataLossVerdict, { kind: "refused" }>
): CliError {
  return new CliError(
    verdict.reason === "needs-consent"
      ? "DATA_LOSS_CONSENT_REQUIRED"
      : "DATA_LOSS_CONSENT_NOT_COVERED",
    {
      ...dataLossParts(verdict.message),
      context: { reason: `data-loss-${verdict.reason}` },
    }
  );
}

/** `nextly migrate:resolve` was given none, or more than one, of its three modes. */
export function resolveModeRequired(given: number): CliError {
  return new CliError("RESOLVE_MODE_REQUIRED", {
    what: "`nextly migrate:resolve` needs exactly one thing to record.",
    why:
      given === 0
        ? "It was given none of `--applied`, `--rolled-back`, `--failed-cleanup` and `--removed`."
        : `It was given ${given} of \`--applied\`, \`--rolled-back\`, \`--failed-cleanup\` and \`--removed\`.`,
    next: "Provide exactly one of --applied, --rolled-back, --failed-cleanup, or --removed.",
  });
}

/** A migration file whose content differs from the hash its snapshot recorded. */
export function migrationFileEdited(
  sqlName: string,
  expected: string | undefined,
  actual: string
): CliError {
  return new CliError("CHECKSUM_MISMATCH", {
    what: `The migration file \`${sqlName}\` was edited after generation.`,
    why: `Expected SHA-256: ${expected ?? "none recorded"}\nActual SHA-256:   ${actual}`,
    next: 'Either revert the edit, or delete this file and re-generate via `nextly migrate:create --name="<migration-name>"`.',
  });
}

/** A migration file with no snapshot beside it, not written by the Schema Builder. */
export function migrationSnapshotMissing(
  sqlName: string,
  metaDir: string
): CliError {
  // As `migrate:resolve` finds a file and migrate:check pairs it with a snapshot: a dialect's
  // variant by the name its group shares.
  const group = migrationNameOf(sqlName);
  return new CliError("MISSING_SNAPSHOT", {
    what: `\`${sqlName}\` has no paired snapshot file in ${metaDir}.`,
    why: `Nothing is at \`${group}.snapshot.json\`, which \`migrate:create\` writes beside every migration it generates, and the file does not say it is a blank migration, which has none; a migration generated before snapshots were written has none either.`,
    next: snapshotMissingNext(sqlName, group),
  });
}

/**
 * What to do about a file `migrationSnapshotMissing` names. A file already applied keeps its
 * name: under a new one the database would run it again. A dialect's variant keeps its file
 * too: `migrate:create --blank` writes a file every dialect runs, which one dialect's SQL is not.
 */
function snapshotMissingNext(sqlName: string, group: string): string {
  // Quoted as one shell argument, since a hand-added file's name may hold a space or a quote.
  const accept = `accept the edit with \`nextly migrate:resolve --applied ${shellQuote(group)} --skip-verify\` on every database that has applied it`;
  const mark = `add the line \`${BLANK_FILE_LINE}\` to its header`;
  if (dialectVariantOf(sqlName) !== undefined) {
    return `Restore the snapshot if it was deleted. For SQL you wrote yourself for this dialect, ${mark}; if a database has applied the file, then ${accept}. Otherwise delete the file.`;
  }
  return `Restore the snapshot if it was deleted. For SQL you wrote yourself: if no database has applied the file, re-create it with \`nextly migrate:create --blank\` and copy the SQL across; if one has, ${mark} instead, then ${accept}. Otherwise delete the file.`;
}

/** A snapshot file that could not be read, in `SnapshotFileError`'s words. */
export function migrationSnapshotInvalid(message: string): CliError {
  const read = /^snapshot file (.+?) is invalid: ([\s\S]*)$/.exec(message);
  return new CliError("INVALID_SNAPSHOT", {
    what:
      read === null
        ? "A snapshot file is invalid."
        : `The snapshot file \`${read[1]}\` is invalid.`,
    why: read === null ? message : read[2],
    next: "Restore it from version control; if a newer version of Nextly wrote it, upgrade `nextly` to that version.",
  });
}

/**
 * A migrations folder `migrate:check` could not read: one it may not list, or a file where the
 * folder should be. The check could not run, which is not the same as a history with no
 * migrations, where every declared table would read as a change not yet in a migration.
 */
export function migrationsFolderUnreadable(
  folder: string,
  reason: string
): CliError {
  return new CliError("MIGRATIONS_FOLDER_UNREADABLE", {
    what: `The migrations folder \`${folder}\` could not be read.`,
    why: reason,
    next: "Make it a folder this user may read, or point `db.migrationsDir` in the configuration at the folder that holds the migrations, and run the check again.",
  });
}

/** What became of a recorded hand-written migration, by `ChangedSinceRecorded.how`. */
const CHANGED_HOW = {
  edited: "edited",
  deleted: "deleted",
  added: "added for its dialect",
} as const;

/**
 * The migration history while no snapshot accounts for hand-written migrations as they are now
 * (`unverifiableHandWritten`), each named by the file that runs. The newest snapshot is then not
 * the schema the migrations make, so no change not yet in a migration can be told from what they
 * make, and none is listed. `migrate:check` reports it as a finding; `migrate:create` and `nextly
 * migrations snapshot` end on it having written nothing (`nothingWritten`), and say so.
 *
 * One a snapshot accounts for as it was is not put right by another snapshot: the first would stay
 * beside it with a schema the migrations no longer make, the check would pass, and each database
 * that runs them all would be refused. So where there is one, what it says to do is about that.
 */
export function migrationHistoryUnverifiable(
  migrations: readonly {
    file: string;
    changed?: { record: string; how: keyof typeof CHANGED_HOW };
  }[],
  options: { nothingWritten?: boolean } = {}
): CliError {
  const unaccounted = migrations.filter(each => each.changed === undefined);
  const changed = migrations.flatMap(({ file, changed }) =>
    changed === undefined ? [] : [{ file, ...changed }]
  );
  const records = [...new Set(changed.map(each => `\`${each.record}.sql\``))];
  return new CliError("MIGRATION_HISTORY_UNVERIFIABLE", {
    what: "The migration history is unverifiable.",
    why: [
      ...(unaccounted.length === 0
        ? []
        : [
            "No snapshot accounts for these hand-written migrations, which change schema:",
            ...unaccounted.map(each => `  ${each.file}`),
          ]),
      ...(changed.length === 0
        ? []
        : [
            "These hand-written migrations are not as they were when a snapshot accounted for them:",
            ...changed.map(
              ({ file, record, how }) =>
                `  ${file}, ${CHANGED_HOW[how]} since ${record}.sql`
            ),
          ]),
      "Pending schema changes can't be listed until one does, so none are.",
      ...(options.nothingWritten === true ? ["Nothing was written."] : []),
    ].join("\n"),
    next:
      changed.length === 0
        ? "Make the configuration describe what they make, then run `nextly migrations snapshot`."
        : "Put the migration's files back as they were, without any file added since, and make the change in a new migration. " +
          `Only where neither it nor ${records.join(", ")} was applied to any database, and no migration was written after them on any branch: ` +
          `delete ${records.join(", ")} with its snapshot in \`meta/\`, and run \`nextly migrations snapshot\` again.`,
  });
}

/**
 * `migrate:status --check` meeting the schema lock held, read without waiting for it or taking it:
 * a migration is running, so the ledger may be part-written and the check cannot tell whether the
 * database is in step. `holder` is who holds it, in `describeHolder`'s words.
 */
export function migrationInProgress(holder: string): CliError {
  return new CliError("NEXTLY_MIGRATE_LOCK_BUSY", {
    what: "A migration is in progress.",
    why: holder,
    next: "Run this check again when it finishes.",
  });
}

/**
 * `migrate:status --check` could not read the schema lock, so it cannot tell whether a run is
 * writing the ledger: the check ends as could-not-run rather than judge a ledger that may be
 * part-written. `reason` is the reading's, naming each lock that could not be read.
 */
export function migrationLockUnreadable(reason: string): CliError {
  return new CliError("SCHEMA_LOCK_UNAVAILABLE", {
    what: "Could not tell whether a migration is in progress.",
    why: `The lock's state could not be read: ${reason}. A run this check cannot see may be writing the ledger.`,
    next: "Check that the database user can read `nextly_schema_lock`, then run this check again; `--verbose` shows the details.",
  });
}

/**
 * `migrate:status --schema` could not compare the tables with the declared schema: reading the
 * catalog failed part-way, or the declared schema could not be compiled. With `--check` the run
 * ends as could-not-tell (1), since no difference found is then no answer. `reason` is the
 * failure's own words.
 */
export function schemaComparisonFailed(reason: string): CliError {
  return new CliError("SCHEMA_COMPARISON_FAILED", {
    what: "Could not compare the database's tables with the declared schema.",
    why: reason,
    next: "Check that `DATABASE_URL` reaches the database and that the database user can read its catalog, then run the command again; `--verbose` shows the details.",
  });
}

/** A snapshot whose migration file is gone. */
export function snapshotWithoutMigration(
  snapName: string,
  baseName: string
): CliError {
  return new CliError("MISSING_MIGRATION", {
    what: `The snapshot \`${snapName}\` exists but \`${baseName}.sql\` does not.`,
    why: "A snapshot is written beside the migration it describes, and this one's migration was deleted or never committed.",
    next: "Restore the .sql file from version control, or delete the orphan snapshot.",
  });
}

/** The command that records a pending change: the remedy both drift checks give. */
const CREATE_MIGRATION =
  'Run `nextly migrate:create --name="<migration-name>"` and commit the result.';

/**
 * Schema changes no migration holds, each as a line of the drift list. Where some are text-like
 * fields moving to their per-language table (`moves`), the move is explained and the two safe
 * ways forward replace the bare remedy, which would read as consent to drop the columns.
 */
export function schemaChangeWithoutMigration(
  count: number,
  lines: readonly string[],
  moves: readonly PerLanguageMove[] = [],
  /** Whether `lines` names anything besides the moves (`changesBesideMoves`). */
  others = false
): CliError {
  if (moves.length > 0) {
    return new CliError("SCHEMA_DRIFT", {
      what: notInAMigration(count),
      why: [...lines, perLanguageMoveWhy(moves)].join("\n"),
      next: perLanguageDriftNext(moves, others, CREATE_MIGRATION),
    });
  }
  return new CliError("SCHEMA_DRIFT", {
    what: notInAMigration(count),
    why: lines.join("\n"),
    next: "Create a migration for them: `nextly migrate:create`.",
  });
}

/** The drift list's first line: how many schema changes no migration holds, the list following it. */
function notInAMigration(count: number): string {
  return count === 1
    ? "1 schema change is not in a migration yet:"
    : `${count} schema changes are not in a migration yet:`;
}

/**
 * Permission changes no migration holds, where nothing else is pending: each owner's as one line of
 * the drift list, so the count is the number of lines. A permission is not a schema change, and the
 * check that says this reads no database.
 */
export function permissionChangeWithoutMigration(
  count: number,
  lines: readonly string[]
): CliError {
  return new CliError("SCHEMA_DRIFT", {
    what: `${count} pending permission change${count === 1 ? "" : "s"} detected.`,
    why: lines.join("\n"),
    next: CREATE_MIGRATION,
  });
}

/**
 * `migrate:check`'s refusal of a Schema Builder definition file git ignores: it computes the
 * changes not yet in a migration from what the project commits, and an ignored file is not.
 */
export function builderDefinitionIgnored(file: string): CliError {
  return new CliError("BUILDER_DEFINITION_IGNORED", {
    what: `The Schema Builder's definition file, \`${file}\`, is ignored by git.`,
    why: "`migrate:check` compares what the project commits with its migrations, and an ignored file is not committed, so the check would pass on one machine and fail on another.",
    next: `Commit \`${file}\`: remove the line in \`.gitignore\` that ignores it, then \`git add\` it.`,
  });
}

/** Settings changes no migration records, each as a line of the drift list. */
export function settingsChangeWithoutMigration(
  count: number,
  lines: readonly string[],
  /** What else may be the way on, for these changes (`lostFieldSettingsAdvice`). */
  advice?: string
): CliError {
  return new CliError("SETTINGS_CHANGE_WITHOUT_MIGRATION", {
    what: `${count} entit${count === 1 ? "y's" : "ies'"} settings changed with no migration.`,
    why: lines.join("\n"),
    next:
      advice === undefined
        ? CREATE_MIGRATION
        : `${CREATE_MIGRATION}\n${advice}`,
  });
}

/**
 * Tables and columns the applied migrations created that the database no longer holds, each as
 * a line naming the migration that last created it.
 */
export function databaseBehindMigrations(
  count: number,
  lines: readonly string[]
): CliError {
  return new CliError("DATABASE_BEHIND_MIGRATIONS", {
    what: `The database lacks ${count} table${count === 1 ? "" : "s"} or column${count === 1 ? "" : "s"} its applied migrations created, so it no longer matches its ledger. Nothing was changed.`,
    why: lines.join("\n"),
    next: "Restore what is missing (from a backup, or by running again the statements of the migration named), then run `nextly migrate` again. Nothing applies until the database holds what its ledger says it does.",
    context: { lines },
  });
}
