/**
 * A row's declared facts in words: a run's counts, time taken and result, a
 * key's or a role's facts, a retention change's windows.
 *
 * The read carries only the facts a row's kind declares, which are names,
 * ids, counts and short facts, never a value, content or a secret. Even so,
 * this draws only what it can say plainly: a fact it knows by its label and
 * format; any other plain value (text, a number, a yes or no, a list of
 * them) under its own name in sentence case; and never a nested object, whose
 * parts it could not vouch for. Ids are left out: they mean nothing to a
 * reader, and the row's own reference is shown apart.
 *
 * Two facts are drawn apart, each in a section of its own: `values`, the
 * before and after the server keeps for a short fixed list of safe settings
 * (a role's name, an on/off switch, the site's name), and a role's
 * permissions added and removed.
 *
 * Pure.
 *
 * @module components/features/activity-log/activity-facts
 */

/** How a fact's value reads: plain, or in a result's tone. */
export type FactTone = "success" | "warning" | "danger" | "muted";

/** One fact as the details list draws it. */
export interface FactLine {
  key: string;
  label: string;
  value: string;
  tone?: FactTone;
  /** Drawn in a monospace face: a code, a path. */
  code?: boolean;
}

/** A run's kind, as its "Ran" line names it. */
const RUN_NAMES: Readonly<Record<string, string>> = {
  "database-upgrade": "Database upgrade",
  seed: "Sample content",
  "schema-sync": "Schema changes",
  "plugin-start": "Plugin start-up",
  import: "Import",
  "system-write": "System write",
  job: "Background job",
  "scheduled-run": "Scheduled release",
};

/** How a run ended, in words and tone. */
const OUTCOMES: Readonly<Record<string, { text: string; tone: FactTone }>> = {
  done: { text: "Done", tone: "success" },
  refused: { text: "Refused", tone: "warning" },
  unknown: { text: "May have finished", tone: "warning" },
  finished: { text: "Finished", tone: "success" },
  failed: { text: "Failed", tone: "danger" },
  stopped: { text: "Stopped", tone: "warning" },
  cancelled: { text: "Cancelled", tone: "muted" },
};

/** The verbs a run's counts are kept by, in the order they are said. */
const COUNT_VERBS = [
  "read",
  "created",
  "updated",
  "published",
  "unpublished",
  "deleted",
] as const;

/**
 * The sign-in methods core names in words: the command line's, by how it was
 * approved. Any other, a plugin's or an app's strategy, is shown as named.
 */
const SIGN_IN_METHODS: Readonly<Record<string, string>> = {
  "cli-browser": "Command line, browser",
  "cli-phone": "Command line, phone code",
};

/** The facts the details list names itself, by key. */
const FACT_LABELS: Readonly<Record<string, string>> = {
  run: "Ran",
  outcome: "Result",
  durationMs: "Took",
  counts: "Counts",
  files: "Files applied",
  attempts: "Attempts",
  failedReason: "Why it failed",
  startedAt: "Started",
  role: "Role",
  expiresAt: "Until",
  name: "Key name",
  tokenType: "Kind of key",
  changed: "Changed",
  strategy: "Sign-in method",
  via: "Through",
  code: "Code",
  reason: "Reason",
  originalCode: "Code",
  legacyCode: "Earlier code",
  path: "Path",
  method: "Method",
  scope: "Scope",
  single: "Single",
  collection: "Collection",
  locale: "Language",
  delivery: "Delivered by",
  before: "Before",
  after: "After",
  source: "Changed through",
  activityBefore: "Activity, before",
  activityAfter: "Activity, now",
  authBefore: "Sign-ins and security, before",
  authAfter: "Sign-ins and security, now",
  agentReadsBefore: "Agents’ reads, before",
  agentReadsAfter: "Agents’ reads, now",
  published: "Published",
  publishedWithEdits: "Published with edits",
  locales: "Languages",
  shared: "Shared",
  providerType: "Provider",
  templateKind: "Template kind",
  operation: "Operation",
  plugin: "Plugin",
  workflow: "Workflow",
  grants: "Grants",
  state: "State",
  found: "Found",
  requestId: "Request ID",
  format: "Format",
  filters: "Filters",
};

/** Facts drawn in a monospace face. */
const CODE_FACTS: ReadonlySet<string> = new Set([
  "failedReason",
  "code",
  "originalCode",
  "legacyCode",
  "path",
  "requestId",
  "tool",
]);

