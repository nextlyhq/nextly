/**
 * Asking a run on this machine its own question before it writes (`localQuestion`), and answering
 * `--yes` for it. The operation only declares the question; the command line's project road
 * (`projectOutcome` in `./cli`) asks it here.
 *
 * In order, for an operation that declares one:
 * 1. a dry run is never asked about: it writes nothing;
 * 2. the question is made of the run's plan, from a dry run of the same input; where the plan
 *    holds nothing to ask about, the run goes on unasked;
 * 3. `--yes` answers it;
 * 4. `--json`, a terminal that can't be asked (`canPrompt` off: output that isn't a terminal, CI,
 *    `--non-interactive`), or a coding agent running the command line: nothing is written, and the
 *    run ends with 2 naming `--yes` (`RUN_CONFIRMATION_REQUIRED`);
 * 5. otherwise the plan, then the question, at the terminal. A no ends the run with 2
 *    (`RUN_DECLINED`, saying what to do instead), and Ctrl-C with 130, as an interrupted run ends;
 *    either way nothing is written.
 *
 * @module operations/run/cli-local-question
 * @experimental
 */
import type { Command } from "commander";

import {
  runConfirmationRequired,
  runDeclined,
} from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import { outputModeOf } from "../../cli/render/output-mode";
import { agentIn } from "../../cli/render/terminal";
import {
  answeredYes,
  asksAtTerminal,
  INTERRUPTED,
  type TerminalAnswer,
} from "../../cli/site-questions/index";
import { answerAtTerminal } from "../../cli/site-questions/terminal-answer";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import type { OperationDefinition, OperationPlan } from "../definition";

import { planLines } from "./cli-outcome";
import { RUN_EXIT_CODES } from "./request";

/** The exit code of a run the person interrupted at its question, as a shell reports Ctrl-C. */
const INTERRUPTED_EXIT_CODE = 130;

/** What decides whether the question can be asked at this terminal. */
export interface LocalAskFacts {
  /** `canPrompt`: standard input and output are terminals, outside CI, without `--non-interactive`. */
  readonly canPrompt: boolean;
  /** The coding agent detected running the command line, or null. */
  readonly localAgent: string | null;
  /** `--json` was given (or the output mode is JSON): the one document is never interrupted to ask. */
  readonly json: boolean;
}

/** What asking needs, each part replaceable in a test. */
export interface LocalAskDeps {
  readonly facts: LocalAskFacts;
  /** Asks one question at the terminal: the line typed, null for end of input, `INTERRUPTED` for Ctrl-C. */
  readonly answer: (question: string) => Promise<TerminalAnswer>;
  /** Writes one line for the person, on standard error. */
  readonly write: (line: string) => void;
}

/** How asking ended: the run goes on, or it ends here with nothing written. */
export type AskedLocally =
  | { readonly go: true }
  | {
      readonly go: false;
      readonly exitCode: number;
      /** What ended it; none where the person pressed Ctrl-C, which is no failure. */
      readonly error?: CliError;
    };

/**
 * Asks `operation`'s own question of the run planned as `plan` (a dry run of the same input), or
 * answers it with `yes`: whether the run goes on to write. Asks nothing of an operation that
 * declares no question, or whose question finds nothing to ask about in the plan.
 */
export async function askBeforeLocalRun(
  operation: Pick<OperationDefinition, "command" | "localQuestion">,
  plan: OperationPlan,
  yes: boolean,
  deps: LocalAskDeps
): Promise<AskedLocally> {
  const asked = operation.localQuestion?.(plan);
  if (asked === undefined || yes) return { go: true };
  const { facts } = deps;
  if (
    facts.json ||
    !asksAtTerminal({
      canPrompt: facts.canPrompt,
      siteAgent: null,
      localAgent: facts.localAgent,
    })
  ) {
    return {
      go: false,
      exitCode: RUN_EXIT_CODES.refused,
      error: runConfirmationRequired(operation.command),
    };
  }
  for (const line of planLines(plan)) deps.write(line);
  const answer = await deps.answer(`${asked.question} [y/N] `);
  if (answer === INTERRUPTED) {
    return { go: false, exitCode: INTERRUPTED_EXIT_CODE };
  }
  if (answeredYes("yes-or-no", answer, "")) return { go: true };
  return {
    go: false,
    exitCode: RUN_EXIT_CODES.refused,
    error: runDeclined(operation.command, asked.ifNo),
  };
}

/**
 * `askBeforeLocalRun` for a run of `operation` from the parsed `command`, at this terminal: its
 * `--yes` and `--json`, whether this terminal can be asked, and whether a coding agent runs the
 * command line. Lines for the person go to standard error, so `--json` stays one document.
 */
export async function askedBeforeProjectRun(
  operation: Pick<OperationDefinition, "command" | "localQuestion">,
  command: Command,
  plan: OperationPlan
): Promise<AskedLocally> {
  const flags = command.optsWithGlobals<{ yes?: boolean; json?: boolean }>();
  return askBeforeLocalRun(operation, plan, flags.yes === true, {
    facts: {
      canPrompt: canPrompt(),
      localAgent: await agentIn(process.env),
      json: outputModeOf(flags, process.env) === "json",
    },
    answer: answerAtTerminal,
    write: line => {
      process.stderr.write(`${line}\n`);
    },
  });
}
