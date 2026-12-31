/**
 * Codes for the refusals of the one path every operation runs through, whichever door asked: the
 * wrong door, no person to act as, approval rules this version does not have (the approval page
 * included), the approval rules' own refusals, a plan whose target changed before its run, and a
 * run stopped at a write whose target changed under it.
 *
 * Each ends the run with exit 2: something named has to be fixed or allowed first, and asking
 * again unchanged gives the same answer. Each comes before anything is changed, except the run
 * stopped at a changed target, which says what it kept. The one exception to exit 2 is a door the
 * command line can't reach yet (`OPERATION_DOOR_NOT_AVAILABLE`), which ends with 1: nothing the
 * person can change makes it run.
 *
 * `APPROVAL_REQUESTS_NEED_SIGN_IN` refuses a run on the caller's own approval requests that came
 * with no command-line sign-in to hold them to, such as an API key's, with exit 2.
 *
 * The background-run codes say how a long operation's run ended while the command line waited for
 * it (failed or cancelled: exit 1; stopped, paused or waiting for approval: 1 or 5), and refuse a
 * run the person may not follow with exit 2, the same as one that does not exist.
 *
 * @module cli/errors/areas/operations
 * @experimental
 */

import type { Door, RiskLevel } from "../../../operations/definition";
import type { EntityNameProblem } from "../../../operations/run/entity-permission";
import type { EntityKind } from "../../../operations/run/request";
import { CliError } from "../cli-error";
import { defineCodes } from "../define";

