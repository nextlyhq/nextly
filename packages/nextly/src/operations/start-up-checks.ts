/**
 * The checks the operation list must pass before Nextly starts: every
 * declaration complete and consistent with itself, and no two operations
 * claiming one ID or one set of command words. Each problem names the
 * operation and where it came from, so whoever reads the refusal knows which
 * file or plugin to change.
 *
 * Runtime checks repeat what the types already require because a plugin's
 * declaration can come from plain JavaScript, which no type checker read.
 *
 * @module operations/start-up-checks
 * @experimental
 */
// Each function on its own: semver's root loads every one it has.
import compareVersions from "semver/functions/compare.js";
import incrementVersion from "semver/functions/inc.js";
import parseVersion from "semver/functions/parse.js";
import validVersion from "semver/functions/valid.js";

import { SLUG_PATTERN } from "../shared/slug-pattern";

import {
  DOORS,
  ENTITY_PERMISSION_ACTIONS,
  RISK_LEVELS,
  SECRET_NOT_READ,
  SHARED_EXIT_CODES,
  type EntityPermissionAction,
  type OperationDefinition,
  type OperationEffects,
  type OperationExitCode,
  type RiskLevel,
  type OperationSource,
  type Door,
} from "./definition";
import { levelRank } from "./levels";

/** One contributor's operations: core's, or one plugin's. */
export interface OperationContribution {
  readonly source: OperationSource;
  readonly operations: readonly OperationDefinition[];
}

/** `<noun>.<verb>`, or one word for a top-level verb; lower case, hyphens inside a word. */
const ID_PATTERN =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/;

/** One command word: lower case, hyphens inside a word. */
const WORD_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * One word of an old name, which may also hold the colons today's commands
 * were named with (`migrate:status`, `db:sync`), so those names keep working.
 */
const OLD_WORD_PATTERN = /^[a-z][a-z0-9]*(?:[-:][a-z0-9]+)*$/;

/**
 * The doors on which an operation that needs no permission may run. The run
 * path reads the same table when it runs one (`run/access.ts`), so the two
 * checks can't disagree. Frozen at both levels, so nothing that imports it
 * can widen it.
 */
export const DOORS_WITHOUT_PERMISSION: Readonly<
  Record<"project" | "maintenance", readonly Door[]>
> = Object.freeze({
  // Only the person's own project folder holds the files it changes.
  project: Object.freeze(["local"] as const),
  // Schema upkeep runs where the person owns the database, or in a deploy.
  maintenance: Object.freeze(["local", "deploy"] as const),
});

/**
 * The only operations that may run on the deploy door, where the CLI acts as
 * the deployment against a live database: those that bring its schema up to
 * the code, or check that it is. A deploy pipeline may run nothing else.
 * A frozen array rather than a Set, since freezing a Set leaves its `add`
 * working: nothing that imports it can widen what the deploy door accepts.
 */
export const DEPLOY_DOOR_OPERATIONS: readonly string[] = Object.freeze([
  "migrate",
  "migrations.status",
  "migrations.check",
  "doctor",
]);

/**
 * The only operations that may run without access checks, by ID, and which of
 * the two kinds each is: schema upkeep (bringing the schema up to the code,
 * checking that it is, and the repairs) and project work (files in the
 * project, no site data). Only core declares them: an operation outside this
 * set, from core or a plugin, that declares either kind is refused when the
 * list is assembled, and again when it runs (`run/access.ts`). A frozen
 * object, so nothing that imports it can widen it.
 */
export const OPERATIONS_WITHOUT_PERMISSION: Readonly<
  Record<string, "maintenance" | "project">
> = Object.freeze({
  "db.reset": "maintenance",
  "db.sync": "maintenance",
  doctor: "maintenance",
  migrate: "maintenance",
  "migrations.check": "maintenance",
  "migrations.status": "maintenance",
  "repair.columns": "maintenance",
  "repair.field-groups": "maintenance",
  "repair.image-sizes": "maintenance",
  "repair.permissions": "maintenance",
  "repair.plaintext-passwords": "maintenance",
  "repair.zoned-dates": "maintenance",
  "schema.prune": "maintenance",
  // The discovery commands: they read the project's configuration and Nextly's own declarations,
  // never a site's data, and write nothing.
  "commands.list": "project",
  info: "project",
  // Prints a shell's completion script made from Nextly's own command list; reads no project file.
  completion: "project",
  "migrations.create": "project",
  "plugins.add": "project",
  // The plugins the project's configuration registers, and one plugin's details: no site data.
  "plugins.info": "project",
  "plugins.list": "project",
  // Reads the plugin catalogue shipped with Nextly and the project's configuration, no site data.
  "plugins.search": "project",
  "schema.pull": "project",
  // The project's saved-sites file: read or changed with no site data reached.
  "sites.add": "project",
  "sites.list": "project",
  "sites.remove": "project",
  // This machine's own usage-data setting: read or changed with no site data reached.
  "telemetry.disable": "project",
  "telemetry.enable": "project",
  "telemetry.reset": "project",
  "telemetry.status": "project",
  "types.check": "project",
  "types.generate": "project",
  // Moves the project's packages with its own package manager: project files, no site data.
  upgrade: "project",
  "widgets.new": "project",
});

/**
 * Whether `op` may run without access checks as `kind`: a core operation the
 * fixed set names as that kind. The one answer both the list's check and the
 * run path ask.
 */
export function mayRunWithoutPermission(
  op: Pick<OperationDefinition, "id" | "source">,
  kind: "maintenance" | "project"
): boolean {
  return (
    op.source?.kind === "core" &&
    Object.hasOwn(OPERATIONS_WITHOUT_PERMISSION, op.id) &&
    OPERATIONS_WITHOUT_PERMISSION[op.id] === kind
  );
}

/** The longest permission name the permissions table stores. */
const MAX_PERMISSION_NAME_LENGTH = 100;

/** The effects every declaration states, each a yes or a no. */
const EFFECTS = ["destroys", "idempotent", "outside", "spendsAi"] as const;

/** One rule a declaration must keep, answering the clauses it breaks. */
type DefinitionCheck = (
  op: OperationDefinition,
  contributor: OperationSource
) => string[];

/**
 * How a refusal names where an operation came from. Exported so the agent tool
 * names' refusals (`tool-names.ts`) name a source the same way.
 */
export function describeSource(source: OperationSource): string {
  return source.kind === "core" ? "core" : `plugin "${source.name}"`;
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * `value` as a refusal quotes it. Never throws: a value JSON can't write (a
 * bigint, a circular object) is described instead.
 */
