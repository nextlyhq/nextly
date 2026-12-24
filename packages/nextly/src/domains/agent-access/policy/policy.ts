/**
 * The one approval policy: whether a run goes ahead, waits for a person's
 * approval on the approval page, or is refused, with the reason. The site's
 * doors and the CLI ask this same function, so a local run and a live run
 * can't disagree.
 *
 * The rules, in the order they are asked:
 *
 * 1. An environment that could not be read counts as production: a target
 *    that may be the live site is treated as the live site. A door that
 *    could not be read counts as the site's command door.
 * 2. The person's own machine (the `local` door) takes only the CLI there,
 *    and the CLI there comes through no other door. The deploy door takes
 *    none of the callers here: a deployment runs only its own short list of
 *    schema operations, outside this policy. Any other pairing is refused.
 * 3. The CLI on the person's own machine runs everything without asking, as
 *    the local owner, whoever is typing, whatever the AI access setting; it
 *    may only ever reach a database on that machine, so asked about any
 *    other target it refuses. A database's address can look local and still
 *    be production's, reached through a tunnel, a proxy or a forwarded port,
 *    so the stamp the database itself carries is asked too: on a database
 *    stamped `production`, or whose stamp couldn't be read, a `critical`
 *    run or one that removes data for good is refused unless this one run
 *    was given leave (`productionDatabase`, the command line's
 *    `--production-database`). A database with no stamp runs as before. A
 *    clean-up (a retention pass, `cleanup`) asks no such leave: it takes its
 *    own data-loss consent, wherever its settings reach.
 * 4. With AI access Off, or held at Off by the AI lock, the site's command
 *    door and the AI apps' door are shut to every caller, ordinary API keys
 *    and command-line sign-ins included.
 * 5. Above Off the level caps agents and AI apps only: Read only lets them
 *    read, Drafts adds drafts, and Full lets agents run every level. AI apps
 *    go no higher than Drafts whatever the setting. A command-line sign-in
 *    and an ordinary API key keep their own permissions or grants and are
 *    not capped.
 * 6. Through those doors, on a site that isn't on the person's machine, a run
 *    that changes more than {@link BULK_NUMBER} items, or removes data for
 *    good, needs a safety copy first. Nothing can take one yet, so such a
 *    run is refused before anything changes (see {@link safetyCopyFirst}).
 * 7. On production, a `critical` run started by an agent, an AI app or any
 *    command-line sign-in waits for the approval page. A command-line
 *    sign-in counts whoever is typing, since an agent driving a person's
 *    terminal looks like the person. Staging (a host's preview deployments
 *    included) and the person's own machine never use the page.
 * 8. Everything else runs, within the caller's permissions, which the run
 *    path checks on its own.
 *
 * Pure: nothing here reads configuration, the environment, the database or
 * the clock. Every fact arrives as a value, so any door, route or test can
 * ask it, and the list and the bulk number are fixed in code.
 *
 * @module domains/agent-access/policy/policy
 * @experimental
 */

import type { NEXTLY_ERROR_STATUS } from "../../../errors/error-codes";
import type {
  Door,
  OperationRaise,
  OperationEffects,
  RiskLevel,
} from "../../../operations/definition";
import { DOORS, RISK_LEVELS } from "../../../operations/definition";
import { levelRank } from "../../../operations/levels";
import {
  AI_ACCESS_LEVELS,
  AI_ACCESS_LEVEL_LABELS,
  type AIAccessLevel,
} from "../../ai/ai-contract";
import {
  SITE_ENVIRONMENTS,
  type SiteEnvironment,
} from "../../environments/environments";

import {
  APPROVAL_GROUP_LABELS,
  approvalGroupOf,
  cannotBeUndone,
  type ApprovalGroup,
} from "./approval-list";

/**
 * More than this many items changed at once is a bulk change: it takes a
 * safety copy first on a site that isn't on the person's machine, and an
 * email to more than this many people is on the approval page's list.
 * Fixed in code: no configuration key, setting or flag moves it.
 *
 * @experimental
 */
export const BULK_NUMBER = 25;

