/**
 * The `activity_log` rows that are an agent's read, as a condition a query
 * takes: what `isAgentRead` (`kind-readings.ts`) says of a row once read.
 *
 * A module of its own because very different readers ask it: the Activity log's
 * filters, the dashboard's feed, which leaves these rows out, and the retention
 * pass, which every write path loads and which must not load the filters'
 * declarations with it.
 *
 * Only NULL counts as no value here, as `activity-log-predicates.ts` explains:
 * every writer stores NULL for a name or a session it has not got.
 *
 * @module domains/audit/agent-read-rows
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

/**
 * A `read` that names an agent, by its name or, where the name was not kept,
 * by its session. A person's own recorded read names neither.
 */
export const AGENT_READ_ROWS: WhereClause = {
  and: [
    { column: "action", op: "=", value: "read" },
    {
      or: [
        { column: "agentName", op: "IS NOT NULL" },
        { column: "agentSessionId", op: "IS NOT NULL" },
      ],
    },
  ],
};

/** Every other row of the activity log. `action` is never NULL. */
export const NOT_AGENT_READ_ROWS: WhereClause = {
  or: [
    { column: "action", op: "!=", value: "read" },
    {
      and: [
        { column: "agentName", op: "IS NULL" },
        { column: "agentSessionId", op: "IS NULL" },
      ],
    },
  ],
};
