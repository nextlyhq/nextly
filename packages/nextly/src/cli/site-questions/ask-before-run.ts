/**
 * Asking about a run on a live site before it is sent (`cli/site-questions`), and answering
 * `--yes` for it.
 *
 * In order, before anything is sent to run:
 * 1. a dry run, or a run of an operation that can't write, is never asked about;
 * 2. an agent's run given no `--yes` goes on as before: its pass is the site's to decide, by the
 *    site's own rules;
 * 3. the run's level: the plan's, where the operation offers a dry run and the site answered one
 *    (the site raises it for the input and for what the input names), else the level the input
 *    raises it to here (`levelForRun`, the run path's own). A dry run that fails is said in one
 *    line, and the question is asked on a summary instead: a failed plan is never a yes;
 * 4. the question for that level (`questionFor`); none, and the run goes on;
 * 5. `--yes`, where given, answers it as `yesAnswer` says: a y/N for a person, never the typed
 *    name, and never anything for an agent off its own machine. Refused, nothing is sent;
 * 6. a person's own run that no terminal here can ask (`canPrompt` off: output that isn't a
 *    terminal, CI, `--non-interactive`) is refused with 2: a run on the person's own sign-in is
 *    never sent unasked;
 * 7. otherwise the plan or the summary, then the question, at the terminal. A no ends the run
 *    with 2, and Ctrl-C with 130, as an interrupted run ends; either way nothing is sent.
 *
 * @module cli/site-questions/ask-before-run
 * @experimental
 */
import type {
  OperationDefinition,
  RiskLevel,
} from "../../operations/definition";
import { levelForRun, levelRank } from "../../operations/levels";
import { RUN_EXIT_CODES } from "../../operations/run/request";
import { mayWrite } from "../../operations/start-up-checks";
import type { SiteRunAnswer } from "../door-client/site-run";
import {
  siteRunConfirmationRequired,
  siteRunDeclined,
  yesNotAccepted,
} from "../errors/areas/sites";
import type { CliError } from "../errors/cli-error";
import { toCliError } from "../errors/from-thrown";
import { yesAnswer } from "../render/yes-answers";

import {
  answeredYes,
  asksAtTerminal,
  INTERRUPTED,
  questionFor,
  questionText,
  runByAgent,
  summaryLines,
  type AskFacts,
  type TerminalAnswer,
} from "./index";

/** A plan as a site's door answers a dry run with it. */
export type SitePlan = NonNullable<SiteRunAnswer["plan"]>;

/** What of an operation the question is decided from. */
export type QuestionedOperation = Pick<
  OperationDefinition,
  | "id"
  | "command"
  | "level"
  | "raise"
  | "long"
  | "dryRun"
  | "effects"
  | "content"
  | "permission"
  | "input"
  | "secretInputs"
>;

/** The run asked about: its operation, the saved site, its input, and its flags. */
export interface RunToAsk {
  readonly operation: QuestionedOperation;
  readonly site: { readonly name: string; readonly url: string };
  readonly input: unknown;
  /** `--yes` was given. */
  readonly yes: boolean;
  /** `--dry-run` was given: the run changes nothing, so nothing is asked. */
  readonly dryRun: boolean;
}

/**
 * What asking needs, each part replaceable in a test. Declared as function properties, so each
 * can be handed on alone.
 */
export interface AskDeps {
  /** Who runs the command, and whether this terminal can be asked. */
  readonly facts: AskFacts;
  /** The site's plan for a dry run of this run, or none where it answered without one; throws where the call failed. */
  readonly plan: () => Promise<SitePlan | undefined>;
  /** The plan as text, as the run's own text shows it. */
  readonly planLines: (plan: SitePlan) => readonly string[];
  /** Asks one question at the terminal: the line typed, null for end of input, `INTERRUPTED` for Ctrl-C. */
  readonly answer: (question: string) => Promise<TerminalAnswer>;
  /** Writes one line for the person, on standard error. */
  readonly write: (line: string) => void;
}

/** How asking ended: the run goes on, or it ends here with nothing sent to run. */
export type AskedBeforeRun =
  | { readonly go: true }
  | {
      readonly go: false;
      readonly exitCode: number;
      /** What ended it; none where the person pressed Ctrl-C, which is no failure. */
      readonly error?: CliError;
      /** The person answered no: told apart from a `--yes` refused, which is not their answer. */
      readonly declined: boolean;
      /** The site's plan, where it answered one. */
      readonly plan?: SitePlan;
    };