function quoted(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/**
 * Whether `name` is spelled as a stored permission: an action, a hyphen,
 * then the slug it acts on, in the one shape a slug takes, no longer than the
 * column that stores it. A spelling such as `posts:read` matches no stored
 * permission, so an operation declaring it could never be allowed. The one
 * rule: the list's check and the local door's reading of a permission both
 * ask it.
 */
export function isStoredPermission(name: string): boolean {
  return (
    SLUG_PATTERN.test(name) &&
    name.indexOf("-") > 0 &&
    !name.endsWith("-") &&
    name.length <= MAX_PERMISSION_NAME_LENGTH
  );
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/**
 * Whether a run of `op` may change anything: a level above `read`, a rule that raises its level,
 * or a long operation, whose every run records a background run. A plain read changes nothing, so
 * it has no plan and no dry run of its own, and the command line opens its database read-only.
 * The one answer the list's checks and the command line's runner both read.
 */
export function mayWrite(
  op: Pick<OperationDefinition, "level" | "raise" | "long">
): boolean {
  return (
    op.long === true ||
    op.level !== "read" ||
    (Array.isArray(op.raise) && op.raise.some(isObject))
  );
}

/**
 * The start of the ID every operation that may declare the `background-run` permission has: core's
 * own operations that read and steer background runs, and no other.
 */
const BACKGROUND_RUN_OPERATIONS_PREFIX = "jobs.";

/**
 * Whether `op` may be judged on the background run it reads or steers (`background-run`): core's
 * own `jobs.` operations alone, which read and steer the one run record. The one answer both the
 * list's check and the run path ask.
 */
export function mayFollowBackgroundRuns(
  op: Pick<OperationDefinition, "id" | "source">
): boolean {
  return (
    op.source?.kind === "core" &&
    typeof op.id === "string" &&
    op.id.startsWith(BACKGROUND_RUN_OPERATIONS_PREFIX)
  );
}

/**
 * The start of the ID every operation that may declare the `own-approval-requests` permission
 * has: core's own operations on the caller's approval requests, and no other.
 */
const OWN_APPROVAL_REQUESTS_OPERATIONS_PREFIX = "approvals.";

/**
 * Whether `op` may be handed the caller's own approval requests (`own-approval-requests`): core's
 * own `approvals.` operations alone. The one answer both the list's check and the run path ask.
 *
 * @experimental
 */
export function mayReadOwnApprovalRequests(
  op: Pick<OperationDefinition, "id" | "source">
): boolean {
  return (
    op.source?.kind === "core" &&
    typeof op.id === "string" &&
    op.id.startsWith(OWN_APPROVAL_REQUESTS_OPERATIONS_PREFIX)
  );
}

/**
 * The starts of the IDs the operations that may declare the `entity` permission have: core's own
 * operations on entries and on deleted entries, and no other.
 */
const ENTITY_OPERATIONS_PREFIXES = ["content.", "trash."] as const;

/**
 * Whether `op` may be judged on the collection or Single its input names (`entity`): core's own
 * `content.` and `trash.` operations alone. The one answer both the list's check and the run path
 * ask.
 *
 * @experimental
 */
export function mayBeJudgedOnEntity(
  op: Pick<OperationDefinition, "id" | "source">
): boolean {
  return (
    op.source?.kind === "core" &&
    typeof op.id === "string" &&
    ENTITY_OPERATIONS_PREFIXES.some(prefix => op.id.startsWith(prefix))
  );
}

/**
 * Whether `action` is one an `entity` permission may name. Asked by the list's check and again by
 * the run path, which would otherwise make a permission name out of any word.
 *
 * @experimental
 */
export function isEntityPermissionAction(
  action: unknown
): action is EntityPermissionAction {
  return ENTITY_PERMISSION_ACTIONS.some(known => known === action);
}

/**
 * The start of the ID every operation that may declare the `review-state` permission has: core's
 * own operations on review state, and no other.
 */
const REVIEW_STATE_OPERATIONS_PREFIX = "workflows.";

/**
 * Whether `op` may read review state with no stored permission of its own (`review-state`): core's
 * own `workflows.` operations alone, whose service decides what the caller may see. The one answer
 * both the list's check and the run path ask.
 *
 * @experimental
 */
export function mayReadReviewState(
  op: Pick<OperationDefinition, "id" | "source">
): boolean {
  return (
    op.source?.kind === "core" &&
    typeof op.id === "string" &&
    op.id.startsWith(REVIEW_STATE_OPERATIONS_PREFIX)
  );
}

/** Core, or a plugin with a name: nothing else may register an operation. */
function isSource(value: unknown): value is OperationSource {
  if (!isObject(value) || !("kind" in value)) return false;
  if (value.kind === "core") return true;
  return (
    value.kind === "plugin" && "name" in value && isNonEmptyText(value.name)
  );
}

function sameSource(a: OperationSource, b: OperationSource): boolean {
  if (a.kind === "core" || b.kind === "core") return a.kind === b.kind;
  return a.name === b.name;
}

/** Whether `words` is a non-empty list of words that `pattern` accepts. */
function areWords(words: unknown, pattern: RegExp): words is string[] {
  return (
    Array.isArray(words) &&
    words.length > 0 &&
    words.every(word => typeof word === "string" && pattern.test(word))
  );
}

function commandProblems(
  words: unknown,
  what: "command" | "old name"
): string[] {
  if (!Array.isArray(words) || words.length === 0) {
    return [`its ${what} has no words`];
  }
  const pattern = what === "command" ? WORD_PATTERN : OLD_WORD_PATTERN;
  const allowed =
    what === "command"
      ? "lower case letters, digits and inner hyphens"
      : "lower case letters, digits and inner hyphens or colons";
  return words
    .filter(word => typeof word !== "string" || !pattern.test(word))
    .map(word => `its ${what} word ${quoted(word)} is not ${allowed}`);
}

/** It says it comes from whoever registered it. */
const sourceProblems: DefinitionCheck = (op, contributor) => {
  const declared: unknown = op.source;
  if (isSource(declared) && sameSource(contributor, declared)) return [];
  const claimed = isSource(declared) ? describeSource(declared) : "nowhere";
  return [
    `it says it comes from ${claimed}, but ${describeSource(contributor)} registered it`,
  ];
};

/** Its command words, summary and description. */
const textProblems: DefinitionCheck = op => {
  const problems = commandProblems(op.command, "command");
  if (!isNonEmptyText(op.summary)) problems.push("it has no summary");
  else if (/[\r\n]/.test(op.summary)) {
    problems.push("its summary is more than one line");
  }
  if (!isNonEmptyText(op.description)) {
    problems.push("it has no description for agents");
  }
  return problems;
};

/** Its input and output are schemas the list can read. */
const schemaProblems: DefinitionCheck = op =>
  (["input", "output"] as const)
    .filter(name => {
      const standard = op[name]?.["~standard"];
      return (
        standard?.version !== 1 ||
        typeof standard.vendor !== "string" ||
        typeof standard.validate !== "function"
      );
    })
    .map(name => `its ${name} schema is not a Standard Schema`);

/** Its level: one of the known levels. */
const levelProblems: DefinitionCheck = op => {
  if (!RISK_LEVELS.includes(op.level)) {
    return [
      `its level ${quoted(op.level)} is not one of ${RISK_LEVELS.join(", ")}`,
    ];
  }
  return [];
};

/** A raise rule as plain JavaScript may hand it over: any value in any field. */
type UncheckedRule = Readonly<
  Partial<Record<"when" | "level" | "applies", unknown>>
>;

function isRiskLevel(value: unknown): value is RiskLevel {
  return RISK_LEVELS.some(level => level === value);
}

/** Where a rule's level sits against the operation's: known, and not lower. */
function raiseLevelProblems(
  op: OperationDefinition,
  rule: UncheckedRule,
  when: string
): string[] {
  if (!isRiskLevel(rule.level)) {
    return [
      `a raise rule's level ${quoted(rule.level)} is not one of ${RISK_LEVELS.join(", ")}`,
    ];
  }
  if (isRiskLevel(op.level) && levelRank(rule.level) < levelRank(op.level)) {
    return [
      `its raise rule "${when}" would lower the level from ${op.level} to ${rule.level}; an input may only raise it`,
    ];
  }
  return [];
}

/**
 * Its applies(): a function that answers at once. One written to answer
 * later hands back a promise, which is not a yes or a no.
 */
function appliesProblems(applies: unknown, when: string): string[] {
  if (typeof applies !== "function") {
    return [`its raise rule "${when}" has no applies()`];
  }
  if (Object.prototype.toString.call(applies) === "[object AsyncFunction]") {
    return [
      `its raise rule "${when}" answers later; applies() must answer yes or no at once`,
    ];
  }
  return [];
}

function raiseRuleProblems(
  op: OperationDefinition,
  rule: UncheckedRule
): string[] {
  const when = isNonEmptyText(rule.when) ? rule.when : quoted(rule.when);
  const problems = isNonEmptyText(rule.when)
    ? []
    : ["a raise rule does not say when it applies"];
  return problems.concat(
    raiseLevelProblems(op, rule, when),
    appliesProblems(rule.applies, when)
  );
}

/**
 * Every rule that raises its level only raises it. Declared as a list of
 * objects, since a plain JavaScript declaration may hold anything there.
 */
const raiseProblems: DefinitionCheck = op => {
  const rules: unknown = op.raise ?? [];
  if (!Array.isArray(rules)) return ["its raise rules are not a list"];
  return rules.flatMap((rule: unknown) =>
    isObject(rule)
      ? raiseRuleProblems(op, rule)
      : ["a raise rule is not an object"]
  );
};

/** Each effect stated, and none a read could not have. */
const effectsProblems: DefinitionCheck = op => {
  const effects: Partial<OperationEffects> = op.effects ?? {};
  const problems = EFFECTS.filter(key => typeof effects[key] !== "boolean").map(
    key => `its effects do not say whether it ${key}`
  );
  if (op.level === "read" && effects.destroys === true) {
    problems.push("its level is read but it destroys data");
  }
  return problems;
};

/** Its doors: a list of known doors, each named once. */
const doorsProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.doors) || op.doors.length === 0) {
    return ["it names no doors"];
  }
  const problems = op.doors
    .filter(door => !DOORS.includes(door))
    .map(door => `its door ${quoted(door)} is not one of ${DOORS.join(", ")}`);
  if (new Set(op.doors).size !== op.doors.length) {
    problems.push("it names a door twice");
  }
  return problems;
};

