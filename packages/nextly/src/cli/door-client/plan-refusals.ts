/**
 * The errors `nextly plan run` ends with before it sends a plan: where it may run, the plan file
 * itself, its size, and the commands it names. Each says what to fix; nothing is sent to the site
 * after any of them. And one after it was sent: a plan that got no answer may have run in part.
 *
 * @module cli/door-client/plan-refusals
 * @experimental
 */
import { CliError } from "../errors/cli-error";

/** The words that run the command, as each message names it. */
const PLAN_RUN = "`nextly plan run`";

/** The site's host, as the messages name a site. */
function hostOf(url: string): string {
  return new URL(url).host;
}

/**
 * `nextly plan run` was given no saved site: a plan asks a live site's approval once, and on this
 * machine nothing waits for approval. Nothing was read.
 *
 * @experimental
 */
export function planNeedsSite(): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `${PLAN_RUN} runs only on a saved site, and none was named. Nothing was read or sent.`,
    why: "A plan asks a live site for one approval covering several changes. On this machine nothing waits for approval, so each change runs as its own command.",
    next: "Run it with --site <name> (or NEXTLY_SITE set), or run each command on its own here.",
  });
}

/**
 * The plan could not be read from `source` (a file's path, or standard input for `-`), for
 * `reason`. Nothing was sent.
 *
 * @experimental
 */
export function planUnreadable(source: string, reason: string): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `${PLAN_RUN} could not read the plan from ${sourceText(source)}: ${reason}. Nothing was sent.`,
    why: "The plan is read from the file named, or from standard input when it is `-`.",
    next: "Name a file that holds the plan, or pipe it in with `-`.",
  });
}

/**
 * The plan read from `source` is not a list of commands; `problem` says where. Nothing was sent.
 *
 * @experimental
 */
export function planNotValid(source: string, problem: string): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `The plan in ${sourceText(source)} is not a list of commands: ${problem}. Nothing was sent.`,
    why: 'A plan is a JSON array of 2 or more commands, each `{ "command": "<words>", "data": { ... } }`, the words as you would type them after `nextly` and the data as `--data` takes it.',
    next: 'Write it as, for example: [{ "command": "posts publish", "data": { "id": "128" } }, { "command": "posts delete", "data": { "id": "129" } }]',
    context: { problem },
  });
}

/**
 * The plan holds `count` commands, outside the 2 to `most` a plan may hold on the site. Nothing
 * was sent.
 *
 * @experimental
 */
export function planSizeRefused(
  count: number,
  least: number,
  most: number
): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `The plan holds ${count} ${count === 1 ? "command" : "commands"}; a plan holds ${least} to ${most}. Nothing was sent.`,
    why:
      count < least
        ? "One command needs no plan: it asks on its own."
        : `The site takes at most ${most} commands in one plan, as many as its approval page shows whole.`,
    next:
      count < least
        ? "Run the command on its own, with --site."
        : `Split it into plans of ${most} or fewer.`,
    context: { count, least, most },
  });
}

/**
 * The plan from `source`, or the body it makes, is `bytes` long, past the `limit` a site's door
 * takes. Nothing was sent.
 *
 * @experimental
 */
export function planTooLarge(
  source: string,
  bytes: number | null,
  limit: number
): CliError {
  const size = bytes === null ? "larger than" : `${bytes} bytes, past`;
  return new CliError("INPUT_REFUSED", {
    what: `The plan from ${sourceText(source)} is ${size} the ${limit} bytes a site's command door takes in one call. Nothing was sent.`,
    why: "A plan goes to the site as one call, its commands and their data together, and the site's door refuses a body larger than the limit its discovery document states.",
    next: "Split it into smaller plans, or send large data through its own command.",
    context: { bytes, limit },
  });
}

/**
 * Command `place` of the plan (counting from 1), `words`, is not one the site at `url` runs;
 * `nearest` are the commands it most likely meant. Nothing was sent.
 *
 * @experimental
 */
export function planCommandUnknown(
  place: number,
  words: string,
  url: string,
  nearest: readonly string[]
): CliError {
  const guess =
    nearest.length === 0
      ? ""
      : ` Did you mean ${nearest.map(each => `\`${each}\``).join(" or ")}?`;
  return new CliError("INPUT_REFUSED", {
    what: `Command ${place} of the plan, \`${words}\`, is not one ${hostOf(url)} runs.${guess} Nothing was sent.`,
    why: "Each command of a plan must be one the site's command door offers, as its discovery document lists them.",
    next: "Fix the command's words, then run the plan again.",
    context: { place, words, nearest: [...nearest] },
  });
}

/**
 * The site at `url` states no limit for plans in its discovery document, so its door takes none:
 * it runs a Nextly from before plans. Nothing was sent.
 *
 * @experimental
 */
export function plansNotOffered(url: string, version: string): CliError {
  return new CliError("SITE_OPERATION_NOT_OFFERED", {
    what: `${PLAN_RUN} needs Nextly ${version} or later on ${hostOf(url)}. Nothing was sent to it.`,
    why: "The site's discovery document states no limit for plans, which a site whose command door takes plans states: it runs an earlier Nextly.",
    next: `Upgrade Nextly on ${hostOf(url)}, or run each command on its own with --site.`,
    context: { version },
  });
}

/**
 * A plan sent to the site at `url` to run got no answer: the site may have run some of its
 * commands, in order, before the call ended, and the command line can't know which. Said in place
 * of a call that failed partway, so the person checks what ran before sending the plan again.
 *
 * @experimental
 */
export function planAnswerLost(url: string): CliError {
  const host = hostOf(url);
  return new CliError("SITE_CALL_FAILED", {
    what: `${host} did not answer the plan, so some of its commands may have run, in order, and the rest not.`,
    why: "A plan that needs no approval runs each of its commands within the one call, and the call ended before the site said how far it got.",
    next: `Check the Activity log on ${host} for which of the plan's commands ran before sending the plan again: sending it again runs again those that ran.`,
    context: { status: null },
  });
}

/** Where a plan was read from, as the messages name it. */
function sourceText(source: string): string {
  return source === "-" ? "standard input" : source;
}