export const OPERATION_CODES = defineCodes({
  // A run on this machine whose own question (`localQuestion`) was answered no at the terminal.
  RUN_DECLINED: {
    cause:
      "A command that asks before it writes on this machine had its question answered no, or left unanswered, so nothing was written.",
  },
  // A run on this machine whose own question nobody can answer here, given no `--yes`.
  RUN_CONFIRMATION_REQUIRED: {
    cause:
      "A command that asks before it writes on this machine could not ask (output that isn't a terminal, --json, CI, --non-interactive, or a coding agent running it) and --yes was not given, so nothing was written.",
  },
  OPERATION_DOOR_REFUSED: {
    cause:
      "The operation was asked for through a door it does not run on, so it was refused before anything was read or changed.",
  },
  OPERATION_NEEDS_PERSON: {
    cause:
      "The operation reads or changes the site's data and was asked for with no person to act as, so it was refused before anything was read or changed.",
  },
  APPROVALS_NOT_AVAILABLE: {
    cause:
      "Whether the run may go ahead is for approval rules this version of Nextly does not have yet, so it was refused before anything was changed.",
  },
  AI_ACCESS_LEVEL_EXCEEDED: {
    cause:
      "An agent asked through the site's command door for a run above what the site's AI access level lets agents run, so it was refused before anything was changed.",
    from: [
      {
        code: "AI_ACCESS_LEVEL_EXCEEDED",
        describe: error => ({
          what: error.publicMessage,
          why: "The site's AI access level caps what agents may run through its command door, whatever the person they act for may do; the run's level counts what its input and target raise it to.",
          next: "Ask someone who manages AI access to raise the level in Settings › AI › Access, or run it with your own sign-in rather than an agent pass.",
        }),
      },
    ],
  },
  AGENT_CHANGE_LIMIT_REACHED: {
    cause:
      "An agent asked to change more items on a live site than one agent may in 10 minutes, so its run was refused before anything was changed.",
    from: [
      {
        code: "AGENT_CHANGE_LIMIT_REACHED",
        describe: error => ({
          what: error.publicMessage,
          why: "One agent may change 100 items in any 10 minutes on a live site. Each item a run changes counts, so one run over 25 entries counts as 25, and a plugin's run that doesn't say how many counts as 100. The limit is built in.",
          next: "Wait as long as the message says, or change fewer items at once.",
        }),
      },
    ],
  },
  AGENT_CHANGES_NOT_COUNTED: {
    cause:
      "A live site couldn't count an agent's changes, because its database didn't answer, so the agent's run was refused before anything was changed.",
    from: [
      {
        code: "AGENT_CHANGES_NOT_COUNTED",
        describe: error => ({
          what: error.publicMessage,
          why: "How much agents change on a live site is limited, and a change nobody can count isn't made. The count is kept in the site's database, which didn't answer. A person's own runs aren't counted.",
          next: "Run it again in a minute or two. If it goes on, whoever runs the site should check its database.",
        }),
      },
    ],
  },
  RUN_REFUSED_AI_ACCESS_OFF: {
    cause:
      "The approval rules refused a run through the site's command door or the AI apps' door while the site's AI access is Off, or held there by the AI lock, so nothing was changed.",
    from: [
      {
        code: "RUN_REFUSED_AI_ACCESS_OFF",
        describe: error => ({
          what: error.publicMessage,
          why: "With AI access Off, the site's command door and the AI apps' door are shut to every caller, a person's own command-line sign-in and API keys included.",
          next: 'Ask someone who manages AI access to turn it on in Settings › AI › Access. If `NEXTLY_AI=off` or the config\'s `ai: "off"` holds it there, only the deployment can lift that.',
        }),
      },
    ],
  },
  SAFETY_COPY_NOT_AVAILABLE: {
    cause:
      "The run would change more than 25 items at once, or remove data for good, on a site not on this machine, and needs a safety copy first that this version can't take, so nothing was changed.",
    from: [
      {
        code: "SAFETY_COPY_NOT_AVAILABLE",
        describe: error => ({
          what: error.publicMessage,
          why: "A bulk change, or one that removes data for good, on a staging or live site takes a copy of the data at risk first, so it can be put back; this version can't take that copy, so it refuses the run rather than make it without one.",
          next: "Change fewer items at a time, run it on the machine the database is on, or wait for a version of Nextly that takes safety copies.",
        }),
      },
    ],
  },
  CALLER_NOT_ON_DOOR: {
    cause:
      "The approval rules were asked about a caller through a door it never comes through, so the run was refused before anything was changed.",
    from: [
      {
        code: "CALLER_NOT_ON_DOOR",
        describe: error => ({
          what: error.publicMessage,
          why: "Each door has its own callers: the command line on this machine comes only through its own door, and a site's doors take sign-ins, agent passes, AI apps and API keys. A run asked about otherwise is refused rather than judged by another door's rules.",
          next: "Run it through the door it belongs to. If you see this from a Nextly command, report it: no command should ask this way.",
        }),
      },
    ],
  },
  NOT_A_LOCAL_DATABASE: {
    cause:
      "The command line was asked to run without asking against a database that is not on this machine, so the run was refused before anything was changed.",
    from: [
      {
        code: "NOT_A_LOCAL_DATABASE",
        describe: error => ({
          what: error.publicMessage,
          why: "Only a database on this machine runs every operation without asking; a staging or live site is reached through its command door, where its own rules apply.",
          next: "Run it with `--site <name>` to reach the site through its command door.",
        }),
      },
    ],
  },
  PRODUCTION_DATABASE_REFUSED: {
    cause:
      "This machine's command line was asked for a critical or data-losing run on a database stamped production, or whose stamp couldn't be read, without that run's leave, so nothing was changed.",
    from: [
      {
        code: "PRODUCTION_DATABASE_REFUSED",
        describe: error => ({
          what: error.publicMessage,
          why: "A database's address can look local and still be production's, reached through an SSH tunnel, a cloud SQL proxy or a forwarded port. The stamp the database carries says what it is, wherever it is reached from, so a run that can't be undone there asks for this run's leave first.",
          next: "Or point DATABASE_URL at a development copy of the database, where every run goes ahead without asking.",
        }),
      },
    ],
  },
  UNKNOWN_CALLER: {
    cause:
      "The approval rules were asked about a caller of a kind they don't know, so the run was refused before anything was changed.",
    from: [
      {
        code: "UNKNOWN_CALLER",
        describe: error => ({
          what: error.publicMessage,
          why: "A caller the rules can't place can't be judged, so it is refused rather than let through.",
          next: "Report it: no Nextly command should ask about a caller of an unknown kind.",
        }),
      },
    ],
  },
  OPERATION_KEPT_FOR_PERSON: {
    cause:
      "The operation is one a person must do themselves, such as approving in a workflow, and was asked for with an agent pass or an API key, so it was refused before anything was changed.",
  },
  OPERATION_PAGE_ONLY: {
    cause:
      "The operation runs only once a person approves it on the site's approval page, and was asked to run any other way, so it was refused before anything was changed.",
  },
  APPROVAL_REQUESTS_NEED_SIGN_IN: {
    cause:
      "The command reads or withdraws the approval requests of a command-line sign-in and its agent passes, and was asked for with neither, such as with an API key, so it was refused before anything was read or changed.",
  },
  OPERATION_NOT_TRUSTED: {
    cause:
      "The operation declares that it runs without access checks, and it is not one of Nextly's own schema upkeep or project operations, so it was refused before anything was read or changed.",
  },
  OPERATION_STOPPED_AT_CHANGED_TARGET: {
    cause:
      "A run stopped at a write whose target had changed since the run's plan was made; writes the run made before that one, or had under way beside it, were kept.",
  },
  OPERATION_PLAN_CHANGED: {
    cause:
      "What a run bound to a plan would change, or set off, has changed since the plan was made, so nothing was changed.",
  },
  OPERATION_LIVE_DATABASE_REFUSED: {
    cause:
      "A command from the operation list was asked to work on a database that is not on this machine, outside a deploy pipeline and without `--site`, so it was refused before anything was read or changed.",
  },
  OPERATION_OUTSIDE_PROJECT: {
    cause:
      "A command from the operation list was given --cwd naming another folder than the one it was run in, whose environment named its database, so nothing was read or changed.",
  },
  OPERATION_DOOR_NOT_AVAILABLE: {
    cause:
      "The operation runs through a door this version of Nextly can't reach from the command line yet, so nothing was read or changed.",
  },
  BACKGROUND_RUN_NOT_FOUND: {
    cause:
      "No background run has the ID given, or the person asking may not follow the one that has it, so nothing was read or changed.",
    from: [
      {
        code: "NOT_FOUND",
        reason: "plugin-run-not-found",
        describe: () => ({
          what: "The plugin has no background run by that ID. Nothing was read or changed.",
          why: "A plugin sees only the runs of its own kinds; another's run and one that isn't there are answered alike.",
          next: "Run `nextly jobs list` for the runs you may follow, and check the ID.",
        }),
      },
    ],
  },
  BACKGROUND_RUN_STEER_REFUSED: {
    cause:
      "The person asking may follow the background run but may not cancel or resume it: the kind of run it is lets only some people steer it, so nothing was changed.",
  },
  BACKGROUND_RUN_FAILED: {
    cause:
      "A background run the command was waiting for failed at a step; what its earlier steps did is kept, and it can be resumed from where it stopped.",
  },
  BACKGROUND_RUN_CANCELLED: {
    cause:
      "A background run the command was waiting for was cancelled before it ended; what it had done is kept.",
  },
  BACKGROUND_RUN_STOPPED: {
    cause:
      "A background run the command was waiting for stopped before it ended, paused or waiting for a person's approval, so the command stopped waiting and the run keeps what it did.",
  },
});