/**
 * What a read says of its answer: whether it shows what the site holds, a yes or a no. Core's own
 * reads must say it, so a new one can't be let past a coding tool's person by being forgotten; a
 * plugin's that doesn't is taken as a yes (`showsWhatTheSiteHolds`).
 */
const siteDataMarkProblems: DefinitionCheck = (op, contributor) => {
  if (op.showsSiteData === undefined) {
    return contributor.kind === "core" && !mayWrite(op)
      ? [
          "it only reads and does not say whether its answer shows what the site holds (showsSiteData)",
        ]
      : [];
  }
  return typeof op.showsSiteData === "boolean"
    ? []
    : [
        `its mark for showing what the site holds is ${quoted(op.showsSiteData)}, not true or false`,
      ];
};

/**
 * Whether the answer of a read may show what the site holds: yes unless it says it doesn't.
 *
 * @experimental
 */
export function showsWhatTheSiteHolds(
  op: Pick<OperationDefinition, "showsSiteData">
): boolean {
  return op.showsSiteData !== false;
}

/** The chat mark: a yes or a no, and a yes only with the chat door. */
const chatMarkProblems: DefinitionCheck = op => {
  if (op.chatExposed === undefined) return [];
  if (typeof op.chatExposed !== "boolean") {
    return [`its chat mark is ${quoted(op.chatExposed)}, not true or false`];
  }
  if (
    op.chatExposed &&
    !(Array.isArray(op.doors) && op.doors.includes("chat"))
  ) {
    return [
      "it is marked as seen by chat apps but does not run on the chat door",
    ];
  }
  return [];
};

/** Only core's fixed set of schema operations runs on the deploy door. */
const deployDoorProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.doors) || !op.doors.includes("deploy")) return [];
  if (op.source?.kind !== "core") {
    return ["a plugin's operation may not run on the deploy door"];
  }
  if (!DEPLOY_DOOR_OPERATIONS.includes(op.id)) {
    return [
      `it runs on the deploy door, which only ${DEPLOY_DOOR_OPERATIONS.join(", ")} may`,
    ];
  }
  // The deployment acts as itself, holding no person's stored permissions,
  // so what runs there is declared as schema upkeep.
  if (op.permission?.kind === "maintenance") return [];
  return [
    "it runs on the deploy door but is not a maintenance operation; the deployment holds no stored permission",
  ];
};

/** Its tool name and docs link, each text when given. */
const optionalTextProblems: DefinitionCheck = op =>
  (["toolName", "docs"] as const)
    .filter(key => op[key] !== undefined && !isNonEmptyText(op[key]))
    .map(key => `its ${key} is ${quoted(op[key])}, not text`);

/** An operation that reads only its plugin's own data, unchecked. */
function ownDataProblems(op: OperationDefinition): string[] {
  const problems: string[] = [];
  if (op.source?.kind !== "plugin") {
    problems.push(
      "only a plugin's operation may read its own data without a permission"
    );
  }
  if (mayWrite(op)) {
    problems.push(
      "an operation without a permission for its own data may only read"
    );
  }
  return problems;
}