/** Facts that are ids, or say nothing a reader can use: never drawn. */
const UNDRAWN_FACTS: ReadonlySet<string> = new Set([
  "roleId",
  "apiKeyId",
  "actorApiKeyId",
  "linkId",
  "entryId",
  "id",
  "generation",
  // A content row's sentence already says it published.
  "published",
  "publishedWithEdits",
  "collections",
  // A safe setting's before and after, drawn in a section of its own.
  "values",
]);

/** The retention facts, whose values are days or "forever". */
const RETENTION_FACTS: ReadonlySet<string> = new Set([
  "activityBefore",
  "activityAfter",
  "authBefore",
  "authAfter",
  "agentReadsBefore",
  "agentReadsAfter",
]);

/** "41 s", "1.8 s", "2 min 5 s", "1 h 4 min". */
export function durationText(ms: number): string {
  if (ms < 10_000) {
    const seconds = Math.round(ms / 100) / 10;
    return `${seconds} s`;
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "212 read · 3 created · 18 updated", or undefined when nothing is counted. */
export function countsText(counts: unknown): string | undefined {
  if (!isRecord(counts)) return undefined;
  const parts = COUNT_VERBS.flatMap(verb => {
    const n = counts[verb];
    return typeof n === "number" && Number.isFinite(n)
      ? [`${n.toLocaleString("en-GB")} ${verb}`]
      : [];
  });
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** A run's summary, as a row's meta line says it. */
export interface RunSummary {
  counts?: string;
  took?: string;
  outcome?: { text: string; tone: FactTone };
}

/** What a run row's facts say on its meta line; undefined for a row that is no run. */
export function runSummaryOf(
  facts: Record<string, unknown> | undefined
): RunSummary | undefined {
  if (!facts || typeof facts.run !== "string") return undefined;
  const outcome =
    typeof facts.outcome === "string" && Object.hasOwn(OUTCOMES, facts.outcome)
      ? OUTCOMES[facts.outcome]
      : undefined;
  return {
    ...(countsText(facts.counts) ? { counts: countsText(facts.counts) } : {}),
    ...(typeof facts.durationMs === "number"
      ? { took: durationText(facts.durationMs) }
      : {}),
    ...(outcome ? { outcome } : {}),
  };
}

/** A run's kind by name, or undefined for one this build has no name for. */
function runName(run: unknown): string | undefined {
  return typeof run === "string" && Object.hasOwn(RUN_NAMES, run)
    ? RUN_NAMES[run]
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** "workflowState" as "Workflow state". */
function sentenceCase(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words === "" ? key : words[0].toUpperCase() + words.slice(1);
}

/** A plain value in words, or undefined for one that is not plain. */
function plainText(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value.toLocaleString("en-GB");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    const parts = value.map(plainText);
    return parts.length > 0 && parts.every(part => part !== undefined)
      ? parts.join(", ")
      : undefined;
  }
  return undefined;
}

/** A retention window as a change records it: days, or forever. */
function windowText(value: unknown): string | undefined {
  if (value === "forever") return "Kept forever";
  if (typeof value === "number" && Number.isFinite(value)) {
    return value === 1 ? "1 day" : `${value.toLocaleString("en-GB")} days`;
  }
  return plainText(value);
}

/** A fact's value in words and tone, or undefined when it is not drawn. */
type FactFormat = (
  value: unknown,
  formatInstant: (iso: string) => string
) => Pick<FactLine, "value" | "tone"> | undefined;

/** Words alone, or nothing. */
function words(text: string | undefined): Pick<FactLine, "value"> | undefined {
  return text === undefined ? undefined : { value: text };
}

/** An instant on the site's clock, or nothing for a value that is none. */
const instantFact: FactFormat = (value, formatInstant) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? { value: formatInstant(value) }
    : undefined;

/** An export's filters, by the read's own parameter names, as words. */
const EXPORT_FILTER_WORDS: Readonly<Record<string, string>> = {
  types: "Type",
  sources: "Source",
  who: "Who",
  target: "Target",
  action: "Action",
  agentName: "Agent",
  agentSessionId: "Session",
  agentsOnly: "Agents only",
  agentsFor: "For",
  door: "Door",
};

/** One filter's value in words: a list, a `kind:id` pair, or plain text. */
function exportFilterValue(value: unknown): string | undefined {
  if (Array.isArray(value))
    return value.length > 0 ? value.join(", ") : undefined;
  if (value !== null && typeof value === "object") {
    return Object.values(value)
      .filter(part => typeof part === "string")
      .join(":");
  }
  return plainText(value);
}

/** The named filters, as "Type: security", in the filters' own order. */
function namedFilterParts(filters: Record<string, unknown>): string[] {
  return Object.entries(EXPORT_FILTER_WORDS).flatMap(([key, label]) => {
    const text = exportFilterValue(filters[key]);
    return text === undefined ? [] : [`${label}: ${text}`];
  });
}

/** The date filters, "From …" and "To …", on the site's clock. */
function dateFilterParts(
  filters: Record<string, unknown>,
  formatInstant: (iso: string) => string
): string[] {
  return (
    [
      ["from", "From"],
      ["to", "To"],
    ] as const
  ).flatMap(([key, label]) => {
    const at = filters[key];
    return typeof at === "string" ? [`${label} ${formatInstant(at)}`] : [];
  });
}

/** A plugin's filters, by their declared name: "shop.app: Mobile". */
function pluginFilterParts(filters: Record<string, unknown>): string[] {
  const plugins = Array.isArray(filters.plugin) ? filters.plugin : [];
  return plugins.flatMap(plugin => {
    const { name, value } = (plugin ?? {}) as Record<string, unknown>;
    return typeof name === "string" ? [`${name}: ${String(value)}`] : [];
  });
}

/**
 * The filters an export was made under, as the row records them (the read's
 * parsed query: ids, never names), in words: "Type: security · From …".
 * "No filters" where none was set.
 */
const exportFilters: FactFormat = (value, formatInstant) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const filters = value as Record<string, unknown>;
  const parts = [
    ...namedFilterParts(filters),
    ...dateFilterParts(filters, formatInstant),
    ...pluginFilterParts(filters),
  ];
  return { value: parts.length > 0 ? parts.join(" · ") : "No filters" };
};

/** The facts formatted in a way of their own, by key. */
const FACT_FORMATS: Readonly<Record<string, FactFormat>> = {
  format: value =>
    typeof value === "string" ? { value: value.toUpperCase() } : undefined,
  filters: exportFilters,
  run: value => words(runName(value) ?? plainText(value)),
  outcome: value =>
    typeof value === "string" && Object.hasOwn(OUTCOMES, value)
      ? { value: OUTCOMES[value].text, tone: OUTCOMES[value].tone }
      : undefined,
  durationMs: value =>
    typeof value === "number" ? { value: durationText(value) } : undefined,
  counts: value => words(countsText(value)),
  strategy: value =>
    words(
      typeof value === "string" && Object.hasOwn(SIGN_IN_METHODS, value)
        ? SIGN_IN_METHODS[value]
        : plainText(value)
    ),
  startedAt: instantFact,
  expiresAt: instantFact,
};

/** One fact's line, or undefined when it is not drawn. */
function factLine(
  key: string,
  value: unknown,
  formatInstant: (iso: string) => string
): FactLine | undefined {
  if (UNDRAWN_FACTS.has(key)) return undefined;
  const format = Object.hasOwn(FACT_FORMATS, key)
    ? FACT_FORMATS[key]
    : (raw: unknown) =>
        words(RETENTION_FACTS.has(key) ? windowText(raw) : plainText(raw));
  const shown = format(value, formatInstant);
  if (shown === undefined) return undefined;
  const label = Object.hasOwn(FACT_LABELS, key)
    ? FACT_LABELS[key]
    : sentenceCase(key);
  return {
    key,
    label,
    ...shown,
    ...(CODE_FACTS.has(key) ? { code: true } : {}),
  };
}

/**
 * A row's facts as the details list draws them, in the order the row holds
 * them, the run's own facts first.
 */
export function factLines(
  facts: Record<string, unknown> | undefined,
  formatInstant: (iso: string) => string
): FactLine[] {
  if (!facts) return [];
  const runFirst = ["run", "outcome", "counts", "durationMs"];
  const keys = [
    ...runFirst.filter(key => Object.hasOwn(facts, key)),
    ...Object.keys(facts).filter(key => !runFirst.includes(key)),
  ];
  return keys.flatMap(key => {
    const line = factLine(key, facts[key], formatInstant);
    return line ? [line] : [];
  });
}

/** Operating systems by a user agent's mark, the more particular first. */
const SYSTEMS: readonly (readonly [string, RegExp])[] = [
  ["Windows", /Windows/],
  ["iOS", /iPhone|iPad/],
  ["macOS", /Mac OS X|Macintosh/],
  ["Android", /Android/],
  ["Linux", /Linux/],
];

/** Browsers by a user agent's mark and version, the more particular first. */
const BROWSERS: readonly (readonly [string, RegExp])[] = [
  ["Edge", /Edg\/(\d+)/],
  ["Firefox", /Firefox\/(\d+)/],
  ["Chrome", /Chrome\/(\d+)/],
  ["Safari", /Version\/(\d+)[.\d]* (Mobile\/\S+ )?Safari\//],
];

/**
 * A browser in a few words, "Chrome 131 on Windows", read from its user
 * agent; undefined for one it cannot read, which is then shown whole.
 */
export function browserWords(userAgent: string): string | undefined {
  const os = SYSTEMS.find(([, pattern]) => pattern.test(userAgent))?.[0];
  for (const [name, pattern] of BROWSERS) {
    const match = pattern.exec(userAgent);
    if (!match) continue;
    return os ? `${name} ${match[1]} on ${os}` : `${name} ${match[1]}`;
  }
  return undefined;
}

/** One side of a before and after, as the details draw it. */
export interface ValueText {
  text: string;
  /** Nothing was set: drawn muted. */
  unset: boolean;
}

/** One safe setting's before and after, as the details draw it. */
export interface ValueChangeLine {
  field: string;
  label: string;
  before: ValueText;
  after: ValueText;
}

/**
 * The safe settings' fields by the words a reader knows them by on their own
 * screens: one name for each, wherever the activity panel names it.
 */
const SETTING_LABELS: Readonly<Record<string, string>> = {
  name: "Name",
  applicationName: "Site name",
  enabled: "Enabled",
  sendFromStaging: "Send from this staging site",
  required: "Required",
  isActive: "Active",
};

/**
 * A setting's field by the name its own screen gives it ("applicationName"
 * is the "Site name"), or undefined for a field these don't name. For a
 * settings row only: a content type's field of the same key is its own.
 */
export function settingFieldLabel(field: string): string | undefined {
  return Object.hasOwn(SETTING_LABELS, field)
    ? SETTING_LABELS[field]
    : undefined;
}

/** One side in words: a switch On or Off, text as it is, none "Not set". */
function valueText(value: unknown): ValueText | undefined {
  if (typeof value === "boolean") {
    return { text: value ? "On" : "Off", unset: false };
  }
  if (value === null || value === "") return { text: "Not set", unset: true };
  return typeof value === "string" ? { text: value, unset: false } : undefined;
}

/**
 * The before and after a row keeps for its safe settings (`facts.values`),
 * one line per field, in the order the row holds them. Only a pair of plain
 * sides is drawn (text, a switch, or none); any other shape draws nothing,
 * as a nested fact draws nothing elsewhere.
 */
export function valueChangeLines(
  facts: Record<string, unknown> | undefined
): ValueChangeLine[] {
  const values = facts?.values;
  if (!isRecord(values)) return [];
  return Object.entries(values).flatMap(([field, pair]) => {
    if (!isRecord(pair)) return [];
    const before = valueText(pair.before);
    const after = valueText(pair.after);
    if (!before || !after) return [];
    const label = settingFieldLabel(field) ?? sentenceCase(field);
    return [{ field, label, before, after }];
  });
}

/** What a save gave a role and took from it, by permission id. */
export interface PermissionMoves {
  added: string[];
  removed: string[];
}

/** The kind of row that keeps a role's permissions added and removed. */
const ROLE_PERMISSIONS_KIND = "role-permissions-changed";

/** A list of ids, or nothing for any other shape. */
function idList(value: unknown): string[] | undefined {
  return Array.isArray(value) &&
    value.every(part => typeof part === "string" && part !== "")
    ? (value as string[])
    : undefined;
}

/**
 * The permissions a role's row says a save gave and took, or undefined for a
 * row of any other kind or with neither list.
 */
export function permissionMovesOf(item: {
  kind: { id: string };
  facts?: Record<string, unknown>;
}): PermissionMoves | undefined {
  if (item.kind.id !== ROLE_PERMISSIONS_KIND) return undefined;
  const added = idList(item.facts?.added) ?? [];
  const removed = idList(item.facts?.removed) ?? [];
  return added.length + removed.length > 0 ? { added, removed } : undefined;
}
