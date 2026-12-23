/**
 * The filters a plugin adds to the Activity log's agent filter, declared in
 * `contributes.audit.filters` and checked when the plugin's configuration
 * resolves: an AI-app plugin narrowing the log to one app or one connection,
 * say.
 *
 * A filter matches one of the columns that record who stood behind a row (the
 * agent's name, the credential, the door, the agent session) by equality, on
 * both of the log's records, in the database. That is all it can do: a
 * declaration naming any other column is refused at start, so a plugin can
 * narrow the log but never reach another column, and never show a reader a
 * row their own rules would not.
 *
 * @module domains/audit/plugin-audit-filters
 * @experimental
 */
import { resolutionError } from "../../plugins/resolution-error";

import { holdsControlCharacter, holdsKnownCredential } from "./attribution";

/** The columns a plugin's filter may match, by schema property. */
const PLUGIN_AUDIT_FILTER_COLUMNS = [
  "agentName",
  "credentialId",
  "door",
  "agentSessionId",
] as const;

/** One of the columns a plugin's filter may match. */
export type PluginAuditFilterColumn =
  (typeof PLUGIN_AUDIT_FILTER_COLUMNS)[number];

/** One choice a plugin's filter offers: the value matched, and its label. */
export interface PluginAuditFilterChoice {
  value: string;
  label: string;
}

/** Who a plugin's filter offers its choices to. */
export interface PluginAuditFilterViewer {
  /** The reader's user id. */
  userId: string;
  /** Whether the reader holds super-admin authority. */
  owner: boolean;
}

/**
 * @experimental One filter a plugin adds to the Activity log, as
 * `contributes.audit.filters` lists it.
 */
export interface PluginAuditFilterDeclaration {
  /**
   * The filter's name, unique within the plugin: lowercase letters, digits
   * and `-`. The log's query takes it as `<plugin>.<name>`.
   */
  name: string;
  /** What the filter is, in plain words, as a reader is shown it. */
  label: string;
  /** The column it matches by equality. */
  column: PluginAuditFilterColumn;
  /**
   * The choices to offer a reader, when the filter has a list of them (the
   * reader's own connections, say). Without it, the admin takes a typed value.
   */
  choices?: (
    viewer: PluginAuditFilterViewer
  ) =>
    | readonly PluginAuditFilterChoice[]
    | Promise<readonly PluginAuditFilterChoice[]>;
}

/** A plugin's filter once checked, under its full parameter name. */
export interface PublishedPluginAuditFilter {
  /** `<plugin>.<name>`. */
  parameter: string;
  plugin: string;
  label: string;
  column: PluginAuditFilterColumn;
  choices?: PluginAuditFilterDeclaration["choices"];
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LABEL_MAX = 80;

function refuse(
  reason: string,
  message: string,
  context: Record<string, unknown>
): never {
  throw resolutionError(reason, message, context);
}

/**
 * A plugin's declared filters, checked: each named in the one plain shape,
 * once, with a label, on one of the columns a filter may match. Refuses the
 * plugin's configuration otherwise, naming the plugin and the filter.
 */
export function collectPluginAuditFilters(
  pluginSlug: string,
  declared: readonly PluginAuditFilterDeclaration[],
  pluginName: string = pluginSlug
): PublishedPluginAuditFilter[] {
  const seen = new Set<string>();
  return declared.map(filter => {
    const context = { plugin: pluginName, auditFilter: filter.name };
    if (typeof filter.name !== "string" || !NAME.test(filter.name)) {
      refuse(
        "plugin-audit-filter-invalid",
        `Plugin "${pluginName}" declares the activity log filter ${JSON.stringify(filter.name)}; a filter's name may use only lowercase letters, digits and "-", starting with a letter or digit, up to 40 characters.`,
        context
      );
    }
    if (seen.has(filter.name)) {
      refuse(
        "plugin-audit-filter-declared-twice",
        `Plugin "${pluginName}" declares the activity log filter "${filter.name}" more than once.`,
        context
      );
    }
    seen.add(filter.name);
    const label = typeof filter.label === "string" ? filter.label.trim() : "";
    if (
      label === "" ||
      label.length > LABEL_MAX ||
      holdsControlCharacter(label) ||
      holdsKnownCredential(label)
    ) {
      refuse(
        "plugin-audit-filter-label",
        `Plugin "${pluginName}" declares the activity log filter "${filter.name}" without a usable label: plain words, up to ${LABEL_MAX} characters.`,
        context
      );
    }
    if (
      !(PLUGIN_AUDIT_FILTER_COLUMNS as readonly string[]).includes(
        filter.column
      )
    ) {
      refuse(
        "plugin-audit-filter-column",
        `Plugin "${pluginName}" declares the activity log filter "${filter.name}" on the column ${JSON.stringify(filter.column)}; a filter may match only ${PLUGIN_AUDIT_FILTER_COLUMNS.join(", ")}.`,
        { ...context, column: filter.column }
      );
    }
    if (filter.choices !== undefined && typeof filter.choices !== "function") {
      refuse(
        "plugin-audit-filter-choices",
        `Plugin "${pluginName}" declares the activity log filter "${filter.name}" with choices that are not a function.`,
        context
      );
    }
    return {
      parameter: `${pluginSlug}.${filter.name}`,
      plugin: pluginName,
      label,
      column: filter.column,
      ...(filter.choices ? { choices: filter.choices } : {}),
    };
  });
}

/** The running plugins' filters, as the app resolved them. */
let published: readonly PublishedPluginAuditFilter[] = [];

/**
 * Publish the filters of the plugins the app resolved, replacing what an
 * earlier resolution published, so a plugin removed by a reload leaves no
 * filter behind.
 */
export function publishPluginAuditFilters(
  filters: readonly PublishedPluginAuditFilter[]
): void {
  if (filterStage !== null) {
    filterStage.filters = [...filters];
    return;
  }
  published = [...filters];
}

/**
 * Where publication goes while a dev reload holds it: the reload's own stage,
 * or nowhere when no reload is running.
 */
let filterStage: { filters?: readonly PublishedPluginAuditFilter[] } | null =
  null;

/**
 * Hold publication for the length of a dev reload, as the plugins' audit
 * kinds are held (`stagePluginAuditKinds`): the filters in force stay until
 * `commit` installs the reload's, and `abandon` drops them. Each settles
 * once; whichever comes second does nothing.
 */
export function stagePluginAuditFilters(): {
  commit: () => void;
  abandon: () => void;
} {
  const held: { filters?: readonly PublishedPluginAuditFilter[] } = {};
  filterStage = held;
  let settled = false;
  const settle = (installing: boolean): void => {
    if (settled) return;
    settled = true;
    if (filterStage === held) filterStage = null;
    if (installing && held.filters !== undefined) published = held.filters;
  };
  return { commit: () => settle(true), abandon: () => settle(false) };
}

/** The running plugins' filters. */
export function publishedPluginAuditFilters(): readonly PublishedPluginAuditFilter[] {
  return published;
}