/**
 * Who started a run, as the policy tells them apart. A person in the admin
 * is none of them: the admin confirms with its own confirmation, and its
 * routes decide what a person may do there, so they never ask this policy.
 *
 * - `local-cli`: the CLI on the person's own machine, against a database on
 *   that machine, acting as the local owner, whoever is typing;
 * - `cli-sign-in`: a person's command-line sign-in, reaching a site through
 *   its command door, whoever is typing;
 * - `agent-pass`: an agent pass made from a command-line sign-in;
 * - `ai-app`: an AI app connected to the site;
 * - `agent-key`: an API key marked as made for an agent;
 * - `api-key`: an ordinary API key, held to its own grants.
 *
 * @experimental
 */
export const POLICY_CALLERS = Object.freeze([
  "local-cli",
  "cli-sign-in",
  "agent-pass",
  "ai-app",
  "agent-key",
  "api-key",
] as const);

/** @experimental One of {@link POLICY_CALLERS}. */
export type PolicyCaller = (typeof POLICY_CALLERS)[number];

/**
 * The target's environment as the site decided it, or `unknown` where it
 * could not be read, which counts as production.
 *
 * @experimental
 */
export type PolicyEnvironment = SiteEnvironment | "unknown";

/**
 * A database's own stamp as the policy reads it: an environment, none
 * (null), or `unreadable` where it couldn't be read.
 *
 * @experimental
 */
export type PolicyDatabaseStamp = SiteEnvironment | "unreadable" | null;

/** The doors whose callers the AI access setting reaches. */
const AI_ACCESS_DOORS: ReadonlySet<Door> = new Set(["site", "chat"]);

/**
 * What a run's plan says it would change, as the policy reads it.
 *
 * @experimental
 */
export interface PolicyPlan {
  /** How many items the run would change, or null where the plan can't tell. */
  readonly items: number | null;
  /**
   * Whether the run would remove data for good, so that only a copy taken
   * first could bring it back: a migration that deletes data, a plugin
   * removed with its data, live content overwritten. A delete into the
   * trash is not (`false`), since the trash brings it back. Left out, it is
   * unknown, and a run whose effects say it removes or overwrites data
   * counts as removing it for good.
   */
  readonly removesForGood?: boolean;
}

/**
 * One question to the policy. Values only.
 *
 * @experimental
 */
export interface PolicyInput {
  readonly operation: {
    readonly id: string;
    /** The run's own level: the declared one, raised by its input and target. */
    readonly level: RiskLevel;
    readonly effects: OperationEffects;
  };
  /** The run's plan, or null for a run with none, such as a read. */
  readonly plan: PolicyPlan | null;
  readonly caller: PolicyCaller;
  /**
   * The door the run came through: `local` (the CLI on the person's
   * machine), `deploy` (a deploy pipeline), `site` (the site's command door)
   * or `chat` (the AI apps' door).
   */
  readonly door: Door;
  readonly environment: PolicyEnvironment;
  /** The site's AI access level as stored, before the lock is applied. */
  readonly aiAccess: AIAccessLevel;
  /** Whether the AI lock (`NEXTLY_AI=off`, or the config's `ai: "off"`) is on. */
  readonly locked: boolean;
  /**
   * The environment the database itself is stamped with, read from the
   * database (never from its address); null where it carries no stamp, and
   * `unreadable` where the read failed or found a stamp this release can't
   * read, which may be production's. Asked on the person's own machine,
   * where an address can look local and still reach production. Left out,
   * it counts as no stamp.
   */
  readonly databaseStamp?: PolicyDatabaseStamp;
  /**
   * Whether this one run was given leave to run on a database stamped
   * `production`, by the person who started it (the command line's
   * `--production-database`). Never read from configuration, so no file or
   * setting can give it for every run.
   */
  readonly productionDatabase?: boolean;
  /**
   * Whether the run is a clean-up (its access is `cleanup`): a retention
   * pass removing records past their use, which may run wherever its
   * database settings reach, guarded by its own dry run and data-loss
   * consent. The database's production stamp asks no leave of it. Left out,
   * it is not one.
   *
   * @experimental
   */
  readonly cleanup?: boolean;
}

