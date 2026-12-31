/**
 * `nextly plan run <file|->`: several commands sent to a saved site as one plan, so a run that
 * needs a person's approval asks once for all of them, rather than once per command.
 *
 * The plan is a JSON array of commands, each `{ "command": "<words>", "data": { ... } }`, the
 * words as typed after `nextly` and the data as `--data` takes it, read from the file named or
 * from standard input (`-`). Before anything is sent for the plan, in this order:
 *
 * 1. a saved site, named by `--site` or `NEXTLY_SITE`: on this machine nothing waits for
 *    approval, so a plan there is refused (exit 2);
 * 2. the plan read within the door's body limit, stopping at the limit (standard input too), and
 *    parsed: not JSON, not a list of commands, or fewer than two, is refused naming what (exit 1);
 * 3. the site's discovery document (`reachSiteChecked`): a site that states no limit for plans
 *    takes none; more commands than it states, a command it does not run (refused with the
 *    nearest it does, naming its place), or a body past its limit is refused, before any
 *    credential is read or any call made for the plan;
 * 4. the target line, as every run on a site prints it;
 * 5. a person's own run of a plan that would run at once, rather than wait for the page, is asked
 *    about once at their terminal, the most any of its commands would ask alone (`questionFor`):
 *    y/N, or the site's name where any of its changes removes content or media; `--yes` answers
 *    the y/N alone, and a person nobody can ask here is refused. An agent's plan is the site's to
 *    decide.
 *
 * Then one call sends the plan. Held for approval: exit 5, with the one request's summary, link
 * and QR code, followed in a person's own terminal as a held run is (`cli/approval-wait`). Ran:
 * each command's result, and the exit code of the one that stopped it. `--dry-run` prints each
 * command's plan, the combined summary and what a run would do. `--json` writes the door's answer
 * in the command line's one document.
 *
 * @module cli/commands/plan-run
 * @experimental
 */
import { readFile, stat } from "node:fs/promises";

import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";
import { z } from "zod";

import {
  COMMAND_DOOR_LIMITS,
  PLAN_OPERATIONS,
  type DiscoveryDocument,
} from "../../api/command-door/discovery/document";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { RUN_EXIT_CODES } from "../../operations/run/request";
import { getCoreVersion } from "../../plugins/core-version";
import { followsHeldRun, heldLines } from "../approval-wait";
import {
  followHeldRun,
  type FollowedRun,
} from "../approval-wait/follow-on-site";
import {
  planBodyBytes,
  plannedRefusalText,
  runPlanOnSite,
  stoppedPlanError,
  type PlanOperation,
  type SitePlanAnswer,
} from "../door-client/plan-on-site";
import {
  planCommandUnknown,
  planNeedsSite,
  planNotValid,
  planSizeRefused,
  plansNotOffered,
  planTooLarge,
  planUnreadable,
} from "../door-client/plan-refusals";
import {
  liveLine,
  personTokenFor,
  reachSiteChecked,
  realSiteDoorDeps,
  savedEnvironmentNotice,
  siteRefusalExitCode,
  type DiscoveryCheck,
  type ReachedSite,
} from "../door-client/site-run";
import { runTargetOf } from "../door-client/target";
import { DRY_RUN_DONE } from "../dry-run";
import { announceStart, runLineInColor } from "../environment";
import {
  siteRunConfirmationRequired,
  siteRunDeclined,
  yesNotAccepted,
} from "../errors/areas/sites";
import { CliError } from "../errors/cli-error";
import { reportCliError } from "../errors/report";
import type {
  DocumentActor,
  DocumentTarget,
  RunOutcome,
} from "../render/json-document";
import { nearestNames } from "../render/nearest-names";
import { outputModeOf } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { agentIn } from "../render/terminal";
import { startedLines } from "../render/wait";
import { yesAnswer } from "../render/yes-answers";
import {
  answeredYes,
  asksAtTerminal,
  INTERRUPTED,
  questionFor,
  questionText,
  runByAgent,
  type AskFacts,
  type QuestionedDeclaration,
  type SiteQuestion,
  type TerminalAnswer,
} from "../site-questions";
import { answerAtTerminal } from "../site-questions/terminal-answer";
import { exitRun } from "../usage-data/exit";

