/**
 * The Activity log's CSV export: a row of the log as one CSV record, every
 * cell quoted and guarded against being read as a formula.
 *
 * A spreadsheet that opens a CSV runs a cell starting `=`, `+`, `-` or `@` as
 * a formula, and some also do for a leading tab, carriage return or line
 * feed, for the full-width forms of the four, and for `|` and `%` (old DDE
 * and macro forms). An importer that trims a cell first would also run one
 * behind spaces. A row's values come from people, agents, plugins and the
 * site's own names (an entry titled `=HYPERLINK(…)`), so every cell is
 * guarded, following OWASP's advice
 * (https://owasp.org/www-community/attacks/CSV_Injection): a cell whose first
 * character, or whose first after any leading spaces and control characters,
 * is one of those gets a leading apostrophe, and then every cell is quoted
 * with its own quotes doubled, so a separator or a line break inside a value
 * never starts a new cell or record.
 *
 * The guard changes the value: the apostrophe stays in the data. A tool that
 * needs the exact text reads the JSON export.
 *
 * @module domains/audit/activity-export-csv
 * @experimental
 */
import {
  activityExportColumns,
  type ActivityExportColumn,
} from "./activity-export-format";
import type { ActivityLogItem } from "./activity-log-read";
import { ACTIVITY_ACTION_LABELS } from "./activity-log-read";
import {
  ACTIVITY_SOURCE_LABELS,
  ACTOR_KIND_LABELS,
  approvalWording,
} from "./actor-kinds";
import { ATTRIBUTION_DOOR_LABELS } from "./attribution";

/**
 * The first characters that make a spreadsheet read a cell as a formula:
 * the four operators, their full-width forms, `|` and `%`, and a leading
 * tab, carriage return or line feed.
 */
const FORMULA_TRIGGERS: ReadonlySet<string> = new Set([
  "=",
  "+",
  "-",
  "@",
  "\uFF1D", // ＝
  "\uFF0B", // ＋
  "\uFF0D", // －
  "\uFF20", // ＠
  "|",
  "%",
  "\t",
  "\r",
  "\n",
]);

/** Whether `char` is a space or a control character, which an importer may trim. */
function trimmable(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x20 || code === 0x7f || /\s/.test(char);
}

/**
 * Whether a cell could start a formula: by its first character, or by its
 * first once leading spaces and control characters are trimmed.
 */
function startsFormula(raw: string): boolean {
  let start = 0;
  while (start < raw.length && trimmable(raw[start])) start += 1;
  const trimmed = raw.slice(start);
  return (
    (raw.length > 0 && FORMULA_TRIGGERS.has(raw[0])) ||
    (trimmed.length > 0 && FORMULA_TRIGGERS.has(trimmed[0]))
  );
}

/**
 * One CSV cell: guarded with a leading apostrophe where it could start a
 * formula, then quoted, with its own quotes doubled. `null` and `undefined`
 * are an empty cell.
 */
export function csvCell(value: string | null | undefined): string {
  const raw = value ?? "";
  const guarded = startsFormula(raw) ? `'${raw}` : raw;
  return `"${guarded.replaceAll('"', '""')}"`;
}

/** The end of every CSV record (RFC 4180). */
const RECORD_END = "\r\n";

/** Cells as one CSV record, with its line end. */
function record(cells: readonly (string | null | undefined)[]): string {
  return `${cells.map(csvCell).join(",")}${RECORD_END}`;
}

/** The CSV's header record, for an export by an owner or by anyone else. */
export function csvHeader(owner: boolean): string {
  return record(activityExportColumns(owner));
}

/** A word from `words` for a stored value, or the value itself. */
function wordOr(
  words: Readonly<Record<string, string>>,
  value: string | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  return Object.hasOwn(words, value) ? words[value] : value;
}

/**
 * What a row did, as its Action: a security row's kind, an activity row's
 * event (Saved, Published), or its action word (Read, Ran, Settings
 * changed).
 */
function actionOf(item: ActivityLogItem): string {
  if (item.record === "security") return item.kind.label;
  const { action, event } = item.what;
  if (event !== undefined) return wordOr(ACTIVITY_ACTION_LABELS, event) ?? "";
  if (action === "read" || action === "run") {
    return ACTIVITY_ACTION_LABELS[action];
  }
  if (item.target?.kind === "settings") return ACTIVITY_ACTION_LABELS.settings;
  return action;
}

