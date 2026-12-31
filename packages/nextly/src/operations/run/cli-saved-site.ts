/**
 * A built command's run on a saved site, through its command door: who it acts as there, the
 * question a person's change is asked, and the wait for an approval. Nothing of this machine's
 * database is reached. `./cli` imports it only for a run that names a site.
 *
 * @module operations/run/cli-saved-site
 * @experimental
 */
import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";

import { followsHeldRun, operationItemText } from "../../cli/approval-wait";
import { followHeldRun } from "../../cli/approval-wait/follow-on-site";
import { type SiteFetch, withoutControls } from "../../cli/commands/login-site";
import {
  liveLine,
  personTokenFor,
  type ReachedSite,
  reachSite,
  realSiteDoorDeps,
  runOnSite,
  savedEnvironmentNotice,
  type SiteDoorDeps,
  siteRefusalExitCode,
  type SiteReport,
  type SiteRunAnswer,
} from "../../cli/door-client/site-run";
import { announceStart, runLineInColor } from "../../cli/environment";
import {
  operationDoorRefused,
  productionDatabaseOnSite,
} from "../../cli/errors/areas/operations";
import { commandInput } from "../../cli/render/input-flags";
import type {
  DocumentActor,
  DocumentApproval,
  DocumentTarget,
  RunOutcome,
} from "../../cli/render/json-document";
import { outputModeOf } from "../../cli/render/output-mode";
import { agentIn } from "../../cli/render/terminal";
import {
  askBeforeRun,
  type AskDeps,
  type AskedBeforeRun,
} from "../../cli/site-questions/ask-before-run";
import { answerAtTerminal } from "../../cli/site-questions/terminal-answer";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import type { OperationDefinition } from "../definition";
import { commandLineDoors } from "../doors";

import {
  documentJobOf,
  documentPlanOf,
  endedEarly,
  hasResult,
  planLines,
  type ShownPlan,
} from "./cli-outcome";
import { RUN_EXIT_CODES } from "./request";

/**
 * Whether a run held on `site` is followed here (`followsHeldRun`), from this process's terminal,
 * output mode, CI and agent, and the agent the site names the run's credential for.
 */
async function followsHere(
  command: Command,
  site: ReachedSite
): Promise<boolean> {
  const opts = command.opts<{ json?: boolean; wait?: boolean }>();
  return followsHeldRun({
    stdinIsTerminal: process.stdin.isTTY === true,
    stdoutIsTerminal: process.stdout.isTTY === true,
    outputMode: outputModeOf(opts, process.env),
    wait: opts.wait !== false,
    ci: detectIsCi(process.env),
    siteAgent: site.caller.agent,
    localAgent: await agentIn(process.env),
  });
}

/**
 * How a run on a saved site ends with its approval request: as the door answered, or, for a run
 * held for a person's approval in their own terminal (`followsHere`), as the request ended once it was
 * followed here (`cli/approval-wait`).
 */
async function heldEnding(
  command: Command,
  operation: Pick<OperationDefinition, "id" | "output" | "text">,
  site: ReachedSite,
  answer: SiteRunAnswer,
  deps: SiteDoorDeps
): Promise<{
  exitCode: number;
  errors: unknown[];
  approval?: DocumentApproval;
}> {
  if (answer.approval === undefined || !(await followsHere(command, site))) {
    return {
      exitCode: answer.exitCode,
      errors: [],
      ...(answer.approval === undefined
        ? {}
        : { approval: { ...answer.approval } }),
    };
  }
  const followed = await followHeldRun(
    site,
    answer.approval,
    answer.plan === undefined ? [] : planLines(answer.plan),
    {
      fetch: deps.fetch,
      // The person's own sign-in for each read, renewed when due, since a request can wait
      // longer than an access token lasts.
      token: () => personTokenFor(site.saved, deps),
      // On standard error, so `--json` stays one document, and whatever `--quiet` says: the
      // person waiting needs the page. In no color and with no control character, as everything
      // a site sends is written.
      write: line => {
        process.stderr.write(`${withoutControls(line)}\n`);
      },
      // The request holds the one run this command asked for, so its result reads in this
      // operation's own words, as a run that went ahead here does.
      itemText: operationItemText(operation),
    }
  );
  return {
    exitCode: followed.exitCode,
    errors: [...followed.errors],
    approval: { ...answer.approval, state: followed.state },
  };
}

/**
 * What asking about a run of `operation` with `input` on `site` needs (`cli/site-questions`):
 * whether this terminal can be asked and who runs the command, the site's plan from a dry run
 * through its door, and the person's terminal, every line written made safe to print.
 */
async function questionDeps(
  site: ReachedSite,
  operation: Pick<OperationDefinition, "id">,
  input: unknown,
  fetch: SiteFetch
): Promise<AskDeps> {
  return {
    facts: {
      canPrompt: canPrompt(),
      siteAgent: site.caller.agent,
      localAgent: await agentIn(process.env),
    },
    plan: async () =>
      (
        await runOnSite(
          site,
          { operation: operation.id, input, dryRun: true },
          fetch
        )
      ).plan,
    planLines,
    answer: answerAtTerminal,
    // On standard error, so `--json` stays one document; with no control character, since a
    // plan's lines are the site's text.
    write: line => {
      process.stderr.write(`${withoutControls(line)}\n`);
    },
  };
}