import { withoutControls, type SiteFetch } from "./login-site";

/** The command's words, as its messages and its document name it. */
const PLAN_RUN_WORDS = ["plan", "run"] as const;

/** The command's JSON document: `nextly.plan.run/1`. */
const PLAN_RUN_DOCUMENT = { id: "plan.run", version: 1 } as const;

/** The exit code of a run the person stopped with Ctrl-C at its question: 128 + SIGINT. */
const INTERRUPTED_EXIT_CODE = 130;

/** A plan file: a list of commands, each its words and the data `--data` would take. */
const PlanFileSchema = z
  .array(
    z
      .object({
        command: z.string().trim().min(1).max(500),
        data: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
  )
  .max(1000);

/** One command of a plan file, as read. */
type PlanFileCommand = z.output<typeof PlanFileSchema>[number];

/** What `nextly plan run` was given, as Commander parsed it. */
interface PlanRunFlags {
  readonly dryRun?: boolean;
  readonly yes?: boolean;
  readonly wait?: boolean;
  readonly json?: boolean;
}

/** A plan held as one approval request, as the door answered it. */
type HeldPlanAnswer = Extract<SitePlanAnswer, { status: "held" }>;

/**
 * What the run's document carries as its result: the door's answer, but for a held plan's
 * request, which the document carries as its `approval`.
 *
 * @experimental
 */
export type PlanRunResult =
  | Omit<HeldPlanAnswer, "approval">
  | Exclude<SitePlanAnswer, { status: "held" }>;

/** A plan's text, read within the limit; or that it was longer; or why it could not be read. */
type ReadPlan =
  | { readonly text: string }
  | { readonly tooLarge: true }
  | { readonly unreadable: string };

/**
 * What a run of `plan run` reaches, each part replaceable in a test.
 *
 * @experimental
 */
export interface PlanRunDeps {
  /** The plan's text from `source`, a file's path or `-` for standard input, within `limit` bytes. */
  read(source: string, limit: number): Promise<ReadPlan>;
  /** The saved site `name`, reached once `check` passes on its discovery document. */
  reach(name: string, check: DiscoveryCheck): Promise<ReachedSite>;
  readonly fetch: SiteFetch;
  /** Who runs the plan, and whether this terminal can be asked. */
  facts(site: ReachedSite): Promise<AskFacts>;
  /** Asks one question at the terminal. */
  answer(question: string): Promise<TerminalAnswer>;
  /** Writes one line for the person, on standard error. */
  write(line: string): void;
  /** Whether a held plan's request is followed here, in a person's own terminal. */
  follows(site: ReachedSite): Promise<boolean>;
  /** Follows the held plan's request until it is decided, printing `before` first. */
  follow(
    site: ReachedSite,
    approval: HeldPlanAnswer["approval"],
    before: readonly string[]
  ): Promise<FollowedRun>;
}

/** Reads standard input to its end, or stops once it passes `limit` bytes. */
async function readStandardInput(limit: number): Promise<ReadPlan> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    // Stopped at the limit: a plan the door would refuse is never read whole.
    if (size > limit) return { tooLarge: true };
    chunks.push(bytes);
  }
  return { text: Buffer.concat(chunks).toString("utf8") };
}

/**
 * Reads the plan from `source`, a file or `-`, never more than `limit` bytes of it.
 *
 * @experimental
 */