/**
 * An operation judged on the run it reads or steers: only core's own `jobs.` operations, which
 * read and steer the one run record, are judged that way.
 */
function backgroundRunProblems(op: OperationDefinition): string[] {
  if (mayFollowBackgroundRuns(op)) return [];
  return [
    `it is judged on the background run it reads or steers (background-run), which only core's own ${BACKGROUND_RUN_OPERATIONS_PREFIX}* operations may be`,
  ];
}

/**
 * An operation handed the caller's own approval requests: only core's own `approvals.`
 * operations, which read and withdraw them, are handed them.
 */
function ownApprovalRequestsProblems(op: OperationDefinition): string[] {
  if (mayReadOwnApprovalRequests(op)) return [];
  return [
    `it is handed the caller's own approval requests (own-approval-requests), which only core's own ${OWN_APPROVAL_REQUESTS_OPERATIONS_PREFIX}* operations may be`,
  ];
}

/**
 * An operation judged on the collection or Single its input names: only core's own `content.` and
 * `trash.` operations are, each for one action a stored permission may name.
 */
function entityProblems(op: OperationDefinition): string[] {
  const problems: string[] = [];
  if (!mayBeJudgedOnEntity(op)) {
    problems.push(
      `it is judged on the collection or Single its input names (entity), which only core's own ${ENTITY_OPERATIONS_PREFIXES.map(prefix => `${prefix}*`).join(" and ")} operations may be`
    );
  }
  const action: unknown =
    op.permission.kind === "entity" ? op.permission.action : undefined;
  if (!isEntityPermissionAction(action)) {
    problems.push(
      `its permission's action is ${quoted(action)}, not one of ${ENTITY_PERMISSION_ACTIONS.join(", ")}`
    );
  }
  return problems;
}

/** A project or maintenance operation stays on the doors it is safe on. */
function unpermittedDoorProblems(
  op: OperationDefinition,
  kind: "project" | "maintenance"
): string[] {
  const allowed = DOORS_WITHOUT_PERMISSION[kind];
  // A doors value that is not a list is refused on its own.
  const doors: readonly string[] = Array.isArray(op.doors) ? op.doors : [];
  const outside = doors.filter(
    door => !(allowed as readonly string[]).includes(door)
  );
  if (outside.length === 0) return [];
  return [
    `a ${kind} operation runs only on ${allowed.join(" and ")}, not ${outside.map(door => (typeof door === "string" ? door : quoted(door))).join(", ")}`,
  ];
}

/** A permission name, spelled as stored. */
function permissionNameProblems(name: unknown): string[] {
  if (!isNonEmptyText(name)) return ["its permission has no name"];
  if (isStoredPermission(name)) return [];
  return [
    `its permission ${quoted(name)} is not spelled as permissions are stored (<action>-<slug>, as read-posts)`,
  ];
}

/**
 * An operation that reads review state as whoever asks: only core's own `workflows.` operations,
 * and only a read. A step taken in review is a change the person needs a permission for, so an
 * operation that may write never comes in under a kind that names none.
 */
function reviewStateProblems(op: OperationDefinition): string[] {
  return [
    ...(mayReadReviewState(op)
      ? []
      : [
          `it reads review state as whoever asks (review-state), which only core's own ${REVIEW_STATE_OPERATIONS_PREFIX}* operations may`,
        ]),
    ...(mayWrite(op)
      ? [
          "it may change something, and an operation judged by review-state only reads: name the permission the change needs",
        ]
      : []),
  ];
}

/**
 * The kinds that need no stored permission and are judged otherwise, each with the check of who
 * may declare it. The two that run without access checks (`project`, `maintenance`) are judged
 * below, on the fixed set and the doors.
 */
const JUDGED_OTHERWISE: Readonly<
  Record<
    | "own-data"
    | "background-run"
    | "own-approval-requests"
    | "entity"
    | "review-state",
    (op: OperationDefinition) => string[]
  >
> = {
  "own-data": ownDataProblems,
  "background-run": backgroundRunProblems,
  "own-approval-requests": ownApprovalRequestsProblems,
  entity: entityProblems,
  "review-state": reviewStateProblems,
};

/** Whether `kind` is one of the kinds judged otherwise. */
function isJudgedOtherwise(
  kind: unknown
): kind is keyof typeof JUDGED_OTHERWISE {
  return typeof kind === "string" && Object.hasOwn(JUDGED_OTHERWISE, kind);
}

/** The permission it needs, or why it needs none and where that is safe. */
const permissionProblems: DefinitionCheck = op => {
  const permission: Partial<{ kind: unknown; name: unknown; reason: unknown }> =
    op.permission ?? {};
  if (permission.kind === "permission")
    return permissionNameProblems(permission.name);
  if (
    permission.kind !== "project" &&
    permission.kind !== "maintenance" &&
    !isJudgedOtherwise(permission.kind)
  ) {
    return ["it does not say which permission it needs, or why it needs none"];
  }
  const problems = isNonEmptyText(permission.reason)
    ? []
    : [`it needs no permission (${permission.kind}) but gives no reason`];
  if (isJudgedOtherwise(permission.kind)) {
    return problems.concat(JUDGED_OTHERWISE[permission.kind](op));
  }
  if (!mayRunWithoutPermission(op, permission.kind)) {
    problems.push(
      `it runs without access checks (${permission.kind}), which only core's fixed set of ${permission.kind} operations may`
    );
  }
  return problems.concat(unpermittedDoorProblems(op, permission.kind));
};

/**
 * Whether it offers a dry run, which every writer must, except one that only
 * changes project files on the person's machine.
 */
const dryRunProblems: DefinitionCheck = op => {
  if (typeof op.dryRun !== "boolean") {
    return ["it does not say whether it supports a dry run"];
  }
  // An unknown level is refused on its own; whether it writes is not known.
  if (!RISK_LEVELS.includes(op.level)) return [];
  const writes = mayWrite(op);
  if (writes && op.permission?.kind !== "project" && !op.dryRun) {
    return ["it writes but offers no dry run"];
  }
  return [];
};

/**
 * Its own code: a `run`, and a `plan` wherever it may write, since a run that
 * changes something is planned first (its level, what it sets off, the
 * fingerprint a bound run is held to). A plain read has no plan.
 */