/** Where each door is, as a refusal names it. */
const DOOR_WORDS: Readonly<Record<Door, string>> = {
  local: "on this machine",
  deploy: "in a deploy pipeline",
  site: "through a saved site's command door",
  chat: "through a chat app",
};

/** The command line of an operation's command words. */
function commandLine(command: readonly string[]): string {
  return `nextly ${command.join(" ")}`;
}

/** How a person reaches `door` with `command`: the command itself, or where it is run from. */
function reachingForm(command: readonly string[], door: Door): string {
  switch (door) {
    case "local":
      return `Run \`${commandLine(command)}\` on the machine the database is on.`;
    case "site":
      return `Run \`${commandLine(command)} --site <name>\`.`;
    case "deploy":
      return `Run \`${commandLine(command)}\` in the deploy pipeline.`;
    case "chat":
      return "Ask for it from a chat app connected to the site.";
  }
}

/** The doors in the order a refusal names them: this machine first. */
const DOOR_ORDER: readonly Door[] = ["local", "site", "deploy", "chat"];

/**
 * `command` was asked for through `asked`, and runs only through `doors`: naming each, and the
 * command that reaches the first.
 */
export function operationDoorRefused(
  command: readonly string[],
  asked: Door,
  doors: readonly Door[]
): CliError {
  const runsOn = DOOR_ORDER.filter(door => doors.includes(door));
  const where = runsOn.map(door => DOOR_WORDS[door]).join(", or ");
  const first = runsOn[0];
  return new CliError("OPERATION_DOOR_REFUSED", {
    what: `\`${commandLine(command)}\` does not run ${DOOR_WORDS[asked]}. Nothing was read or changed.`,
    why:
      runsOn.length > 0
        ? `It runs only ${where}.`
        : "It runs on none of the doors this run could use.",
    next:
      first === undefined
        ? "Nothing reaches it from here."
        : reachingForm(command, first),
    context: { asked, doors: runsOn },
  });
}

