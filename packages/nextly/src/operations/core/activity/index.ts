/**
 * `nextly activity list` and `nextly activity export`: the Activity log, read
 * and exported as the person, as the Activity log screen reads and exports it.
 *
 * Both need "View activity log" (`read-activity-log`), and each person sees
 * only the rows they may see; IP addresses and browsers are an owner's alone.
 * The filters are the screen's, by the names its route takes: `type`,
 * `source`, `from`, `to`, `who`, `target`, `action`, `agent`, `session`,
 * `agents`, `for` and `door`, a list written with commas.
 *
 * `export` is always `critical`: every row names a person, so the file is
 * personal data leaving the site. It is kept for a person, and runs only
 * against a database on this machine: an agent pass and an API key are
 * refused it, and so is a saved site, whose live log is exported from its
 * Activity log screen. Through a site's door a critical run would wait for the
 * approval page, and an approved request keeps the run's result, which here
 * is the whole file: a second copy of the log's personal data. Each export is
 * recorded in the log before the file is made.
 *
 * @module operations/core/activity
 * @experimental
 */
import { z } from "zod";

import { defineOperation, type OperationDefinition } from "../../definition";
import { siteNextly } from "../site-nextly";

/** "View activity log", which both need. */
const VIEW_ACTIVITY_LOG = {
  kind: "permission",
  name: "read-activity-log",
} as const;

/** The log's filters, by the names its route takes. */
const FILTERS = {
  /** Kinds of row, a list: `content`, `security`, ... */
  type: z.string().min(1).optional(),
  /** Where a row came from, a list. */
  source: z.string().min(1).optional(),
  /** The earliest time, as an ISO 8601 time or date. */
  from: z.string().min(1).optional(),
  /** The latest time, as an ISO 8601 time or date. */
  to: z.string().min(1).optional(),
  /** Who did it: `user:<id>` or `key:<id>`. */
  who: z.string().min(1).optional(),
  /** What it was done to: `collection:<slug>`, `entry:<collection>:<id>`, ... */
  target: z.string().min(1).optional(),
  /** What was done. */
  action: z.string().min(1).optional(),
  /** An agent, by name. */
  agent: z.string().min(1).optional(),
  /** One agent session. */
  session: z.string().min(1).optional(),
  /** `only`: rows agents made, and nothing else. */
  agents: z.literal("only").optional(),
  /** Rows done for a person, by an agent acting for them. */
  for: z.string().min(1).optional(),
  /** The door a row came through. */
  door: z.string().min(1).optional(),
};

/** The filters as the log reads them: only those given. */
function filtersOf(
  input: Partial<Record<keyof typeof FILTERS, string>>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input).filter(
      (entry): entry is [string, string] =>
        Object.hasOwn(FILTERS, entry[0]) && typeof entry[1] === "string"
    )
  );
}

const LIST_INPUT = z
  .object({
    ...FILTERS,
    /** Rows to a page, 1 to 100; 50 unless asked. */
    limit: z.number().int().min(1).max(100).optional(),
    /** The cursor the previous page answered (`nextBefore`). */
    before: z.string().min(1).optional(),
  })
  .strict();

const LIST_OUTPUT = z.object({
  /** The rows, newest first, each as the screen's route answers it. */
  items: z.array(z.record(z.string(), z.unknown())),
  hasNext: z.boolean(),
  /** The cursor for the next page; null on the last. */
  nextBefore: z.string().nullable(),
  /** Whether rows the reader may see were left out of this page as unreadable. */
  incomplete: z.boolean(),
});

const EXPORT_INPUT = z
  .object({ format: z.enum(["csv", "json"]), ...FILTERS })
  .strict();

const EXPORT_OUTPUT = z.object({
  format: z.enum(["csv", "json"]),
  /** The file's text. */
  content: z.string(),
});