export async function readPlan(
  source: string,
  limit: number
): Promise<ReadPlan> {
  try {
    if (source === "-") return await readStandardInput(limit);
    const found = await stat(source);
    if (!found.isFile()) return { unreadable: "it is not a file" };
    // Measured before it is read, so a file too large is never read whole.
    if (found.size > limit) return { tooLarge: true };
    const text = await readFile(source, "utf8");
    return Buffer.byteLength(text) > limit ? { tooLarge: true } : { text };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      unreadable: code === "ENOENT" ? "no such file" : "it could not be read",
    };
  }
}

/** The commands of the plan in `text`, or the refusal naming what is wrong with it. */
function commandsOf(
  text: string,
  source: string
): readonly PlanFileCommand[] | CliError {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return planNotValid(source, "it is not JSON");
  }
  const parsed = PlanFileSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const [place, ...rest] = issue?.path ?? [];
    const where =
      typeof place === "number"
        ? `command ${place + 1}${rest.length > 0 ? ` (${rest.map(String).join(".")})` : ""}`
        : "the plan";
    return planNotValid(source, `${where}: ${issue?.message ?? "not valid"}`);
  }
  if (parsed.data.length < PLAN_OPERATIONS.least) {
    return planSizeRefused(
      parsed.data.length,
      PLAN_OPERATIONS.least,
      COMMAND_DOOR_LIMITS.planOperations
    );
  }
  return parsed.data;
}

/** A command's words as typed, with a leading `nextly` left out. */
function wordsOf(command: string): string[] {
  const words = command.split(/\s+/);
  return words[0] === "nextly" ? words.slice(1) : words;
}

/**
 * The plan's commands as the site's operations, by the command words its discovery document
 * lists, or the refusal of the first it does not run, naming its place and the nearest it does.
 */
function operationsOf(
  commands: readonly PlanFileCommand[],
  discovery: DiscoveryDocument,
  url: string
): PlanOperation[] {
  const offered = new Map(
    discovery.operations.map(op => [op.command.join(" "), op.id])
  );
  return commands.map((command, index) => {
    const words = wordsOf(command.command);
    const id = offered.get(words.join(" "));
    if (id === undefined) {
      throw planCommandUnknown(
        index + 1,
        words.join(" "),
        url,
        nearestNames(words.join(" "), [...offered.keys()])
      );
    }
    return {
      operation: id,
      words,
      ...(command.data === undefined ? {} : { input: command.data }),
    };
  });
}

/**
 * What a plan of `commands` checks of the site's discovery document before anything else is asked
 * of it (step 3), handing the operations it resolved to `resolved`.
 */
function planCheck(
  commands: readonly PlanFileCommand[],
  source: string,
  seen: {
    readonly resolved: (operations: PlanOperation[]) => void;
    /** Handed the refusal of a command the site does not run, before it is thrown. */
    readonly unknown: (refusal: CliError) => void;
  }
): DiscoveryCheck {
  return (discovery, saved) => {
    const most = discovery.limits.planOperations;
    if (most === undefined) throw plansNotOffered(saved.url, getCoreVersion());
    if (commands.length > most) {
      throw planSizeRefused(commands.length, PLAN_OPERATIONS.least, most);
    }
    let operations: PlanOperation[];
    try {
      operations = operationsOf(commands, discovery, saved.url);
    } catch (refusal) {
      if (refusal instanceof CliError) seen.unknown(refusal);
      throw refusal;
    }
    // The larger of the two bodies sent, the dry run's, is the one measured.
    const bytes = planBodyBytes(operations, true);
    if (bytes > discovery.limits.requestBytes) {
      throw planTooLarge(source, bytes, discovery.limits.requestBytes);
    }
    seen.resolved(operations);
  };
}

/** One operation of a plan, as the site's dry run of it answers. */
type PlannedOperation = Extract<
  SitePlanAnswer,
  { status: "planned" }
>["items"][number];

/**
 * What an operation of a plan is asked about as, where the site left out what it declares, or the
 * effects of its plan: one that removes content, so the question that asks most.
 */
