/**
 * The approval page's one short list: the actions that, on the live site,
 * wait for a person's approval on the approval page when an agent, an AI app
 * or any command-line sign-in starts them. Four groups:
 *
 * 1. publishing on the live site;
 * 2. things that can't be undone;
 * 3. people, roles and keys;
 * 4. data leaving the site, and security.
 *
 * The list is data, fixed in code: no configuration key, admin setting or
 * flag adds a row or takes one away. A run goes to the page because its own
 * level (the declared one, raised by its input and target) is `critical`;
 * the list says which group each such operation belongs to, so the page and
 * the refusal can name it, and its test holds every `critical` operation
 * that runs on a live site to a row.
 *
 * Each row names the operations that carry the action. `placed` ones exist
 * in core's operation list; `pending` ones are planned under that ID and not
 * built yet. The list's test fails once a pending ID appears in core's list,
 * so the change that builds it moves it to `placed`, where its level is held
 * to `critical` (or a rule raising it there). A row whose action has no
 * operation planned yet carries neither, and is kept so the list reads whole.
 *
 * Pure: nothing here reads configuration, the environment, the database or
 * the clock.
 *
 * @module domains/agent-access/policy/approval-list
 * @experimental
 */

import type { OperationEffects } from "../../../operations/definition";

/**
 * The approval page's four groups, in the order the page and the docs list
 * them.
 *
 * @experimental
 */
export const APPROVAL_GROUPS = Object.freeze([
  "publishing",
  "cannot-be-undone",
  "people-roles-and-keys",
  "data-leaving-and-security",
] as const);

/** @experimental One of {@link APPROVAL_GROUPS}. */
export type ApprovalGroup = (typeof APPROVAL_GROUPS)[number];

/**
 * Each group as a person reads it, for the page and for a refusal that names
 * the group.
 *
 * @experimental
 */
export const APPROVAL_GROUP_LABELS: Readonly<Record<ApprovalGroup, string>> =
  Object.freeze({
    publishing: "Publishing on the live site",
    "cannot-be-undone": "Things that can't be undone",
    "people-roles-and-keys": "People, roles and keys",
    "data-leaving-and-security": "Data leaving the site, and security",
  });

/**
 * One action on the list: its group, the action in plain words, and the
 * operations that carry it.
 *
 * @experimental
 */
export interface ApprovalListRow {
  readonly group: ApprovalGroup;
  /** The action, as the docs and the page's group help word it. */
  readonly action: string;
  /** Operation IDs in core's list that carry this action. */
  readonly placed: readonly string[];
  /** Operation IDs planned for this action, not built yet. */
  readonly pending: readonly string[];
}

/**
 * The list, one row per action. Every operation ID appears in at most one
 * row; the list's test holds that.
 *
 * Some operations are on the list only for some runs: a settings change
 * only for a security or sign-in setting, a user update only when it changes
 * a role, a key update only when it widens the key. Those declare a lower
 * level and a rule that raises the run to `critical`; the list places the
 * operation, and the run's own level decides whether this run goes to the
 * page.
 *
 * @experimental
 */
export const APPROVAL_LIST: readonly ApprovalListRow[] = deepFreeze([
  // Publishing on the live site.
  {
    group: "publishing",
    action: "Publishing an entry",
    placed: [],
    pending: ["content.publish"],
  },
  {
    group: "publishing",
    action: "Publishing a release, or scheduling one to publish",
    placed: [],
    pending: ["releases.publish", "releases.schedule"],
  },
  // Things that can't be undone.
  {
    group: "cannot-be-undone",
    action: "Deleting for good, and emptying the trash",
    placed: [],
    pending: ["trash.empty"],
  },
  {
    group: "cannot-be-undone",
    action:
      "A restore, import, push or copy that overwrites, updates or deletes live content",
    placed: [],
    pending: ["backups.restore", "data.push", "data.copy"],
  },
  {
    group: "cannot-be-undone",
    action:
      "A migration that deletes data, started by an agent on the live site (a guard: no operation offers this)",
    placed: [],
    pending: [],
  },
  {
    group: "cannot-be-undone",
    action: "Removing a plugin together with its data",
    placed: [],
    pending: [],
  },
  {
    group: "cannot-be-undone",
    action: "Deleting the activity log",
    placed: [],
    pending: ["activity.delete"],
  },
  {
    group: "cannot-be-undone",
    action: "Deleting a backup or a safety copy",
    placed: [],
    pending: [],
  },
  {
    group: "cannot-be-undone",
    action: "Adopting a copied database as the live one",
    placed: [],
    pending: [],
  },
  // People, roles and keys.
  {
    group: "people-roles-and-keys",
    action: "Inviting someone, with any role",
    placed: [],
    pending: ["users.invite"],
  },
  {
    group: "people-roles-and-keys",
    action: "Changing anyone's role or permissions",
    placed: [],
    pending: ["users.update", "roles.create", "roles.update", "roles.delete"],
  },
  {
    group: "people-roles-and-keys",
    action: "Deleting a user",
    placed: [],
    pending: ["users.delete"],
  },
  {
    group: "people-roles-and-keys",
    action: "Creating, widening or deleting an API key",
    // An agent's request for a new key. It waits for the page on every site,
    // not only the live one, since it is page-only.
    placed: ["api-keys.request"],
    pending: ["keys.update", "keys.revoke"],
  },
  // Data leaving the site, and security.
  {
    group: "data-leaving-and-security",
    action:
      "Exporting personal data, an export with people or form submissions included",
    // The activity log's export runs only against a database on this
    // machine, so no run of it reaches this page.
    placed: [],
    pending: ["forms.submissions-export"],
  },
  {
    group: "data-leaving-and-security",
    action: "Downloading a backup",
    placed: [],
    pending: ["backups.download"],
  },
  {
    group: "data-leaving-and-security",
    action: "Emailing many people at once",
    placed: [],
    pending: [],
  },
  {
    group: "data-leaving-and-security",
    action: "Changing security or sign-in settings",
    placed: ["settings.set"],
    pending: [],
  },
] satisfies ApprovalListRow[]);

/**
 * Whether a run with these effects can't be undone: it removes or
 * overwrites data, or it reaches outside the site (an email sent or a
 * webhook fired can't be called back). The approval page says so on the
 * request.
 *
 * @experimental
 */
export function cannotBeUndone(effects: OperationEffects): boolean {
  return effects.destroys || effects.outside;
}

/**
 * The group a `critical` run of `operation` belongs to: the row that places
 * the operation by its ID, else "Things that can't be undone" for a run that
 * can't be undone, else null for a run the list has no row for.
 *
 * Only placed IDs are read: a pending one names an operation that does not
 * exist yet, so no run can carry it. `list` is the approval page's list; a
 * test hands its own.
 *
 * @experimental
 */
export function approvalGroupOf(
  operation: string,
  effects: OperationEffects,
  list: readonly ApprovalListRow[] = APPROVAL_LIST
): ApprovalGroup | null {
  const row = list.find(entry => entry.placed.includes(operation));
  if (row !== undefined) return row.group;
  return cannotBeUndone(effects) ? "cannot-be-undone" : null;
}

/** `value`, frozen to its leaves, so no code at run time can change the list. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}