const activityListOperation = defineOperation({
  id: "activity.list",
  version: 1,
  command: ["activity", "list"],
  aliases: [],
  summary: "List the activity log, newest first",
  description:
    "Lists the activity log's rows you may see, newest first, a page at a time, with the Activity log screen's filters: type, source, from, to, who, target, action, agent, session, agents, for and door (a list written with commas). Pages with limit and before (the previous page's nextBefore). IP addresses and browsers only for an owner. Reads only; needs read-activity-log.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: VIEW_ACTIVITY_LOG,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest rows", input: {} },
    { summary: "What agents did", input: { agents: "only" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const page = await siteNextly(context, "activity.list").activity.list({
      filters: filtersOf(input),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.before === undefined ? {} : { before: input.before }),
    });
    return {
      // Each row as JSON carries it: the route's own answer.
      items: page.items.map(
        item => JSON.parse(JSON.stringify(item)) as Record<string, unknown>
      ),
      hasNext: page.hasNext,
      nextBefore: page.nextBefore ?? null,
      incomplete: page.incomplete,
    };
  },
  text: result => [
    ...result.items.map(item => {
      // Each row's time and action, as text only where the row holds text.
      const what = item.what as { action?: unknown } | undefined;
      const at = typeof item.at === "string" ? item.at : "";
      const action = typeof what?.action === "string" ? what.action : "";
      return `${at}  ${action}`;
    }),
    ...(result.nextBefore === null
      ? []
      : [`More: --before ${result.nextBefore}`]),
  ],
});

const activityExportOperation = defineOperation({
  id: "activity.export",
  version: 1,
  command: ["activity", "export"],
  aliases: [],
  summary: "Export the activity log as CSV or JSON",
  description:
    "Exports the activity log's rows you may see, with the Activity log screen's filters, as one CSV or JSON file, written to standard output. Every row names a person, so an export is personal data leaving the site: it is critical, kept for a person, and runs only against a database on this machine. A live site's log is exported from its Activity log screen in the admin. Each export is recorded in the log. IP addresses and browsers only for an owner. Needs read-activity-log.",
  input: EXPORT_INPUT,
  output: EXPORT_OUTPUT,
  // Personal data leaves the site in every export, whatever its filters.
  level: "critical",
  effects: {
    destroys: false,
    // Each export is recorded again.
    idempotent: false,
    outside: false,
    spendsAi: false,
  },
  // Only this machine's database: a saved site's export would go through
  // the approval page, whose request would keep the file.
  doors: ["local"],
  permission: VIEW_ACTIVITY_LOG,
  // A person's own act: an agent's export, held for the page and approved,
  // would leave the whole file stored on the request.
  personOnly: true,
  dryRun: true,
  long: false,
  examples: [
    { summary: "Everything, as CSV", input: { format: "csv" } },
    {
      summary: "Security rows, as JSON",
      input: { format: "json", type: "security" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // Nothing is read for the plan: the rows are read once, by the export
  // itself, which records it.
  plan: (_context, input) => {
    const filters = filtersOf(input);
    const named = Object.entries(filters).map(([k, v]) => `${k}=${v}`);
    return Promise.resolve({
      steps: [
        `Export the activity log rows you may see as ${input.format.toUpperCase()}${named.length === 0 ? "" : `, filtered by ${named.join(", ")}`}, and record the export in the log.`,
      ],
      triggers: [],
      target: { format: input.format, filters },
      summary: {
        action: "Export",
        count: 1,
        unit: { one: "activity log file", other: "activity log files" },
        detail: input.format.toUpperCase(),
      },
    });
  },
  run: async (context, input) =>
    siteNextly(context, "activity.export").activity.export({
      format: input.format,
      filters: filtersOf(input),
    }),
  text: result => [result.content],
});

/** The operations on the Activity log. */
export const ACTIVITY_OPERATIONS: readonly OperationDefinition[] = [
  activityListOperation,
  activityExportOperation,
];
