/**
 * "Schema changed by …": the Inbox item every super admin gets when a schema
 * change is applied to a production database, one per hour.
 *
 * - **Which database.** Only one whose own environment stamp says production
 *   (`readThisDatabaseEnvironment`), the stamp a site's first start or a
 *   deploy's first `nextly migrate` writes. It is the database's environment,
 *   not the process's, so a deploy step's `nextly migrate`, run where
 *   `NODE_ENV` says nothing, still counts, and a development site's pushes
 *   never do. A stamp that cannot be read is never taken for production.
 * - **One item per hour.** Its occurrence is the hour the change was applied
 *   in, so a later change of the same hour is a changed repeat of that item
 *   (rewritten, back on top, unread again) and the next hour is a new one.
 * - **What it says comes from the journal.** Each record reads the hour's
 *   applied changes back from `nextly_schema_events`, so the item counts
 *   what the journal holds, never a tally kept beside it.
 * - **Who hears.** Every active super admin, each told only of the changes
 *   others made: their item for the hour leaves out their own, and a person
 *   whose changes are all the hour holds gets none.
 *
 * Recorded after a change is committed, never inside it, by
 * {@link recordSchemaChangeNotices}. The recorder never throws into the apply
 * it reports, and writes nothing in `next build`.
 *
 * @module domains/schema/journal/schema-change-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import { z } from "zod";

import { container } from "../../../di/container";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { userIdMatchFor } from "../../../services/lib/user-id-match";
import { consoleLogger, type Logger } from "../../../shared/types";
import { superAdmins } from "../../auth/api-key-expiry-alerts";
import { readThisDatabaseEnvironment } from "../../environments/this-database";
import { defineNoticeKind } from "../../notices/notice-kinds";
import { NoticesService } from "../../notices/notices-service";

import { readAppliedBy } from "./applied-by";

/** What one person's item for an hour says, as recorded for them. */
const schemaChangedData = z.object({
  /** The people who applied the hour's changes, by name, the reader left out. */
  people: z.array(z.string()),
  /** Whether a change of the hour was applied with no person behind it. */
  byDeploy: z.boolean(),
  /** What the hour's changes touched, by the name people see. */
  changed: z.array(z.string()),
  /** How many changes the hour holds. */
  changes: z.number().int().nonnegative(),
  /**
   * How far the journal had come for this reader's hour when it was read:
   * each of the others' rows of the hour counts 1 applied and 2 superseded,
   * so every step a row can take (in progress to applied, applied to
   * superseded, in progress to superseded) raises it and none lowers it. A
   * snapshot read later never has less. Never shown; absent on an item
   * recorded before it, which counts as 0. It holds only while no journal
   * row inside the lookback is deleted: nothing prunes the journal today
   * (`SchemaEventsRepository.prune` has no caller outside its tests).
   */
  seen: z.number().int().nonnegative().optional(),
});

/** The snapshot of one person's schema-change item. */
export type SchemaChangedData = z.infer<typeof schemaChangedData>;

/** "Sara", "Sara and 1 other", "a deploy and 2 others": who changed it. */
function whoChanged(data: SchemaChangedData): string {
  const first = data.people[0] ?? "a deploy";
  // A deploy counts among the others whenever a person is named first.
  const others =
    Math.max(data.people.length - 1, 0) +
    (data.byDeploy && data.people.length > 0 ? 1 : 0);
  if (others === 0) return first;
  return `${first} and ${others} ${others === 1 ? "other" : "others"}`;
}

/** "Posts", or "Posts, and 2 more": what the hour's changes touched. */
function whatChanged(changed: readonly string[]): string | undefined {
  const [first, ...rest] = changed;
  if (first === undefined) return undefined;
  return rest.length === 0 ? first : `${first}, and ${rest.length} more`;
}

/**
 * The kind: a For-you item for super admins. Its email is off by default,
 * and a person may turn it on: a change to the live schema is worth a look,
 * not an interruption.
 */
