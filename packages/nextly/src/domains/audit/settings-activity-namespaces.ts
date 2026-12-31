/**
 * The `activity_log.collection` values that name a SETTINGS resource.
 *
 * `activity_log.collection` is a free string, deliberately — see
 * {@link recordSettingsActivity}, whose docblock explains that a settings
 * resource gets a name of the same shape as a content collection rather than a
 * second trail with its own reader. The consequence is that the column's
 * namespace is WIDER than the union of the collection and single registries,
 * and anything enumerating candidates from those two registries alone is
 * enumerating a subset of what the column actually holds.
 *
 * That subset is not a safe default. A reader that filters
 * `collection IN (...)` over it drops every settings entry for every caller,
 * super-admin included — and these are the entries worth keeping most. Rotating
 * SMTP credentials records `collection = "email-providers"` with
 * `changedFields: ["host", "username", "password"]` against the rows that send
 * password-reset mail. Losing that is losing a credential-change audit trail.
 *
 * So the namespaces are named here, once, each held by its type to the
 * constant its own writer exports — a second spelling of `"email-providers"`
 * that nothing checks is exactly how a reader and a writer drift apart
 * silently. Each is declared with its Type, its label and the facts its rows
 * may carry.
 *
 * This is a list of CANDIDATES, never of grants. Each namespace states the
 * permission its rows are read with (`readWith`), the seeded one its own
 * screen's route is authorized with, or `null` for owners only; a reader is
 * asked for that permission, never for the namespace's name, which no
 * content type is kept from taking. Appending a name here widens what may be
 * CONSIDERED, never what is allowed.
 *
 * A new `recordSettingsActivity` namespace belongs in this list: a namespace
 * not declared here keeps no facts on its rows. It is deliberately
 * in the audit domain, beside the writer that creates the namespace, so that a
 * new writer and the readers of its rows are one file apart.
 *
 * @module domains/audit/settings-activity-namespaces
 */