const UNDECLARED = {
  content: "write",
  permission: { kind: "undeclared" },
} as const satisfies Omit<QuestionedDeclaration, "effects">;

/** How much each question asks, so a plan asks the most any of its operations asks. */
const QUESTION_RANK: Readonly<Record<SiteQuestion, number>> = {
  none: 0,
  "yes-or-no": 1,
  "typed-name": 2,
};

/**
 * The question a person's own plan asks before it is sent: the most that any of its operations
 * would ask on its own, each by the one rule a single run is asked by (`questionFor`), at the
 * level the site's dry run planned it at and from what the site states that operation declares
 * (the command line holds no declaration of an operation only the site lists).
 */
function planQuestion(items: readonly PlannedOperation[]): SiteQuestion {
  return items
    .map(item =>
      questionFor(item.plan.level, {
        ...(item.declared ?? UNDECLARED),
        effects: { destroys: item.plan.effects?.destroys ?? true },
      })
    )
    .reduce<SiteQuestion>(
      (most, each) => (QUESTION_RANK[each] > QUESTION_RANK[most] ? each : most),
      "none"
    );
}

/** Each command of a plan as a person reads it: its place, its words, its level and its steps. */
function itemLines(
  items: Extract<SitePlanAnswer, { status: "planned" | "held" }>["items"],
  operations: readonly PlanOperation[]
): string[] {
  return items.flatMap((item, index) => [
    `${index + 1}. nextly ${(operations[index]?.words ?? [item.operation]).join(" ")} · level ${item.plan.level}`,
    ...item.plan.steps.map(step => `   - ${step}`),
  ]);
}

/** How asking before a plan is sent ended: it goes on, or it ends here with nothing sent. */
type Asked =
  | { readonly go: true }
  | {
      readonly go: false;
      readonly exitCode: number;
      readonly error?: CliError;
      readonly declined: boolean;
    };

const GO: Asked = { go: true };

/**
 * Asks about the plan before it is sent (step 5): only a person's own run of a plan that would run
 * at once, and whose changes ask a question. A held plan is asked on the approval page, and a
 * refused one is the site's to refuse.
 */
async function askedBeforeSending(
  site: ReachedSite,
  operations: readonly PlanOperation[],
  flags: PlanRunFlags,
  deps: PlanRunDeps
): Promise<Asked> {
  if (flags.dryRun === true) return GO;
  const facts = await deps.facts(site);
  const byAgent = runByAgent(facts);
  if (byAgent && flags.yes !== true) return GO;
  const planned = await runPlanOnSite(
    site,
    { operations, dryRun: true },
    deps.fetch
  );
  if (planned.status !== "planned" || planned.wouldBe !== "run") return GO;
  const question = planQuestion(planned.items);
  if (question === "none") return GO;
  const { name, url } = site.saved;
  const typedName = question === "typed-name";
  if (flags.yes === true) {
    const verdict = yesAnswer({
      question: typedName ? "data-loss" : "routine",
      forAgent: byAgent,
      onThisMachine: false,
    });
    if (verdict.answered) return GO;
    return {
      go: false,
      exitCode: verdict.exitCode,
      error: yesNotAccepted(PLAN_RUN_WORDS, url, verdict.needs),
      declined: false,
    };
  }
  if (!asksAtTerminal(facts)) {
    // A person's own plan that no terminal here can ask: refused rather than sent unasked.
    return {
      go: false,
      exitCode: RUN_EXIT_CODES.refused,
      error: siteRunConfirmationRequired(PLAN_RUN_WORDS, name, url, typedName),
      declined: false,
    };
  }
  const host = new URL(url).host;
  for (const line of itemLines(planned.items, operations)) deps.write(line);
  const answer = await deps.answer(questionText(question, host, name));
  if (answer === INTERRUPTED) {
    deps.write(`Stopped. Nothing was sent to run on ${host}.`);
    return { go: false, exitCode: INTERRUPTED_EXIT_CODE, declined: false };
  }
  if (answeredYes(question, answer, name)) return GO;
  return {
    go: false,
    exitCode: RUN_EXIT_CODES.refused,
    error: siteRunDeclined(PLAN_RUN_WORDS, name, url, typedName),
    declined: true,
  };
}