const handlerProblems: DefinitionCheck = op => {
  const problems: string[] = [];
  if (typeof op.run !== "function") problems.push("it has no run()");
  if (op.plan !== undefined && typeof op.plan !== "function") {
    problems.push(`its plan is ${quoted(op.plan)}, not a function`);
  } else if (
    op.plan === undefined &&
    RISK_LEVELS.includes(op.level) &&
    mayWrite(op)
  ) {
    problems.push("it may write but has no plan()");
  }
  return problems;
};

/** Whether it runs in the background. */
const longProblems: DefinitionCheck = op =>
  typeof op.long === "boolean"
    ? []
    : ["it does not say whether it is long-running"];

/** At least one example, each with a summary; parsing them comes later. */
const exampleShapeProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.examples) || op.examples.length === 0) {
    return ["it has no example"];
  }
  return op.examples
    .filter(example => !isNonEmptyText(example?.summary))
    .map(() => "an example has no summary");
};

function exitCodeProblems({ code, meaning }: OperationExitCode): string[] {
  const problems: string[] = [];
  if (!Number.isInteger(code) || code < 0 || code > 255) {
    problems.push(
      `its exit code ${quoted(code)} is not a whole number from 0 to 255`
    );
  } else if (code !== 2 && code in SHARED_EXIT_CODES) {
    problems.push(
      `it gives exit code ${quoted(code)} a meaning of its own; ${quoted(code)} always means "${SHARED_EXIT_CODES[code]}"`
    );
  }
  if (!isNonEmptyText(meaning)) {
    problems.push(`its exit code ${quoted(code)} has no meaning`);
  }
  return problems;
}

/** The exit codes it adds, none redefining a shared one or listed twice. */
const exitCodesProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.exitCodes)) {
    return ["it does not list the exit codes it adds"];
  }
  const entries: unknown[] = op.exitCodes;
  const listed = entries.filter(isObject) as OperationExitCode[];
  const problems = listed.flatMap(exitCodeProblems);
  if (listed.length < entries.length) {
    problems.push("an exit code entry is not an object");
  }
  const codes = listed.map(entry => entry.code);
  for (const code of new Set(codes)) {
    if (codes.indexOf(code) !== codes.lastIndexOf(code)) {
      problems.push(`it lists exit code ${quoted(code)} twice`);
    }
  }
  return problems;
};

/**
 * The earliest release an old command name added in `addedIn` may be removed from: three releases
 * after it (the prerelease number for a prerelease, the patch otherwise) and, for one added in a
 * prerelease before the first beta, not before that beta. Alpha releases can come days apart, so
 * three of them alone would not give a script that types the old name time to change.
 */
function earliestOldNameRemoval(addedIn: string): string | null {
  const parsed = parseVersion(addedIn);
  if (parsed === null) return null;
  const prerelease = parsed.prerelease.length > 0;
  let threeOn: string | null = addedIn;
  for (let release = 0; release < 3 && threeOn !== null; release++) {
    threeOn = incrementVersion(threeOn, prerelease ? "prerelease" : "patch");
  }
  if (threeOn === null || !prerelease) return threeOn;
  const firstBeta = `${parsed.major}.${parsed.minor}.${parsed.patch}-beta.0`;
  return compareVersions(threeOn, firstBeta) < 0 ? firstBeta : threeOn;
}

/**
 * Why one old command name's releases do not keep it long enough, or undefined where they do:
 * each must be a version, and the earliest release that may remove it no sooner than
 * `earliestOldNameRemoval`, both releases named so the declaration can be fixed.
 */
function oldNameReleaseProblem(
  words: readonly string[],
  addedIn: string,
  removableFrom: string
): string | undefined {
  const name = `"nextly ${words.join(" ")}"`;
  const notVersion = [addedIn, removableFrom].find(
    release => validVersion(release) === null
  );
  if (notVersion !== undefined) {
    return `its old name ${name} names ${quoted(notVersion)} as a release, which is not a version`;
  }
  const earliest = earliestOldNameRemoval(addedIn);
  if (earliest !== null && compareVersions(removableFrom, earliest) < 0) {
    return `its old name ${name} may be removed from ${removableFrom}, before ${earliest}: an old name is kept until the first beta and for at least three releases after the one that renamed it (${addedIn})`;
  }
  return undefined;
}

/** One old name's problems: its words, then the releases that bound it. */
function oldNameProblems(alias: OperationDefinition["aliases"][number]) {
  const problems = commandProblems(alias?.command, "old name");
  if (
    !isNonEmptyText(alias?.addedIn) ||
    !isNonEmptyText(alias?.removableFrom)
  ) {
    problems.push(
      "an old name does not say the release that added it and the earliest that may remove it"
    );
    return problems;
  }
  // The releases are read only once the words could be, so the problem can name the old name.
  if (problems.length > 0) return problems;
  const release = oldNameReleaseProblem(
    alias.command,
    alias.addedIn,
    alias.removableFrom
  );
  return release === undefined ? problems : [...problems, release];
}

/** Its old names, each with the releases that bound it. */
const aliasesProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.aliases)) return ["it does not list its old names"];
  return op.aliases.flatMap(oldNameProblems);
};

/**
 * The version of its result's shape, which `--json` names it by
 * (`nextly.<id>/<version>`): a whole number from 1.
 */
const versionProblems: DefinitionCheck = op =>
  Number.isInteger(op.version) && op.version >= 1
    ? []
    : [`its version is ${quoted(op.version)}, not a whole number from 1`];

/**
 * Why one old agent tool name's releases do not hold it long enough, or
 * undefined where they do: each must be a version, and the earliest release
 * that may remove it at least the next minor release after the one that added
 * it, so agents calling the old name get a whole minor release to move.
 */
function toolNameAliasReleaseProblem(
  name: string,
  addedIn: string,
  removableFrom: string
): string | undefined {
  const notVersion = [addedIn, removableFrom].find(
    release => validVersion(release) === null
  );
  if (notVersion !== undefined) {
    return `its old agent tool name "${name}" names ${quoted(notVersion)} as a release, which is not a version`;
  }
  const nextMinor = incrementVersion(addedIn, "minor");
  if (nextMinor === null || compareVersions(removableFrom, nextMinor) < 0) {
    return `its old agent tool name "${name}" may be removed from ${removableFrom}, less than one minor release after ${addedIn}`;
  }
  return undefined;
}

/**
 * Its old agent tool names, when it declares any: each with its name and the
 * releases that bound it. The names themselves are held to the tool-name rule
 * with the current ones (`tool-names.ts`).
 */
