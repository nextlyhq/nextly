/**
 * Codes for the schema pipeline, the Builder's definitions and the PostgreSQL schema.
 *
 * All are mappings: the pipeline and its services throw, and a command that runs them ends as
 * one of these. Where the thrown message already says what happened, why and what to do, it is
 * split into those parts rather than reworded, so the CLI and the server log keep one wording.
 *
 * @module cli/errors/areas/schema
 */

import {
  REGISTRY_ROW_DIVERGED_REASON,
  REGISTRY_ROW_WITHOUT_TABLE_REASON,
} from "../../../domains/schema/repair-columns/stop-reasons";
import type { NextlyError } from "../../../errors/nextly-error";
import type { CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";
import {
  asSentence,
  contextParts,
  contextString,
  sentences,
} from "../messages";

/**
 * The refusal of a start whose configured schema holds no installation while another schema of
 * the database does, as its three parts: where the setting points and where the installation is,
 * why starting would be wrong, and the two ways forward.
 */
function movedSchema(error: NextlyError): CliErrorParts {
  const [what = error.publicMessage, why, ...next] = sentences(
    error.publicMessage
  );
  return {
    what,
    why:
      why ??
      "Starting would create a second, empty installation in the configured schema and serve it instead of the existing one.",
    next:
      next.join(" ") ||
      "Point db.postgres.schema back at the schema the installation is in.",
  };
}

/**
 * The refusal of a config and an adapter naming different schemas, as its three parts: the
 * disagreement, why both must agree, and the two edits that make them agree.
 */
function mismatchedSchema(error: NextlyError): CliErrorParts {
  const [what = error.publicMessage, why, ...next] = sentences(
    error.publicMessage
  );
  return {
    what,
    why:
      why ??
      "Both must name the same schema, or tables and migrations end up split between them.",
    next:
      next.join(" ") ||
      "Make the database adapter's schema option and db.postgres.schema name the same schema.",
  };
}

/** The issue a schema-name refusal carries, in `publicData.errors`. */
function issueMessage(error: NextlyError): string | undefined {
  const data = error.publicData as
    | { errors?: Array<{ message?: unknown }> }
    | undefined;
  const message = data?.errors?.[0]?.message;
  return typeof message === "string" ? message : undefined;
}

/**
 * A schema name PostgreSQL cannot use, as its three parts.
 *
 * The issue reads '"x" is not a usable schema name. Use lower-case letters, …'. The name is
 * taken from the log context rather than the first stop, since the name the user wrote may hold
 * one itself.
 */
function invalidSchemaName(error: NextlyError): CliErrorParts {
  const name = contextString(error, "name") ?? "";
  const message = issueMessage(error) ?? "";
  const head = `"${name}" is not a usable schema name.`;
  const rule = message.startsWith(head)
    ? message.slice(head.length).trim()
    : "";
  return {
    what: `db.postgres.schema is "${name}", which is not a usable schema name.`,
    why: "The name reaches SQL through the connection's `search_path`, where an unusable one would connect and then find nothing.",
    next:
      rule ||
      'Use lower-case letters, digits and underscores, starting with a letter or underscore (max 63 characters), and not beginning with "pg_".',
  };
}

/**
 * A create refused over tables nothing registered owns, as its three parts.
 *
 * `clearLeftoverStorage` writes 'Creating the <kind> "<slug>" was refused: <the tables and why
 * they stay>. <what to drop or rename, then retry>.', so the message is split at its first
 * `": "` and its last sentence rather than reworded, and the CLI and the server log keep one
 * wording.
 */
function leftoverRefusal(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const colon = message.indexOf(": ");
  const rest = sentences(colon === -1 ? "" : message.slice(colon + 2));
  const next = rest.length > 1 ? rest[rest.length - 1] : undefined;
  const why = (next === undefined ? rest : rest.slice(0, -1)).join(" ");
  return {
    what: colon === -1 ? message : `${message.slice(0, colon)}.`,
    // Capitalised: after the colon a refusal may go on with "the view …" or "the shared …".
    why: why
      ? asSentence(why)
      : "Tables nothing registered owns stand where it would build, and they hold rows or something else depends on them.",
    next: next ?? "Drop or rename the tables it names, then retry the create.",
  };
}

/**
 * The refusal of a command over a Builder save left part-way, as its three parts: what it
 * refused, each save it names, and the step that settles them, all from the thrown text.
 */
function savesLeftPartWay(error: NextlyError): CliErrorParts {
  const message = error.publicMessage;
  const colon = message.indexOf(": ");
  const settle = message.lastIndexOf(" To settle it, ");
  if (colon === -1 || settle < colon) {
    return {
      what: message,
      why: "A Builder save stopped before its outcome was recorded.",
      next: "Run `nextly migrate`, or start the app in development (`next dev`), on this project: either settles the save, or names what keeps it from being settled.",
    };
  }
  return {
    what: `${message.slice(0, colon)}.`,
    why: `Left part-way: ${message.slice(colon + 2, settle)}`,
    next: message.slice(settle + 1),
  };
}

/**
 * The refusal of a Builder save over an earlier save's record that cannot be read: what was
 * refused, then the one step that clears the record by hand, as the thrown text gives it.
 */
function unreadableSaveRecord(error: NextlyError): CliErrorParts {
  const [what = error.publicMessage, ...next] = sentences(error.publicMessage);
  return {
    what,
    why: "Each Builder save records that it is in progress until its outcome is recorded, and what an earlier save left cannot be told from a record that cannot be read.",
    next:
      next.length > 0
        ? next.join(" ")
        : "Once no Builder save is running, remove the record's row from the nextly_meta table, then save again.",
  };
}

/**
 * A Builder save refused over an earlier save of the same entity left part-way: the message's first
 * sentence says what was left, the rest how to settle it.
 */
function earlierSaveLeft(error: NextlyError): CliErrorParts {
  const [what = error.publicMessage, ...next] = sentences(error.publicMessage);
  return {
    what,
    why: "An earlier Builder save was left part-way and is not settled, and a save written over it would start from a state nothing has finished.",
    next:
      next.length > 0
        ? next.join(" ")
        : "Start the app in development (`next dev`): its start settles the earlier save. Then save again.",
  };
}

/**
 * A write or read of entries refused over a field a Builder save left part-way changed and has not
 * recorded: the message's first sentence names the save and the field.
 */
function fieldUnsettled(error: NextlyError): CliErrorParts {
  const [what = error.publicMessage] = sentences(error.publicMessage);
  return {
    what,
    why: "A Builder save left part-way changed a field this write or read reaches, and the save is not settled yet.",
    next: "Start the app in development (`next dev`), or save the same collection, Single or field group in the Schema Builder: either settles it. Then try again.",
  };
}

/** Whether `error`'s message starts with the words its throw site gives one cause. */
const startsWith =
  (prefix: string) =>
  (error: NextlyError): boolean =>
    error.publicMessage.startsWith(prefix);

/** What follows the first `": "` of the message: the reader's or the parser's own reason. */
function afterPrefix(message: string): string {
  const colon = message.indexOf(": ");
  return colon === -1 ? message : message.slice(colon + 2);
}

/** The command a lock refusal names, as the user typed it. */
function lockCommand(error: NextlyError): string {
  return (
    contextString(error, "command") ??
    contextString(error, "label") ??
    "The command"
  );
}

/** A command named in backticks, or the generic subject when none is recorded. */
function commandSubject(error: NextlyError): string {
  const command = lockCommand(error);
  return command === "The command" ? command : `\`${command}\``;
}

/**
 * The registry rows `nextly repair-columns` stopped on, as the parts the refusal was built from
 * (`repair-columns/stop-errors`).
 */
function registryRowParts(error: NextlyError): CliErrorParts {
  return (
    contextParts(error) ?? {
      what: "A registry row could not be used.",
      why: "It does not say where its entity's columns are, or what was last applied to them.",
      next: "Correct the row, then run it again.",
    }
  );
}

export const SCHEMA_CODES = defineCodes({
  POSTGRES_SCHEMA_UNSUPPORTED: {
    cause:
      "`db.postgres.schema` names a PostgreSQL schema other than `public`, which Nextly cannot create its tables in yet.",
    retired: {
      why: "Nextly now creates and migrates its tables in any PostgreSQL schema `db.postgres.schema` names.",
    },
  },
  POSTGRES_SCHEMA_MOVED: {
    cause:
      "`db.postgres.schema` names a PostgreSQL schema holding no Nextly installation, while another schema of the same database holds one.",
    from: [
      {
        code: "NEXTLY_POSTGRES_SCHEMA_MOVED",
        describe: movedSchema,
      },
    ],
  },
  POSTGRES_SCHEMA_MISMATCH: {
    cause:
      "`db.postgres.schema` and the database adapter's schema option name different PostgreSQL schemas.",
    from: [
      {
        code: "NEXTLY_POSTGRES_SCHEMA_MISMATCH",
        describe: mismatchedSchema,
      },
    ],
  },
  POSTGRES_SCHEMA_INVALID: {
    cause:
      "`db.postgres.schema` is not a name PostgreSQL can use for a schema.",
    from: [
      {
        code: "VALIDATION_ERROR",
        reason: "postgres-schema-invalid",
        describe: invalidSchemaName,
      },
    ],
  },
  UI_SCHEMA_UNREADABLE: {
    cause:
      "The Schema Builder's `ui-schema.json` exists but could not be read.",
    from: [
      {
        code: "NEXTLY_UI_SCHEMA_INVALID",
        when: startsWith("Failed to read ui-schema file at "),
        describe: error => {
          // "Failed to read ui-schema file at <path>: <the reader's reason>".
          const message = error.publicMessage;
          const prefix = "Failed to read ui-schema file at ";
          const colon = message.indexOf(": ", prefix.length);
          return {
            what: `${colon === -1 ? message : message.slice(0, colon)}.`,
            why:
              colon === -1
                ? "The file could not be opened."
                : message.slice(colon + 2),
            next: "Check that the file is readable by the user running the command, or point `db.uiSchemaFile` in `nextly.config.ts` at the right file.",
          };
        },
      },
    ],
  },
  UI_SCHEMA_NOT_JSON: {
    cause: "The Schema Builder's `ui-schema.json` is not valid JSON.",
    from: [
      {
        code: "NEXTLY_UI_SCHEMA_INVALID",
        when: startsWith("ui-schema.json is not valid JSON"),
        describe: error => ({
          what: "ui-schema.json is not valid JSON.",
          why: afterPrefix(error.publicMessage),
          next: "Fix the JSON at the position named, or restore `ui-schema.json` from version control, then run the command again.",
        }),
      },
    ],
  },
  UI_SCHEMA_INVALID: {
    cause:
      "The Schema Builder's `ui-schema.json` holds an entry the manifest's schema rejects.",
    from: [
      {
        code: "NEXTLY_UI_SCHEMA_INVALID",
        describe: error => {
          const message = error.publicMessage;
          const colon = message.indexOf(": ");
          return {
            what:
              colon === -1
                ? message
                : `${message.slice(0, colon).replace(/^ui-schema(\.json)?/, "`ui-schema.json`")}.`,
            // One issue per line, each as `path: message`, as the manifest's check lists them.
            why: afterPrefix(message).split("; ").join("\n"),
            next: "Fix each entry listed in `ui-schema.json`, or make the change again in the Schema Builder, then run the command again.",
          };
        },
      },
    ],
  },
  SCHEMA_LOCK_LOST: {
    cause:
      "Another run took the schema lock while the command still held it, so the two may have changed the schema at once.",
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: "schema lock lost while held",
        describe: error => {
          const message = error.publicMessage;
          const colon = message.indexOf(": ");
          const [why, ...next] = sentences(
            colon === -1 ? "" : message.slice(colon + 2)
          );
          return {
            what:
              colon === -1
                ? `${commandSubject(error)} finished, but could not keep the schema lock to the end.`
                : `${message.slice(0, colon)}.`,
            why:
              why === undefined
                ? "Another run took it while the work ran."
                : `${why[0].toUpperCase()}${why.slice(1)}`,
            next:
              next.join(" ") || "Check the database before running it again.",
          };
        },
      },
    ],
  },
  COLLECTION_BEING_CHANGED: {
    cause:
      "A change that deletes values lost its hold of the collection part way, so it stopped before its next statement.",
    // As `assertSaveHoldKept` (`domains/schema/pipeline/save-hold-check.ts`) refuses a statement:
    // the connection holding the collection was lost, so the change sends nothing more.
    from: [
      {
        code: "COLLECTION_BEING_CHANGED",
        reason: "save-hold-lost",
        describe: () => ({
          what: "The change stopped before its next statement.",
          why: "It no longer held its collection, so other writes could go ahead, and what it would delete was counted under a hold that is gone.",
          next: "Review the change and make it again.",
        }),
      },
    ],
  },
  SCHEMA_LOCK_UNAVAILABLE: {
    cause:
      "The schema lock's row could not be established, so the command refused to run without it.",
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: "schema lock row missing",
        describe: error => ({
          what: "The command did not run: the schema lock could not be taken.",
          why: `Its row in \`${contextString(error, "table") ?? "nextly_schema_lock"}\` could not be established, and running without the lock would leave other runs free to change the schema at the same time.`,
          next: "Check that the database user can create and write that table, then run the command again; `--verbose` shows the details.",
        }),
      },
    ],
  },
  INTERRUPTED_BEFORE_START: {
    cause:
      "The command was interrupted while it waited to take a schema lock, before it changed anything.",
    from: [
      {
        code: "SERVICE_UNAVAILABLE",
        reason: "interrupted before the work started",
        describe: error => {
          const message = error.publicMessage;
          // The schema lock's own refusal says it in full; the field-group lock's carries a label.
          const written = message.includes("interrupted before it started");
          return {
            what: written
              ? message.slice(0, message.indexOf(";")) + "."
              : `${commandSubject(error)} was interrupted before it started.`,
            why: "It was stopped while it waited for the schema lock, so it released its place and nothing was changed.",
            next: "Run it again when you are ready.",
          };
        },
      },
    ],
  },
  // A create never builds over a table nothing registered owns: it drops an empty leftover, and
  // refuses one that holds rows, is referenced from outside, or stands where it would build a
  // junction or under a view. Each refusal names its tables and changes nothing.
  CREATE_BLOCKED_BY_LEFTOVER_TABLE: {
    cause:
      "A collection, field group or Single create was refused, because tables nothing registered owns stand where it would build and they hold rows or something else depends on them.",
    from: [
      {
        // A table of the leftover's family holds rows, or rows elsewhere name it as their parent.
        code: "CONFLICT",
        reason: "create-table-occupied",
        describe: leftoverRefusal,
      },
      {
        // A table that is not one of the create's own junctions references the leftover.
        code: "CONFLICT",
        reason: "create-table-referenced",
        describe: leftoverRefusal,
      },
      {
        // A table not keyed as the create's junction stands where it would build one.
        code: "CONFLICT",
        reason: "create-objects-taken",
        describe: leftoverRefusal,
      },
      {
        // A view reads one of the leftover's tables, and dropping or redefining the view is the
        // remedy, not renaming the tables it reads.
        code: "CONFLICT",
        reason: "create-table-viewed",
        describe: leftoverRefusal,
      },
    ],
  },
  // A Schema Builder save writes a migration, so it asks the history checks
  // `nextly migrate` asks first; its refusal carries that command's own text.
  NEXTLY_MIGRATION_HISTORY_REFUSED: {
    cause:
      "A Schema Builder save was refused before it wrote anything, because the migration history `nextly migrate` checks does not hold.",
    from: [
      {
        code: "NEXTLY_MIGRATION_HISTORY_REFUSED",
        describe: error => ({
          what: error.publicMessage,
          why: "A save writes a migration into the folder, and the folder or its ledger is in a state `nextly migrate` refuses: an applied file was edited or removed, or an attempt is unfinished.",
          next: "Settle what the message names, with `nextly migrate:resolve` or by restoring the file, then save again.",
        }),
      },
    ],
  },
  // `nextly repair-columns` stopped by a registry row it cannot compare a table with.
  REGISTRY_ROW_WITHOUT_TABLE: {
    cause:
      "A registry row names no table, so the command could not tell where its entity's columns are.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: REGISTRY_ROW_WITHOUT_TABLE_REASON,
        describe: registryRowParts,
      },
    ],
  },
  REGISTRY_ROW_DIVERGED: {
    cause:
      "A registry row is marked as diverged: its tables were changed and its stored definition was not, so the command could not tell what was last applied.",
    from: [
      {
        code: "CONFIGURATION_ERROR",
        reason: REGISTRY_ROW_DIVERGED_REASON,
        describe: registryRowParts,
      },
    ],
  },
  // A command that would act on the migrations while a Builder save is recorded as left part-way:
  // `nextly migrate` by the database's record, and the commands with no database by the marker.
  BUILDER_SAVE_LEFT_PART_WAY: {
    cause:
      "A Builder save was left part-way, so the command refused: the project's migrations do not describe the database until the save is settled.",
    from: [
      {
        code: "CONFLICT",
        reason: "builder-save-left-part-way",
        describe: savesLeftPartWay,
      },
    ],
  },
  // A Builder save refused over the record of an earlier save of the same entity that cannot be
  // read, whose part-way state cannot be told.
  BUILDER_SAVE_RECORD_UNREADABLE: {
    cause:
      "A Builder save was refused, because the record that an earlier save of the same entity was in progress cannot be read.",
    from: [
      {
        code: "CONFLICT",
        reason: "builder-save-record-unreadable",
        describe: unreadableSaveRecord,
      },
    ],
  },
  // A Builder save refused because an earlier save it would build on was left part-way and is
  // not settled: one its host's settle could not settle, or one whose remaining files have not run.
  BUILDER_SAVE_EARLIER_LEFT: {
    cause:
      "A Builder save was refused, because an earlier Builder save was left part-way and is not settled.",
    from: [
      {
        code: "CONFLICT",
        reason: "builder-save-left-unsettled",
        describe: earlierSaveLeft,
      },
      {
        code: "CONFLICT",
        reason: "builder-save-pending-files",
        describe: earlierSaveLeft,
      },
      // A save of another entity, refused while a save of any entity stands left part-way.
      {
        code: "CONFLICT",
        reason: "builder-save-left-elsewhere",
        describe: earlierSaveLeft,
      },
    ],
  },
  // A write or read of entries refused while a Builder save left part-way on MySQL holds a field
  // it reaches: a change of the save committed without the registry update that follows it.
  BUILDER_SAVE_FIELD_UNSETTLED: {
    cause:
      "A write or read of entries was refused, because a Builder save left part-way changed a field it reaches and is not settled.",
    from: [
      {
        code: "BUILDER_SAVE_FIELD_UNSETTLED",
        describe: fieldUnsettled,
      },
    ],
  },
  NEXTLY_SCHEMA_CONVERSION_UNCONFIRMED: {
    cause:
      "A Schema Builder save would convert a column of a table an earlier version made that the person saving did not confirm.",
    from: [
      {
        code: "NEXTLY_SCHEMA_CONVERSION_UNCONFIRMED",
        describe: error => ({
          what: error.publicMessage,
          why: "The column's type differs from what its field makes now, and a save converts only the columns its review showed.",
          next: "Review the save in the Schema Builder and confirm the conversion, or pass the column in `acknowledgedConversions`.",
        }),
      },
    ],
  },
});