/** A run that ends before anything is sent for the plan. */
function endedEarly(
  exitCode: number,
  error: unknown,
  target: DocumentTarget
): RunOutcome<PlanRunResult> {
  return { exitCode, result: null, errors: [error], target };
}

/**
 * The exit code a plan the door answered ends with: the door's, but for a plan that stopped after
 * at least one of its commands ran, which ends with 1, a failure part-way, whatever stopped it, so
 * a caller never takes changes made for a refusal before anything changed (2).
 */
function answeredExitCode(answer: SitePlanAnswer): number {
  return answer.status === "stopped" && answer.results.length > 1
    ? RUN_EXIT_CODES.failed
    : answer.exitCode;
}

/** The outcome of a plan the door answered, followed here where it was held for a person. */
async function answeredOutcome(
  site: ReachedSite,
  answer: SitePlanAnswer,
  operations: readonly PlanOperation[],
  deps: PlanRunDeps,
  reached: Pick<
    RunOutcome<PlanRunResult>,
    "target" | "actor" | "environment" | "held"
  >
): Promise<RunOutcome<PlanRunResult>> {
  if (answer.status !== "held") {
    // A plan that stopped ends with the stopping command's own error, naming its place.
    const stopped = stoppedPlanError(site.saved, answer, operations);
    return {
      exitCode: answeredExitCode(answer),
      result: answer,
      errors: stopped === undefined ? [] : [stopped],
      ...reached,
    };
  }
  const { approval, ...result } = answer;
  if (!(await deps.follows(site))) {
    return {
      exitCode: answer.exitCode,
      result,
      approval: { ...approval },
      ...reached,
    };
  }
  const followed = await deps.follow(
    site,
    approval,
    itemLines(answer.items, operations)
  );
  return {
    exitCode: followed.exitCode,
    result,
    errors: [...followed.errors],
    approval: { ...approval, state: followed.state },
    ...reached,
  };
}

/**
 * Runs the plan from `source` on the site `command` names, by the steps above, and answers how it
 * ended. Never throws: a refusal ends the run with 2 where something named must be fixed or
 * allowed first, and anything else with 1. `operationsSeen` is handed the plan's operations once
 * they are resolved, for its text.
 *
 * @experimental
 */
