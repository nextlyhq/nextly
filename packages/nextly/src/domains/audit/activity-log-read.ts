/**
 * The Activity log's one read: the activity record and the security record
 * listed together, newest first, filtered and paged in the database, each row
 * judged by who may see it.
 *
 * How a page is made:
 *
 * - Each record is read with its own query, newest first, every filter in its
 *   WHERE clause and only the columns a row needs. A record the filters rule
 *   out entirely is not read at all.
 * - The two are merged into one order: newest first, then the security
 *   record before the activity record at the same instant, then by id. A
 *   fixed rank between the records keeps the order total where both hold
 *   whole seconds (MySQL), so a page boundary inside a tie is exact.
 * - Pages follow a position in that order (a keyset), never an offset: rows
 *   written while a reader pages arrive above it, so a walk neither repeats
 *   nor skips a row. The position is handed out sealed
 *   (`activity-log-cursor`).
 * - Every row read is judged by `visibleActivityRows`, the one decision of who
 *   may see what. The database is first narrowed to what that decision could
 *   ever show the reader (`activityRowNarrowing`), so a page fills from rows
 *   they may see, and the rest is decided here.
 * - Reading stops when the page has its rows and one more (so `hasNext` is a
 *   fact), when both records end, or at the work bound: 2,000 rows read. A page stopped by the bound comes back short, with `hasNext`
 *   and a cursor past what was read, so a reader whose rows are rare among
 *   many they may not see still moves through the log a bounded step at a
 *   time.
 *
 * Names are resolved for the whole page at once: one read of the people and
 * one of the API keys a page names, whatever its length.
 *
 * @module domains/audit/activity-log-read
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

import type { AuthContext } from "../../auth/middleware";
import { NextlyError } from "../../errors/nextly-error";
import {
  activityEventOf,
  activityMetadataOf,
  changedFieldsOf,
} from "../../services/dashboard/activity-changes";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { aiTurnedOff } from "../ai/ai-switch";

import {
  activityRowNarrowing,
  readableActivityContent,
  readsKeyMakers,
  resolveActivityViewer,
  securityKindReadRule,
  visibleActivityRows,
  type ActivityLogRow,
  type ActivityRowNarrowing,
  type ActivityViewer,
  type ReadableActivityContent,
} from "./activity-log-access";
import {
  openActivityCursor,
  sealActivityCursor,
  type ActivityLogPosition,
  type ActivityRecord,
  type CursorBinding,
} from "./activity-log-cursor";
import { allOf, type ActivityTrail } from "./activity-log-predicates";
import {
  ACTIVITY_ACTIONS,
  filtersDigestInput,
  keepsTarget,
  meetsRefinements,
  parseActivityLogQuery,
  trailCondition,
  type ActivityLogQuery,
} from "./activity-log-query";
import {
  ACTIVITY_TYPE_LABELS,
  ACTIVITY_TYPES,
  declaredFactsOf,
  type ActivityKindReading,
  type FactsAt,
} from "./activity-types";
import {
  ACTIVITY_SOURCE_LABELS,
  ACTIVITY_SOURCES,
  actorWording,
  rowActor,
  type ActivityActorColumns,
  type ActorKind,
  type ActivitySource,
  type RowActor,
  type SecurityActorColumns,
} from "./actor-kinds";
import { ATTRIBUTION_DOORS, storedName } from "./attribution";
import {
  activityRowFacts,
  activityRowFactsAt,
  activityRowKindReading,
  auditKindFacts,
  auditKindReading,
  isAgentRead,
} from "./kind-readings";
import {
  publishedPluginAuditFilters,
  type PluginAuditFilterChoice,
  type PublishedPluginAuditFilter,
} from "./plugin-audit-filters";
import { publishedPluginAuditKindReadings } from "./plugin-audit-kinds";
import { principalMark } from "./principal-mark";
import {
  activeAuditRetention,
  agentReadsMaxAgeMs,
  type ResolvedAuditRetentionConfig,
} from "./retention-config";
import { SECURITY_KINDS } from "./security-kinds";
import {
  SETTINGS_ACTIVITY_KINDS,
  isSettingsActivityNamespace,
} from "./settings-activity-namespaces";

/**
 * How many rows one read of a record takes, whatever the page's size. Fixed,
 * so how far a page reads before it answers short is never the caller's to
 * set: a page of one row reads as far as a page of a hundred.
 */
const BATCH_ROWS = 100;
/**
 * How many rows are judged at a time: at least a page and one more, so a page
 * fills in one step, and no more than that where a page is small, so a small
 * page does not judge rows it will not show.
 */
const JUDGED_ROWS = 100;
/**
 * How many rows one page may read before it answers short. Rows, not rounds:
 * with reads of a fixed size, a page stops after the same number of rows its
 * reader may not see, whatever its size.
 */
const MAX_ROWS_READ = 2_000;

/**
 * Each record's table, named once each and chosen at every read by a
 * conditional on the trail, so the append-only scan sees each name reach
 * `adapter.select` and nothing else.
 */
const ACTIVITY_TABLE = "activity_log";
const SECURITY_TABLE = "audit_log";

/** Which record a trail is, as an item and a cursor name it. */
const RECORD_OF: Readonly<Record<ActivityTrail, ActivityRecord>> = {
  activity: "activity",
  security: "security",
};

/** The order the records take at one instant: the security record first. */
const RANK: Readonly<Record<ActivityRecord, number>> = {
  security: 0,
  activity: 1,
};

/** The columns the attribution of a row is read from, on both records. */
const ATTRIBUTION_COLUMNS = [
  "agentName",
  "agentSessionId",
  "door",
  "credentialId",
  "approvedVia",
  "approvalDecision",
  "deploymentHost",
  "deploymentCommit",
];

/**
 * The columns an activity row is read with: what the item shows and what the
 * row's reader is judged by. Never the actor's email.
 */
const ACTIVITY_COLUMNS = [
  "id",
  "createdAt",
  "userId",
  "actorType",
  "userName",
  "action",
  "collection",
  "entryId",
  "entryTitle",
  "locale",
  "subjectKind",
  "metadata",
  "identityErasedAt",
  ...ATTRIBUTION_COLUMNS,
];

/** The columns a security row is read with, the owner-only ones apart. */
const SECURITY_COLUMNS = [
  "id",
  "createdAt",
  "kind",
  "actorUserId",
  "targetUserId",
  "actorKind",
  "actorPrincipalKind",
  "actorPrincipalId",
  "metadata",
  "identityErasedAt",
  ...ATTRIBUTION_COLUMNS,
];

/**
 * A row's IP address and browser: read only for an owner, so no one else's
 * page ever carries them, even before the rules take them out.
 */
const OWNER_ONLY_COLUMNS = ["ipAddress", "userAgent"];

/** Who stood behind an agent's row, as an item says it. */
export interface ActivityLogAgent {
  name: string | null;
  door: string | null;
  session: string | null;
  approvedVia: string | null;
  decision: string | null;
}