const toolNameAliasesProblems: DefinitionCheck = op => {
  if (op.toolNameAliases === undefined) return [];
  if (!Array.isArray(op.toolNameAliases)) {
    return [
      `its old agent tool names are ${quoted(op.toolNameAliases)}, not a list`,
    ];
  }
  return op.toolNameAliases.flatMap((alias: unknown) => {
    const { name, addedIn, removableFrom } = (alias ?? {}) as Record<
      string,
      unknown
    >;
    if (
      !isNonEmptyText(name) ||
      !isNonEmptyText(addedIn) ||
      !isNonEmptyText(removableFrom)
    ) {
      return [
        "an old agent tool name does not say its name, the release that added it and the earliest that may remove it",
      ];
    }
    const problem = toolNameAliasReleaseProblem(name, addedIn, removableFrom);
    return problem === undefined ? [] : [problem];
  });
};

/** Whether it is experimental or stable. */
const stabilityProblems: DefinitionCheck = op =>
  op.stability === "experimental" || op.stability === "stable"
    ? []
    : [
        `its stability ${quoted(op.stability)} is neither experimental nor stable`,
      ];

/** The secret mark: yes, or left out. */
const secretMarkProblems: DefinitionCheck = op =>
  op.printsSecret === undefined || op.printsSecret === true
    ? []
    : [
        `its secret mark is ${quoted(op.printsSecret)}; it may only be true, or left out`,
      ];

/** An environment variable's name as a secret input names it. */
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,99}$/;

/** Whether `value` is an object whose fields can be read by name. */
function isFieldRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}

/**
 * The input's top-level fields and whether each takes text, as its JSON Schema publishes them;
 * undefined where the schema publishes none, or fails to.
 */
function textFieldsOf(input: unknown): Map<string, boolean> | undefined {
  try {
    const standard = (input as { "~standard"?: unknown } | null)?.[
      "~standard"
    ] as
      | {
          jsonSchema?: {
            input?: (options: { target: string }) => unknown;
          };
        }
      | undefined;
    const json = standard?.jsonSchema?.input?.({ target: "draft-2020-12" });
    if (!isFieldRecord(json) || !isFieldRecord(json.properties))
      return undefined;
    return new Map(
      Object.entries(json.properties).map(([name, field]) => [
        name,
        isFieldRecord(field) && field.type === "string",
      ])
    );
  } catch {
    return undefined;
  }
}

/**
 * The secret inputs: a list of a field and an environment variable each, each field once, a
 * top-level text field of the input where its schema says, never taken as a word, and never on
 * an operation chat apps may see, since a chat keeps what was said in it.
 */
const secretInputsProblems: DefinitionCheck = op => {
  const secrets: unknown = op.secretInputs;
  if (secrets === undefined) return [];
  if (!isSecretInputList(secrets)) {
    return [
      `its secret inputs are ${quoted(secrets)}, not a list of { field, env } with an environment variable's name in upper case`,
    ];
  }
  const fields = secrets.map(entry => entry.field);
  return [
    ...(new Set(fields).size === fields.length
      ? []
      : ["it names one secret input twice"]),
    ...(op.chatExposed === true ||
    (Array.isArray(op.doors) && op.doors.includes("chat"))
      ? [
          "it takes a secret input and runs on the chat door, which keeps what was said in it",
        ]
      : []),
    ...fields.flatMap(field => secretFieldProblems(op, field)),
  ];
};

/** Whether `secrets` is a non-empty list of { field, env }, each env a variable's name. */
function isSecretInputList(
  secrets: unknown
): secrets is { field: string; env: string }[] {
  return (
    Array.isArray(secrets) &&
    secrets.length > 0 &&
    secrets.every(
      (entry: unknown) =>
        isFieldRecord(entry) &&
        isNonEmptyText(entry.field) &&
        typeof entry.env === "string" &&
        ENV_NAME_PATTERN.test(entry.env)
    )
  );
}

/** Why one secret field can't be one: taken as a word, or not a top-level text field. */
function secretFieldProblems(op: OperationDefinition, field: string): string[] {
  const words = Array.isArray(op.positional) ? op.positional : [];
  const shape = textFieldsOf(op.input);
  return [
    ...(words.includes(field)
      ? [`it takes its secret input ${quoted(field)} as a word`]
      : []),
    ...(shape !== undefined && shape.get(field) !== true
      ? [
          `its secret input ${quoted(field)} is not a top-level text field of its input`,
        ]
      : []),
  ];
}

/** The mark of an act kept for a person: yes, or left out. */
const personOnlyMarkProblems: DefinitionCheck = op =>
  op.personOnly === undefined || op.personOnly === true
    ? []
    : [
        `its person-only mark is ${quoted(op.personOnly)}; it may only be true, or left out`,
      ];

/** Why a page-only operation could be run past the approval page, one reason each. */
function pageOnlyShapeProblems(op: OperationDefinition): string[] {
  const problems: string[] = [];
  // Only the site's command door holds a run for the approval page: on any
  // other door it would have no way to run at all, or would run past it.
  if (
    !Array.isArray(op.doors) ||
    op.doors.length !== 1 ||
    op.doors[0] !== "site"
  ) {
    problems.push(
      "it runs only once approved on the approval page, so its one door is the site's"
    );
  }
  if (op.level !== "critical") {
    problems.push(
      `it runs only once approved on the approval page, so it is critical, not ${quoted(op.level)}`
    );
  }
  // A long operation's run is recorded with its input before anything
  // decides it, and is let go by a data run, never by the page's decision.
  if (op.long !== false) {
    problems.push(
      "it runs only once approved on the approval page, so it is not long-running"
    );
  }
  if (typeof op.plan !== "function") {
    problems.push(
      "it runs only once approved on the approval page, which shows its plan, and it has no plan()"
    );
  }
  if (op.chatExposed === true) {
    problems.push(
      "it runs only once approved on the approval page, so chat apps never see it"
    );
  }
  if (op.personOnly === true) {
    problems.push(
      "it is kept for a person, whose own sign-in the approval page has no part in, and runs only once approved on the page"
    );
  }
  return problems;
}

/**
 * The page-only and hand-over marks: each yes, or left out. A page-only
 * operation runs on the site's door alone, is critical, never long, has a
 * plan and is kept from chat apps; one that hands a secret over is
 * page-only, so the secret reaches only the approving person, and is core's,
 * since a run that hands a secret over is given a way to make one.
 */
const pageOnlyMarkProblems: DefinitionCheck = op => [
  ...yesOrLeftOut("page-only", op.pageOnly),
  ...yesOrLeftOut("hand-over", op.handsOver),
  ...(op.pageOnly === true ? pageOnlyShapeProblems(op) : []),
  ...(op.handsOver === true ? handOverProblems(op) : []),
];

/** Why a mark named `name` is not a yes or left out, if it isn't. */
function yesOrLeftOut(name: string, mark: unknown): string[] {
  return mark === undefined || mark === true
    ? []
    : [`its ${name} mark is ${quoted(mark)}; it may only be true, or left out`];
}