const GO: AskedBeforeRun = { go: true };

/**
 * The exit code of a run the person stopped with Ctrl-C at its question: the contract's
 * `interrupted` (`SHARED_EXIT_CODES`), 128 + SIGINT, as every prompt the CLI asks ends on Ctrl-C.
 */
export const INTERRUPTED_EXIT_CODE = 130;

/**
 * The level the run's input raises its operation to here, by the run path's own rule
 * (`levelForRun`), with the input read by the operation's schema where it can be. A raise rule
 * that throws, as one reading what only the site holds may, leaves the level unknown: the run is
 * then taken as a change at least, since asking about a run that needed no question costs less
 * than sending one that did.
 */
async function levelHere(
  operation: QuestionedOperation,
  input: unknown
): Promise<RiskLevel> {
  try {
    const read = await operation.input["~standard"].validate(input);
    const value = read.issues === undefined ? read.value : input;
    return levelForRun(operation, { input: value }).level;
  } catch {
    return levelRank(operation.level) > levelRank("change")
      ? operation.level
      : "change";
  }
}

/** The run's level and what is shown before its question: the site's plan, or a summary. */
async function shownRun(
  run: RunToAsk,
  host: string,
  deps: AskDeps
): Promise<{ level: RiskLevel; lines: readonly string[]; plan?: SitePlan }> {
  if (run.operation.dryRun) {
    try {
      const plan = await deps.plan();
      if (plan !== undefined) {
        return { level: plan.level, lines: deps.planLines(plan), plan };
      }
      deps.write(
        `${host} answered the dry run without a plan, so this asks on what the command line has.`
      );
    } catch (error) {
      deps.write(
        `Could not get the plan from ${host} (${toCliError(error).what}), so this asks on what the command line has.`
      );
    }
  }
  return {
    level: await levelHere(run.operation, run.input),
    lines: summaryLines(
      run.operation.command,
      host,
      run.input,
      (run.operation.secretInputs ?? []).map(secret => secret.field)
    ),
  };
}

/**
 * Asks about `run` before it is sent, as the module's steps say, and answers whether it goes on.
 * Never sends the run itself; a dry run is the one call it may make to the site.
 *
 * @experimental
 */
export async function askBeforeRun(
  run: RunToAsk,
  deps: AskDeps
): Promise<AskedBeforeRun> {
  if (run.dryRun || !mayWrite(run.operation)) return GO;
  const atTerminal = asksAtTerminal(deps.facts);
  const byAgent = runByAgent(deps.facts);
  if (byAgent && !run.yes) return GO;
  const host = new URL(run.site.url).host;
  const shown = await shownRun(run, host, deps);
  const question = questionFor(shown.level, run.operation);
  if (question === "none") return GO;
  const withPlan = shown.plan === undefined ? {} : { plan: shown.plan };
  if (run.yes) {
    const verdict = yesAnswer({
      question: question === "typed-name" ? "data-loss" : "routine",
      forAgent: byAgent,
      onThisMachine: false,
    });
    if (verdict.answered) return GO;
    return {
      go: false,
      exitCode: verdict.exitCode,
      error: yesNotAccepted(run.operation.command, run.site.url, verdict.needs),
      declined: false,
      ...withPlan,
    };
  }
  if (!atTerminal) {
    // A person's own run that no terminal here can ask: refused rather than sent unasked.
    return {
      go: false,
      exitCode: RUN_EXIT_CODES.refused,
      error: siteRunConfirmationRequired(
        run.operation.command,
        run.site.name,
        run.site.url,
        question === "typed-name"
      ),
      declined: false,
      ...withPlan,
    };
  }
  for (const line of shown.lines) deps.write(line);
  const answer = await deps.answer(questionText(question, host, run.site.name));
  if (answer === INTERRUPTED) {
    // Ctrl-C is no answer, so not a decline: the run stops as an interrupted run does.
    deps.write(`Stopped. Nothing was sent to run on ${host}.`);
    return {
      go: false,
      exitCode: INTERRUPTED_EXIT_CODE,
      declined: false,
      ...withPlan,
    };
  }
  if (answeredYes(question, answer, run.site.name)) return GO;
  // A no is a run refused before anything changed, as every refusal ends.
  return {
    go: false,
    exitCode: RUN_EXIT_CODES.refused,
    error: siteRunDeclined(
      run.operation.command,
      run.site.name,
      run.site.url,
      question === "typed-name"
    ),
    declined: true,
    ...withPlan,
  };
}