import type { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../operations/run/activity";
import type { AI_ACCESS_ACTIVITY_COLLECTION } from "../command-door/ai-access-activity";
import type { EMAIL_DELIVERY_ACTIVITY_COLLECTION } from "../email/address-search-activity";
import type { PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION } from "../email/plugin-super-admin-email";
import type { EMAIL_PROVIDER_ACTIVITY_COLLECTION } from "../email/provider-activity";
import type { EMAIL_TEMPLATE_ACTIVITY_COLLECTION } from "../email/template-activity";
import type { PLUGIN_SETTINGS_ACTIVITY_COLLECTION } from "../plugins/settings-activity";
import type { RELEASE_ACTIVITY_COLLECTION } from "../releases/release-activity";
import type { SCHEMA_ACTIVITY_COLLECTION } from "../schema/builder-save/schema-activity";
import type { WEBHOOK_ACTIVITY_COLLECTION } from "../webhooks/webhook-activity";

import type { ActivityKindDeclaration } from "./activity-types";
import type {
  BACKGROUND_JOB_ACTIVITY_COLLECTION,
  SYSTEM_RUN_ACTIVITY_COLLECTION,
} from "./system-run";

/**
 * Every non-content `activity_log.collection` a production writer emits, as
 * the type of the constant its writer exports.
 *
 * The writers' constants are imported as TYPES only. Each of those writers
 * imports `recordSettingsActivity`, which reads the declarations below, so a
 * value import here would close a cycle in which this module could read a
 * writer's constant before that writer had set it. The type keeps the two
 * spellings joined all the same: a namespace below that is not exactly a
 * writer's constant, or a writer's constant with no namespace below, does not
 * compile.
 */
export type SettingsActivityNamespace =
  | typeof EMAIL_PROVIDER_ACTIVITY_COLLECTION
  | typeof EMAIL_TEMPLATE_ACTIVITY_COLLECTION
  | typeof PLUGIN_SETTINGS_ACTIVITY_COLLECTION
  | typeof RELEASE_ACTIVITY_COLLECTION
  | typeof EMAIL_DELIVERY_ACTIVITY_COLLECTION
  | typeof WEBHOOK_ACTIVITY_COLLECTION
  | typeof SCHEMA_ACTIVITY_COLLECTION
  | typeof SYSTEM_RUN_ACTIVITY_COLLECTION
  | typeof BACKGROUND_JOB_ACTIVITY_COLLECTION
  | typeof OPERATION_RUN_ACTIVITY_COLLECTION
  | typeof AI_ACCESS_ACTIVITY_COLLECTION
  | typeof PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION;

/** The field names a settings change touched, which every namespace may carry. */
const CHANGED_FIELDS = "changedFields";

/**
 * What one system run's row says (`system-run.ts`): which kind of run, how it
 * ended, when it started and how long it took, what it changed, counted by
 * action and, for up to 20 of them, by collection, the migration files it
 * applied, and a code for why it failed, never an error's text.
 */
const RUN_FACTS = [
  "run",
  "outcome",
  "startedAt",
  "durationMs",
  "counts",
  "collections",
  "files",
  "failedReason",
] as const;

/**
 * A settings namespace's declaration: its Type, label and facts, and who may
 * read its rows.
 */
export interface SettingsActivityKindDeclaration
  extends ActivityKindDeclaration {
  /**
   * The permission, spelled as stored, a reader needs for this namespace's
   * rows: the one its own screen asks. `null` for rows only owners read.
   *
   * Always stated, never inferred from the namespace's name: a namespace's
   * name is not a reserved one, so a content type of the same name would
   * otherwise hand its own read rule to these rows.
   */
  readonly readWith: string | null;
}

/**
 * Each settings namespace with its Type, its label and the facts its rows may
 * carry beside the changed field names: the one home of what these kinds of
 * row are.
 */
export const SETTINGS_ACTIVITY_KINDS = {
  "email-providers": {
    type: "settings",
    label: "Email providers",
    readWith: "read-email-providers",
    facts: ["providerType", CHANGED_FIELDS],
  },
  "email-templates": {
    type: "settings",
    label: "Email templates",
    readWith: "read-email-templates",
    facts: ["templateKind", "operation", CHANGED_FIELDS],
  },
  // The site's settings, a plugin's, and a workflow's (entries
  // `workflow:<slug>`), which share the resource their routes are authorized
  // with. `area` names which of the site's own settings a row is about:
  // `general`, `sidebar-groups` for the admin's custom sidebar groups,
  // `usage-data` for the "Share anonymous usage data" switch, `user-fields`
  // for the custom user fields (a field by its name, what moved by the names
  // of its details; a reorder names the fields that moved), or `languages`
  // for the content languages, whose screens all ask the settings'
  // permission. A languages row says which change it was (`operation`:
  // `add`, `update`, `reorder`, `remove`, `setDefault`), the codes of the
  // `languages` it touched and the names of their details that moved; never
  // a label.
  settings: {
    type: "settings",
    label: "Settings",
    readWith: "read-settings",
    facts: [
      "area",
      "plugin",
      "workflow",
      "grants",
      "operation",
      "languages",
      CHANGED_FIELDS,
    ],
  },
  // Webhook endpoints made, changed, switched off or on, deleted, and their
  // missed events resent or declined. Read under `read-webhooks`, the
  // permission the webhooks screen asks. `operation` names what happened
  // beyond a plain change (`switched-off`, `switched-on`, `missed-resent`,
  // `missed-declined`, `secret-rotated`, `old-secrets-expired`); the site's
  // own switch-off adds `failures`, the failures in a row that ended it, and
  // `status`, the last answer's HTTP status; a resend adds `resent`, how many
  // events were queued again. Never an address, a header or an error's text.
  webhooks: {
    type: "settings",
    label: "Webhooks",
    readWith: "read-webhooks",
    facts: ["operation", "failures", "status", "resent", CHANGED_FIELDS],
  },
  // Schema Builder saves: a collection's, a Single's or a component's fields
  // saved or the type deleted. One row per save, naming the type and the
  // fields it added, removed and changed, by name; `changedFields` says
  // whether its fields or which of its own settings moved. Owners alone read
  // it: no permission guards the Builder's record.
  schema: {
    type: "data",
    label: "Schema",
    readWith: null,
    facts: [
      "kind",
      "fieldsAdded",
      "fieldsRemoved",
      "fieldsChanged",
      CHANGED_FIELDS,
    ],
  },
  // Releases made, renamed, deleted, scheduled, rescheduled, published now
  // or cancelled, and a document added to one, taken out of it or set to
  // the other action. Read under `read-content-releases`, the permission the
  // release list itself asks. Content, as a release is what publishes
  // content. `operation` names what a person did beyond a rename
  // (`scheduled`, `rescheduled`, `publish-now`, `cancelled`,
  // `member-added`, `member-removed`, `member-action-changed`);
  // `member` names the document such a change was about, by its collection
  // or Single and its id, never by anything it holds, and a row naming one
  // is shown only to a reader who may also read that document.
  // A scheduled release's run (`run: scheduled-run`) is filed here too, so
  // it is read with the release list's own permission.
  "content-releases": {
    type: "content",
    label: "Releases",
    readWith: "read-content-releases",
    facts: ["state", "operation", "member", CHANGED_FIELDS, ...RUN_FACTS],
  },
  // Searches of the delivery log by address, and a queued email retried or
  // cancelled: work on the delivery log, not a settings change, so Data and
  // system. Read under `read-email-deliveries`, the permission the search
  // itself asks.
  "email-deliveries": {
    type: "data",
    label: "Email delivery log",
    readWith: "read-email-deliveries",
    facts: ["found", "operation", CHANGED_FIELDS],
  },
  // One row per database upgrade, seed, schema sync, import and plugin
  // start-up, and one per call site per start for a system write made
  // outside any run. Read by whoever may read the site's settings.
  "system-runs": {
    type: "data",
    label: "System runs",
    facts: RUN_FACTS,
    readWith: "read-settings",
  },
  // One row per background job that is not a recurring sweep, and one per
  // person's Retry or Cancel of a job, its `operation` saying which
  // (`retried`, `cancelled`, or `cancel-requested` for a job an attempt was
  // running) and `attempts` how many attempts the job had made by then. Read
  // by whoever may open the jobs list, which asks `manage-background-jobs`:
  // there is no `read-background-jobs`.
  "background-jobs": {
    type: "data",
    label: "Background jobs",
    facts: [...RUN_FACTS, "attempts", "operation"],
    readWith: "manage-background-jobs",
  },
  // One row per run of an operation that is not a read, refusals included,
  // through any door, and one per read as well through the command door
  // (`operations/run/activity`): which operation, the plan it ran or was
  // refused on (none for a run refused before it was planned), how it ended
  // (`done`, `refused`, `out-of-date`, `held`, `failed`), its level, for one
  // that did not go ahead the error's code as `reason`, for one held for
  // approval the request it waits in, by its id, as `request`, and for a call
  // made with a credential that credential's kind (`cli-sign-in`,
  // `agent-pass`, `api-key`) as `credential`. Never its input or anything its
  // plan read.
  // The door it came through, the credential's id and the agent are the
  // row's attribution, not facts. Read by whoever may read the site's
  // settings, as the system runs are.
  //
  // And one row per call of a tool a plugin's route serves to agents, reads
  // and refusals included (`operations/run/tool-call`): the `tool`, how it
  // ended, its level and code, the names of the `inputs` it was sent that the
  // tool declares and how many `otherInputs` came with them, the document it
  // named as `member`, shown only as far as a reader may read it, the
  // `requestId` the caller was given, how long it took, how many `calls` the
  // row stands for where a request was refused whole, and the checked
  // `address` of the app. A row with `furtherRefused` names no tool: it says how
  // many more calls were refused than were recorded. Never what an input held.
  "operation-runs": {
    type: "data",
    label: "Operation runs",
    facts: [
      "operation",
      "plan",
      "outcome",
      "level",
      "reason",
      "request",
      "credential",
      "tool",
      "inputs",
      "otherInputs",
      "member",
      "requestId",
      "durationMs",
      "calls",
      "furtherRefused",
      "address",
    ],
    readWith: "read-settings",
  },
  // One row per change of the site's AI access setting: who changed it, and
  // the level it moved `from` and `to`, each one of the four levels' ids
  // (`off`, `read-only`, `drafts`, `full`). One per change of who may connect
  // AI apps too, its `setting` saying so: the choice it moved `from` and `to`,
  // and the ids of the roles each named, never their names. And one for each
  // person whose connections someone ended (`setting` saying so): from which
  // `connectionSource`, whose by their id, how many and of which `kinds`, and
  // the ended `connections` by their ids. Under "Agents and AI access", and
  // read by whoever may read the site's settings, as the usage-data switch's
  // rows are.
  "ai-access": {
    type: "agents",
    label: "AI access",
    facts: [
      "setting",
      "from",
      "to",
      "fromRoles",
      "toRoles",
      "connectionSource",
      "person",
      "ended",
      "kinds",
      "connections",
      CHANGED_FIELDS,
    ],
    readWith: "read-settings",
  },
  // One row per email a plugin sent the site's owners, written by the
  // System: which plugin (its boot name), which of its declared events, and
  // to how many owners; and one per owner turning a plugin's event off or on
  // (`enabled`). Never the email's subject or body, which are the plugin's
  // words and could carry anything, and never an address. Owners alone read
  // it, as they alone receive the emails.
  "plugin-super-admin-emails": {
    type: "settings",
    label: "Plugin emails to owners",
    readWith: null,
    facts: ["plugin", "event", "recipients", "enabled", CHANGED_FIELDS],
  },
} as const satisfies Record<
  SettingsActivityNamespace,
  SettingsActivityKindDeclaration
>;

/**
 * The permission a namespace's rows are read with, or `null` for rows only
 * owners read (`readWith`).
 */
export function settingsNamespaceReadWith(
  namespace: SettingsActivityNamespace
): string | null {
  const declared: SettingsActivityKindDeclaration =
    SETTINGS_ACTIVITY_KINDS[namespace];
  return declared.readWith;
}

/**
 * Every non-content `activity_log.collection` a production writer emits:
 * the namespaces declared above, read from them rather than listed again.
 *
 * Read-only so an accidental mutation is a type error rather than a scope
 * that grows at runtime.
 */
export const SETTINGS_ACTIVITY_NAMESPACES: readonly SettingsActivityNamespace[] =
  Object.freeze(
    Object.keys(SETTINGS_ACTIVITY_KINDS) as SettingsActivityNamespace[]
  );

/** Whether `collection` is one of the settings namespaces. Own keys only. */
export function isSettingsActivityNamespace(
  collection: unknown
): collection is SettingsActivityNamespace {
  return (
    typeof collection === "string" &&
    Object.prototype.hasOwnProperty.call(SETTINGS_ACTIVITY_KINDS, collection)
  );
}