/** The actor of a row, as an item says it. */
export interface ActivityLogActor {
  kind: ActorKind;
  /**
   * @experimental Whether the row names who acted: `named`, or one of the two
   * rows that name nobody, a failed sign-in by someone not signed in
   * (`anonymous`) and a row that recorded no actor (`unrecorded`, of kind
   * `system`). A reader branches on this rather than on the words.
   */
  variant: RowActor["variant"];
  source: ActivitySource;
  /** In plain words, never blank: "Sara Malik", "Claude Code, for Sara Malik". */
  words: string;
  /**
   * @experimental The person the row is by or for, where `words` names one:
   * themselves, the person an agent acted for (or a key's maker an agent
   * acted through), or who an automation runs as. `name` is the name `words`
   * shows. `id` is their account's id, and `null` for a plugin-defined person,
   * whose plugin's id is never shown. Absent where `words` names no person:
   * an erased or deleted one, a key, a release, the system.
   */
  person?: { id: string | null; name: string };
  /**
   * @experimental The API key an actor acted with: a key's own row, or an
   * agent acting through one, which `words` does not name, so it is given
   * only to a reader who may read API key changes. `name` is the key's name,
   * `null` once the key is gone. `madeBy` is the name of the person who made the key:
   * on an agent's row, as `words` names them; on a key's own row, only for a
   * reader who may read API key changes (an owner, or a reader of the API
   * keys list, by the rule those rows are read by), and `null` for anyone
   * else, as it is once the maker is gone.
   */
  key?: { id: string; name: string | null; madeBy: string | null };
  agent?: ActivityLogAgent;
  deployment?: { host: string | null; commit: string | null };
}

/**
 * What a row is about, as an item says it: `slug` is the collection, the
 * Single or the settings area, `id` the entry, person or key, and `label` its
 * title or name, as the row recorded it or as it is now.
 */
export type ActivityLogTarget =
  /** An entry that still exists, or whose deletion the read did not see. */
  | {
      kind: "entry";
      slug: string;
      id: string;
      label?: string | null;
      exists: true;
    }
  /**
   * An entry found deleted: no id and no title. A Single is replaced rather
   * than removed, so only an entry is ever gone.
   */
  | { kind: "entry"; slug: string; exists: false }
  | { kind: "single"; slug: string; label?: string | null }
  | { kind: "collection"; slug: string }
  /**
   * A settings area. `label` is the name its row stored for what it is
   * about (a webhook's name, a type's label, a release's title), kept once
   * that thing is gone; absent on a row that stored none.
   */
  | { kind: "settings"; slug: string; label?: string }
  /** A person or key, and whether they still exist. */
  | { kind: "user" | "key"; id: string; label: string | null; exists: boolean };

/**
 * One row of the Activity log, from either record: the shape the list, a row
 * read by id, and an export answer.
 *
 * @experimental
 */