/**
 * Why the policy refused a run, each one of Nextly's error codes
 * (`errors/error-codes`), so a door throws it with its own status.
 *
 * - `RUN_REFUSED_AI_ACCESS_OFF`: AI access is Off, or held there by the
 *   lock, and the run came through a door the setting shuts;
 * - `AI_ACCESS_LEVEL_EXCEEDED`: the run's level is above what the level
 *   lets this caller run;
 * - `SAFETY_COPY_NOT_AVAILABLE`: the run needs a safety copy first, and
 *   none can be taken;
 * - `NOT_A_LOCAL_DATABASE`: the CLI on the person's machine was asked about
 *   a target that isn't on that machine;
 * - `PRODUCTION_DATABASE_REFUSED`: the CLI on the person's machine was asked
 *   for a critical run, or one that removes data for good, on a database
 *   stamped `production`, without this run's leave;
 * - `CALLER_NOT_ON_DOOR`: the caller doesn't come through that door;
 * - `UNKNOWN_CALLER`: the caller is none the policy knows.
 *
 * @experimental
 */
export type PolicyRefusalCode = Extract<
  keyof typeof NEXTLY_ERROR_STATUS,
  (typeof REFUSAL_CODES)[number]
>;

/** The codes the policy refuses with, the one list its refusal type is drawn from. */
const REFUSAL_CODES = [
  "PRODUCTION_DATABASE_REFUSED",
  "RUN_REFUSED_AI_ACCESS_OFF",
  "AI_ACCESS_LEVEL_EXCEEDED",
  "SAFETY_COPY_NOT_AVAILABLE",
  "NOT_A_LOCAL_DATABASE",
  "CALLER_NOT_ON_DOOR",
  "UNKNOWN_CALLER",
] as const;

/**
 * Every code the policy refuses with, for a door that maps refusals to an outcome (the command
 * line's exit code on a saved site), so a new refusal reaches it with nothing else to remember.
 * Each is one of Nextly's error codes: a listed name that isn't one fails to compile here.
 *
 * @experimental
 */
export const POLICY_REFUSAL_CODES: readonly PolicyRefusalCode[] = Object.freeze(
  [...REFUSAL_CODES]
);

/**
 * What the policy answers.
 *
 * - `run`: go ahead, within the caller's permissions;
 * - `approval-page`: wait for a person's approval on the approval page; the
 *   group the run belongs to (null where the list places no such run) and
 *   whether it can't be undone, as the page shows it;
 * - `refuse`: change nothing, for the reason named.
 *
 * @experimental
 */
export type PolicyAnswer =
  | { readonly kind: "run" }
  | {
      readonly kind: "approval-page";
      readonly group: ApprovalGroup | null;
      readonly cannotBeUndone: boolean;
      readonly reason: string;
    }
  | {
      readonly kind: "refuse";
      readonly code: PolicyRefusalCode;
      readonly reason: string;
      /**
       * With `AI_ACCESS_LEVEL_EXCEEDED`, the highest level this caller may
       * run at the setting, so a door can say what is allowed without
       * working the cap out a second time.
       */
      readonly cap?: RiskLevel;
    };

/** Callers that start a listed run on production only through the page. */
const PAGE_TRIGGERS: ReadonlySet<PolicyCaller> = new Set([
  "cli-sign-in",
  "agent-pass",
  "ai-app",
  "agent-key",
]);

/** Each door as a refusal names it. */
const DOOR_WORDS: Readonly<Record<Door, string>> = Object.freeze({
  local: "command line on this machine",
  deploy: "deploy pipeline",
  site: "site's command door",
  chat: "AI apps' door",
});

/** The highest level an agent may run at each level above Off. */
const AGENT_CAP: Readonly<Record<Exclude<AIAccessLevel, "off">, RiskLevel>> =
  Object.freeze({
    "read-only": "read",
    drafts: "draft",
    full: "critical",
  });

/** The highest level an AI app may run, whatever the setting. */
const AI_APP_CEILING: RiskLevel = "draft";

/** What each caller is called in a reason. */
const CALLER_WORDS: Readonly<Record<PolicyCaller, string>> = Object.freeze({
  "local-cli": "The command line on this machine",
  "cli-sign-in": "A command-line sign-in",
  "agent-pass": "An agent",
  "ai-app": "An AI app",
  "agent-key": "An agent's API key",
  "api-key": "An API key",
});

/**
 * A question with every value read the way the rules ask it: the
 * environment that couldn't be read as production, the lock applied to the
 * AI access level, and values from outside the types failed closed.
 */