/** `command` needs a person to act as, and the run came with none. */
export function operationNeedsPerson(command: readonly string[]): CliError {
  return new CliError("OPERATION_NEEDS_PERSON", {
    what: `\`${commandLine(command)}\` reads or changes the site's data, and no person was given to act as. Nothing was read or changed.`,
    why: "An operation on the site's data runs as a person, held to their permissions; it never runs with access checks off.",
    next: "On a database on this machine, create the first administrator on the admin's setup page or with `nextly users:create-admin`, then run it again.",
  });
}

/**
 * A run of `command` at `level` through `door`, where whether it may go ahead is for approval
 * rules this version does not have.
 */
export function approvalsNotAvailable(
  command: readonly string[],
  level: RiskLevel,
  door: Door
): CliError {
  return new CliError("APPROVALS_NOT_AVAILABLE", {
    what: `\`${commandLine(command)}\` can't run ${DOOR_WORDS[door]} yet: whether a ${level} run there may go ahead is for approval rules this version of Nextly does not have. Nothing was changed.`,
    why: "Whether a run goes ahead, waits for a person's approval or is refused is decided by the approval rules, never by the operation; until they exist for this door, only what they already settle runs there.",
    next: "Run it where the approval rules already let it go ahead, such as on the machine the database is on, or wait for a version of Nextly that has them.",
    context: { level, door },
  });
}

/**
 * A run of `command` on the live site that waits for a person's approval on the approval page,
 * which this version can't hold a run for yet, so it is refused under the same code. `group` is
 * the approval page's group the run belongs to, as a person reads it, or null where the page's
 * list places no such run.
 */
export function approvalPageNotAvailable(
  command: readonly string[],
  group: string | null
): CliError {
  const where = group === null ? "" : ` (${group})`;
  return new CliError("APPROVALS_NOT_AVAILABLE", {
    what: `\`${commandLine(command)}\` waits for a person's approval on the site's approval page${where}, which this version of Nextly can't hold a run for yet. Nothing was changed.`,
    why: "On the live site, a critical run started by an agent, an AI app or any command-line sign-in goes ahead only once a person approves it on the approval page, whoever is typing.",
    next: "Run it on a staging site or on the machine the database is on, where it needs no approval page, or wait for a version of Nextly that holds it for the page.",
    context: { level: "critical", door: "site" },
  });
}

/**
 * A run of `command`, an act kept for a person, asked for with a credential that is not a
 * person's own sign-in: an agent pass, or an API key.
 */
export function operationKeptForPerson(command: readonly string[]): CliError {
  return new CliError("OPERATION_KEPT_FOR_PERSON", {
    what: `Only a person signed in with their own sign-in can run \`${commandLine(command)}\`, never an agent or an API key, whatever the person behind it may do. Nothing was changed.`,
    why: "Some acts are kept for a person: approving or requesting changes in a workflow, publishing without review, making preview links, accepting a translation suggestion and marks in a document's history.",
    next: "Ask the person to do it themselves, in the admin or from their own terminal with no agent running.",
  });
}

/**
 * A run of `command`, an act that runs only once approved on the approval page, asked to run any
 * other way: straight through a door, or as a step of a long plan's background run. The approval
 * page's decision is the one way it runs, on every site.
 */
export function operationPageOnly(command: readonly string[]): CliError {
  return new CliError("OPERATION_PAGE_ONLY", {
    what: `\`${commandLine(command)}\` runs only once a person approves it on the site's approval page, and this run was not that approval's. Nothing was changed.`,
    why: "Some acts hand control over, such as making an API key, so they wait for the one yes an agent can't give itself: a person's approval on the approval page, on every site, staging and preview included.",
    next: "Run it through the site's command door with `--site <name>`, so it is held for the approval page, then approve it there.",
  });
}