export async function planRunOutcome(
  source: string,
  command: Command,
  deps: PlanRunDeps,
  operationsSeen: (operations: readonly PlanOperation[]) => void = () => {}
): Promise<RunOutcome<PlanRunResult>> {
  const where = runTargetOf(command);
  if (where.kind === "local") {
    return endedEarly(RUN_EXIT_CODES.refused, planNeedsSite(), {
      door: "local",
    });
  }
  const flags = command.opts<PlanRunFlags>();
  // Every saved site is reached as a live one.
  const target: DocumentTarget = {
    door: "site",
    site: { name: where.name, role: "live" },
  };
  const read = await deps.read(source, COMMAND_DOOR_LIMITS.requestBytes);
  if ("unreadable" in read) {
    return endedEarly(
      RUN_EXIT_CODES.invalid,
      planUnreadable(source, read.unreadable),
      target
    );
  }
  if ("tooLarge" in read) {
    return endedEarly(
      RUN_EXIT_CODES.invalid,
      planTooLarge(source, null, COMMAND_DOOR_LIMITS.requestBytes),
      target
    );
  }
  const commands = commandsOf(read.text, source);
  if (commands instanceof CliError) {
    return endedEarly(RUN_EXIT_CODES.invalid, commands, target);
  }
  let actor: DocumentActor = { person: null };
  let state: Pick<RunOutcome<PlanRunResult>, "environment" | "held"> = {};
  // The refusal of a command the site does not run, which ends the plan as one with no site does.
  let unknown: CliError | undefined;
  try {
    let operations: PlanOperation[] = [];
    const site = await deps.reach(
      where.name,
      planCheck(commands, source, {
        resolved: seen => {
          operations = seen;
        },
        unknown: refusal => {
          unknown = refusal;
        },
      })
    );
    operationsSeen(operations);
    actor = {
      person: site.caller.person,
      ...(site.caller.agent === null ? {} : { agent: site.caller.agent }),
    };
    state = { environment: site.report.environment, held: site.report.held };
    // Before anything is sent for the plan, on standard error, so `--json` stays one document.
    announceStart(liveLine(site, runLineInColor()));
    for (const line of savedEnvironmentNotice(site)) announceStart(line);
    const reached = { target, actor, ...state };
    const asked = await askedBeforeSending(site, operations, flags, deps);
    if (!asked.go) {
      return {
        exitCode: asked.exitCode,
        result: null,
        errors: asked.error === undefined ? [] : [asked.error],
        declined: asked.declined,
        ...reached,
      };
    }
    const answer = await runPlanOnSite(
      site,
      { operations, dryRun: flags.dryRun === true },
      deps.fetch
    );
    return await answeredOutcome(site, answer, operations, deps, reached);
  } catch (error) {
    return {
      // Refused before anything was sent, naming the command to fix: 2, as a plan with no site.
      exitCode:
        error === unknown ? RUN_EXIT_CODES.refused : siteRefusalExitCode(error),
      result: null,
      errors: [error],
      target,
      actor,
      ...state,
    };
  }
}

/** A dry run's text: each command's plan, the combined summary, and what a run would do. */
function plannedText(
  answer: Extract<SitePlanAnswer, { status: "planned" }>,
  operations: readonly PlanOperation[]
): string[] {
  const would =
    answer.error !== undefined
      ? plannedRefusalText(answer.error, operations)
      : answer.wouldBe === "held"
        ? "It would wait for one approval on the site's approval page."
        : "It would run now.";
  return [
    DRY_RUN_DONE,
    ...(answer.summary === null ? [] : [`Plan: ${answer.summary.title}`]),
    ...itemLines(answer.items, operations),
    would,
  ];
}

/**
 * A plan that ran: each command's result, then how many ran, or where it stopped. A command that
 * started a background run is followed by its ID and how to check and cancel it on `site`, as a
 * single run that started one says it, set in under the command.
 */
function ranText(
  answer: Extract<SitePlanAnswer, { status: "done" | "stopped" }>,
  operations: readonly PlanOperation[],
  site: string | undefined
): string[] {
  const lines = answer.results.flatMap((result, index) => {
    const words = (operations[index]?.words ?? [result.operation]).join(" ");
    const why = result.error === undefined ? "" : `: ${result.error.message}`;
    return [
      `${index + 1}. nextly ${words}: ${result.status}${why}`,
      ...(result.job === undefined
        ? []
        : startedLines(result.job, site).map(line => `   ${line}`)),
    ];
  });
  const ran = answer.results.filter(
    result => result.status === "done" || result.status === "started"
  ).length;
  return [
    ...lines,
    answer.status === "done"
      ? `Ran ${ran} commands.`
      : `Stopped after ${ran} of ${operations.length} commands ran.`,
  ];
}

/**
 * The text of a plan's outcome: its errors on standard error in the CLI's error shape; then the
 * held plan's request, a dry run's plans and what a run would do, or each command's result.
 *
 * @experimental
 */