export const SCHEMA_CHANGED_NOTICE = defineNoticeKind<SchemaChangedData>({
  key: "schema.changed",
  intent: "activity",
  label: "Schema changed",
  subjectType: "schema",
  data: schemaChangedData,
  render: data => {
    const count = data.changes > 1 ? ` · ${data.changes} changes` : "";
    const body = whatChanged(data.changed);
    return {
      title: `Schema changed by ${whoChanged(data)}${count}`,
      ...(body === undefined ? {} : { body }),
    };
  },
  // Only a super admin may see these, so one who stops being one stops
  // seeing them; the same decision every access check asks.
  visible: userId => isSuperAdmin(userId),
  channels: { email: false },
});

/** What the recorder needs to read the journal and write the items. */
export interface SchemaChangeNoticeDeps {
  adapter: DrizzleAdapter;
  logger: Logger;
  /** The notices service; built on `adapter` where none is given. */
  notices?: NoticesService;
  /** When the change was applied; now where not given. */
  at?: Date;
  /**
   * How many hours back the journal is read, the hour of `at` included: 2
   * where not given, for a writer recording the change it just applied (the
   * hour before too, for a change that ended just before the hour turned).
   * A site catching up on changes applied while it was not running reads
   * {@link CATCH_UP_HOURS}.
   */
  lookbackHours?: number;
}

/**
 * How far back a site looks, at its start or when it finds the stored schema
 * version moved, for changes applied without it to journal them (a deploy's
 * `nextly migrate`): a day, so a deploy that migrates hours before the site
 * restarts still reaches the super admins, in the hour it was applied.
 */
const CATCH_UP_HOURS = 24;

/** The journal's table. */
const SCHEMA_EVENTS_TABLE = "nextly_schema_events";

/**
 * The kinds of journal row that are a change to the site's schema: a
 * migration file applied, a schema save, a push from code (a database sync
 * among them), and a sync recorded as one.
 */
const SCHEMA_CHANGE_EVENTS = ["file_apply", "ui_save", "dev_push", "db_sync"];

/** One hour, in ms: the window an item stands for. */
const HOUR_MS = 60 * 60 * 1000;

/** The one subject every schema-change item is about: the site's schema. */
const SCHEMA_SUBJECT = "site";

/**
 * The statuses a change of the hour is read in: applied, and superseded,
 * which an applied change becomes when a later one takes its place (a
 * migration adopting the saves that already made its schema). Only applied
 * changes are told of; superseded ones count towards how far the journal
 * has come (`seen`).
 */
const READ_STATUSES = ["applied", "superseded"];

/** One finished change of the journal, as the item needs it. */
interface AppliedChange {
  endedAt: Date;
  /** Whether it stands applied, or a later change superseded it. */
  status: "applied" | "superseded";
  /** The person who applied it (or whose key did), or null for a deploy. */
  by: string | null;
  /** Where it was scoped, or null for a migration file or the whole schema. */
  scope: { kind: string; slug: string } | null;
  filename: string | null;
}

/** A journal row as the adapter reads it back. */
interface EventRow {
  endedAt: unknown;
  status: unknown;
  appliedBy: unknown;
  scopeKind: unknown;
  scopeSlug: unknown;
  filename: unknown;
}