/** Why an operation that hands a secret over may not, one reason each. */
function handOverProblems(op: OperationDefinition): string[] {
  const problems: string[] = [];
  if (op.pageOnly !== true) {
    problems.push(
      "it hands a secret over, so it runs only once approved on the approval page, and is not marked page-only"
    );
  }
  if (op.source?.kind !== "core") {
    problems.push(
      "it hands a secret over, which only Nextly's own operations may"
    );
  }
  return problems;
}

/**
 * What it does to content: reads it, at the read level, or writes it, above it; or left out. A
 * write declared at the read level would let an agent change content under a read's approval.
 */
const contentMarkProblems: DefinitionCheck = op => {
  if (op.content === undefined) return [];
  if (op.content !== "read" && op.content !== "write") {
    return [`its content mark ${quoted(op.content)} is neither read nor write`];
  }
  if (op.content === "write" && op.level === "read") {
    return ["it writes content but is declared at the read level"];
  }
  if (op.content === "read" && op.level !== "read") {
    return [
      `it only reads content but is declared at the ${quoted(op.level)} level`,
    ];
  }
  return [];
};

/**
 * The fields its command takes as words: a list of field names, each once, and each a text field
 * of the input, which every example gives as text. A field a word can't carry would be refused by
 * the input schema on every run that gave it.
 */
const positionalProblems: DefinitionCheck = op => {
  if (op.positional === undefined) return [];
  if (
    !Array.isArray(op.positional) ||
    !op.positional.every(name => isNonEmptyText(name))
  ) {
    return [
      `its positional fields are ${quoted(op.positional)}, not a list of field names`,
    ];
  }
  if (new Set(op.positional).size !== op.positional.length) {
    return ["it names one positional field twice"];
  }
  const examples: readonly unknown[] = Array.isArray(op.examples)
    ? op.examples
    : [];
  const last = op.positional.at(-1);
  return op.positional
    .filter(field =>
      examples.some(example => {
        const input = (example as { input?: unknown } | null)?.input;
        if (typeof input !== "object" || input === null) return true;
        const value = (input as Record<string, unknown>)[field];
        // The last may take every word left: a list of text, or none given.
        if (field === last && (value === undefined || isTextList(value))) {
          return false;
        }
        return typeof value !== "string";
      })
    )
    .map(
      field =>
        `it takes ${quoted(field)} as a word, and an example does not give it as text`
    );
};

/** A field of a declaration's `retiredFlags`, read whatever was declared there. */
function retiredField(op: OperationDefinition, field: string): unknown {
  const retired: unknown = op.retiredFlags;
  return typeof retired === "object" && retired !== null
    ? (retired as Record<string, unknown>)[field]
    : undefined;
}

/** What is wrong with a declaration's retired flags themselves, or nothing. */
function retiredFlagListProblems(flags: unknown): string[] {
  const allFlags =
    Array.isArray(flags) &&
    flags.length > 0 &&
    flags.every(flag => isNonEmptyText(flag) && flag.startsWith("-"));
  if (!allFlags) {
    return [
      `its retired flags are ${quoted(flags)}, not a list of flags such as "--force-unlock"`,
    ];
  }
  return new Set(flags).size === flags.length
    ? []
    : ["it names one retired flag twice"];
}

/**
 * The flags kept for work the command no longer does: left out, or a list of at least one flag as
 * a command line declares it, each once, with the refusal a run given one ends with. A flag that
 * is not one would be refused by the command line before the run could say where the work went.
 */
const retiredFlagsProblems: DefinitionCheck = op => {
  if (op.retiredFlags === undefined) return [];
  return [
    ...retiredFlagListProblems(retiredField(op, "flags")),
    ...(typeof retiredField(op, "refusal") === "function"
      ? []
      : ["its retired flags name no refusal to end a run with"]),
  ];
};

/** Whether `value` is a list of text. */
function isTextList(value: unknown): boolean {
  return (
    Array.isArray(value) && value.every(entry => typeof entry === "string")
  );
}

/** Every rule a declaration keeps on its own, in the order a refusal lists them. */
const DEFINITION_CHECKS: readonly DefinitionCheck[] = [
  sourceProblems,
  textProblems,
  schemaProblems,
  levelProblems,
  raiseProblems,
  effectsProblems,
  doorsProblems,
  chatMarkProblems,
  siteDataMarkProblems,
  deployDoorProblems,
  permissionProblems,
  dryRunProblems,
  handlerProblems,
  longProblems,
  secretMarkProblems,
  secretInputsProblems,
  personOnlyMarkProblems,
  pageOnlyMarkProblems,
  contentMarkProblems,
  positionalProblems,
  retiredFlagsProblems,
  exampleShapeProblems,
  exitCodesProblems,
  versionProblems,
  aliasesProblems,
  toolNameAliasesProblems,
  stabilityProblems,
  optionalTextProblems,
];

/** Why each of `op`'s examples does not parse against its input schema. */
async function examplesProblems(op: OperationDefinition): Promise<string[]> {
  const problems: string[] = [];
  for (const example of op.examples) {
    let result: Awaited<ReturnType<(typeof op.input)["~standard"]["validate"]>>;
    try {
      result = await op.input["~standard"].validate(example.input);
    } catch (error) {
      // A hand-made schema may throw rather than answer; the refusal still
      // names the operation it belongs to.
      const reason = error instanceof Error ? error.message : quoted(error);
      problems.push(
        `its example "${example.summary}" could not be checked: ${reason}`
      );
      continue;
    }
    const problem = exampleResultProblem(example.summary, result);
    if (problem) {
      problems.push(problem);
      continue;
    }
    const dryRunProblem = await dryRunPlaceholderProblem(op, example);
    if (dryRunProblem) problems.push(dryRunProblem);
  }
  return problems;
}

/**
 * Why `example`, with each secret field holding what a dry run sends in its place
 * (`SECRET_NOT_READ`), no longer parses, on an operation with a dry run: a schema that refuses
 * the placeholder (a minimum length, a pattern) would refuse every dry run of it, whatever the
 * secret. Asked of the input schema itself, with an example that parses otherwise.
 */
async function dryRunPlaceholderProblem(
  op: OperationDefinition,
  example: OperationDefinition["examples"][number]
): Promise<string | undefined> {
  const secrets = op.secretInputs ?? [];
  if (op.dryRun !== true || secrets.length === 0 || !isObject(example.input)) {
    return undefined;
  }
  const input: Record<string, unknown> = { ...example.input };
  for (const secret of secrets) input[secret.field] = SECRET_NOT_READ;
  const fields = secrets.map(secret => quoted(secret.field)).join(", ");
  try {
    const result: unknown = await op.input["~standard"].validate(input);
    return hasIssues(result)
      ? `its secret inputs (${fields}) refuse ${quoted(SECRET_NOT_READ)}, what a dry run sends in their place (checked with example "${example.summary}"), so every dry run of it would be refused`
      : undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : quoted(error);
    return `its example "${example.summary}" could not be checked with its secret inputs (${fields}) as a dry run sends them: ${reason}`;
  }
}

