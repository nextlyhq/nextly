/**
 * The error a `nextly` command ends with.
 *
 * A command's failure is read by a person at a terminal, a CI log or an agent, and each needs the
 * same four things: what happened, why, what to run next, and where to read more. The HTTP-facing
 * `NextlyError` carries a public message and a log context instead, so printing one gave an
 * envelope (`[INVALID_INPUT] … | context: {…}`) and no next step. This keeps those four parts
 * apart, under a code of the CLI's own that keeps its meaning once released.
 *
 * It is a `NextlyError`, so code that recognises one (telemetry's classifier, `describeError`)
 * still does, and its `code` is one of the codes in `registry.ts`.
 *
 * @module cli/errors/cli-error
 */

import { NextlyError } from "../../errors/nextly-error";
import type {
  PublicData,
  ValidationPublicData,
} from "../../errors/public-data";

import type { CliErrorCode } from "./registry";

/** One thing wrong with values that were given, by its place in them. */
export type ContentProblem = Pick<
  ValidationPublicData["errors"][number],
  "path" | "code" | "message" | "needs"
>;

/** The parts of an error as the terminal shows them. */
export interface CliErrorParts {
  /** What happened, in one plain sentence. */
  what: string;
  /** The cause, in this run's own terms: the file, the line, the holder, the value. */
  why: string;
  /** The command or action that fixes it. */
  next: string;
  /** Each thing `why` lists as wrong with values that were given, for a program to read. */
  problems?: readonly ContentProblem[];
  /** What a script or an agent acts on, as the error it reads carries it. */
  data?: PublicData;
  /** Internal detail for `--verbose`, never shown without it. */
  context?: Record<string, unknown>;
}

export class CliError extends NextlyError {
  declare readonly code: CliErrorCode;
  readonly what: string;
  readonly why: string;
  readonly next: string;
  readonly problems: readonly ContentProblem[] | undefined;

  constructor(code: CliErrorCode, parts: CliErrorParts, cause?: Error) {
    super({
      code,
      publicMessage: parts.what,
      publicData: parts.data,
      logContext: parts.context,
      cause,
    });
    this.name = "CliError";
    this.what = parts.what;
    this.why = parts.why;
    this.next = parts.next;
    this.problems = parts.problems;
  }
}