/** An instant from a column, whichever form the dialect hands back. */
function instantOf(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/** The start of the hour `at` falls in, UTC. */
function hourOf(at: Date): Date {
  return new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
}

/** The occurrence an hour's item is written under: "2026-12-18T05". */
function occurrenceOf(hour: Date): string {
  return hour.toISOString().slice(0, 13);
}

/**
 * The changes applied in the `hours` hours up to and including the one `at`
 * falls in, by hour: each reaches its own hour's item, however late it is
 * recorded within the window.
 */
async function changesByHour(
  adapter: DrizzleAdapter,
  at: Date,
  hours: number
): Promise<Map<string, AppliedChange[]>> {
  const from = new Date(hourOf(at).getTime() - (hours - 1) * HOUR_MS);
  const until = new Date(hourOf(at).getTime() + HOUR_MS);
  // Read on the started-at index: a change ending in the window started at
  // most an hour before it, for any apply that takes under an hour.
  const rows = await adapter.select<EventRow>(SCHEMA_EVENTS_TABLE, {
    columns: [
      "endedAt",
      "status",
      "appliedBy",
      "scopeKind",
      "scopeSlug",
      "filename",
    ],
    where: {
      and: [
        {
          column: "startedAt",
          op: ">=",
          value: new Date(from.getTime() - HOUR_MS),
        },
        { column: "status", op: "IN", value: READ_STATUSES },
        { column: "eventType", op: "IN", value: SCHEMA_CHANGE_EVENTS },
      ],
    },
  });
  const changes = rows
    .map(row => ({ row, endedAt: instantOf(row.endedAt) }))
    .filter(
      (each): each is { row: EventRow; endedAt: Date } =>
        each.endedAt !== null && each.endedAt >= from && each.endedAt < until
    )
    .sort((a, b) => a.endedAt.getTime() - b.endedAt.getTime());
  const byHour = new Map<string, AppliedChange[]>();
  for (const { row, endedAt } of changes) {
    const occurrence = occurrenceOf(hourOf(endedAt));
    const scoped =
      typeof row.scopeKind === "string" && typeof row.scopeSlug === "string";
    const change: AppliedChange = {
      endedAt,
      status: row.status === "applied" ? "applied" : "superseded",
      by: readAppliedBy(row.appliedBy)?.userId ?? null,
      scope: scoped
        ? { kind: String(row.scopeKind), slug: String(row.scopeSlug) }
        : null,
      filename: typeof row.filename === "string" ? row.filename : null,
    };
    byHour.set(occurrence, [...(byHour.get(occurrence) ?? []), change]);
  }
  return byHour;
}

/** The people behind the journal's changes, by their accounts' own ids. */
interface Appliers {
  /** Each id as the journal spells it, to the account's own spelling. */
  accountOf: Map<string, string>;
  /** Each account's name as people see it: their name, else their email. */
  names: Map<string, string>;
}

/**
 * The accounts `ids` name, in one read. On MySQL an API key's row may spell
 * its owner's id in another case, which the journal keeps, while the users
 * row and the super-admin list spell it the account's way: matched as the
 * database compares ids (`userIdMatchFor`), each id is brought to the
 * account's spelling, so one person is one person in every comparison the
 * item makes. PostgreSQL and SQLite compare exactly, so there each id stays
 * as it is. An id no account answers (one deleted since) stays as written.
 */
async function appliersOf(
  adapter: DrizzleAdapter,
  ids: readonly string[]
): Promise<Appliers> {
  const accountOf = new Map<string, string>();
  const names = new Map<string, string>();
  if (ids.length === 0) return { accountOf, names };
  const rows = await adapter.select<{
    id: unknown;
    name: unknown;
    email: unknown;
  }>("users", {
    columns: ["id", "name", "email"],
    where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
  });
  const accounts = rows.map(row => String(row.id));
  for (const row of rows) {
    names.set(
      String(row.id),
      typeof row.name === "string" && row.name.length > 0
        ? row.name
        : String(row.email)
    );
  }
  const sameUser = userIdMatchFor(adapter.dialect);
  for (const id of ids) {
    // The exact spelling first; the database's comparison only where the
    // journal spells an account's id another way.
    const account = accounts.includes(id)
      ? id
      : accounts.find(each => sameUser(id, each));
    accountOf.set(id, account ?? id);
  }
  return { accountOf, names };
}

/** A collection's plural label from its stored labels, text or parsed. */
function pluralOf(labels: unknown): string | null {
  let value: unknown = labels;
  if (typeof labels === "string") {
    // Text that does not parse names no label: the slug stands in for it.
    try {
      value = JSON.parse(labels);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const plural = (value as { plural?: unknown }).plural;
  return typeof plural === "string" && plural.length > 0 ? plural : null;
}

/**
 * The names people see for the collections and Singles changes were scoped
 * to, by `kind:slug`. One read per registry, and none where no change names
 * one of its kind.
 */
async function labelsOf(
  adapter: DrizzleAdapter,
  changes: readonly AppliedChange[]
): Promise<Map<string, string>> {
  const slugsOf = (kind: string) => [
    ...new Set(
      changes.flatMap(change =>
        change.scope?.kind === kind ? [change.scope.slug] : []
      )
    ),
  ];
  const labels = new Map<string, string>();
  const collections = slugsOf("collection");
  if (collections.length > 0) {
    const rows = await adapter.select<{ slug: unknown; labels: unknown }>(
      "dynamic_collections",
      {
        columns: ["slug", "labels"],
        where: { and: [{ column: "slug", op: "IN", value: collections }] },
      }
    );
    for (const row of rows) {
      const plural = pluralOf(row.labels);
      if (plural !== null) labels.set(`collection:${String(row.slug)}`, plural);
    }
  }
  const singles = slugsOf("single");
  if (singles.length > 0) {
    const rows = await adapter.select<{ slug: unknown; label: unknown }>(
      "dynamic_singles",
      {
        columns: ["slug", "label"],
        where: { and: [{ column: "slug", op: "IN", value: singles }] },
      }
    );
    for (const row of rows) {
      if (typeof row.label === "string" && row.label.length > 0) {
        labels.set(`single:${String(row.slug)}`, row.label);
      }
    }
  }
  return labels;
}

/**
 * What one change touched, by the name people see: a collection's or
 * Single's label (its slug where it has none stored), a migration's file
 * name, or the schema as a whole.
 */
function nameOfChange(
  change: AppliedChange,
  labels: ReadonlyMap<string, string>
): string {
  if (change.scope !== null) {
    return (
      labels.get(`${change.scope.kind}:${change.scope.slug}`) ??
      change.scope.slug
    );
  }
  return change.filename ?? "The schema";
}

/** Each value once, in the order first seen. */
function once(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * `reader`'s item for an hour of changes: only the applied changes others
 * made, or null where none stands applied. Their own changes are left out of
 * everything, `seen` included, so a change of their own never alters their
 * item.
 */
function snapshotFor(
  reader: string,
  changes: readonly AppliedChange[],
  names: ReadonlyMap<string, string>,
  labels: ReadonlyMap<string, string>
): SchemaChangedData | null {
  const others = changes.filter(change => change.by !== reader);
  const told = others.filter(change => change.status === "applied");
  if (told.length === 0) return null;
  return {
    people: once(
      told.flatMap(change =>
        change.by === null ? [] : [names.get(change.by) ?? "Someone"]
      )
    ),
    byDeploy: told.some(change => change.by === null),
    changed: once(told.map(change => nameOfChange(change, labels))),
    changes: told.length,
    seen: others.reduce(
      (sum, change) => sum + (change.status === "applied" ? 1 : 2),
      0
    ),
  };
}

/** What a reader sees of an item: everything but `seen`. */
function shown(data: SchemaChangedData): string {
  const { seen: _seen, ...visible } = data;
  return JSON.stringify(visible);
}

/**
 * Whether the item standing for a reader stays as it is rather than take
 * `data`: when it shows the same (a step only `seen` counts, which must not
 * mark a read item unread), or when it was read from further on in the
 * journal than `data` was (an overlapping pass that read earlier and
 * finished later).
 */
function keepsStanding(
  standing: SchemaChangedData,
  data: SchemaChangedData
): boolean {
  return (
    shown(standing) === shown(data) || (standing.seen ?? 0) > (data.seen ?? 0)
  );
}

/** Whether the database is production's, by its own stamp. */
async function onProductionDatabase(deps: SchemaChangeNoticeDeps) {
  const here = await readThisDatabaseEnvironment(deps.adapter, deps.logger);
  // An unreadable stamp may be anything, so it is never taken for production.
  return !here.stampUnreadable && here.environment === "production";
}

/**
 * Bring every change's applier, superseded ones included, to the account's
 * own spelling (`appliersOf`), in place, before any item is built: who made
 * a change decides whose item leaves it out and what `seen` counts. Answers
 * the appliers' names, by those ids.
 */
async function byAccountIds(
  adapter: DrizzleAdapter,
  byHour: ReadonlyMap<string, AppliedChange[]>
): Promise<Map<string, string>> {
  const every = [...byHour.values()].flat();
  const { accountOf, names } = await appliersOf(
    adapter,
    once(every.flatMap(change => (change.by === null ? [] : [change.by])))
  );
  for (const change of every) {
    if (change.by !== null) change.by = accountOf.get(change.by) ?? change.by;
  }
  return names;
}

/**
 * Record, or update, each super admin's item for each hour: only where they
 * have others' changes to hear of. No actor is named, since each item
 * already leaves its reader's own changes out: the service would drop the
 * whole item of the hour's newest applier, who must still hear of what
 * others changed.
 */
async function recordEach(
  notices: NoticesService,
  hours: {
    byHour: ReadonlyMap<string, AppliedChange[]>;
    admins: readonly string[];
    names: ReadonlyMap<string, string>;
    labels: ReadonlyMap<string, string>;
  }
): Promise<void> {
  for (const [occurrence, changes] of hours.byHour) {
    for (const admin of hours.admins) {
      const data = snapshotFor(admin, changes, hours.names, hours.labels);
      if (data === null) continue;
      await notices.record({
        kind: SCHEMA_CHANGED_NOTICE,
        userId: admin,
        subjectId: SCHEMA_SUBJECT,
        occurrence,
        data,
        keepStanding: standing => keepsStanding(standing, data),
      });
    }
  }
}

/**
 * Record, or update, each super admin's item for the hour of a change just
 * applied, when the database is production's. Never throws: a failure is
 * logged once, and the apply it reports stands.
 */
export async function recordSchemaChangeNotices(
  deps: SchemaChangeNoticeDeps
): Promise<void> {
  try {
    // `next build` writes nothing, whichever path asked: a content read it
    // makes finds the stored version moved (a deploy migrating meanwhile)
    // and catches up as a running site would, against a database live sites
    // share.
    if (isNextBuildPhase()) return;
    if (!(await onProductionDatabase(deps))) return;
    const byHour = await changesByHour(
      deps.adapter,
      deps.at ?? new Date(),
      Math.max(1, deps.lookbackHours ?? 2)
    );
    if (byHour.size === 0) return;
    const admins = await superAdmins(deps.adapter);
    if (admins.length === 0) return;
    const names = await byAccountIds(deps.adapter, byHour);
    const labels = await labelsOf(
      deps.adapter,
      [...byHour.values()].flat().filter(change => change.status === "applied")
    );
    await recordEach(
      deps.notices ??
        new NoticesService({ db: deps.adapter, logger: deps.logger }),
      { byHour, admins, names, labels }
    );
  } catch (error) {
    deps.logger.warn(
      `The super admins' schema-change item was not recorded: ${error instanceof Error ? error.message : String(error)}. The schema change itself is applied.`
    );
  }
}

/**
 * The same, for a writer that holds no adapter of its own (the push
 * pipeline's journal, the site's own start): on the running site's adapter,
 * where it has one. Never throws.
 */
export async function afterSchemaChangeApplied(
  options: { at?: Date; lookbackHours?: number } = {}
): Promise<void> {
  if (!container.has("adapter")) return;
  const logger = container.has("logger")
    ? container.get<Logger>("logger")
    : consoleLogger;
  await recordSchemaChangeNotices({
    adapter: container.get<DrizzleAdapter>("adapter"),
    logger,
    ...(container.has("noticesService")
      ? { notices: container.get<NoticesService>("noticesService") }
      : {}),
    ...options,
  });
}

// The adapters a start has already caught up for, kept on `globalThis` so the
// several copies of this module a Next.js server holds share it. A WeakSet:
// a process that connects again to another database catches up again.
const globalForCatchUp = globalThis as unknown as {
  __nextly_schemaChangeCaughtUp_v1?: WeakSet<object>;
};

/**
 * Catch the super admins up on schema changes applied while this site was
 * not running to journal them, such as a deploy's `nextly migrate`: the
 * journal's last {@link CATCH_UP_HOURS} hours, each change in its own hour's
 * item. Recording the same snapshot again changes nothing, so a repeat, or
 * two instances at once, adds no item and marks none unread twice.
 *
 * `"start"` runs once per process and database, from whichever comes first
 * of the start's background work and the first read of the stored schema
 * version; `"version-moved"` runs each time the site finds that version moved
 * under it. On a database that is not production's it costs one stamp read.
 * Never throws; callers do not wait for it.
 */
export async function catchUpSchemaChangeNotices(
  reason: "start" | "version-moved"
): Promise<void> {
  if (!container.has("adapter")) return;
  if (reason === "start") {
    const adapter = container.get<object>("adapter");
    globalForCatchUp.__nextly_schemaChangeCaughtUp_v1 ??= new WeakSet();
    const caughtUp = globalForCatchUp.__nextly_schemaChangeCaughtUp_v1;
    if (caughtUp.has(adapter)) return;
    caughtUp.add(adapter);
  }
  await afterSchemaChangeApplied({ lookbackHours: CATCH_UP_HOURS });
}