/**
 * A run of `command`, which reads or withdraws the caller's own approval requests, asked for with
 * no command-line sign-in to hold them to: an API key, or a door that knows no sign-in.
 */
export function approvalRequestsNeedSignIn(
  command: readonly string[]
): CliError {
  return new CliError("APPROVAL_REQUESTS_NEED_SIGN_IN", {
    what: `\`${commandLine(command)}\` reads the approval requests made through your command-line sign-in and its agent passes, and this call came with neither. Nothing was read or changed.`,
    why: "An approval request belongs to the sign-in it was made through; an API key makes none, so it has none to read or withdraw.",
    next: "Sign in to the site with `nextly login <url>`, then run it with `--site <name>`.",
  });
}

/**
 * A run of `command`, which asks for a new API key through an approval request, asked for with
 * neither a command-line sign-in nor one of its agent passes: an API key, an agent's or not. Under
 * the approval requests' own code, since only that sign-in and its passes make one.
 */
export function apiKeysNeedSignIn(command: readonly string[]): CliError {
  return new CliError("APPROVAL_REQUESTS_NEED_SIGN_IN", {
    what: `\`${commandLine(command)}\` asks for a new API key through an approval request, which only a command-line sign-in or one of its agent passes can make, and this call came with neither. Nothing was asked for or made.`,
    why: "An API key never makes another key: an agent pass asks for one, and its person makes it on the approval page.",
    next: "Ask with an agent pass from `nextly login <url>`, or make the key yourself in the admin, under API keys.",
  });
}

/** What each kind an operation may only be in Nextly's fixed set for declares, as a refusal says it. */
const UNTRUSTED_KIND_WORDS: Readonly<
  Record<
    "background-run" | "own-approval-requests" | "entity" | "review-state",
    string
  >
> = {
  "background-run":
    "is judged on the background run it reads or steers (background-run), and only Nextly's own jobs operations may",
  "own-approval-requests":
    "is handed the caller's own approval requests (own-approval-requests), and only Nextly's own approvals operations may",
  entity:
    "is judged on the collection or Single its input names (entity), and only Nextly's own content and trash operations may",
  "review-state":
    "reads review state as whoever asks (review-state), and only Nextly's own workflows operations may",
};

/**
 * `command` declares it runs without access checks, is judged on the background run it reads
 * (`background-run`), is handed the caller's own approval requests (`own-approval-requests`), is
 * judged on the collection or Single its input names (`entity`), or reads review state as whoever
 * asks (`review-state`), and is not in Nextly's fixed set for that kind.
 */
export function operationNotTrusted(
  command: readonly string[],
  kind:
    | "maintenance"
    | "project"
    | "background-run"
    | "own-approval-requests"
    | "entity"
    | "review-state"
): CliError {
  return new CliError("OPERATION_NOT_TRUSTED", {
    what:
      kind === "background-run" ||
      kind === "own-approval-requests" ||
      kind === "entity" ||
      kind === "review-state"
        ? `\`${commandLine(command)}\` declares that it ${UNTRUSTED_KIND_WORDS[kind]}. Nothing was read or changed.`
        : `\`${commandLine(command)}\` declares that it runs without access checks (${kind}), and only Nextly's own ${kind} operations may. Nothing was read or changed.`,
    why: "Access checks are never off except for Nextly's fixed set of schema upkeep and project operations; any other operation runs as a person, held to their permissions.",
    next: "If a plugin declares this operation, update the plugin or remove it from `plugins` in `nextly.config.ts`.",
    context: { kind },
  });
}

/** What is wrong with how an input names a collection or Single, as its refusal says it. */
const ENTITY_NAME_PROBLEMS: Readonly<Record<EntityNameProblem, string>> = {
  none: "its input names neither",
  both: "its input names both",
  "not-a-slug": "what its input names is not a slug",
};

/**
 * A run of `command`, judged on the collection or Single its input names, whose input names no
 * one of them. Under `INPUT_REFUSED`, like any other input a command refuses. The value given is
 * not repeated: it can be anything.
 */