export interface ActivityLogItem {
  /** `<record>:<row id>`. */
  id: string;
  record: ActivityRecord;
  /** When it happened, ISO 8601. */
  at: string;
  type: { id: string; label: string };
  /** The kind of row: a security kind, a settings area, `collection`, `single`. */
  kind: { id: string; label: string };
  /** What happened: the stored action or security kind, and the event it was. */
  what: { action: string; event?: string };
  actor: ActivityLogActor;
  target: ActivityLogTarget | null;
  /** The names of the fields a change touched, never their values. */
  changedFields?: string[];
  /** The row's declared facts. */
  facts?: Record<string, unknown>;
  locale?: string;
  /** Shown to an owner without the entry: its collection is closed to them. */
  closedToOwners?: true;
  /** An owner's alone. */
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** One page of the log. */
export interface ActivityLogPage {
  items: ActivityLogItem[];
  /** Whether more may follow: pass `nextBefore` back as `before`. */
  hasNext: boolean;
  nextBefore?: string;
  /** Whether rows were left out, or name no document, because a check could not be answered. */
  incomplete: boolean;
}

/** Who is reading, as a route hands them over. */
export interface ActivityLogReader {
  auth: AuthContext;
  caller: ReadCaller;
}

/** A row read from one record, with its place in the log's order. */
interface ReadRow {
  entry: ActivityLogRow;
  position: ActivityLogPosition;
}

/** `value` as milliseconds, or undefined when it is no instant. */
function millisOf(value: unknown): number | undefined {
  const at =
    value instanceof Date
      ? value.getTime()
      : typeof value === "string" || typeof value === "number"
        ? new Date(value).getTime()
        : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

function positionOf(
  trail: ActivityTrail,
  row: Record<string, unknown>
): ActivityLogPosition | undefined {
  const at = millisOf(row.createdAt);
  if (at === undefined || typeof row.id !== "string") return undefined;
  return { at, record: RECORD_OF[trail], id: row.id };
}

/** Whether `a` comes before `b` in the log's order. */
function before(a: ActivityLogPosition, b: ActivityLogPosition): boolean {
  if (a.at !== b.at) return a.at > b.at;
  if (a.record !== b.record) return RANK[a.record] < RANK[b.record];
  return a.id > b.id;
}

/**
 * The rows of `trail` that come after `position` in the log's order, in the
 * portable two-branch form (a row constructor is not portable across the
 * three databases). The record's rank decides the instant itself: a record
 * ranked after the position's takes its rows at that instant, one ranked
 * before takes none, and the position's own record takes those of a lower id.
 */
function afterCondition(
  trail: ActivityTrail,
  position: ActivityLogPosition
): WhereClause {
  const at = new Date(position.at);
  const record = RECORD_OF[trail];
  if (RANK[record] > RANK[position.record]) {
    return { and: [{ column: "createdAt", op: "<=", value: at }] };
  }
  if (RANK[record] < RANK[position.record]) {
    return { and: [{ column: "createdAt", op: "<", value: at }] };
  }
  return {
    or: [
      { column: "createdAt", op: "<", value: at },
      {
        and: [
          { column: "createdAt", op: "=", value: at },
          { column: "id", op: "<", value: position.id },
        ],
      },
    ],
  };
}

/** One record's rows as the walk reads them. */
interface Stream {
  trail: ActivityTrail;
  where: WhereClause | undefined;
  buffer: ReadRow[];
  /** Where the next read of this record starts. */
  after: ActivityLogPosition | undefined;
  ended: boolean;
}

/** What the walk found. */
interface Walked {
  visible: ActivityLogRow[];
  /** The positions of `visible`, by entry. */
  positions: Map<ActivityLogRow, ActivityLogPosition>;
  /** The last row the walk took from the merged order, shown or not. */
  lastTaken: ActivityLogPosition | undefined;
  /** Whether every row the filters match has been taken. */
  ended: boolean;
  incomplete: boolean;
}

/** Reads one page's worth of the log for `viewer`. */
class Walk {
  private rowsRead = 0;

  constructor(
    private readonly adapter: DrizzleAdapter,
    private readonly viewer: ActivityViewer,
    private readonly query: ActivityLogQuery,
    private readonly owner: boolean
  ) {}

  private columnsOf(trail: ActivityTrail): string[] {
    if (trail === "activity") return ACTIVITY_COLUMNS;
    return this.owner
      ? [...SECURITY_COLUMNS, ...OWNER_ONLY_COLUMNS]
      : SECURITY_COLUMNS;
  }

  /** The next rows of `stream`, newest first, a batch of a fixed size. */
  private async fill(stream: Stream): Promise<void> {
    const size = BATCH_ROWS;
    const where = stream.after
      ? allOf(stream.where, afterCondition(stream.trail, stream.after))
      : stream.where;
    const rows = await this.adapter.select<Record<string, unknown>>(
      stream.trail === "activity" ? ACTIVITY_TABLE : SECURITY_TABLE,
      {
        columns: this.columnsOf(stream.trail),
        ...(where ? { where } : {}),
        orderBy: [
          { column: "createdAt", direction: "desc" },
          { column: "id", direction: "desc" },
        ],
        limit: size,
      }
    );
    this.rowsRead += rows.length;
    for (const row of rows) {
      const position = positionOf(stream.trail, row);
      // A row whose position cannot be read cannot be paged past; it is
      // skipped rather than allowed to stall the walk.
      if (position === undefined) continue;
      const entry: ActivityLogRow =
        stream.trail === "activity"
          ? { source: "activity", row }
          : { source: "audit", row };
      stream.buffer.push({ entry, position });
    }
    const last =
      rows.length > 0
        ? positionOf(stream.trail, rows[rows.length - 1])
        : undefined;
    if (last) stream.after = last;
    if (rows.length < size || last === undefined) stream.ended = true;
  }

  /**
   * Take up to `most` rows from the streams in the log's order, while both
   * can answer.
   */
  private take(streams: Stream[], most: number): ReadRow[] {
    const taken: ReadRow[] = [];
    while (taken.length < most) {
      // A record still being read with nothing in hand could hold the next
      // row: stop until it is read.
      if (streams.some(s => s.buffer.length === 0 && !s.ended)) break;
      let next: Stream | undefined;
      for (const s of streams) {
        if (s.buffer.length === 0) continue;
        if (!next || before(s.buffer[0].position, next.buffer[0].position)) {
          next = s;
        }
      }
      if (!next) break;
      taken.push(next.buffer.shift() as ReadRow);
    }
    return taken;
  }

  async run(
    streams: Stream[],
    start: ActivityLogPosition | undefined
  ): Promise<Walked> {
    for (const s of streams) s.after = start;
    const visible: ActivityLogRow[] = [];
    const positions = new Map<ActivityLogRow, ActivityLogPosition>();
    let lastTaken: ActivityLogPosition | undefined;
    let incomplete = false;
    const want = this.query.limit + 1;
    for (;;) {
      // A record with nothing in hand is read again, a batch at a time, until
      // the page's rows read reach the bound; past it, only what is in hand
      // is taken.
      const fillable = streams.filter(s => s.buffer.length === 0 && !s.ended);
      // Only while every batch about to be read fits within the bound, so a
      // page never reads past it.
      if (
        fillable.length > 0 &&
        this.rowsRead + fillable.length * BATCH_ROWS <= MAX_ROWS_READ
      ) {
        await Promise.all(fillable.map(s => this.fill(s)));
      }
      const taken = this.take(streams, Math.max(want, JUDGED_ROWS));
      const ended = streams.every(s => s.ended && s.buffer.length === 0);
      // Nothing more to take: the records ended, or the bound was reached
      // with a record that could hold the next row unread.
      if (taken.length === 0) {
        return { visible, positions, lastTaken, ended, incomplete };
      }
      lastTaken = taken[taken.length - 1].position;
      const matching = taken.filter(row =>
        meetsRefinements(row.entry, this.query)
      );
      const judged = await visibleActivityRows(
        matching.map(row => row.entry),
        this.viewer
      );
      incomplete ||= judged.incomplete;
      const byId = new Map(
        matching.map(row => [keyOf(row.entry), row.position] as const)
      );
      addShown(judged.rows, byId, this.query, { visible, positions });
      if (visible.length >= want) {
        return { visible, positions, lastTaken, ended: false, incomplete };
      }
    }
  }
}

/**
 * Adds the judged rows the reader is shown to the page, each at the position
 * it was read at. A row redacted of the entry asked for is not found by it.
 */
function addShown(
  rows: readonly ActivityLogRow[],
  byId: ReadonlyMap<string, ActivityLogPosition>,
  query: ActivityLogQuery,
  page: {
    visible: ActivityLogRow[];
    positions: Map<ActivityLogRow, ActivityLogPosition>;
  }
): void {
  for (const entry of rows) {
    const position = byId.get(keyOf(entry));
    if (position === undefined || !keepsTarget(entry, query)) continue;
    page.visible.push(entry);
    page.positions.set(entry, position);
  }
}

/**
 * The records `query` reads for a reader `narrowing` describes, each with its
 * condition: a record the filters rule out entirely is not read at all.
 */
function streamsOf(
  query: ActivityLogQuery,
  narrowing: ActivityRowNarrowing
): Stream[] {
  return (["security", "activity"] as const).flatMap(trail => {
    const where = trailCondition(trail, query, narrowing);
    return where === null
      ? []
      : [{ trail, where, buffer: [], after: undefined, ended: false }];
  });
}

/** A row's identity across both records. */
function keyOf(entry: ActivityLogRow): string {
  return `${entry.source} ${String(entry.row.id)}`;
}

/**
 * Who a cursor is made for: the person, the way they signed in, and for an
 * API key the key itself, since two keys of one person may read differently.
 */
function viewerBinding(auth: AuthContext): string {
  const who = `${auth.authMethod ?? "session"}:${auth.userId ?? ""}`;
  return auth.authMethod === "api-key" ? `${who}:${auth.apiKeyId ?? ""}` : who;
}

/** The query `params` ask for, as this site and its plugins take it. */
export function activityLogQueryOf(params: URLSearchParams): ActivityLogQuery {
  return parseActivityLogQuery(params, {
    aiOff: aiTurnedOff(),
    pluginFilters: publishedPluginAuditFilters().map(filter => ({
      name: filter.parameter,
      column: filter.column,
    })),
  });
}

/**
 * A page of the log as `reader` may see it, for `query`.
 *
 * Refuses a reader without "View activity log" with the answer every missing
 * permission gets.
 *
 * @experimental
 */
export async function listActivityLog(
  adapter: DrizzleAdapter,
  reader: ActivityLogReader,
  query: ActivityLogQuery
): Promise<ActivityLogPage> {
  const viewer = await resolveActivityViewer(reader.auth, reader.caller);
  const binding: CursorBinding = {
    viewer: viewerBinding(reader.auth),
    filters: filtersDigestInput(query),
  };
  // Opened before anything is read, so a cursor that will not open costs no
  // query.
  const start =
    query.before === undefined
      ? undefined
      : openActivityCursor(query.before, binding);
  if (viewer.kind === "none") {
    return {
      items: [],
      hasNext: false,
      incomplete: viewer.reason === "unresolved",
    };
  }
  const streams = streamsOf(query, await activityRowNarrowing(viewer));
  // A reader whose owner check could not be answered is read as no owner, so
  // the answer may be missing rows whatever the filters leave to read.
  if (streams.length === 0) {
    return { items: [], hasNext: false, incomplete: viewer.ownerUnknown };
  }
  const walked = await new Walk(adapter, viewer, query, viewer.owner).run(
    streams,
    start
  );
  const shown = walked.visible.slice(0, query.limit);
  const full = walked.visible.length > query.limit;
  // A full page continues after its last row; one stopped by the work bound,
  // after the last row it took, which the seal keeps from saying anything.
  const continueAt = full
    ? walked.positions.get(shown[shown.length - 1])
    : walked.ended
      ? undefined
      : walked.lastTaken;
  return {
    items: await itemsOf(adapter, shown, itemReaderOf(viewer)),
    hasNext: continueAt !== undefined,
    ...(continueAt === undefined
      ? {}
      : { nextBefore: sealActivityCursor(continueAt, binding) }),
    incomplete: walked.incomplete || viewer.ownerUnknown,
  };
}

/**
 * One row of the log by its record and id, as `reader` may see it, or a
 * not-found answer when there is none or they may not see it: the two read
 * the same, so a refusal never says the row exists.
 *
 * @experimental
 */
export async function readActivityLogRow(
  adapter: DrizzleAdapter,
  reader: ActivityLogReader,
  record: ActivityRecord,
  id: string
): Promise<ActivityLogItem> {
  const viewer = await resolveActivityViewer(reader.auth, reader.caller);
  const trail: ActivityTrail = record;
  const owner = viewer.kind === "resolved" && viewer.owner;
  const columns =
    trail === "activity"
      ? ACTIVITY_COLUMNS
      : owner
        ? [...SECURITY_COLUMNS, ...OWNER_ONLY_COLUMNS]
        : SECURITY_COLUMNS;
  const rows =
    viewer.kind === "none"
      ? []
      : await adapter.select<Record<string, unknown>>(
          trail === "activity" ? ACTIVITY_TABLE : SECURITY_TABLE,
          {
            columns,
            where: { and: [{ column: "id", op: "=", value: id }] },
            limit: 1,
          }
        );
  const entries: ActivityLogRow[] = rows.map(row =>
    trail === "activity"
      ? { source: "activity", row }
      : { source: "audit", row }
  );
  const { rows: shown } = await visibleActivityRows(entries, viewer);
  if (shown.length === 0) {
    throw NextlyError.notFound({
      logContext: { record, reason: "activity-row-not-shown" },
    });
  }
  const [item] = await itemsOf(adapter, shown, itemReaderOf(viewer));
  return item;
}

// ------------------------------------------------------------- the items --

/** Non-empty text, or null. */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The actor columns of a stored row, by its record. */
function storedActorOf(
  entry: ActivityLogRow
): ActivityActorColumns | SecurityActorColumns {
  const { row } = entry;
  const attribution = {
    agentName: textOf(row.agentName),
    approvedVia: textOf(row.approvedVia),
    approvalDecision: textOf(row.approvalDecision),
    deploymentHost: textOf(row.deploymentHost),
    deploymentCommit: textOf(row.deploymentCommit),
  };
  if (entry.source === "activity") {
    return {
      trail: "activity",
      actorType: textOf(row.actorType),
      actorId: textOf(row.userId),
      ...attribution,
    };
  }
  // The kind decides who a row naming nobody is, so it is always handed on.
  return {
    trail: "security",
    kind: textOf(row.kind),
    actorType: textOf(row.actorKind),
    actorId: textOf(row.actorUserId),
    actorPrincipalKind: textOf(row.actorPrincipalKind),
    actorPrincipalId: textOf(row.actorPrincipalId),
    identityErased: erased(row),
    ...attribution,
  };
}

/** The ids a page's rows name: the people and the API keys. */
interface Named {
  users: Set<string>;
  keys: Set<string>;
}

/** The key a security row's actor acted with, from its facts. */
function actingKeyOf(entry: ActivityLogRow): string | null {
  const metadata = activityMetadataOf(entry.row.metadata);
  const kind = String(entry.row.kind);
  const key = kind.startsWith("api-key-")
    ? metadata?.actorApiKeyId
    : metadata?.apiKeyId;
  return typeof key === "string" && key !== "" ? key : null;
}

/** The key a row is about, from its facts. */
function targetKeyOf(entry: ActivityLogRow): string | null {
  if (entry.source !== "audit") return null;
  if (!String(entry.row.kind).startsWith("api-key-")) return null;
  return textOf(activityMetadataOf(entry.row.metadata)?.apiKeyId);
}

/** The key an actor acted with, on either record. */
function actorKeyOf(entry: ActivityLogRow, actor: RowActor): string | null {
  const isKey = actor.kind === "api-key" || actor.throughKey;
  if (!isKey) return null;
  return entry.source === "activity"
    ? textOf(entry.row.userId)
    : actingKeyOf(entry);
}

/** The names a page's rows are worded with: its people, and its API keys. */
interface PageNames {
  users: Map<string, string | null>;
  keys: Map<string, { name: string | null; maker: string | null }>;
}

/**
 * Whether an actor stands for a person whose name words it: themselves, the
 * person an agent acted for (not through a key, whose id names a key), or
 * who a run is for.
 */
function namesAPerson(actor: RowActor): boolean {
  if (actor.kind === "agent") return !actor.throughKey;
  return (
    actor.kind === "person" ||
    actor.kind === "automation" ||
    actor.kind === "release"
  );
}

/** The people and API keys `rows` name, by id. */
function idsNamedBy(
  rows: readonly { entry: ActivityLogRow; actor: RowActor }[]
): Named {
  const named: Named = { users: new Set(), keys: new Set() };
  const add = (set: Set<string>, id: string | null) => {
    if (id) set.add(id);
  };
  for (const { entry, actor } of rows) {
    add(named.keys, actorKeyOf(entry, actor));
    add(named.keys, targetKeyOf(entry));
    add(named.users, namesAPerson(actor) ? actor.actorId : null);
    add(named.users, textOf(entry.row.targetUserId));
  }
  return named;
}

/** Each of `ids` that names a row of `table`, with the columns asked for. */
function rowsById(
  adapter: DrizzleAdapter,
  table: string,
  columns: string[],
  ids: ReadonlySet<string>
): Promise<Record<string, unknown>[]> {
  if (ids.size === 0) return Promise.resolve([]);
  return adapter.select<Record<string, unknown>>(table, {
    columns,
    where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
  });
}

/**
 * The people and keys `rows` name, in two reads whatever the page's length:
 * the keys first, so the people who made them are read with the rest.
 */
async function namesOf(
  adapter: DrizzleAdapter,
  rows: readonly { entry: ActivityLogRow; actor: RowActor }[]
): Promise<PageNames> {
  const named = idsNamedBy(rows);
  const keys: PageNames["keys"] = new Map();
  for (const key of await rowsById(
    adapter,
    "api_keys",
    ["id", "name", "userId"],
    named.keys
  )) {
    const maker = textOf(key.userId);
    if (maker) named.users.add(maker);
    keys.set(String(key.id), { name: textOf(key.name), maker });
  }
  const users: PageNames["users"] = new Map();
  for (const user of await rowsById(
    adapter,
    "users",
    ["id", "name"],
    named.users
  )) {
    users.set(String(user.id), textOf(user.name));
  }
  return { users, keys };
}

/**
 * The mark a plugin-defined person's words carry, keyed so it never shows or
 * gives away their id; none once they were erased, when the id is a digest.
 */
function principalMarkOf(actor: RowActor): string | null {
  const principal = actor.principal;
  if (!principal || principal.erased || principal.id === null) return null;
  return principalMark(principal.kind, principal.id);
}

/** Whether a row's actor was erased: its personal data is gone. */
function erased(row: Record<string, unknown>): boolean {
  return row.identityErasedAt !== null && row.identityErasedAt !== undefined;
}

/** A person's name now, or as the row recorded it, or null once erased. */
function personName(
  entry: ActivityLogRow,
  id: string | null,
  users: Map<string, string | null>
): string | null {
  if (id !== null && users.has(id)) return users.get(id) ?? null;
  if (entry.source === "activity" && !erased(entry.row)) {
    return textOf(entry.row.userName);
  }
  return null;
}

/** The names an actor's words are made of. */
interface WordsFrom {
  name?: string | null;
  forPerson?: string | null;
}

function actorOf(
  entry: ActivityLogRow,
  actor: RowActor,
  names: PageNames,
  readsMakers: boolean
): ActivityLogActor {
  const key = actorKeyOf(entry, actor);
  const keyInfo = key ? names.keys.get(key) : undefined;
  const wordsFrom = wordsFromOf(entry, actor, names, keyInfo);
  const words = actorWording(actor, {
    ...wordsFrom,
    principalMark: principalMarkOf(actor),
  });
  const named = namedOf(actor, wordsFrom, words, keyInfo?.maker ?? null);
  return {
    kind: actor.kind,
    variant: actor.variant,
    source: actor.source,
    words,
    ...(named.person ? { person: named.person } : {}),
    ...keyPartOf(actor, key, keyInfo, wordsFrom, names, readsMakers),
    ...agentPartOf(entry, actor),
  };
}

/** What `actor`'s words are made of: their name, and whom they acted for. */
function wordsFromOf(
  entry: ActivityLogRow,
  actor: RowActor,
  names: PageNames,
  keyInfo: { name: string | null; maker: string | null } | undefined
): WordsFrom {
  const person = () => personName(entry, actor.actorId, names.users);
  const title = () => textOf(entry.row.entryTitle);
  switch (actor.kind) {
    case "agent":
      return actor.throughKey
        ? {
            name: keyInfo?.name ?? null,
            forPerson: keyInfo?.maker
              ? (names.users.get(keyInfo.maker) ?? null)
              : null,
          }
        : { name: person() };
    case "api-key":
      return { name: keyInfo?.name ?? null };
    case "automation":
      return { name: title(), forPerson: person() };
    case "release":
      return { name: title() };
    case "plugin":
      return { name: actor.actorId };
    default:
      return { name: person() };
  }
}

/**
 * The key an actor used, as an item says it. A key's own row names its key
 * in the words. An agent's row through a key names only the person, so its
 * key is given only to a reader who may read API key changes, by the rule
 * that names a key's maker.
 */
function keyPartOf(
  actor: RowActor,
  key: string | null,
  keyInfo: { name: string | null; maker: string | null } | undefined,
  wordsFrom: WordsFrom,
  names: PageNames,
  readsMakers: boolean
): Pick<ActivityLogActor, "key"> {
  if (!key) return {};
  if (actor.throughKey && !readsMakers) return {};
  return {
    key: {
      id: key,
      name: keyInfo?.name ?? null,
      madeBy: actor.throughKey
        ? (wordsFrom.forPerson ?? null)
        : makerNamed(keyInfo?.maker ?? null, names, readsMakers),
    },
  };
}

/** An agent's or a deployment's own facts, for an actor that is one. */
function agentPartOf(
  entry: ActivityLogRow,
  actor: RowActor
): Pick<ActivityLogActor, "agent" | "deployment"> {
  if (actor.kind === "agent") {
    return {
      agent: {
        name: actor.agentName,
        door: textOf(entry.row.door),
        session: textOf(entry.row.agentSessionId),
        approvedVia: actor.approvedVia,
        decision: actor.approvalDecision,
      },
    };
  }
  if (actor.kind === "deployment") {
    return {
      deployment: {
        host: actor.deploymentHost,
        commit: actor.deploymentCommit,
      },
    };
  }
  return {};
}

/**
 * The person `words` names for `actor`, from the same names `words` was made
 * of, so the item never names anyone its words don't: a person or an agent's
 * principal by `name`, a key's maker by `forPerson`, an automation's run-as
 * person by `forPerson`; a plugin-defined person as their words, with no id.
 */
function namedOf(
  actor: RowActor,
  wordsFrom: WordsFrom,
  words: string,
  keyMaker: string | null
): { person?: { id: string | null; name: string } } {
  if (actor.variant !== "named") return {};
  if (
    actor.kind === "person" ||
    (actor.kind === "agent" && !actor.throughKey)
  ) {
    return ownPersonOf(actor, wordsFrom.name ?? null, words);
  }
  if (actor.kind === "agent" || actor.kind === "automation") {
    const name = wordsFrom.forPerson ?? null;
    const id = actor.kind === "agent" ? keyMaker : actor.actorId;
    return name === null ? {} : { person: { id, name } };
  }
  return {};
}

/** A person acting as themselves, or the person an agent acted as. */
function ownPersonOf(
  actor: RowActor,
  name: string | null,
  words: string
): { person?: { id: string | null; name: string } } {
  if (actor.principal) {
    return actor.principal.erased
      ? {}
      : { person: { id: null, name: principalWordsOf(actor, words) } };
  }
  return name === null ? {} : { person: { id: actor.actorId, name } };
}

/**
 * Who made a key, on the key's own row, for a reader who may be told:
 * `readsKeyMakers`, the rule a key's own security rows are read under.
 */
function makerNamed(
  maker: string | null,
  names: PageNames,
  readsMakers: boolean
): string | null {
  if (!readsMakers || maker === null) return null;
  return names.users.get(maker) ?? null;
}

/**
 * A plugin-defined person's own words: the whole of a person's words, or the
 * part after "for " in an agent's.
 */
function principalWordsOf(actor: RowActor, words: string): string {
  if (actor.kind !== "agent") return words;
  const name = actor.agentName ?? "Agent";
  const rest = words.slice(`${name}, for `.length);
  const approval = rest.indexOf(", ");
  return approval === -1 ? rest : rest.slice(0, approval);
}

/**
 * Whether a row's entry was found deleted, which the visibility pass marks
 * when it takes the entry out of the row. A row redacted for any other reason
 * (a closed collection, a link for owners only, a row nothing can judge)
 * names an entry that may still exist, and is not marked.
 */
function documentGone(row: Record<string, unknown>): boolean {
  return row.documentGone === true;
}

/** What an activity row is about. */
function activityTargetOf(row: Record<string, unknown>): ActivityLogTarget {
  const slug = String(row.collection);
  const subject = textOf(row.subjectKind);
  if (
    subject === "settings" ||
    (subject === null && isSettingsActivityNamespace(slug))
  ) {
    // The name the row's writer stored for what it is about: the area's
    // readers are the readers of that screen, which shows the same name. A
    // row from before rows stated their kind reaches here without it, taken
    // out with its other details by the visibility pass.
    const label = textOf(row.entryTitle);
    return label === null
      ? { kind: "settings", slug }
      : { kind: "settings", slug, label };
  }
  if (subject === "single") {
    return { kind: "single", slug, label: textOf(row.entryTitle) };
  }
  // A Single is replaced rather than removed, so only an entry is ever gone.
  if (documentGone(row)) return { kind: "entry", slug, exists: false };
  const id = textOf(row.entryId);
  // A row whose entry the rules took out for another reason (closed to the
  // reader, or one nothing can judge) names its collection alone.
  return id === null
    ? { kind: "collection", slug }
    : { kind: "entry", slug, id, label: textOf(row.entryTitle), exists: true };
}

/** What a security row is about. */
function securityTargetOf(
  entry: ActivityLogRow,
  names: PageNames
): ActivityLogTarget | null {
  const metadata = activityMetadataOf(entry.row.metadata);
  const targetUser = textOf(entry.row.targetUserId);
  if (targetUser !== null) {
    const name = names.users.get(targetUser);
    return {
      kind: "user",
      id: targetUser,
      label: name ?? null,
      exists: names.users.has(targetUser),
    };
  }
  const key = targetKeyOf(entry);
  if (key !== null) {
    return {
      kind: "key",
      id: key,
      label: names.keys.get(key)?.name ?? textOf(metadata?.name),
      exists: names.keys.has(key),
    };
  }
  const single = textOf(metadata?.single);
  if (single !== null) return { kind: "single", slug: single };
  const collection = textOf(metadata?.collection);
  if (collection === null) return null;
  if (documentGone(entry.row)) {
    return { kind: "entry", slug: collection, exists: false };
  }
  const id = textOf(metadata?.entryId) ?? textOf(metadata?.id);
  return id === null
    ? { kind: "collection", slug: collection }
    : { kind: "entry", slug: collection, id, exists: true };
}

/**
 * An activity row's kind, by id: an agent's read, a settings area, or the
 * content subject (`collection`, `single`).
 */
function activityKindId(row: Record<string, unknown>): string {
  const read = isAgentRead({
    subjectKind: textOf(row.subjectKind),
    collection: String(row.collection),
    action: textOf(row.action),
    agentName: textOf(row.agentName),
    agentSessionId: textOf(row.agentSessionId),
  });
  if (read) return "agent-read";
  return activityTargetOf(row).kind === "settings"
    ? String(row.collection)
    : (textOf(row.subjectKind) ?? "collection");
}

/**
 * A row's facts: the metadata keys its kind declares, as the row's writer
 * keeps them (`declaredFactsOf`), without the changed field names, which an
 * item carries apart. A row written before that projection, or by a writer
 * that went around it, shows no other key; a kind nothing declares now shows
 * none.
 */
function factsOf(
  metadata: Record<string, unknown> | null,
  declared: readonly string[],
  at: FactsAt
): Record<string, unknown> | undefined {
  if (metadata === null) return undefined;
  const { changedFields: _fields, ...facts } = declaredFactsOf(
    metadata,
    declared,
    at
  );
  return Object.keys(facts).length > 0 ? facts : undefined;
}

function instantOf(value: unknown): string {
  const at = millisOf(value);
  return at === undefined ? String(value) : new Date(at).toISOString();
}

/** What an item says that depends on the record it is from. */
interface RecordParts {
  record: ActivityRecord;
  reading: ActivityKindReading;
  kindId: string;
  what: ActivityLogItem["what"];
  target: ActivityLogTarget | null;
  changedFields?: string[];
  /** The metadata keys the row's kind declares. */
  facts: readonly string[];
  /**
   * Where the row's facts are projected: its trail and kind, which decide
   * the before and after the short list of safe settings lets it keep.
   */
  factsAt: FactsAt;
}

/** An activity row's own parts. */
function activityParts(row: Record<string, unknown>): RecordParts {
  const event = activityEventOf({
    action: row.action,
    metadata: activityMetadataOf(row.metadata),
    subjectKind: row.subjectKind,
    collection: row.collection,
    keptEvent: row.keptEvent,
  });
  const changedFields = changedFieldsOf(row.metadata);
  const rowKind = {
    subjectKind: textOf(row.subjectKind),
    collection: String(row.collection),
    action: textOf(row.action),
    agentName: textOf(row.agentName),
    agentSessionId: textOf(row.agentSessionId),
  };
  return {
    record: "activity",
    reading: activityRowKindReading(rowKind),
    facts: activityRowFacts(rowKind),
    factsAt: activityRowFactsAt(rowKind),
    kindId: activityKindId(row),
    what: {
      action: String(row.action),
      ...(event === undefined ? {} : { event }),
    },
    target: activityTargetOf(row),
    ...(changedFields && changedFields.length > 0 ? { changedFields } : {}),
  };
}

/** A security row's own parts. */
function securityParts(entry: ActivityLogRow, names: PageNames): RecordParts {
  const kind = String(entry.row.kind);
  return {
    record: "security",
    reading: auditKindReading(kind),
    facts: auditKindFacts(kind),
    factsAt: { trail: "audit", kind },
    kindId: kind,
    what: { action: kind },
    target: securityTargetOf(entry, names),
  };
}

/** A row's optional details: its facts, language, closure and owner-only fields. */
function detailsOf(
  entry: ActivityLogRow,
  owner: boolean,
  parts: Pick<RecordParts, "facts" | "factsAt">
): Partial<ActivityLogItem> {
  const { row } = entry;
  const facts = factsOf(
    activityMetadataOf(row.metadata),
    parts.facts,
    parts.factsAt
  );
  const locale = textOf(row.locale);
  return {
    ...(facts ? { facts } : {}),
    ...(locale ? { locale } : {}),
    ...(row.closedToOwners === true ? { closedToOwners: true as const } : {}),
    // An owner's alone: never read for anyone else, nor added here.
    ...(owner && entry.source === "audit"
      ? { ipAddress: textOf(row.ipAddress), userAgent: textOf(row.userAgent) }
      : {}),
  };
}

/**
 * What an item may tell its reader beyond the row: the IP address and
 * browser (an owner's alone), and who made an API key on the key's own row
 * (`readsKeyMakers`).
 */
interface ItemReader {
  owner: boolean;
  readsKeyMakers: boolean;
}

/** The item reader `viewer` is. */
function itemReaderOf(viewer: ActivityViewer): ItemReader {
  return {
    owner: viewer.kind === "resolved" && viewer.owner,
    readsKeyMakers: readsKeyMakers(viewer),
  };
}

function itemOf(
  entry: ActivityLogRow,
  actor: RowActor,
  names: PageNames,
  reader: ItemReader
): ActivityLogItem {
  const parts =
    entry.source === "activity"
      ? activityParts(entry.row)
      : securityParts(entry, names);
  return {
    id: `${parts.record}:${String(entry.row.id)}`,
    record: parts.record,
    at: instantOf(entry.row.createdAt),
    type: {
      id: parts.reading.type,
      label: ACTIVITY_TYPE_LABELS[parts.reading.type],
    },
    kind: { id: parts.kindId, label: parts.reading.label },
    what: parts.what,
    actor: actorOf(entry, actor, names, reader.readsKeyMakers),
    target: parts.target,
    ...(parts.changedFields ? { changedFields: parts.changedFields } : {}),
    ...detailsOf(entry, reader.owner, parts),
  };
}

/** `rows` as items, their names read for the page at once. */
async function itemsOf(
  adapter: DrizzleAdapter,
  rows: readonly ActivityLogRow[],
  reader: ItemReader
): Promise<ActivityLogItem[]> {
  const read = rows.map(entry => ({
    entry,
    actor: rowActor(storedActorOf(entry)),
  }));
  const names = await namesOf(adapter, read);
  return read.map(({ entry, actor }) => itemOf(entry, actor, names, reader));
}

// --------------------------------------------------------- filter choices --

/** One choice of a filter. */
export interface ActivityLogChoice {
  id: string;
  label: string;
}

/**
 * The filters a reader may use and the choices each offers them, built from
 * what the reader may read (the registries, the people, roles and keys they
 * may list), never from the log's rows, so no choice says that a row they may
 * not see exists.
 *
 * @experimental
 */
export interface ActivityLogFilterChoices {
  types: ActivityLogChoice[];
  sources: ActivityLogChoice[];
  actions: ActivityLogChoice[];
  /** Absent while AI is turned off for the site. */
  doors?: string[];
  /** Absent while AI is turned off for the site. */
  agents?: string[];
  who: { people: ActivityLogChoice[]; keys: ActivityLogChoice[] };
  targets: {
    collections: string[];
    singles: string[];
    settings: ActivityLogChoice[];
    people: ActivityLogChoice[];
    roles: ActivityLogChoice[];
    keys: ActivityLogChoice[];
  };
  /** The running plugins' filters. Absent while AI is turned off. */
  plugins?: {
    parameter: string;
    label: string;
    choices?: PluginAuditFilterChoice[];
  }[];
  /**
   * How long each record keeps its rows, as the site's configuration sets
   * them.
   *
   * @experimental
   */
  retention: ActivityLogRetention;
  /**
   * The site's IANA time zone, as its general settings set it, or `null`
   * where none is set, so a reader groups days in their own zone, as every
   * other answer leaves them.
   *
   * @experimental
   */
  timezone: string | null;
  incomplete: boolean;
}

/**
 * What the site says that the filters answer carries, read by the route
 * where the site's services are: the retention it was configured with, and
 * the time zone its general settings name.
 *
 * @experimental
 */
export interface ActivityLogSite {
  /** The site's configured retention, before any reload. */
  auditRetention?: ResolvedAuditRetentionConfig;
  /** The site's time zone, or `null` where none is set. */
  timezone?: string | null;
}

/**
 * How long each record keeps its rows, in milliseconds. `false` keeps them
 * forever.
 *
 * @experimental
 */
export interface ActivityLogRetention {
  /** Content activity (`activity_log`). */
  activityMaxAgeMs: number | false;
  /** Sign-ins and security (`audit_log`). */
  securityMaxAgeMs: number | false;
  /**
   * Agents' reads: rows of `activity_log` with a window of their own, never
   * longer than the log's (`agentReadsMaxAgeMs`).
   */
  agentReadsMaxAgeMs: number | false;
}

/**
 * The windows the retention passes prune with: the reloaded policy, else the
 * built one. None at all prunes nothing, so it reads as kept forever.
 */
function retentionOf(
  built: ResolvedAuditRetentionConfig | undefined
): ActivityLogRetention {
  const policy = activeAuditRetention(built);
  return {
    activityMaxAgeMs: policy?.activityMaxAgeMs ?? false,
    securityMaxAgeMs: policy?.authMaxAgeMs ?? false,
    agentReadsMaxAgeMs: policy ? agentReadsMaxAgeMs(policy) : false,
  };
}

/** How many people, keys, roles or agent names one list of choices offers. */
const MAX_CHOICES = 500;

/**
 * The labels of the action words: the filter's choices, and the Action an
 * export's row names.
 */
export const ACTIVITY_ACTION_LABELS: Readonly<
  Record<(typeof ACTIVITY_ACTIONS)[number], string>
> = {
  created: "Created",
  saved: "Saved",
  published: "Published",
  unpublished: "Unpublished",
  deleted: "Deleted",
  read: "Read",
  settings: "Settings changed",
  run: "Ran",
  refused: "Refused",
};

async function choicesFrom(
  adapter: DrizzleAdapter,
  table: string,
  where?: WhereClause
): Promise<ActivityLogChoice[]> {
  const rows = await adapter.select<Record<string, unknown>>(table, {
    columns: ["id", "name"],
    ...(where ? { where } : {}),
    orderBy: [{ column: "name", direction: "asc" }],
    limit: MAX_CHOICES,
  });
  return rows.map(row => ({
    id: String(row.id),
    label: textOf(row.name) ?? String(row.id),
  }));
}

/**
 * The first {@link MAX_CHOICES} of `names` in order, and whether any were
 * left out, which says the choices are incomplete.
 */
function firstChoices(names: ReadonlySet<string>): {
  names: string[];
  incomplete: boolean;
} {
  return {
    names: [...names].sort((x, y) => x.localeCompare(y)).slice(0, MAX_CHOICES),
    incomplete: names.size > MAX_CHOICES,
  };
}

/**
 * Every agent the log names, in one read of each record: an owner's choices,
 * since an owner is shown every row. One past the bound is read, so a cut
 * list says so.
 */
async function everyAgentNamed(
  adapter: DrizzleAdapter
): Promise<{ names: string[]; incomplete: boolean }> {
  const names = new Set<string>();
  for (const trail of ["activity", "security"] as const) {
    const rows = await adapter.select<Record<string, unknown>>(
      trail === "activity" ? ACTIVITY_TABLE : SECURITY_TABLE,
      {
        columns: ["agentName"],
        distinct: true,
        where: { and: [{ column: "agentName", op: "IS NOT NULL" }] },
        limit: MAX_CHOICES + 1,
      }
    );
    for (const row of rows) {
      const name = textOf(row.agentName);
      if (name) names.add(name);
    }
  }
  return firstChoices(names);
}

/**
 * The agents a reader is offered: each named on a row the reader is shown,
 * so a choice never tells them of a row they may not see. An owner is shown
 * every row, and is offered every agent at once. Anyone else is offered the
 * agents on the rows the list would show them, read as the list reads them
 * (agents' rows only, and only those that acted for them where they may not
 * read people), within the same bound on the rows read; a walk the bound
 * stops says the choices may be missing some.
 */
async function agentChoices(
  adapter: DrizzleAdapter,
  viewer: Extract<ActivityViewer, { kind: "resolved" }>,
  peopleReader: boolean,
  userId: string
): Promise<{ names: string[]; incomplete: boolean }> {
  if (viewer.owner) {
    return everyAgentNamed(adapter);
  }
  if (!peopleReader && userId === "") return { names: [], incomplete: false };
  const query: ActivityLogQuery = {
    ...parseActivityLogQuery(
      new URLSearchParams({
        agents: "only",
        ...(peopleReader ? {} : { for: userId }),
      }),
      { aiOff: false, pluginFilters: [] }
    ),
    limit: MAX_ROWS_READ,
  };
  const streams = streamsOf(query, await activityRowNarrowing(viewer));
  if (streams.length === 0) {
    return { names: [], incomplete: viewer.ownerUnknown };
  }
  const walked = await new Walk(adapter, viewer, query, false).run(
    streams,
    undefined
  );
  const names = new Set<string>();
  for (const entry of walked.visible) {
    const name = textOf(entry.row.agentName);
    if (name) names.add(name);
  }
  const first = firstChoices(names);
  return {
    names: first.names,
    incomplete:
      first.incomplete ||
      !walked.ended ||
      walked.incomplete ||
      viewer.ownerUnknown,
  };
}

/**
 * The security kinds and plugin kinds a reader is offered: those `narrowing`
 * lets them see, and of the kinds about a document, only while they may read
 * some collection or Single. The narrowing keeps a collection whose rule
 * could admit a row, a superset for the read; a choice is offered only on
 * the access decision, as the content targets are.
 */
function securityKindChoices(
  narrowing: ActivityRowNarrowing,
  readsContent: boolean
): ActivityLogChoice[] {
  const kinds: ActivityLogChoice[] = [];
  for (const [kind, declared] of Object.entries(SECURITY_KINDS)) {
    const offered =
      narrowing.kind === "everything" ||
      (narrowing.kind === "some" &&
        (narrowing.securityKinds.includes(kind) ||
          narrowing.ownRows.kinds.includes(kind)) &&
        (readsContent || securityKindReadRule(kind) !== "document"));
    if (offered) kinds.push({ id: kind, label: declared.label });
  }
  if (
    narrowing.kind === "everything" ||
    (narrowing.kind === "some" && narrowing.pluginKinds)
  ) {
    for (const [kind, reading] of publishedPluginAuditKindReadings()) {
      kinds.push({ id: kind, label: reading.label });
    }
  }
  return kinds;
}

/** Which of the system lists a reader may open. */
type ListAccess = (list: "users" | "roles" | "apiKeys") => boolean;

/**
 * The collections, Singles and settings areas a reader is offered: what the
 * access decision lets them read, never the narrowing, which keeps what the
 * rules may still refuse.
 */
function contentChoicesOf(
  content: ReadableActivityContent
): Pick<
  ActivityLogFilterChoices["targets"],
  "collections" | "singles" | "settings"
> {
  return {
    collections: content.collections,
    singles: content.singles,
    settings: content.settingsAreas
      .filter(isSettingsActivityNamespace)
      .map(area => ({
        id: area,
        label: SETTINGS_ACTIVITY_KINDS[area].label,
      })),
  };
}

/**
 * The people, API keys and roles a reader is offered, each list only to a
 * reader who may open it; a reader who may not open people is offered
 * themselves.
 */
async function listChoicesOf(
  adapter: DrizzleAdapter,
  mayList: ListAccess,
  userId: string
): Promise<{
  people: ActivityLogChoice[];
  keys: ActivityLogChoice[];
  roles: ActivityLogChoice[];
}> {
  const [people, keys, roles] = await Promise.all([
    mayList("users")
      ? choicesFrom(adapter, "users")
      : choicesFrom(adapter, "users", {
          and: [{ column: "id", op: "=", value: userId }],
        }),
    mayList("apiKeys") ? choicesFrom(adapter, "api_keys") : [],
    mayList("roles") ? choicesFrom(adapter, "roles") : [],
  ]);
  return { people, keys, roles };
}

/**
 * A plugin's choices, as rows store them: an agent's name in the one spelling
 * kept, and none for a name no row keeps (one too long, or one that holds a
 * credential), whose rows name the agent another way.
 */
function storedChoices(
  column: PublishedPluginAuditFilter["column"],
  choices: readonly PluginAuditFilterChoice[]
): PluginAuditFilterChoice[] {
  if (column !== "agentName") return [...choices];
  return choices.flatMap(choice => {
    const value = storedName(choice.value);
    return value === undefined ? [] : [{ ...choice, value }];
  });
}

/** The agent filter's choices: its doors, agents and the plugins' filters. */
async function agentFilterChoicesOf(
  adapter: DrizzleAdapter,
  viewer: ActivityViewer,
  mayList: ListAccess,
  userId: string
): Promise<{
  choices: Pick<ActivityLogFilterChoices, "doors" | "agents" | "plugins">;
  incomplete: boolean;
}> {
  if (viewer.kind === "none") {
    return {
      choices: { doors: [...ATTRIBUTION_DOORS], agents: [], plugins: [] },
      incomplete: false,
    };
  }
  const owner = viewer.owner;
  const plugins = await Promise.all(
    publishedPluginAuditFilters().map(async filter => ({
      parameter: filter.parameter,
      label: filter.label,
      ...(filter.choices
        ? {
            choices: storedChoices(
              filter.column,
              await filter.choices({ userId, owner })
            ),
          }
        : {}),
    }))
  );
  const agents = await agentChoices(adapter, viewer, mayList("users"), userId);
  return {
    choices: { doors: [...ATTRIBUTION_DOORS], agents: agents.names, plugins },
    incomplete: agents.incomplete,
  };
}

/**
 * The filters `reader` may use, with their choices.
 *
 * @experimental
 */
export async function activityLogFilterChoices(
  adapter: DrizzleAdapter,
  reader: ActivityLogReader,
  site: ActivityLogSite = {}
): Promise<ActivityLogFilterChoices> {
  const viewer = await resolveActivityViewer(reader.auth, reader.caller);
  const aiOff = aiTurnedOff();
  const [narrowing, content] = await Promise.all([
    activityRowNarrowing(viewer),
    readableActivityContent(viewer),
  ]);
  const lists: ReadonlySet<string> =
    viewer.kind === "resolved" ? viewer.lists : new Set<string>();
  const owner = viewer.kind === "resolved" && viewer.owner;
  const mayList: ListAccess = list => owner || lists.has(list);
  const userId = reader.auth.userId ?? "";
  const { people, keys, roles } = await listChoicesOf(adapter, mayList, userId);
  const agentChoicesOf = aiOff
    ? undefined
    : await agentFilterChoicesOf(adapter, viewer, mayList, userId);
  return {
    types: ACTIVITY_TYPES.map(id => ({ id, label: ACTIVITY_TYPE_LABELS[id] })),
    sources: ACTIVITY_SOURCES.filter(
      source => !(aiOff && source === "agents")
    ).map(id => ({ id, label: ACTIVITY_SOURCE_LABELS[id] })),
    actions: [
      ...ACTIVITY_ACTIONS.filter(
        action => !(aiOff && action === "refused")
      ).map(id => ({ id, label: ACTIVITY_ACTION_LABELS[id] })),
      ...securityKindChoices(
        narrowing,
        content.collections.length + content.singles.length > 0
      ),
    ],
    ...(agentChoicesOf?.choices ?? {}),
    who: { people, keys },
    targets: {
      ...contentChoicesOf(content),
      people: mayList("users") ? people : [],
      roles,
      keys,
    },
    retention: retentionOf(site.auditRetention),
    timezone: site.timezone ?? null,
    // A collection or Single whose check could not be answered is not
    // offered, and an agent walk the bound stopped, and the answer says
    // some may be missing.
    incomplete: content.incomplete || agentChoicesOf?.incomplete === true,
  };
}
