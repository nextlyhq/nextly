import {
  col,
  type ColumnBuilder,
  defineTable,
  type TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

/**
 * The prefix of the package's tables: `ai__settings`, `ai__keys` and the rest.
 * They are the package's own and arrive through `nextly migrate` when it is
 * added; removing the package keeps them and their rows.
 */
export const SCHEMA_PREFIX = "ai";

/** Bumped with every migration, so a production start knows it is current. */
export const SCHEMA_VERSION = 1;

/** A person's or a role's id, as core stores them. */
const PERSON_ID = 36;
/** A package name, as npm allows it: the owner of a task. */
const TASK_OWNER = 214;
/** A task's name within its owner. */
const TASK_NAME = 100;
/** A provider's id, as the options allow it. */
const PROVIDER_ID = 40;
/** A model's name, as core's usage check allows it. */
const MODEL = 200;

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

type KeysColumns = Id & {
  readonly provider: ColumnBuilder<string, false, false>;
  readonly encryptedValue: ColumnBuilder<string, false, false>;
  readonly lastFour: ColumnBuilder<string, false, false>;
  readonly setBy: ColumnBuilder<string, true, false>;
  readonly setAt: ColumnBuilder<Date, false, false>;
};

/**
 * Provider keys an owner saves in the AI settings rather than the environment:
 * the key encrypted under the site's secret, its last four characters (all
 * that is ever shown again), who set it and when. One per provider.
 */
// Exported for the `keys` folder, which reads and writes it. Until that folder
// has work in it, only `AI_TABLES` below uses it.
// fallow-ignore-next-line unused-export
export const keys: TableDefinition<"keys", KeysColumns> = defineTable<
  "keys",
  KeysColumns
>(
  "keys",
  {
    id: col.id(),
    provider: col.varchar(PROVIDER_ID),
    // Unbounded: a sealed key is longer than the key, about 280 characters
    // for a 164-character key today, and `text` is `varchar(255)` on MySQL.
    encryptedValue: col.longText(),
    lastFour: col.varchar(4),
    setBy: col.varchar(PERSON_ID, { nullable: true }),
    setAt: col.timestamp(),
  },
  { indexes: [{ columns: ["provider"], unique: true }] }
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
// Exported for the `ledger` and `budgets` folders, which reads and writes it. Until that folder
// has work in it, only `AI_TABLES` below uses it.
// fallow-ignore-next-line unused-export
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
};

/**
 * The ledger's monthly totals, which the ledger's rows roll into once they are
 * older than the months kept, by month, person, task and model.
 */
// Exported for the `ledger` and `budgets` folders, which reads and writes it. Until that folder
// has work in it, only `AI_TABLES` below uses it.
// fallow-ignore-next-line unused-export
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
  },
  {
    indexes: [
      { columns: ["month", "personId"] },
      { columns: ["month", "taskOwner", "taskName"] },
    ],
  }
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
  };

/**
 * AI suggestions for tasks whose owner keeps no suggestion store of its own:
 * where it goes (collection, entry, field, language), the proposed value, the
 * target's content hash when the task ran, the run, and its review.
 */
// Exported for the `suggestions` folder, which reads and writes it. Until that folder
// has work in it, only `AI_TABLES` below uses it.
// fallow-ignore-next-line unused-export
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
    },
    {
      indexes: [
        { columns: ["collection", "entryId"] },
        { columns: ["state", "createdAt"] },
      ],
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
// Exported for the `cache` folder, which reads and writes it. Until that folder
// has work in it, only `AI_TABLES` below uses it.
// fallow-ignore-next-line unused-export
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

/** Every table the package owns, in the order a migration creates them. */
export const AI_TABLES: readonly TableDefinition[] = [
  settings,
  keys,
  usage,
  usageMonthly,
  suggestions,
  cache,
];