export function entityNotNamed(
  command: readonly string[],
  problem: EntityNameProblem
): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `\`${commandLine(command)}\` works on one collection or one Single, and ${ENTITY_NAME_PROBLEMS[problem]}. Nothing was read or changed.`,
    why: "The permission the run needs is the one on the collection or Single it names, so it runs only when its input names exactly one, by its slug: lowercase letters, numbers, hyphens and underscores, starting with a letter.",
    next: "Name one collection or one Single by its slug, and run it again.",
    context: { problem },
  });
}

/** A collection and a Single, as a refusal says what a name is. */
const ENTITY_KIND_WORDS: Readonly<Record<EntityKind, string>> = {
  collection: "a collection",
  single: "a Single",
};

/**
 * The site has no collection or Single named `slug`, or has one of the other kind (`found`) than
 * the input of `command` took it for. Said only to someone who holds the permission on `slug`:
 * anyone else is told which permission they lack, the same whether it exists or not. What to try
 * instead of a name the site doesn't have is said in one place, the last `next` here.
 */
export function entityNotFound(
  command: readonly string[],
  slug: string,
  found: EntityKind | null
): CliError {
  const line = commandLine(command);
  if (found !== null) {
    const is = ENTITY_KIND_WORDS[found];
    const taken =
      ENTITY_KIND_WORDS[found === "collection" ? "single" : "collection"];
    return new CliError("INPUT_REFUSED", {
      what: `\`${line}\` was given \`${slug}\` as ${taken}, and it is ${is}. Nothing was read or changed.`,
      why: "A collection and a Single are named apart, so a run never works on one taken for the other.",
      next: `Name \`${slug}\` as ${is}, and run it again.`,
      context: { slug },
    });
  }
  return new CliError("INPUT_REFUSED", {
    what: `\`${line}\` found no collection or Single named \`${slug}\`. Nothing was read or changed.`,
    why: "The name is none of the collections and Singles the site has.",
    next: "Check the name against the site's collections and Singles, and run it again.",
    context: { slug },
  });
}

/**
 * A run of `command` bound to a plan found what it would change, or set off, changed since the
 * plan was made, before it changed anything. The refusal carries the fresh plan wherever the
 * approval rules would show a dry run of the same request one, and none otherwise.
 */
export function operationPlanChanged(command: readonly string[]): CliError {
  return new CliError("OPERATION_PLAN_CHANGED", {
    what: `What \`${commandLine(command)}\` would change, or set off, has changed since its plan was made. Nothing was changed.`,
    why: "A run bound to a plan goes ahead only while its target and what it sets off are as the plan found them, and the plan's fingerprint no longer matches.",
    next: `Read the fresh plan where one is returned, or ask for one with \`${commandLine(command)} --dry-run\`, and ask for the run again if it is still what you want.`,
  });
}

/**
 * A run of `command` reached a write whose target the owning service found changed since the
 * plan, and stopped there. Writes the run made before it are kept: the operation's calls don't
 * share one transaction. The refusal carries the fresh plan wherever the approval rules would
 * show a dry run of the same request one.
 */
export function operationStoppedAtChangedTarget(
  command: readonly string[]
): CliError {
  return new CliError("OPERATION_STOPPED_AT_CHANGED_TARGET", {
    what: `\`${commandLine(command)}\` stopped at a write whose target had changed since its plan was made. Writes it made before that one, and any it had under way beside it, were kept.`,
    why: "The service that owns the data checks, inside its own transaction, that what a write changes is still as the plan read it; someone changed it after the plan.",
    next: `Read the fresh plan where one is returned, or ask for one with \`${commandLine(command)} --dry-run\`, then check what the run already changed before asking for it again.`,
  });
}

/**
 * `command` was given `--production-database` and sent to the saved site `site`'s command door.
 * The flag is leave to run on a database stamped production reached on this machine; through a
 * site's door the site's own rules decide, so it would do nothing there. A safety override that
 * silently did nothing would mislead whoever typed it, so it is refused, under `INPUT_REFUSED`
 * like any other input a command refuses, before anything is sent.
 */
