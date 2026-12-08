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
 * This is a list of CANDIDATES, never of grants. Every consumer still asks
 * whether the reader may read each name, and each has a real answer. Most are
 * judged as the entity of their name (`canReadEntity`): `read-email-providers`,
 * `read-email-templates`, `read-settings`, `read-content-releases` and
 * `read-email-deliveries` are seeded permissions (`permission-seed-service`)
 * that `routeHandler` already authorizes the corresponding routes with. A
 * namespace with no `read-<name>` of its own (the system runs', the background
 * jobs') names the permission it is read with in `readWith`, the one its own
 * screen asks. Appending a name here widens what may be CONSIDERED, never what
 * is allowed.
 *
 * A new `recordSettingsActivity` namespace belongs in this list: a namespace
 * not declared here keeps no facts on its rows. It is deliberately
 * in the audit domain, beside the writer that creates the namespace, so that a
 * new writer and the readers of its rows are one file apart.
 *
 * @module domains/audit/settings-activity-namespaces
 */

import type { EMAIL_DELIVERY_ACTIVITY_COLLECTION } from "../email/address-search-activity";
import type { EMAIL_PROVIDER_ACTIVITY_COLLECTION } from "../email/provider-activity";
import type { EMAIL_TEMPLATE_ACTIVITY_COLLECTION } from "../email/template-activity";
import type { PLUGIN_SETTINGS_ACTIVITY_COLLECTION } from "../plugins/settings-activity";
import type { RELEASE_ACTIVITY_COLLECTION } from "../releases/release-activity";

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
  | typeof SYSTEM_RUN_ACTIVITY_COLLECTION
  | typeof BACKGROUND_JOB_ACTIVITY_COLLECTION;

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
 * A settings namespace's declaration: its Type, label and facts, and, where
 * the namespace has no `read-<namespace>` permission of its own, the one its
 * rows are read with.
 */
export interface SettingsActivityKindDeclaration
  extends ActivityKindDeclaration {
  /**
   * The permission, spelled as stored, a reader needs for this namespace's
   * rows: the one its own screen asks. Absent, `read-<namespace>`.
   */
  readWith?: string;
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
    facts: ["providerType", CHANGED_FIELDS],
  },
  "email-templates": {
    type: "settings",
    label: "Email templates",
    facts: ["templateKind", "operation", CHANGED_FIELDS],
  },
  // A plugin's settings, and a workflow's (entries `workflow:<slug>`), which
  // share the resource their routes are authorized with.
  settings: {
    type: "settings",
    label: "Plugin and workflow settings",
    facts: ["plugin", "workflow", "grants", CHANGED_FIELDS],
  },
  // Renamed and deleted releases. Read under `read-content-releases`, the
  // permission the release list itself asks. Content, as a release is what
  // publishes content.
  // A scheduled release's run (`run: scheduled-run`) is filed here too, so
  // it is read with the release list's own permission.
  "content-releases": {
    type: "content",
    label: "Releases",
    facts: ["state", CHANGED_FIELDS, ...RUN_FACTS],
  },
  // Searches of the delivery log by address, and a queued email retried or
  // cancelled: work on the delivery log, not a settings change, so Data and
  // system. Read under `read-email-deliveries`, the permission the search
  // itself asks.
  "email-deliveries": {
    type: "data",
    label: "Email delivery log",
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
  // One row per background job that is not a recurring sweep. Read by
  // whoever may open the jobs list, which asks `manage-background-jobs`:
  // there is no `read-background-jobs`.
  "background-jobs": {
    type: "data",
    label: "Background jobs",
    facts: [...RUN_FACTS, "attempts"],
    readWith: "manage-background-jobs",
  },
} as const satisfies Record<
  SettingsActivityNamespace,
  SettingsActivityKindDeclaration
>;

/**
 * The permission a namespace's rows are read with, where it declares one
 * (`readWith`); `undefined` for a namespace read as the entity of its name.
 */
export function settingsNamespaceReadWith(
  namespace: SettingsActivityNamespace
): string | undefined {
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
