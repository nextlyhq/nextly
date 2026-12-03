/**
 * The one JSON document a run writes under `--json`.
 *
 * Every command's document has the same envelope: the result's shape and its version, the command
 * and Nextly's version, the operation, whether the run succeeded and its exit code, where it ran
 * and as whom, its result, its plan, approval, background job and page where it has them, and its
 * errors and warnings in the CLI's error shape. Every key is always present, an absent fact null,
 * so a reader never has to tell a missing key from a renamed one. A field is never removed or
 * given a new meaning without a new version of the result's shape.
 *
 * @module cli/render/json-document
 * @experimental
 */
import type { OperationDefinition } from "../../operations/definition";
import { getCoreVersion } from "../../plugins/core-version";
import { toCliError } from "../errors/from-thrown";
import { cliErrorDocsUrl } from "../errors/registry";

/** An error or a warning, in the CLI's error shape. */
export interface DocumentProblem {
  code: string;
  /** What happened, in one plain sentence. */
  message: string;
  cause: string | null;
  next: string | null;
  docs: string | null;
}

/** A list's page, as the JSON document's `page` carries it: for lists only, null otherwise. */
export interface ListPage {
  /** How many items the whole list holds, where the reader may know; null where it is not counted. */
  total: number | null;
  /** The most a page holds. */
  limit: number;
  /** The cursor to pass as `--after` for the next page; null on the last page. */
  next: string | null;
  /** Whether the byte cap ended this page before `limit` items. */
  truncated: boolean;
}

/**
 * What a run reports, for its document and its text: its exit code and result, then what it has
 * of the rest. Errors and warnings are what was thrown or raised, read into the error shape here.
 */
export interface RunOutcome<Result> {
  exitCode: number;
  result: Result | null;
  errors?: readonly unknown[];
  warnings?: readonly unknown[];
  target?: unknown;
  actor?: unknown;
  plan?: unknown;
  approval?: unknown;
  job?: unknown;
  page?: ListPage;
}

export interface JsonDocument<Result> {
  /** `nextly.<operation id>/<version>`: the result's shape and its version. */
  schema: string;
  /** The command words as typed, the new ones when an old name was used. */
  command: string;
  nextlyVersion: string;
  /** The operation's ID. */
  operation: string;
  /** Whether the run ended 0: a check's findings and a wait for approval are not ok. */
  ok: boolean;
  /** The process's own exit code. */
  exitCode: number;
  target: unknown;
  actor: unknown;
  result: Result | null;
  plan: unknown;
  approval: unknown;
  job: unknown;
  page: ListPage | null;
  errors: DocumentProblem[];
  warnings: DocumentProblem[];
}

/** The name and version of an operation's result shape. */
export function documentSchemaOf(
  operation: Pick<OperationDefinition, "id" | "version">
): string {
  return `nextly.${operation.id}/${operation.version}`;
}

/**
 * Anything thrown, in the CLI's error shape: read as the CLI reads it for the terminal
 * (`toCliError`), so a document and the text name the same code, cause, next action and page.
 * Only the parts a person is shown; the internal context `--verbose` prints is never in it.
 */
export function documentProblemOf(error: unknown): DocumentProblem {
  const cliError = toCliError(error);
  return {
    code: cliError.code,
    message: cliError.what,
    cause: cliError.why.length > 0 ? cliError.why : null,
    next: cliError.next.length > 0 ? cliError.next : null,
    docs: cliErrorDocsUrl(cliError.code),
  };
}

/** The document of a run of `operation`, typed as `command`, that ended with `outcome`. */
export function documentOf<Result>(args: {
  operation: Pick<OperationDefinition, "id" | "version">;
  command: readonly string[];
  outcome: RunOutcome<Result>;
}): JsonDocument<Result> {
  const { operation, command, outcome } = args;
  return {
    schema: documentSchemaOf(operation),
    command: command.join(" "),
    nextlyVersion: getCoreVersion(),
    operation: operation.id,
    ok: outcome.exitCode === 0,
    exitCode: outcome.exitCode,
    target: outcome.target ?? null,
    actor: outcome.actor ?? null,
    result: outcome.result,
    plan: outcome.plan ?? null,
    approval: outcome.approval ?? null,
    job: outcome.job ?? null,
    page: outcome.page ?? null,
    errors: (outcome.errors ?? []).map(documentProblemOf),
    warnings: (outcome.warnings ?? []).map(documentProblemOf),
  };
}