export function planRunText(
  outcome: RunOutcome<PlanRunResult>,
  operations: readonly PlanOperation[],
  verbose: boolean
): string[] {
  for (const error of outcome.errors ?? []) {
    reportCliError(error, { verbose, noColor: true });
  }
  const answer = outcome.result;
  if (outcome.approval !== undefined) {
    // Followed until it was decided: what it ended as was written as it happened.
    if (outcome.approval.state !== "waiting") return [];
    const items = answer?.status === "held" ? answer.items : [];
    return [...heldLines(outcome.approval), ...itemLines(items, operations)];
  }
  if (answer === null || answer.status === "held") return [];
  return answer.status === "planned"
    ? plannedText(answer, operations)
    : ranText(answer, operations, outcome.target?.site?.name);
}

/** The outside world as a real run meets it, for the project in `projectFolder`. */
function realPlanRunDeps(
  projectFolder: string,
  flags: PlanRunFlags
): PlanRunDeps {
  const door = realSiteDoorDeps(projectFolder);
  const write = (line: string) => {
    process.stderr.write(`${withoutControls(line)}\n`);
  };
  return {
    read: readPlan,
    reach: (name, check) => reachSiteChecked(name, door, check),
    fetch: door.fetch,
    facts: async site => ({
      canPrompt: canPrompt(),
      siteAgent: site.caller.agent,
      localAgent: await agentIn(process.env),
    }),
    answer: answerAtTerminal,
    write,
    follows: async site =>
      followsHeldRun({
        stdinIsTerminal: process.stdin.isTTY === true,
        stdoutIsTerminal: process.stdout.isTTY === true,
        outputMode: outputModeOf(flags, process.env),
        wait: flags.wait !== false,
        ci: detectIsCi(process.env),
        siteAgent: site.caller.agent,
        localAgent: await agentIn(process.env),
      }),
    follow: (site, approval, before) =>
      followHeldRun(site, approval, before, {
        fetch: door.fetch,
        // The person's own sign-in for each read, renewed when due: a request waits up to an
        // hour, longer than an access token lasts.
        token: () => personTokenFor(site.saved, door),
        write,
      }),
  };
}

/** Resolves once everything written to standard output so far has been handed on. */
function standardOutputWritten(): Promise<void> {
  return new Promise(resolve => {
    process.stdout.write("", () => resolve());
  });
}

/**
 * Runs `run` and writes its outcome in `mode`, answering the exit code to end with: the one JSON
 * document under `--json` (`nextly.plan.run/1`), the plan's text otherwise, in no color and with
 * every control character a space, since most of it is the site's.
 *
 * @experimental
 */
export function renderPlanRun(args: {
  mode: "text" | "json";
  run: () => Promise<RunOutcome<PlanRunResult>>;
  /** The plan's operations, once the run resolved them. */
  operations: () => readonly PlanOperation[];
  verbose: boolean;
}): Promise<number> {
  return runRendered<PlanRunResult>({
    operation: PLAN_RUN_DOCUMENT,
    command: PLAN_RUN_WORDS,
    mode: args.mode,
    run: args.run,
    renderText: outcome => {
      const lines = planRunText(outcome, args.operations(), args.verbose);
      if (lines.length > 0) {
        process.stdout.write(
          `${lines.map(line => withoutControls(line)).join("\n")}\n`
        );
      }
    },
  });
}

/**
 * The action of `nextly plan run <file|->`.
 *
 * @experimental
 */
export async function planRunAction(
  source: string,
  _options: unknown,
  command: Command
): Promise<void> {
  const flags = command.opts<PlanRunFlags>();
  const globals = command.optsWithGlobals<{
    cwd?: string;
    verbose?: boolean;
  }>();
  let operations: readonly PlanOperation[] = [];
  const exitCode = await renderPlanRun({
    mode: outputModeOf(flags, process.env),
    run: () =>
      planRunOutcome(
        source,
        command,
        realPlanRunDeps(globals.cwd ?? process.cwd(), flags),
        seen => {
          operations = seen;
        }
      ),
    operations: () => operations,
    verbose: globals.verbose === true,
  });
  await standardOutputWritten();
  await exitRun(exitCode);
}