export function productionDatabaseOnSite(
  command: readonly string[],
  site: string
): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `\`${commandLine(command)}\` was given --production-database and sent to the saved site "${site}", and that flag acts only on a database reached on this machine. Nothing was sent.`,
    why: "--production-database is leave to run a critical or data-losing command on a database stamped production that this machine reaches directly. Through a site's command door, the site's own rules decide what runs, so the flag would change nothing there.",
    next: `Run it on the site without --production-database, or run it on this machine, without --site, against the database it names.`,
    context: { site },
  });
}

/**
 * `command` was given `--yes` with no saved site to run on: `--yes` answers only the question a
 * live site's run asks before it is sent, and a run on this machine asks none, so the flag would
 * be taken and change nothing. Nothing was run.
 */
export function yesWithoutSite(command: readonly string[]): CliError {
  return new CliError("INPUT_REFUSED", {
    what: `\`${commandLine(command)}\` was given --yes with no site to run on, and --yes answers only a live site's question. Nothing was run.`,
    why: "--yes answers the question a change on a live site asks before it is sent, named with --site or NEXTLY_SITE. A run on this machine asks no such question, so the flag would change nothing.",
    next: `Run it on this machine without --yes, or on a saved site with --site <name> --yes.`,
  });
}

/**
 * `command` was asked to work on `database`, which is not on this machine, outside a deploy
 * pipeline and with no `--site`: a command from the operation list reaches a live site only
 * through its command door. `onSiteDoor` says whether `--site` would reach it.
 */
export function operationLiveDatabaseRefused(
  command: readonly string[],
  database: string,
  onSiteDoor: boolean
): CliError {
  const line = commandLine(command);
  return new CliError("OPERATION_LIVE_DATABASE_REFUSED", {
    what: `\`${line}\` would work on ${database}, which is not on this machine. Nothing was read or changed.`,
    why: "On this machine a command acts as its local owner, on a database on this machine; a live site is reached only through its command door, as the person signed in there, or from its deploy pipeline.",
    next: onSiteDoor
      ? `Point DATABASE_URL at a database on this machine, then run \`${line}\` again; or run it on the live site through its command door: save it with \`nextly sites add <name> <url>\`, then add \`--site <name>\`.`
      : `It runs only on this machine: point DATABASE_URL at a database on this machine, then run \`${line}\` again.`,
    context: { database, onSiteDoor },
  });
}

/**
 * `command` runs in a deploy pipeline as the deployment, which this version's command line can't
 * do yet.
 */
export function operationDoorNotAvailable(
  command: readonly string[]
): CliError {
  const line = commandLine(command);
  return new CliError("OPERATION_DOOR_NOT_AVAILABLE", {
    what: `\`${line}\` can't run ${DOOR_WORDS.deploy} from this version of Nextly's command line yet. Nothing was read or changed.`,
    why: "Running as the deployment in a deploy pipeline needs the deployment's own identity, which this version does not have.",
    next: `Where \`${line}\` also runs on this machine, run it against a database there; otherwise wait for a version of Nextly that runs it in a deploy pipeline.`,
    context: { door: "deploy" },
  });
}

/**
 * `command` was given `--cwd` naming `project`, another folder than `ranIn`, whose environment
 * files named the run's database: the project's configuration would be read with another
 * folder's database.
 */
export function operationOutsideProject(
  command: readonly string[],
  project: string,
  ranIn: string
): CliError {
  const line = commandLine(command);
  return new CliError("OPERATION_OUTSIDE_PROJECT", {
    what: `\`${line}\` was asked to work on the project in ${project} from ${ranIn}. Nothing was read or changed.`,
    why: "The run's database settings were read from the folder it was run in, so with --cwd naming another project it would read that project's configuration and work on this folder's database.",
    next: `Run \`${line}\` from ${project}, without --cwd.`,
    context: { project, ranIn },
  });
}

/**
 * No background run has `id`, or the person may not follow the one that has: the two read the
 * same, so a refusal never tells someone a run they may not follow exists.
 */
export function backgroundRunNotFound(
  command: readonly string[],
  id: string
): CliError {
  return new CliError("BACKGROUND_RUN_NOT_FOUND", {
    what: `\`${commandLine(command)}\` found no background run ${id} that you may follow. Nothing was read or changed.`,
    why: "A person follows a run started by an operation whose permission they hold, or any run with manage-background-jobs; a run with no such ID reads the same.",
    next: "Run `nextly jobs list` for the runs you may follow, and check the ID.",
    context: { id },
  });
}