interface Settled {
  readonly operation: PolicyInput["operation"];
  readonly plan: PolicyPlan | null;
  readonly caller: PolicyCaller;
  readonly door: Door;
  readonly environment: SiteEnvironment;
  readonly level: RiskLevel;
  /** The AI access level in force: Off under the lock. */
  readonly setting: AIAccessLevel;
  readonly locked: boolean;
  /** The database's own stamp, null for none, or `unreadable`. */
  readonly databaseStamp: PolicyDatabaseStamp;
  readonly productionDatabase: boolean;
  /** Whether the run is a clean-up, which the production stamp asks no leave of. */
  readonly cleanup: boolean;
}

/** One rule: its answer for the question, or null to leave it to the next. */
type Rule = (question: Settled) => PolicyAnswer | null;

/**
 * The policy's answer for one run: the first rule that answers, in the
 * order the module's comment lists them, else run.
 *
 * Values from outside the types (a caller written in plain JavaScript) fail
 * closed: an unknown caller is refused, an unknown door counts as the
 * site's command door, an unknown environment as production, an unknown AI
 * access level as Off, and an unknown risk level as `critical`.
 *
 * @experimental
 */
export function decide(input: PolicyInput): PolicyAnswer {
  const question = settle(input);
  if (question === null) {
    return refuse(
      "UNKNOWN_CALLER",
      "The run's caller is none Nextly knows, so nothing was changed."
    );
  }
  for (const rule of RULES) {
    const answer = rule(question);
    if (answer !== null) return answer;
  }
  return { kind: "run" };
}

/** `input` as the rules read it, or null for a caller none of them knows. */
function settle(input: PolicyInput): Settled | null {
  if (!isOneOf(POLICY_CALLERS, input.caller)) return null;
  const aiAccess = isOneOf(AI_ACCESS_LEVELS, input.aiAccess)
    ? input.aiAccess
    : "off";
  return {
    operation: input.operation,
    plan: input.plan,
    caller: input.caller,
    door: isOneOf(DOORS, input.door) ? input.door : "site",
    environment: isOneOf(SITE_ENVIRONMENTS, input.environment)
      ? input.environment
      : "production",
    level: isOneOf(RISK_LEVELS, input.operation.level)
      ? input.operation.level
      : "critical",
    setting: input.locked ? "off" : aiAccess,
    locked: input.locked,
    databaseStamp: stampOf(input.databaseStamp),
    productionDatabase: input.productionDatabase === true,
    cleanup: input.cleanup === true,
  };
}

/**
 * The database's stamp as the rules read it: none where none was given, and
 * production for a value that names no environment and isn't `unreadable`,
 * which can only come from a caller outside the types (fail closed).
 */
function stampOf(stamp: unknown): PolicyDatabaseStamp {
  if (stamp === undefined || stamp === null) return null;
  if (stamp === "unreadable") return "unreadable";
  return isOneOf(SITE_ENVIRONMENTS, stamp) ? stamp : "production";
}

/**
 * The person's machine takes only the CLI there, and the CLI there comes
 * through no other door; the deploy door takes none of these callers.
 */
const callerOnDoor: Rule = ({ caller, door }) => {
  if (door !== "deploy" && (door === "local") === (caller === "local-cli")) {
    return null;
  }
  return refuse(
    "CALLER_NOT_ON_DOOR",
    `${CALLER_WORDS[caller]} doesn't run operations through the ${DOOR_WORDS[door]}, so nothing was changed.`
  );
};

/**
 * The command line on the person's machine runs everything there, and
 * nothing anywhere else; on a database stamped production, a critical run
 * or one that removes data for good needs this run's leave first.
 */
const localMachine: Rule = question => {
  if (question.caller !== "local-cli") return null;
  if (question.environment !== "local") {
    return refuse(
      "NOT_A_LOCAL_DATABASE",
      "The command line runs without asking only against a database on this machine; this target isn't one, so nothing was changed."
    );
  }
  return productionStamp(question) ?? { kind: "run" };
};

/**
 * Whether a run of `operation` could ever be refused for its database's
 * production stamp (or a stamp that couldn't be read), asked of its
 * declaration alone, before any run: it runs on this machine's door, and it
 * is `critical`, can be raised to `critical`, or declares that it removes or
 * overwrites data.
 *
 * A superset of the run-time answer: a run is refused only where its level
 * (the declared one, raised by its rules) is `critical`, or it removes data
 * for good, which its plan may only say of an operation whose effects
 * declare `destroys` (the run path refuses any other plan that says so,
 * `operations/run/plan`). So a command this answers false for is never
 * refused this way, and a command offering the leave
 * (`--production-database`) asks this one question, never a copy of it.
 *
 * @experimental
 */