/** The deployment that acted: its host, with the commit's first seven. */
function deploymentOf(item: ActivityLogItem): string | null {
  const deployment = item.actor.deployment;
  if (!deployment?.host) return null;
  return deployment.commit
    ? `${deployment.host}, commit ${deployment.commit.slice(0, 7)}`
    : deployment.host;
}

/**
 * What a row is about, in words: its label, or its slug or id where it has
 * none; a deleted entry, person or key said as one; a collection closed to
 * owners said as one.
 */
function targetOf(item: ActivityLogItem): string | null {
  const target = item.target;
  if (target === null) return null;
  return item.closedToOwners ? closedTargetOf(target) : targetWordsOf(target);
}

/** A row's target. */
type Target = NonNullable<ActivityLogItem["target"]>;

/** A target in a collection closed to owners, said as one. */
function closedTargetOf(target: Target): string {
  return `Closed to owners (${"slug" in target ? target.slug : ""})`;
}

/** A person or key that no longer exists, by kind. */
const GONE_PARTY: Readonly<Record<"user" | "key", string>> = {
  user: "Deleted user",
  key: "Deleted API key",
};

/** A target in words: its label, or what names it where it has none. */
function targetWordsOf(target: Target): string {
  switch (target.kind) {
    case "entry":
      return target.exists
        ? (target.label ?? target.id)
        : `Deleted entry in ${target.slug}`;
    // A Single by its label, and a settings area by the name its row stored
    // for what it is about; either by its slug where it has none, as an old
    // settings row that stored no name reads.
    case "single":
    case "settings":
      return target.label ?? target.slug;
    case "user":
    case "key":
      return target.label ?? GONE_PARTY[target.kind];
    default:
      return target.slug;
  }
}

/** The id of what a row is about, where it has one. */
function targetIdOf(target: ActivityLogItem["target"]): string | null {
  return target !== null && "id" in target ? target.id : null;
}

/**
 * Who an actor acted for, where that is not the actor themselves: the
 * person an agent acted for, or the person an automation runs as.
 */
function forOf(actor: ActivityLogItem["actor"]): string | null {
  return actor.kind === "person" ? null : (actor.person?.name ?? null);
}

/** The API key an actor acted with, by name. */
function keyOf(actor: ActivityLogItem["actor"]): string | null {
  if (actor.key === undefined) return null;
  return actor.key.name ?? "Deleted API key";
}

/** Who stood behind an agent's row, as its cells say it. */
function agentCellsOf(
  agent: ActivityLogItem["actor"]["agent"]
): Pick<
  Record<ActivityExportColumn, string | null>,
  "Agent" | "Door" | "Session" | "Approval"
> {
  if (agent === undefined) {
    return { Agent: null, Door: null, Session: null, Approval: null };
  }
  return {
    Agent: agent.name,
    Door: wordOr(ATTRIBUTION_DOOR_LABELS, agent.door),
    Session: agent.session,
    Approval: approvalWording(agent.approvedVia, agent.decision),
  };
}

/** A row's cells, by column. */
function cellsOf(
  item: ActivityLogItem
): Record<ActivityExportColumn, string | null> {
  return {
    When: item.at,
    Type: item.type.label,
    What: item.kind.label,
    Action: actionOf(item),
    Who: item.actor.words,
    "Actor kind": ACTOR_KIND_LABELS[item.actor.kind],
    Source: ACTIVITY_SOURCE_LABELS[item.actor.source],
    ...agentCellsOf(item.actor.agent),
    For: forOf(item.actor),
    Key: keyOf(item.actor),
    Deployment: deploymentOf(item),
    Target: targetOf(item),
    "Target kind": item.target?.kind ?? null,
    "Target id": targetIdOf(item.target),
    "Changed fields": item.changedFields?.join("; ") ?? null,
    // The declared facts, whole and lossless; a spreadsheet reads them as
    // text, and a header that changed with each kind's facts would not line
    // up from one export to the next.
    Details: item.facts === undefined ? null : JSON.stringify(item.facts),
    Language: item.locale ?? null,
    Reference: item.id,
    "IP address": item.ipAddress ?? null,
    Browser: item.userAgent ?? null,
  };
}

/**
 * One row of the log as a CSV record, its cells in the header's order: an
 * owner's export with the IP address and browser, anyone else's without
 * either column.
 */
export function csvRecord(item: ActivityLogItem, owner: boolean): string {
  const cells = cellsOf(item);
  return record(activityExportColumns(owner).map(column => cells[column]));
}