/**
 * The outcome of a run on a saved site that ended at its question (`cli/site-questions`), with
 * nothing sent to run: the document says whether the person declined it, and carries the plan
 * they were shown, beside what `reached` says of the site and who the run acted as.
 */
function notSentOutcome(
  asked: Extract<AskedBeforeRun, { go: false }>,
  reached: Pick<
    RunOutcome<unknown>,
    "target" | "actor" | "environment" | "held"
  >
): RunOutcome<unknown> {
  return {
    exitCode: asked.exitCode,
    result: null,
    // Ctrl-C at the question ends it with no error: an interrupt is no failure.
    errors: asked.error === undefined ? [] : [asked.error],
    ...reached,
    declined: asked.declined,
    ...(asked.plan === undefined ? {} : { plan: documentPlanOf(asked.plan) }),
  };
}

/**
 * Runs `operation` for the parsed `command` on the saved site `name`, through its command door
 * (`cli/door-client/site-run`), the project in `projectFolder` naming it. Nothing of this machine's
 * database is named, read or opened, whatever `DATABASE_URL` says. Before the operation is sent,
 * the run's target line names the site and who the run acts as there, and a person's own change is
 * asked about at their terminal (`cli/site-questions`): a no, or a `--yes` that can't answer, ends
 * the run with nothing sent to run. Never throws: a refusal ends the run with 2 where something
 * named must be fixed or allowed first, and anything else with 1.
 */
export async function savedSiteOutcome(
  operation: OperationDefinition,
  command: Command,
  name: string,
  projectFolder: string,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  const doors = commandLineDoors(operation);
  if (!doors.includes("site")) {
    // Named by `NEXTLY_SITE`: `--site` on such a command is refused before its action runs.
    return endedEarly(
      "site",
      RUN_EXIT_CODES.refused,
      operationDoorRefused(operation.command, "site", doors)
    );
  }
  if (
    command.opts<{ productionDatabase?: boolean }>().productionDatabase === true
  ) {
    // Leave for a production-stamped database on this machine does nothing through a site's
    // door, so it is refused rather than silently ignored, before anything is sent.
    return endedEarly(
      "site",
      RUN_EXIT_CODES.refused,
      productionDatabaseOnSite(operation.command, name)
    );
  }
  const target: DocumentTarget = {
    door: "site",
    // Every saved site is reached as a live one.
    site: { name, role: "live" },
  };
  let actor: DocumentActor = { person: null };
  // What the site says of itself, once it has said it: the run's own document carries it.
  let report: Pick<SiteReport, "environment" | "held"> = {
    environment: null,
    held: null,
  };
  try {
    const input = commandInput(command);
    const deps = realSiteDoorDeps(projectFolder);
    const site = await reachSite(name, deps, operation);
    actor = {
      person: site.caller.person,
      ...(site.caller.agent === null ? {} : { agent: site.caller.agent }),
    };
    report = site.report;
    // Before anything is sent for the run, on standard error, so `--json` stays one document.
    announceStart(liveLine(site, runLineInColor()));
    // The site's own environment wins over the one the project saved it with: both are named.
    for (const line of savedEnvironmentNotice(site)) announceStart(line);
    const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
    const asked = await askBeforeRun(
      {
        operation,
        site: site.saved,
        input,
        yes: command.opts<{ yes?: boolean }>().yes === true,
        dryRun,
      },
      await questionDeps(site, operation, input, deps.fetch)
    );
    if (!asked.go) {
      return notSentOutcome(asked, {
        target,
        actor,
        environment: report.environment,
        held: report.held,
      });
    }
    const answer = await runOnSite(
      site,
      { operation: operation.id, input, dryRun },
      deps.fetch
    );
    if (answer.plan !== undefined) keepPlan(answer.plan);
    const ending = await heldEnding(command, operation, site, answer, deps);
    return {
      exitCode: ending.exitCode,
      result: hasResult(answer.status) ? (answer.result ?? null) : null,
      errors: ending.errors,
      target,
      actor,
      environment: report.environment,
      held: report.held,
      ...(answer.plan === undefined
        ? {}
        : { plan: documentPlanOf(answer.plan) }),
      ...(ending.approval === undefined ? {} : { approval: ending.approval }),
      // A long operation's run started on the site: its ID, to follow it there.
      ...(answer.job === undefined ? {} : { job: documentJobOf(answer.job) }),
      // A list's page, as the same command on this machine hands it on.
      ...(answer.page === undefined ? {} : { page: { ...answer.page } }),
    };
  } catch (error) {
    return {
      exitCode: siteRefusalExitCode(error),
      result: null,
      errors: [error],
      target,
      actor,
      environment: report.environment,
      held: report.held,
    };
  }
}