export function mayRefuseForProductionStamp(operation: {
  readonly doors?: readonly Door[];
  readonly level?: RiskLevel;
  readonly raise?: readonly Pick<OperationRaise<unknown>, "level">[];
  readonly effects?: Pick<OperationEffects, "destroys">;
  readonly permission?: { readonly kind: string };
}): boolean {
  if (operation.doors?.includes("local") !== true) return false;
  // A clean-up's runs are never refused for the stamp (`productionStamp`).
  if (operation.permission?.kind === "cleanup") return false;
  return (
    operation.level === "critical" ||
    (operation.raise ?? []).some(rule => rule.level === "critical") ||
    operation.effects?.destroys === true
  );
}

/**
 * Whether a database's stamp asks for this run's leave: it is stamped
 * production, or its stamp couldn't be read, and no leave was given. The one
 * test of the stamp, which the run-time rule and the start's question share.
 */
function stampAsksLeave(
  stamp: PolicyDatabaseStamp,
  productionDatabase: boolean
): boolean {
  return (
    (stamp === "production" || stamp === "unreadable") && !productionDatabase
  );
}

/**
 * Whether a run of `operation` on this machine, on a database with this
 * stamp and this run's leave, may be refused for the stamp, asked before
 * the run is planned: before the site starts, so a start that would write
 * (a schema sync, a workflow follow-up) can start plan-only instead, and a
 * refusal leaves the database as it found it. A superset of the run-time
 * answer, as {@link mayRefuseForProductionStamp} is.
 *
 * @experimental
 */
export function mayRefuseOnThisMachine(question: {
  readonly databaseStamp?: PolicyDatabaseStamp;
  readonly productionDatabase?: boolean;
  readonly operation: Parameters<typeof mayRefuseForProductionStamp>[0];
}): boolean {
  return (
    stampAsksLeave(
      stampOf(question.databaseStamp),
      question.productionDatabase === true
    ) && mayRefuseForProductionStamp(question.operation)
  );
}

/**
 * A database stamped production, reached as if it were on this machine (an
 * SSH tunnel, a cloud SQL proxy or a forwarded port at 127.0.0.1), or one
 * whose stamp couldn't be read and so may be production's: a critical run,
 * or one that removes data for good, is refused without this run's leave.
 * Reads and ordinary writes go ahead.
 */
function productionStamp({
  databaseStamp,
  productionDatabase,
  level,
  plan,
  operation,
  cleanup,
}: Settled): PolicyAnswer | null {
  // A clean-up removes only records past their use, wherever its settings reach, and takes its own
  // data-loss consent: the stamp asks no leave of it.
  if (cleanup) return null;
  if (!stampAsksLeave(databaseStamp, productionDatabase)) return null;
  const unread = databaseStamp === "unreadable";
  if (level !== "critical" && !removesForGood(plan, operation.effects)) {
    return null;
  }
  const what = level === "critical" ? "is critical" : "removes data for good";
  return refuse(
    "PRODUCTION_DATABASE_REFUSED",
    unread
      ? `This database's environment stamp couldn't be read, so it may be production's though its address is on this machine, and this run ${what}, so nothing was changed. If you mean to run it anyway, run the same command again with --production-database.`
      : `This database is stamped production, though its address is on this machine, and this run ${what}, so nothing was changed. If you mean to run it on production's database, run the same command again with --production-database.`
  );
}

/** AI access Off, or the lock, shuts the site's doors to every caller. */
const aiAccessOff: Rule = ({ caller, door, setting, locked }) => {
  if (setting !== "off" || !AI_ACCESS_DOORS.has(door)) return null;
  return refuse(
    "RUN_REFUSED_AI_ACCESS_OFF",
    locked
      ? `${CALLER_WORDS[caller]} can't reach this site while AI is turned off where the site is deployed, so nothing was changed.`
      : `${CALLER_WORDS[caller]} can't reach this site while AI access is Off, so nothing was changed.`
  );
};

