import {
  col,
  type ColumnBuilder,
  defineTable,
  type TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

import { TASK_NAME_MAX } from "../task-name";

/**
 * The prefix of the package's tables: `ai__settings`, `ai__usage` and the rest.
 * They are the package's own and arrive through `nextly migrate` when it is
 * added; removing the package keeps them and their rows.
 */
export const SCHEMA_PREFIX = "ai";

/** Bumped with every migration, so a production start knows it is current. */
export const SCHEMA_VERSION = 4;

/** A person's or a role's id, as core stores them. */
const PERSON_ID = 36;
/** A package name, as npm allows it: the owner of a task. */
const TASK_OWNER = 214;
/** A task's name within its owner: the package's one limit for it. */
const TASK_NAME = TASK_NAME_MAX;
/** A provider's id, as the options allow it. */
const PROVIDER_ID = 40;
/** A model's name, as core's usage check allows it. */
const MODEL = 200;
/** A monthly total's group key: a SHA-256, as 64 hex digits. */
const GROUP_KEY = 64;
/** An agent's id, as the ledger keeps it. */
const AGENT_ID = 64;
/** An agent's display name, as core's activity attribution keeps it. */
const AGENT_NAME = 191;
/** How a run started (`admin`, `cli`, `agent`, `bulk`, `api`). */
const STARTED_BY = 20;
/** A collection's slug, as the site's registry allows it. */
const COLLECTION = 100;
/** An entry's id, as a content table keys it. */
const ENTRY_ID = 64;
/** A language code, as the site's languages allow it. */
const LANGUAGE = 35;

type Timestamps = {
  readonly createdAt: ColumnBuilder<Date, false, true>;
  readonly updatedAt: ColumnBuilder<Date, false, true>;
};

type Id = {
  readonly id: ColumnBuilder<string, false, false> & {
    readonly generated: "uuidv7";
  };
};

type SettingsColumns = Id &
  Timestamps & {
    readonly key: ColumnBuilder<string, false, false>;
    readonly value: ColumnBuilder<unknown, false, false>;
    readonly updatedBy: ColumnBuilder<string, true, false>;
  };

/**
 * The AI settings, one row per setting: providers, role mappings, fallbacks,
 * budgets, price overrides and the never-send list. A value set in the config
 * is read from the config and never stored here.
 */
export const settings: TableDefinition<"settings", SettingsColumns> =
  defineTable<"settings", SettingsColumns>(
    "settings",
    {
      id: col.id(),
      key: col.varchar(100),
      value: col.json(),
      updatedBy: col.varchar(PERSON_ID, { nullable: true }),
      ...col.timestamps(),
    },
    { indexes: [{ columns: ["key"], unique: true }] }
  );

type UsageColumns = Id & {
  readonly at: ColumnBuilder<Date, false, false>;
  readonly month: ColumnBuilder<string, false, false>;
  readonly taskOwner: ColumnBuilder<string, false, false>;
  readonly taskName: ColumnBuilder<string, false, false>;
  readonly taskVersion: ColumnBuilder<number, true, false>;
  readonly provider: ColumnBuilder<string, true, false>;
  readonly model: ColumnBuilder<string, true, false>;
  readonly role: ColumnBuilder<string, false, false>;
  readonly tokensIn: ColumnBuilder<number, false, false>;
  readonly tokensOut: ColumnBuilder<number, false, false>;
  readonly costMicroUsd: ColumnBuilder<number, true, false>;
  readonly personId: ColumnBuilder<string, true, false>;
  readonly agentId: ColumnBuilder<string, true, false>;
  readonly startedBy: ColumnBuilder<string, false, false>;
  readonly jobId: ColumnBuilder<string, true, false>;
  readonly result: ColumnBuilder<string, false, false>;
};

/**
 * The usage ledger: one row per run, for cost and attribution only, so it
 * holds no request or answer text. Cost is a whole number of micro-dollars,
 * never a float, and null when the run's price isn't known. `month` (as
 * `2026-12`) is what the usage page and the monthly totals read by, so it is
 * indexed with the person and with the task.
 */
export const usage: TableDefinition<"usage", UsageColumns> = defineTable<
  "usage",
  UsageColumns
>(
  "usage",
  {
    id: col.id(),
    at: col.timestamp(),
    month: col.varchar(7),
    taskOwner: col.varchar(TASK_OWNER),
    taskName: col.varchar(TASK_NAME),
    taskVersion: col.integer({ nullable: true }),
    provider: col.varchar(PROVIDER_ID, { nullable: true }),
    model: col.varchar(MODEL, { nullable: true }),
    role: col.varchar(20),
    tokensIn: col.integer(),
    tokensOut: col.integer(),
    costMicroUsd: col.bigint({ nullable: true }),
    personId: col.varchar(PERSON_ID, { nullable: true }),
    agentId: col.varchar(64, { nullable: true }),
    startedBy: col.varchar(20),
    jobId: col.varchar(64, { nullable: true }),
    result: col.varchar(20),
  },
  {
    indexes: [
      { columns: ["month", "personId"] },
      { columns: ["month", "taskOwner", "taskName"] },
      { columns: ["at"] },
    ],
  }
);

type UsageMonthlyColumns = Id & {
  readonly month: ColumnBuilder<string, false, false>;
  readonly personId: ColumnBuilder<string, true, false>;
  readonly taskOwner: ColumnBuilder<string, false, false>;
  readonly taskName: ColumnBuilder<string, false, false>;
  readonly provider: ColumnBuilder<string, true, false>;
  readonly model: ColumnBuilder<string, true, false>;
  readonly runs: ColumnBuilder<number, false, false>;
  readonly tokensIn: ColumnBuilder<number, false, false>;
  readonly tokensOut: ColumnBuilder<number, false, false>;
  readonly costMicroUsd: ColumnBuilder<number, false, false>;
  readonly groupKey: ColumnBuilder<string, true, false>;
};

/**
 * The ledger's monthly totals, which the ledger's rows roll into once they are
 * older than the months kept, by month, person, task and model.
 */
export const usageMonthly: TableDefinition<
  "usage_monthly",
  UsageMonthlyColumns
> = defineTable<"usage_monthly", UsageMonthlyColumns>(
  "usage_monthly",
  {
    id: col.id(),
    month: col.varchar(7),
    personId: col.varchar(PERSON_ID, { nullable: true }),
    taskOwner: col.varchar(TASK_OWNER),
    taskName: col.varchar(TASK_NAME),
    provider: col.varchar(PROVIDER_ID, { nullable: true }),
    model: col.varchar(MODEL, { nullable: true }),
    runs: col.integer(),
    tokensIn: col.bigint(),
    tokensOut: col.bigint(),
    costMicroUsd: col.bigint(),
    // The group's exact identity (a SHA-256 of its month, person, task,
    // provider and model), unique: a total is found by it, so a database
    // that compares text without regard to case or accents (MySQL's default
    // collation) never takes one task's total for another's. Every total is
    // written with one; it may be empty only because the table came before
    // it, in versions that never wrote a total, and a unique key holds any
    // number of empty ones on every dialect.
    groupKey: col.varchar(GROUP_KEY, { nullable: true }),
  },
  {
    indexes: [
      { columns: ["month", "personId"] },
      { columns: ["month", "taskOwner", "taskName"] },
      { columns: ["groupKey"], unique: true },
    ],
  }
);

/**
 * The room a spend counter's scope has: it is written as `site`,
 * `person:<id>`, or `task:` and a SHA-256 of the task's owner and name in
 * hex (69 characters at most). The column is wider, sized when the scope
 * held the owner and name themselves, and is left as it was made.
 */
const SPEND_SCOPE = 6 + TASK_OWNER + TASK_NAME;

type SpendColumns = Id & {
  readonly month: ColumnBuilder<string, false, false>;
  readonly scope: ColumnBuilder<string, false, false>;
  readonly runs: ColumnBuilder<number, false, false>;
  readonly costMicroUsd: ColumnBuilder<number, false, false>;
};

/**
 * Each month's running spend, one row per month and scope (the site, a
 * person, a task), kept with every ledger row in the row's own transaction,
 * so a budget check reads at most three rows rather than adding up the
 * month's ledger. Worked out from the ledger, and made again from it: it is
 * never archived. `month` is the ledger's own UTC month; the unique key
 * keeps two first runs of a month from making two rows.
 */
export const spend: TableDefinition<"spend", SpendColumns> = defineTable<
  "spend",
  SpendColumns
>(
  "spend",
  {
    id: col.id(),
    month: col.varchar(7),
    scope: col.varchar(SPEND_SCOPE),
    runs: col.integer(),
    costMicroUsd: col.bigint(),
  },
  { indexes: [{ columns: ["month", "scope"], unique: true }] }
);

type SuggestionsColumns = Id &
  Timestamps & {
    readonly collection: ColumnBuilder<string, false, false>;
    readonly entryId: ColumnBuilder<string, false, false>;
    readonly field: ColumnBuilder<string, false, false>;
    readonly language: ColumnBuilder<string, true, false>;
    readonly proposedValue: ColumnBuilder<unknown, false, false>;
    readonly contentHash: ColumnBuilder<string, false, false>;
    readonly taskOwner: ColumnBuilder<string, false, false>;
    readonly taskName: ColumnBuilder<string, false, false>;
    readonly runId: ColumnBuilder<string, true, false>;
    readonly state: ColumnBuilder<string, false, false>;
    readonly reviewerId: ColumnBuilder<string, true, false>;
    readonly reviewedAt: ColumnBuilder<Date, true, false>;
    readonly taskVersion: ColumnBuilder<number, true, false>;
    readonly provider: ColumnBuilder<string, true, false>;
    readonly model: ColumnBuilder<string, true, false>;
    readonly personId: ColumnBuilder<string, true, false>;
    readonly agentId: ColumnBuilder<string, true, false>;
    readonly agentName: ColumnBuilder<string, true, false>;
    readonly startedBy: ColumnBuilder<string, true, false>;
    readonly madeByKeyId: ColumnBuilder<string, true, false>;
    readonly openKey: ColumnBuilder<string, true, false>;
  };

/**
 * AI suggestions for tasks whose owner keeps no suggestion store of its own:
 * where it goes (collection, entry, field, language), the proposed value, the
 * target's content hash when the task ran, the run, and its review; and what
 * made it: the task and its version, the provider and model that answered,
 * the person it ran for, the agent where one acted, how the run started and
 * the API key it came on (attribution only, never authority).
 *
 * The attribution columns came after the table and are nullable for that
 * reason alone: every suggestion is written with them.
 */
export const suggestions: TableDefinition<"suggestions", SuggestionsColumns> =
  defineTable<"suggestions", SuggestionsColumns>(
    "suggestions",
    {
      id: col.id(),
      collection: col.varchar(100),
      entryId: col.varchar(64),
      field: col.varchar(200),
      language: col.varchar(35, { nullable: true }),
      proposedValue: col.json(),
      contentHash: col.varchar(64),
      taskOwner: col.varchar(TASK_OWNER),
      taskName: col.varchar(TASK_NAME),
      runId: col.varchar(36, { nullable: true }),
      state: col.varchar(20),
      reviewerId: col.varchar(PERSON_ID, { nullable: true }),
      reviewedAt: col.timestamp({ nullable: true }),
      ...col.timestamps(),
      taskVersion: col.integer({ nullable: true }),
      provider: col.varchar(PROVIDER_ID, { nullable: true }),
      model: col.varchar(MODEL, { nullable: true }),
      personId: col.varchar(PERSON_ID, { nullable: true }),
      agentId: col.varchar(AGENT_ID, { nullable: true }),
      agentName: col.varchar(AGENT_NAME, { nullable: true }),
      startedBy: col.varchar(STARTED_BY, { nullable: true }),
      madeByKeyId: col.varchar(PERSON_ID, { nullable: true }),
      // The target's key while the suggestion is open, null once accepted:
      // unique, so the database holds one open suggestion per target. Null
      // never clashes, on every dialect.
      openKey: col.varchar(GROUP_KEY, { nullable: true }),
    },
    {
      indexes: [
        { columns: ["collection", "entryId"] },
        { columns: ["state", "createdAt"] },
        { columns: ["openKey"], unique: true },
      ],
    }
  );

type VersionOriginsColumns = Id & {
  readonly collection: ColumnBuilder<string, false, false>;
  readonly entryId: ColumnBuilder<string, false, false>;
  readonly language: ColumnBuilder<string, true, false>;
  readonly versionNo: ColumnBuilder<number, true, false>;
  readonly via: ColumnBuilder<string, false, false>;
  readonly suggestionId: ColumnBuilder<string, true, false>;
  readonly reviewerId: ColumnBuilder<string, true, false>;
  readonly taskOwner: ColumnBuilder<string, false, false>;
  readonly taskName: ColumnBuilder<string, false, false>;
  readonly taskVersion: ColumnBuilder<number, true, false>;
  readonly provider: ColumnBuilder<string, false, false>;
  readonly model: ColumnBuilder<string, false, false>;
  readonly personId: ColumnBuilder<string, true, false>;
  readonly agentId: ColumnBuilder<string, true, false>;
  readonly agentName: ColumnBuilder<string, true, false>;
  readonly startedBy: ColumnBuilder<string, false, false>;
  readonly madeByKeyId: ColumnBuilder<string, true, false>;
  readonly runId: ColumnBuilder<string, true, false>;
  readonly at: ColumnBuilder<Date, false, false>;
};

/**
 * What AI made, recorded against the version of the entry it was written in:
 * a draft a run saved, or a suggestion a person accepted. Keyed by the entry,
 * its language and the version's number, so a document's history can say of
 * each version whether AI made it, with the task, the provider and model, the
 * person it ran for, the agent where one acted and, for an accepted
 * suggestion, who accepted it. `versionNo` is null where the save recorded no
 * version (a collection that keeps none). Holds no content.
 */
export const versionOrigins: TableDefinition<
  "version_origins",
  VersionOriginsColumns
> = defineTable<"version_origins", VersionOriginsColumns>(
  "version_origins",
  {
    id: col.id(),
    collection: col.varchar(COLLECTION),
    entryId: col.varchar(ENTRY_ID),
    language: col.varchar(LANGUAGE, { nullable: true }),
    versionNo: col.integer({ nullable: true }),
    // `draft` for a run's own save, `accepted` for an accepted suggestion.
    via: col.varchar(20),
    suggestionId: col.varchar(36, { nullable: true }),
    reviewerId: col.varchar(PERSON_ID, { nullable: true }),
    taskOwner: col.varchar(TASK_OWNER),
    taskName: col.varchar(TASK_NAME),
    taskVersion: col.integer({ nullable: true }),
    provider: col.varchar(PROVIDER_ID),
    model: col.varchar(MODEL),
    personId: col.varchar(PERSON_ID, { nullable: true }),
    agentId: col.varchar(AGENT_ID, { nullable: true }),
    agentName: col.varchar(AGENT_NAME, { nullable: true }),
    startedBy: col.varchar(STARTED_BY),
    madeByKeyId: col.varchar(PERSON_ID, { nullable: true }),
    runId: col.varchar(36, { nullable: true }),
    at: col.timestamp(),
  },
  {
    indexes: [{ columns: ["collection", "entryId", "versionNo"] }],
  }
);

type CacheColumns = Id &
  Timestamps & {
    readonly cacheKey: ColumnBuilder<string, false, false>;
    readonly taskOwner: ColumnBuilder<string, false, false>;
    readonly taskName: ColumnBuilder<string, false, false>;
    readonly output: ColumnBuilder<unknown, false, false>;
    readonly lastUsedAt: ColumnBuilder<Date, false, false>;
  };

/**
 * Answers kept for a repeated input: generated output only, never the request.
 * The task's owner and name are columns of their own, so one task's entries
 * can be cleared without reading the rest.
 */
export const cache: TableDefinition<"cache", CacheColumns> = defineTable<
  "cache",
  CacheColumns
>(
  "cache",
  {
    id: col.id(),
    cacheKey: col.char(64),
    taskOwner: col.varchar(TASK_OWNER),
    taskName: col.varchar(TASK_NAME),
    output: col.json(),
    lastUsedAt: col.timestamp(),
    ...col.timestamps(),
  },
  {
    indexes: [
      { columns: ["cacheKey"], unique: true },
      { columns: ["taskOwner", "taskName"] },
      { columns: ["lastUsedAt"] },
    ],
  }
);

type KeysColumns = Id & {
  readonly provider: ColumnBuilder<string, false, false>;
  readonly sealedKey: ColumnBuilder<string, false, false>;
  readonly lastFour: ColumnBuilder<string, false, false>;
  readonly setBy: ColumnBuilder<string, true, false>;
  readonly setAt: ColumnBuilder<Date, false, false>;
};

/**
 * Provider keys saved in the AI settings, one row per provider: the key
 * sealed under the site's secret (never the key itself), its last four
 * characters for the screen to show, and who saved it and when. A key in the
 * server's environment is never stored here, and wins over a saved one.
 *
 * The sealed value is bound to its provider's row, so one copied to another
 * provider's row doesn't open. The table stays with the site: no export,
 * backup or copy to another site carries it.
 */
export const keys: TableDefinition<"keys", KeysColumns> = defineTable<
  "keys",
  KeysColumns
>(
  "keys",
  {
    id: col.id(),
    provider: col.varchar(PROVIDER_ID),
    // Unbounded: a sealed key is longer than the key, and a provider's key
    // has no published length limit.
    sealedKey: col.longText(),
    lastFour: col.varchar(4),
    setBy: col.varchar(PERSON_ID, { nullable: true }),
    setAt: col.timestamp(),
  },
  { indexes: [{ columns: ["provider"], unique: true }] }
);

/**
 * Every table the package owns, in the order a migration creates them.
 * `settings`, `keys`, the ledger's and the suggestions' tables are exported
 * on their own, for the folders that read and write them; the others are
 * reached through this list until a folder does.
 */
export const AI_TABLES: readonly TableDefinition[] = [
  settings,
  usage,
  usageMonthly,
  suggestions,
  cache,
  keys,
  spend,
  versionOrigins,
];