/** Whether a schema's answer lists issues, as a refusal does. */
function hasIssues(result: unknown): boolean {
  return isObject(result) && "issues" in result && result.issues !== undefined;
}

/**
 * Why a schema's answer for one example refuses it: the issues it found, or
 * an answer that is neither a parsed value nor a list of issues, which a
 * hand-made schema might give and which proves nothing about the example.
 */
function exampleResultProblem(
  summary: string,
  result: unknown
): string | undefined {
  if (isObject(result) && "issues" in result && result.issues !== undefined) {
    if (!Array.isArray(result.issues)) {
      return `its input schema answered example "${summary}" with issues that are not a list`;
    }
    const issues = result.issues
      .map((issue: unknown) =>
        isObject(issue) && "message" in issue
          ? quoted(issue.message)
          : quoted(issue)
      )
      .join("; ");
    return `its example "${summary}" does not parse against its input schema: ${issues}`;
  }
  if (isObject(result) && "value" in result) return undefined;
  return `its input schema answered example "${summary}" with ${quoted(result)}, which is neither a parsed value nor a list of issues`;
}

/** Who first claimed an ID or a set of command words. */
interface Claim {
  readonly id: string;
  readonly from: string;
  /** Its command words, as a refusal quotes them. */
  readonly command: string;
}

/** The words `op` answers to: its command and each old name. */
function claimedWords(op: OperationDefinition): string[][] {
  const aliases = Array.isArray(op.aliases) ? op.aliases : [];
  // Only well-formed words claim anything; any other is refused on its own.
  return [
    ...(areWords(op.command, WORD_PATTERN) ? [op.command] : []),
    ...aliases
      .map(alias => alias?.command)
      .filter((words): words is string[] => areWords(words, OLD_WORD_PATTERN)),
  ];
}

/**
 * The command words `op` claims that an earlier operation, or `op` itself,
 * already claimed. Records `op`'s new claims in `byWords`.
 */
function wordClaimProblems(
  op: OperationDefinition,
  claim: Claim,
  byWords: Map<string, Claim>
): string[] {
  const problems: string[] = [];
  const claimedHere = new Set<string>();
  for (const words of claimedWords(op)) {
    const key = words.join(" ");
    const holder = byWords.get(key);
    if (holder && !claimedHere.has(key)) {
      problems.push(
        `Two operations claim the command words "nextly ${key}": "${holder.id}" from ${holder.from} and "${claim.id}" from ${claim.from}`
      );
    } else if (claimedHere.has(key)) {
      problems.push(
        `Operation "${claim.id}" from ${claim.from}: it claims the command words "nextly ${key}" twice`
      );
    } else {
      byWords.set(key, claim);
    }
    claimedHere.add(key);
  }
  return problems;
}

/** Everything wrong with `op` on its own, each sentence naming it. */
async function operationProblems(
  op: OperationDefinition,
  contributor: OperationSource,
  claim: Claim
): Promise<string[]> {
  const own = DEFINITION_CHECKS.flatMap(check => check(op, contributor));
  if (!ID_PATTERN.test(claim.id)) {
    own.unshift("its ID is not dotted lower-case words (noun.verb)");
  }
  // Only a declaration whose own shape is sound has examples and a schema
  // worth parsing them with.
  if (own.length === 0) own.push(...(await examplesProblems(op)));
  return own.map(
    problem => `Operation "${claim.id}" from ${claim.from}: ${problem}`
  );
}

/** Why a contributor's whole registration is refused, or nothing. */
function contributionProblem(
  source: OperationSource,
  operations: unknown
): string | undefined {
  if (!isSource(source)) {
    return `Operations were registered by a plugin with no name: ${quoted(source)}`;
  }
  if (!Array.isArray(operations)) {
    return `${describeSource(source)} registered operations that are not a list: ${quoted(operations)}`;
  }
  return undefined;
}

/** What earlier operations in the list have claimed. */
interface Claims {
  readonly byId: Map<string, Claim>;
  readonly byWords: Map<string, Claim>;
}

/** How a refusal tells apart two operations that share an ID. */
function describeCommand(op: OperationDefinition): string {
  // Words that are not text are refused on their own; quoting them here
  // keeps this description from failing on one.
  return Array.isArray(op.command)
    ? `"nextly ${op.command.map(word => (typeof word === "string" ? word : quoted(word))).join(" ")}"`
    : "no command";
}

/**
 * Everything wrong with `op`: its own declaration, and the ID and command
 * words it claims that an earlier operation holds. Records its claims.
 */
async function declarationProblems(
  op: OperationDefinition,
  source: OperationSource,
  from: string,
  claims: Claims
): Promise<string[]> {
  const hasId = isNonEmptyText(op.id);
  const claim: Claim = {
    id: hasId ? op.id : "(no ID)",
    from,
    command: describeCommand(op),
  };
  const problems = await operationProblems(op, source, claim);
  // An operation without an ID is already refused; it claims no ID to clash.
  const earlier = hasId ? claims.byId.get(op.id) : undefined;
  if (earlier) {
    problems.push(
      `Two operations claim the ID "${op.id}": one from ${earlier.from} (${earlier.command}) and one from ${from} (${claim.command})`
    );
  } else if (hasId) {
    claims.byId.set(op.id, claim);
  }
  problems.push(...wordClaimProblems(op, claim, claims.byWords));
  return problems;
}

/**
 * Every problem with the list `contributions` would make, as sentences that
 * name the operation and where it came from. Empty when the list may be used.
 */
export async function operationListProblems(
  contributions: readonly OperationContribution[]
): Promise<string[]> {
  const problems: string[] = [];
  const byId = new Map<string, Claim>();
  const byWords = new Map<string, Claim>();

  for (const { source, operations } of contributions) {
    const refused = contributionProblem(source, operations);
    if (refused) {
      problems.push(refused);
      continue;
    }
    const from = describeSource(source);
    for (const op of operations as readonly unknown[]) {
      if (!isObject(op)) {
        problems.push(
          `An entry from ${from} is not an operation: ${quoted(op)}`
        );
        continue;
      }
      problems.push(
        ...(await declarationProblems(op as OperationDefinition, source, from, {
          byId,
          byWords,
        }))
      );
    }
  }
  return problems;
}