/** Above Off, the level caps agents and AI apps. */
const levelCap: Rule = ({ caller, setting, level }) => {
  if (setting === "off") return null;
  const cap = capFor(caller, setting);
  if (cap === null || levelRank(level) <= levelRank(cap)) return null;
  return {
    ...refuse(
      "AI_ACCESS_LEVEL_EXCEEDED",
      `${CALLER_WORDS[caller]} may run ${cap} work at most with AI access at ${AI_ACCESS_LEVEL_LABELS[setting]}; this run is ${level}, so nothing was changed.`
    ),
    cap,
  };
};

/**
 * Off the person's machine, a bulk change or a run that removes data for
 * good takes a safety copy first. Only the site's doors reach this rule:
 * the CLI on the person's machine has run or been refused, and the deploy
 * door takes none of these callers.
 */
const safetyCopy: Rule = ({ environment, plan, operation }) =>
  environment !== "local" && needsSafetyCopy(plan, operation.effects)
    ? safetyCopyFirst()
    : null;

/** On production, a critical run from a door's caller waits for the page. */
const approvalPage: Rule = ({ environment, level, caller, operation }) => {
  if (
    environment !== "production" ||
    level !== "critical" ||
    !PAGE_TRIGGERS.has(caller)
  ) {
    return null;
  }
  const group = approvalGroupOf(operation.id, operation.effects);
  return {
    kind: "approval-page",
    group,
    cannotBeUndone: cannotBeUndone(operation.effects),
    reason:
      group === null
        ? `${CALLER_WORDS[caller]} started a critical run on the live site, which waits for a person's approval on the approval page.`
        : `${CALLER_WORDS[caller]} started a run on the live site in "${APPROVAL_GROUP_LABELS[group]}", which waits for a person's approval on the approval page.`,
  };
};

/** The rules, in the order they are asked. */
const RULES: readonly Rule[] = Object.freeze([
  callerOnDoor,
  localMachine,
  aiAccessOff,
  levelCap,
  safetyCopy,
  approvalPage,
]);

/**
 * The highest level `caller` may run at `setting`, a level above Off, or
 * null for a caller the level does not cap.
 */
function capFor(
  caller: PolicyCaller,
  setting: Exclude<AIAccessLevel, "off">
): RiskLevel | null {
  const agentCap = AGENT_CAP[setting];
  if (caller === "agent-pass" || caller === "agent-key") return agentCap;
  if (caller === "ai-app") {
    return levelRank(agentCap) < levelRank(AI_APP_CEILING)
      ? agentCap
      : AI_APP_CEILING;
  }
  return null;
}

/**
 * Whether a run needs a safety copy first: its plan counts more than
 * {@link BULK_NUMBER} items (a count it can't tell skips this), or it
 * removes data for good. Where the plan doesn't say whether it does, a run
 * whose effects remove or overwrite data counts as doing so.
 */
function needsSafetyCopy(
  plan: PolicyPlan | null,
  effects: OperationEffects
): boolean {
  const items = plan?.items ?? null;
  if (items !== null && items > BULK_NUMBER) return true;
  return removesForGood(plan, effects);
}

/**
 * Whether a run removes data for good: as its plan says, or, where the plan
 * doesn't say, whether its effects remove or overwrite data.
 */
function removesForGood(
  plan: PolicyPlan | null,
  effects: OperationEffects
): boolean {
  return plan?.removesForGood ?? effects.destroys;
}

/**
 * The step that keeps "a safety copy comes first". Nothing in this version
 * can take a safety copy, so a run that needs one is refused before anything
 * changes rather than let through without it. Once safety copies exist,
 * this is the one place that answers with the copy as the run's first step.
 */
function safetyCopyFirst(): PolicyAnswer {
  return refuse(
    "SAFETY_COPY_NOT_AVAILABLE",
    `This run changes more than ${BULK_NUMBER} items at once or removes data for good, which needs a safety copy first, and this version of Nextly can't take one yet, so nothing was changed.`
  );
}

function refuse(
  code: PolicyRefusalCode,
  reason: string
): PolicyAnswer & { kind: "refuse" } {
  return { kind: "refuse", code, reason };
}

/** Whether `value` is one of `options`, exactly as written. */
function isOneOf<T extends string>(
  options: readonly T[],
  value: unknown
): value is T {
  return (options as readonly unknown[]).includes(value);
}