/**
 * The person may follow the background run `id` but its kind's own steer check refuses them
 * cancelling or resuming it: a run of a plugin's kind may let only its starter, or those who
 * manage what it does, steer it.
 */
export function backgroundRunSteerRefused(
  command: readonly string[],
  id: string
): CliError {
  return new CliError("BACKGROUND_RUN_STEER_REFUSED", {
    what: `\`${commandLine(command)}\` may not steer background run ${id}. Nothing was changed.`,
    why: "You may follow this run, but the kind of run it is lets only some people cancel or resume it, such as the person who started it.",
    next: "Ask the person who started the run, or someone who manages what it does, to steer it.",
    context: { id },
  });
}

/** The background run `id` failed at a step with `error` while the command waited for it. */
export function backgroundRunFailed(id: string, error: string): CliError {
  return new CliError("BACKGROUND_RUN_FAILED", {
    what: `Background run ${id} failed: ${error}`,
    why: "A step of the run failed. What its earlier steps did is kept, and the run is kept at the step that failed.",
    next: `Fix what the failure names, then run \`nextly jobs resume ${id}\` to go on from where it stopped.`,
    context: { id },
  });
}

/** The background run `id` was cancelled before it ended, while the command waited for it. */
export function backgroundRunCancelled(id: string): CliError {
  return new CliError("BACKGROUND_RUN_CANCELLED", {
    what: `Background run ${id} was cancelled before it ended. What it had done is kept.`,
    why: "Someone cancelled the run while this command was waiting for it; a cancelled run stops at the end of its current step and never goes on.",
    next: `Run \`nextly jobs get ${id}\` to see how far it got, and start the operation again if it is still wanted.`,
    context: { id },
  });
}

/**
 * The background run `id` stopped before it ended, in `state` (paused, or waiting for a person's
 * approval), while the command waited for it.
 */
export function backgroundRunStopped(
  id: string,
  state: "paused" | "waiting_for_approval"
): CliError {
  const waiting = state === "waiting_for_approval";
  return new CliError("BACKGROUND_RUN_STOPPED", {
    what: `Background run ${id} ${waiting ? "is waiting for a person's approval" : "was paused"}, so this command stopped waiting. The run keeps what it did.`,
    why: waiting
      ? "The run reached work a person has to approve before it goes on."
      : "The run was paused, which keeps it where it is until it is resumed.",
    next: waiting
      ? `Ask someone who may approve it to do so, then run \`nextly jobs get ${id}\` to follow it.`
      : `Run \`nextly jobs resume ${id}\` to go on from where it stopped.`,
    context: { id, state },
  });
}

/**
 * A run of `command` on this machine asked its own question (`localQuestion`) at the person's
 * terminal, and it was answered no or not at all: `ifNo` is the operation's own word for what to do
 * instead. Nothing was written.
 */
export function runDeclined(
  command: readonly string[],
  ifNo: string
): CliError {
  return new CliError("RUN_DECLINED", {
    what: `\`nextly ${command.join(" ")}\` wrote nothing: its question was not answered yes.`,
    why: "It writes only once its question is answered y. Enter and the end of input are no.",
    next: ifNo,
  });
}

/**
 * A run of `command` on this machine asks its own question (`localQuestion`) before it writes, and
 * nobody can answer it here: output that isn't a terminal, `--json`, CI, `--non-interactive`, or a
 * coding agent running the command line, and `--yes` was not given. Nothing was written.
 */
export function runConfirmationRequired(command: readonly string[]): CliError {
  return new CliError("RUN_CONFIRMATION_REQUIRED", {
    what: `\`nextly ${command.join(" ")}\` wrote nothing: it asks before it writes, and nobody could be asked here.`,
    why: "It writes only once its question is answered. No terminal can ask it (output that isn't a terminal, --json, CI, or --non-interactive), or a coding agent runs the command line, and --yes was not given.",
    next: `Run it again at your own terminal and answer y, or give --yes to answer it without being asked: \`nextly ${command.join(" ")} --yes\`.`,
  });
}
