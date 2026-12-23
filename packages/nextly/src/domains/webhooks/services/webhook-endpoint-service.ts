/**
 * Webhook domain — endpoint management.
 *
 * The delivery engine, fan-out, signing and retention were all built before
 * anything could create an endpoint for them to act on: the only rows that ever
 * reached `nextly_webhooks` were test fixtures. This is the surface that makes
 * the rest of the domain reachable.
 *
 * Two behaviours here are security-relevant rather than cosmetic.
 *
 * A URL is resolved and checked before it is stored, not only before it is
 * called. Delivery already refuses private, loopback and cloud-metadata
 * addresses through `safeFetch`, and that check is the one that cannot be
 * fooled by a hostname re-pointed after registration — but it fires long after
 * the person who typed the URL has gone. Checking at registration turns a
 * silent, repeated delivery failure into an immediate, correctable error.
 *
 * Secrets are stored encrypted and can be read back by a caller the route
 * authorises. That follows the webhook-first providers rather than the
 * write-only model: a secret that can never be re-read forces a full rotation
 * every time an operator loses their copy, and rotation is the more dangerous
 * operation. The column is list-shaped for the same reason — Standard Webhooks
 * rotation signs with every active secret at once.
 *
 * @module domains/webhooks/services/webhook-endpoint-service
 */

import type {
  SupportedDialect,
  TransactionContext,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import type { RequestActor } from "../../../auth/request-actor";
import { loadedDialect } from "../../../database/dialect-tables";
import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors";
import type {
  nextlyWebhooks as webhooksMysql,
  nextlyWebhookDeliveries as deliveriesMysql,
} from "../../../schemas/webhooks/mysql";
import type {
  nextlyWebhooks as webhooksPg,
  nextlyWebhookDeliveries as deliveriesPg,
} from "../../../schemas/webhooks/postgres";
import type {
  nextlyWebhooks as webhooksSqlite,
  nextlyWebhookDeliveries as deliveriesSqlite,
} from "../../../schemas/webhooks/sqlite";
import { BaseService } from "../../../shared/base-service";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import {
  decodedJsonColumn,
  sameStoredValue,
  type StoredAs,
} from "../../../shared/lib/same-stored-value";
import {
  ExternalUrlError,
  validateExternalUrl,
} from "../../../utils/validate-external-url";
import { lockActivityActor } from "../../audit/activity-actor-lock";
import { safeValueChanges, type SafeValueInput } from "../../audit/safe-values";
import { storedInstant } from "../../auth/api-key-expiry-notice";
import { webhookDisabledAlerts } from "../../notices/webhook-disabled-notice";
import {
  openWebhookUrl,
  sealWebhookUrl,
  storedUrlPrefix,
  webhookUrlPrefix,
} from "../address";
import { notSentFor, type DeliverTransport } from "../deliver";
import {
  deliveryFailureAlerts,
  openFailuresOfDelivery,
  webhookHost,
} from "../delivery-failed-notice";
import {
  hasStagingSwitch,
  stagingSwitchView,
  type WebhookRule,
  type WebhookRuleSource,
} from "../delivery-policy";
import { toEndpoint, type WebhookEndpointRegistry } from "../endpoint-registry";
import {
  endQueuedDeliveries,
  storedFailingMark,
  storedSwitchOffRun,
} from "../failure-run";
import {
  missedEvents,
  resendMissedEvents,
  type MissedEventsWindow,
} from "../fan-out";
import { refreshEndpointPresence } from "../recording-activation";
import { decryptWebhookSecret, generateWebhookSecret } from "../secret";
import {
  liveSecretEntries,
  newSecretEntry,
  normalizeSecretEntries,
  WEBHOOK_ROTATION_DEFAULT_OVERLAP_SECONDS,
  WEBHOOK_ROTATION_MAX_OVERLAP_SECONDS,
  type StoredSecretEntry,
} from "../secret-entries";
import { runEndpointProbe, type WebhookTestResult } from "../test-endpoint";
import { REDACTED_HEADER_VALUE } from "../types";
import type { WebhookEventSubscription } from "../types";
import {
  recordWebhookChange,
  WEBHOOK_ACTIVITY_COLLECTION,
} from "../webhook-activity";

/**
 * A signing secret described without revealing it: the display prefix and its
 * lifecycle. `isPrimary` marks the secret new deliveries are prefixed by;
 * `expiresAt` is when an overlapping (rotated-away) secret stops signing, or
 * null for the primary. Safe to return on an ordinary read — it carries no key
 * material, only what the admin needs to show a rotation's state.
 */
export interface WebhookSecretInfo {
  prefix: string;
  isPrimary: boolean;
  createdAt: Date;
  expiresAt: Date | null;
}

/**
 * An endpoint as any caller after creation sees it.
 *
 * Carries `secretPrefix` and the `secrets` lifecycle summary but never a secret
 * or its ciphertext: reading a secret is a separate, separately-authorisable
 * act, so it must not ride along on an ordinary list or fetch.
 */
export interface WebhookEndpointSummary {
  id: string;
  name: string;
  /**
   * The address's scheme, host and the start of its path, as `secretPrefix`
   * is the signing secret's. The address itself is stored sealed and never
   * read back, since it often carries the receiver's key: it is changed by
   * sending a new one.
   */
  urlPrefix: string;
  enabled: boolean;
  eventTypes: WebhookEventSubscription[];
  headers: Record<string, string> | null;
  /** Prefix of the current primary signing secret. */
  secretPrefix: string;
  /** Every active signing secret's non-sensitive lifecycle, primary first. */
  secrets: WebhookSecretInfo[];
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * @experimental Set while the endpoint is on and every delivery to it has
   * failed for good for twelve hours or more: since when (the first failure
   * of the run), and `switchOffAt`, the earliest time it can be switched
   * off: the later of a day after `since` and the time of this read. It is
   * switched off at the first delivery that fails for good from then on,
   * once five in a row have. Worked out when read. `null` otherwise.
   */
  failing: WebhookFailingMark | null;
  /**
   * @experimental Set while the site has the endpoint switched off after a
   * day of failing, and after a person turns it back on until the missed
   * events are resent or the offer is declined: when it was switched off,
   * why, how many events it missed that can still be resent, and `until`,
   * when it was turned back on (`null` while it is still off). `null` for an
   * endpoint the site never switched off.
   */
  switchedOff: WebhookSwitchedOff | null;
  /**
   * @experimental "Send from this staging site": whether this endpoint's
   * deliveries go out from this site, where its environment switches
   * webhooks on one by one (staging); off until a person turns it on.
   * `null` where the site has no such switch: a local site sends no
   * webhook, a production site every one.
   */
  sendFromStaging: boolean | null;
}

/** @experimental An endpoint marked failing. */
export interface WebhookFailingMark {
  since: Date;
  switchOffAt: Date;
  /** How many of its deliveries in a row have failed for good so far. */
  count: number;
}

/** @experimental An endpoint the site switched off after a day of failing. */
export interface WebhookSwitchedOff {
  at: Date;
  /** The last delivery's error, in plain words. */
  reason: string;
  /** Events it missed that the outbox still holds and could resend. */
  missedEvents: number;
  /**
   * When a person turned it back on, closing the window the missed events
   * come from, or `null` while it is still off. It stays set if a person
   * disables the endpoint again before the offer is answered; read `enabled`
   * to know whether the offer can be answered now.
   */
  until: Date | null;
  /**
   * How many deliveries in a row had failed for good when it was switched
   * off, while it is still off; `null` once it was turned back on, which
   * clears the run.
   */
  failures: number | null;
  /**
   * When that run of failures began (its first failure), while it is still
   * off; `null` once it was turned back on.
   */
  failingSince: Date | null;
}

/**
 * @experimental An endpoint as its failing mark and switch-off record stand,
 * read without the outbox: its switch-off record carries no missed events,
 * which only the full reads count.
 */
export interface WebhookEndpointState
  extends Pick<
    WebhookEndpointSummary,
    "id" | "name" | "urlPrefix" | "enabled" | "failing"
  > {
  switchedOff: Omit<WebhookSwitchedOff, "missedEvents"> | null;
}

/** What creating an endpoint returns: the endpoint, plus its secret once. */
export interface CreatedWebhookEndpoint {
  endpoint: WebhookEndpointSummary;
  secret: string;
}

export interface CreateWebhookEndpointInput {
  name: string;
  url: string;
  eventTypes: WebhookEventSubscription[];
  enabled?: boolean;
  headers?: Record<string, string> | null;
}

export interface UpdateWebhookEndpointInput {
  name?: string;
  /** A new address, which replaces the stored one whole; absent keeps it. */
  url?: string;
  eventTypes?: WebhookEventSubscription[];
  enabled?: boolean;
  headers?: Record<string, string> | null;
  /**
   * @experimental "Send from this staging site". Set only on a site whose
   * environment switches webhooks on one by one; refused elsewhere, so a
   * production site never sets it.
   */
  sendFromStaging?: boolean;
}

export interface RotateWebhookSecretInput {
  /**
   * How long the secret being rotated away stays valid, in seconds. 0 retires
   * it immediately; the default (when omitted) is the standard overlap window.
   */
  overlapSeconds?: number;
}

type WebhooksTable =
  | typeof webhooksPg
  | typeof webhooksMysql
  | typeof webhooksSqlite;

type DeliveriesTable =
  | typeof deliveriesPg
  | typeof deliveriesMysql
  | typeof deliveriesSqlite;

/** A stored row, before it is narrowed to what a caller may see. */
interface WebhookRow {
  id: string;
  name: string;
  /** Sealed (`address.ts`); only delivery and the test send open it. */
  url: string;
  urlPrefix: string | null;
  enabled: boolean;
  eventTypes: unknown;
  headers: unknown;
  secretHash: unknown;
  secretPrefix: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** The failure run and the switch-off record; absent on a row just made. */
  failureCount?: unknown;
  failingSince?: unknown;
  switchedOffAt?: unknown;
  switchedOffReason?: unknown;
  switchedOffUntil?: unknown;
  /** The staging switch; absent on a row just made, which starts off. */
  sendFromStaging?: unknown;
}

/**
 * The window an endpoint's missed events come from, while the site's
 * switch-off record stands; `null` for none.
 */
function missedWindowOf(row: {
  switchedOffAt?: unknown;
  switchedOffUntil?: unknown;
}): MissedEventsWindow | null {
  const from = storedInstant(row.switchedOffAt);
  return from === null
    ? null
    : { from, until: storedInstant(row.switchedOffUntil) };
}

/**
 * A stored endpoint's switch-off record, all but its missed events, which
 * are counted from the outbox; `null` for one the site never switched off.
 * The one reading of the record, for the full reads and the narrow ones.
 */
function switchOffRecord(
  // Partial: a row just made has no run or switch-off columns yet.
  row: Partial<
    Pick<
      StateRow,
      | "failureCount"
      | "failingSince"
      | "switchedOffAt"
      | "switchedOffReason"
      | "switchedOffUntil"
    >
  >
): Omit<WebhookSwitchedOff, "missedEvents"> | null {
  const window = missedWindowOf(row);
  if (window === null) return null;
  // The run that ended in the switch-off, kept while it is still off.
  const run = storedSwitchOffRun({
    failureCount: row.failureCount,
    failingSince: row.failingSince,
    switchedOffAt: row.switchedOffAt,
    switchedOffUntil: row.switchedOffUntil,
  });
  return {
    at: window.from,
    reason:
      typeof row.switchedOffReason === "string" ? row.switchedOffReason : "",
    until: window.until,
    failures: run?.count ?? null,
    failingSince: run?.since ?? null,
  };
}

/** What an endpoint's state is read from, as a narrow read returns it. */
interface StateRow {
  id: unknown;
  name: unknown;
  url: unknown;
  urlPrefix: unknown;
  enabled: unknown;
  failureCount: unknown;
  failingSince: unknown;
  switchedOffAt: unknown;
  switchedOffReason: unknown;
  switchedOffUntil: unknown;
}

/** The columns of a {@link StateRow}, all a narrow read selects. */
const STATE_COLUMNS: Array<keyof StateRow> = [
  "id",
  "name",
  // Read beside the prefix only for a row written before addresses were
  // sealed, whose prefix is worked out from it (`storedUrlPrefix`).
  "url",
  "urlPrefix",
  "enabled",
  "failureCount",
  "failingSince",
  "switchedOffAt",
  "switchedOffReason",
  "switchedOffUntil",
];

/** Ids per narrow read: SQLite's lowest per-statement parameter limit is 999. */
const STATE_ID_CHUNK = 500;

/**
 * The endpoint's row read under a row lock for the rest of `tx`, as a
 * baseline a change's record may be compared with, or `null` when there is
 * no live endpoint with this id (missing, or deleted).
 */
async function lockedLiveBaseline<R>(
  tx: TransactionContext,
  id: string
): Promise<LockedBaseline<R> | null> {
  const read = await LockedBaseline.select<R & { deletedAt: unknown }>(
    tx,
    "nextly_webhooks",
    {
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    }
  );
  const [row] = read.value;
  return row === undefined || row.deletedAt != null
    ? null
    : LockedBaseline.derive(read, (): R => row);
}

/**
 * The names of the fields an update moves on `row`, as the request names
 * them. A field sent as it stands moves nothing, as an edit form resends
 * every field. Compared, never recorded: a header's value is a credential.
 */
function movedFields(
  before: LockedBaseline<WebhookRow>,
  patch: UpdateWebhookEndpointInput,
  dialect: SupportedDialect
): string[] {
  const row = before.value;
  // Each field as sent beside it as stored, compared as its column holds it
  // (`sameStoredValue`): the name and the address as text, verbatim; the
  // event types and headers as JSON, decoded where SQLite hands back their
  // text; the flag as a flag, since SQLite stores it as 0/1.
  const json = (value: unknown) => decodedJsonColumn(value, dialect);
  const sentAndStored: Array<[string, unknown, unknown, StoredAs]> = [
    ["name", patch.name, row.name, "text"],
    // The address as it opens, since it is stored sealed; one that cannot be
    // opened counts as moved by any address sent.
    ["url", patch.url, openedUrlOf(row), "text"],
    ["eventTypes", patch.eventTypes, json(row.eventTypes), "json"],
    ["enabled", patch.enabled, row.enabled, "flag"],
    ["headers", patch.headers, json(row.headers), "json"],
    ["sendFromStaging", patch.sendFromStaging, row.sendFromStaging, "flag"],
  ];
  return sentAndStored
    .filter(
      ([, sent, stored, storedAs]) =>
        sent !== undefined && !sameStoredValue(stored, sent, storedAs)
    )
    .map(([name]) => name);
}

/** A row's address opened, or null when it was sealed with another key. */
function openedUrlOf(row: Pick<WebhookRow, "url">): string | null {
  try {
    return openWebhookUrl(row.url);
  } catch {
    return null;
  }
}

/**
 * A row's address opened to send to. One sealed with another main secret (a
 * database restored onto a different server) is a state the person can fix
 * by replacing the address, so it is said as one.
 */
function urlToSend(row: Pick<WebhookRow, "url">, id: string): string {
  const url = openedUrlOf(row);
  if (url !== null) return url;
  throw NextlyError.conflict({
    reason: "state",
    message:
      "This endpoint's address could not be read on this server. Replace the address to send to it again.",
    logContext: {
      entity: "webhook-endpoint",
      id,
      reason: "webhook-url-unreadable",
    },
  });
}

/**
 * The columns an update writes: the fields the patch names, and, for an
 * endpoint turned back on, its failure run started again from nothing. One
 * the site switched off keeps its record, now with when it was turned back
 * on, so the missed events can be offered once.
 */
function updateColumns(
  row: WebhookRow,
  patch: UpdateWebhookEndpointInput,
  now: Date
): Record<string, unknown> {
  const changes: Record<string, unknown> = { updated_at: now };
  if (patch.name !== undefined) changes.name = patch.name;
  // A new address replaces the stored one whole, sealed, with its prefix.
  if (patch.url !== undefined) {
    changes.url = sealWebhookUrl(patch.url);
    changes.url_prefix = webhookUrlPrefix(patch.url);
  }
  if (patch.eventTypes !== undefined) changes.event_types = patch.eventTypes;
  if (patch.enabled !== undefined) changes.enabled = patch.enabled;
  if (patch.headers !== undefined) changes.headers = patch.headers;
  if (patch.sendFromStaging !== undefined) {
    changes.send_from_staging = patch.sendFromStaging;
  }
  // Truthiness, not a strict compare: SQLite stores the flag as 0/1.
  if (patch.enabled === true && !row.enabled) {
    changes.failure_count = null;
    changes.failing_since = null;
    const window = missedWindowOf(row);
    if (window !== null && window.until === null) {
      changes.switched_off_until = now;
    }
  }
  return changes;
}

/**
 * The row an update records in `tx`, naming the fields it moved on `before`,
 * the endpoint read under its lock in this transaction, and whether it
 * switched the endpoint off or on. An update that moved nothing (every field
 * resent as it stands) records nothing. A switch off or on keeps `enabled`
 * before and after, and a change of the staging switch keeps
 * `sendFromStaging`'s, each before read under that same lock.
 */
async function recordUpdate(
  tx: TransactionContext,
  id: string,
  before: LockedBaseline<WebhookRow>,
  patch: UpdateWebhookEndpointInput,
  actor: RequestActor | null | undefined,
  dialect: SupportedDialect
): Promise<void> {
  const row = before.value;
  const moved = movedFields(before, patch, dialect);
  if (moved.length === 0) return;
  const switched = moved.includes("enabled")
    ? patch.enabled
      ? ("switched-on" as const)
      : ("switched-off" as const)
    : undefined;
  // Undefined where no switch moved.
  const values = safeValueChanges(
    { trail: "activity", kind: WEBHOOK_ACTIVITY_COLLECTION },
    movedSwitches(before, patch, moved)
  );
  await recordWebhookChange(tx, {
    action: "update",
    webhookId: id,
    name: patch.name ?? row.name,
    changedFields: moved,
    ...(switched ? { operation: switched } : {}),
    ...(values ? { values } : {}),
    actor,
  });
}

/** An endpoint's on/off switches, whose before and after its rows keep. */
const ENDPOINT_SWITCHES = ["enabled", "sendFromStaging"] as const;

/**
 * Each switch an update moved, with its before read under the change's lock
 * and its after as sent: what the update's row keeps of them.
 */
function movedSwitches(
  before: LockedBaseline<WebhookRow>,
  patch: UpdateWebhookEndpointInput,
  moved: readonly string[]
): SafeValueInput[] {
  return ENDPOINT_SWITCHES.filter(field => moved.includes(field)).map(
    field => ({
      field,
      before: LockedBaseline.derive(before, stored => stored[field]),
      after: patch[field],
    })
  );
}

/**
 * The subset of the Drizzle fluent API a write needs, so a `BaseService`
 * transaction handle (typed `unknown`) can be narrowed without pulling in a
 * dialect-specific driver type. Matches the `DrizzleTransactionLike` shape used
 * elsewhere for the same reason.
 */
interface DrizzleWriteExecutor {
  update(table: unknown): {
    set(data: unknown): { where(condition: unknown): Promise<unknown> };
  };
}

/** The insert a new endpoint's row is written with, in its transaction. */
interface DrizzleInsertExecutor {
  insert(table: unknown): { values(row: unknown): Promise<unknown> };
}

/** A row's stored headers as sent with a request, or null for none. */
function storedHeaders(
  row: Pick<WebhookRow, "headers">
): Record<string, string> | null {
  return row.headers && typeof row.headers === "object"
    ? (row.headers as Record<string, string>)
    : null;
}

/** Replace every stored header value with the redaction placeholder. */
function redactHeaderValues(stored: unknown): Record<string, string> | null {
  if (!stored || typeof stored !== "object") return null;
  const redacted: Record<string, string> = {};
  for (const name of Object.keys(stored)) {
    redacted[name] = REDACTED_HEADER_VALUE;
  }
  return redacted;
}

export class WebhookEndpointService extends BaseService {
  private readonly table: WebhooksTable;
  /** Needed so disabling an endpoint can end the deliveries still queued for it. */
  private readonly deliveries: DeliveriesTable;

  constructor(
    adapter: ConstructorParameters<typeof BaseService>[0],
    logger: ConstructorParameters<typeof BaseService>[1],
    /**
     * Dropped on every mutation so a change takes effect without a restart.
     * Optional because the registry is constructed per drain today; once it
     * becomes a shared instance this is what keeps it honest. Without it a
     * disabled endpoint would keep receiving deliveries from a cached list,
     * silently and for as long as the process lives.
     */
    private readonly registry?: Pick<WebhookEndpointRegistry, "invalidate">,
    /**
     * The webhook rule of the site's environment, which says whether the
     * site has the staging switch at all. Optional so a test that does not
     * care builds a service with no switch, as a production site has none;
     * the site's own service always has it.
     */
    private readonly webhookRule?: WebhookRuleSource
  ) {
    super(adapter, logger);
    // The loaded dialect's own tables, so only that dialect's files are
    // imported; `createAdapter` loads them.
    const tables = loadedDialect(this.adapter.getCapabilities().dialect).tables;
    this.table = tables.nextlyWebhooks;
    this.deliveries = tables.nextlyWebhookDeliveries;
  }

  /**
   * Drop the shared endpoint cache and re-derive the recording gate's presence
   * flag, after an endpoint mutation has committed. Runs on a pooled connection
   * outside any content transaction, so the recording choke point can keep
   * reading presence synchronously; awaited so a same-process change takes effect
   * before the mutation call returns.
   */
  private async refreshRecordingGate(): Promise<void> {
    this.registry?.invalidate();
    await refreshEndpointPresence();
  }

  /**
   * Run a database call, turning a driver error into the canonical envelope.
   *
   * Every statement here can fail for reasons the caller should see as a typed
   * error rather than a driver exception: `created_by` referencing a user that
   * has since been removed, a constraint violation, a lost connection. Without
   * this the raw driver `Error` escapes `packages/nextly`, where nothing above
   * knows how to render it.
   */
  private async query<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof NextlyError) throw err;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Reject a URL delivery could never safely call.
   *
   * Reuses the same validator the transport uses, so registration and delivery
   * cannot disagree about what is acceptable. The failure is translated to a
   * field-level validation error: this is a correctable mistake in submitted
   * input, not an internal fault, and it should read that way to whoever typed
   * it.
   */
  private async assertDeliverableUrl(url: string): Promise<void> {
    // Credentials in the URL defeat every other protection here: the stored URL
    // is returned to anyone who may read the endpoint, so `user:pass@host`
    // would hand out the receiver's credential even though static header values
    // are redacted. Rejected rather than stripped, because silently removing
    // them would leave the operator with an endpoint that fails to authenticate
    // and no indication why.
    // A URL too malformed to parse is left to the validator below, which
    // reports it as an unreachable target rather than as credentials.
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (parsed && (parsed.username || parsed.password)) {
      throw NextlyError.validation({
        errors: [
          {
            path: "url",
            code: "url_credentials",
            message:
              "Remove the username and password from the URL. Use a static header for receiver authentication instead.",
          },
        ],
        logContext: { reason: "webhook-url-userinfo" },
      });
    }

    try {
      await validateExternalUrl(url);
    } catch (err) {
      if (err instanceof ExternalUrlError) {
        throw NextlyError.validation({
          errors: [
            {
              path: "url",
              code: "unreachable_url",
              message:
                "This URL cannot be delivered to. It must be https, publicly resolvable, " +
                "and must not point at a private, loopback or cloud-metadata address.",
            },
          ],
          // The host only: the address can carry the receiver's key.
          logContext: {
            reason: "webhook-url-rejected",
            host: webhookHost(url),
          },
        });
      }
      throw err;
    }
  }

  /**
   * The row's signing secrets that are still live at `now`, primary first,
   * tolerating both the current entry form and the legacy bare-string form.
   * Shared by the summary (metadata only) and the reveal/test paths (which
   * decrypt), so expired overlap secrets are never surfaced or signed with.
   */
  private liveSecretEntries(
    row: { secretHash: unknown; secretPrefix: string; createdAt: Date },
    now: Date = new Date()
  ): StoredSecretEntry[] {
    const entries = normalizeSecretEntries(row.secretHash, {
      prefix: row.secretPrefix,
      createdAt: row.createdAt.toISOString(),
    });
    return liveSecretEntries(entries, now);
  }

  /**
   * Narrow stored rows to what a caller may see, with each one's failing
   * mark worked out at `now` and its missed events counted from the outbox.
   * Only an endpoint the site switched off reads the outbox.
   */
  private async toSummaries(
    rows: WebhookRow[],
    now: Date = new Date()
  ): Promise<WebhookEndpointSummary[]> {
    const rule = await this.ruleNow();
    const summaries: WebhookEndpointSummary[] = [];
    for (const row of rows) {
      summaries.push(
        this.withSwitchedOff(row, await this.missedCountOfRow(row), rule, now)
      );
    }
    return summaries;
  }

  /** The site's webhook rule, or undefined for a service built without one. */
  private ruleNow(): Promise<WebhookRule | undefined> {
    return this.webhookRule === undefined
      ? Promise.resolve(undefined)
      : this.webhookRule.now();
  }

  /**
   * Refuse a change of the staging switch where the site has none: only a
   * site whose environment switches webhooks on one by one may set it, so a
   * production site never does, and a copy of its database arrives with
   * every switch off.
   */
  private async assertStagingSwitch(id: string): Promise<void> {
    const rule = await this.ruleNow();
    if (rule !== undefined && hasStagingSwitch(rule)) return;
    throw NextlyError.conflict({
      reason: "state",
      message:
        "“Send from this staging site” can be changed only on a staging site.",
      logContext: {
        entity: "webhook-endpoint",
        id,
        reason: "no-staging-switch",
        environment: rule?.environment ?? null,
      },
    });
  }

  /**
   * How many events a stored endpoint missed in its held window, read from
   * the outbox; `null` when it holds no window.
   */
  private async missedCountOfRow(row: WebhookRow): Promise<number | null> {
    const window = missedWindowOf(row);
    if (window === null) return null;
    return (await missedEvents(this.adapter, toEndpoint({ ...row }), window))
      .length;
  }

  /**
   * A stored row as a caller sees it, its switch-off record carrying
   * `missedEvents` (taken as 0 for a window opened since it was counted).
   */
  private withSwitchedOff(
    row: WebhookRow,
    missedEvents: number | null,
    rule: WebhookRule | undefined,
    now: Date = new Date()
  ): WebhookEndpointSummary {
    const summary = this.toSummary(row, rule, now);
    const off = switchOffRecord(row);
    if (off !== null) {
      summary.switchedOff = { ...off, missedEvents: missedEvents ?? 0 };
    }
    return summary;
  }

  /** A live endpoint's stored row, or `null` (missing, or deleted). */
  private async liveRow(id: string): Promise<WebhookRow | null> {
    const rows = await this.query(
      async () =>
        (await this.db
          .select()
          .from(this.table)
          .where(and(eq(this.table.id, id), isNull(this.table.deletedAt)))
          .limit(1)) as WebhookRow[]
    );
    return rows[0] ?? null;
  }

  /**
   * Make a change and answer with the endpoint, its missed events counted
   * BEFORE the change: a count that cannot be read then refuses the change
   * with nothing written, rather than failing a change already committed (a
   * rotated secret the caller would never be shown).
   */
  private async changeThenRead<T>(
    id: string,
    change: () => Promise<T>
  ): Promise<{ result: T; endpoint: WebhookEndpointSummary }> {
    const before = await this.liveRow(id);
    if (before === null) throw this.notFound(id);
    const counted = await this.missedCountOfRow(before);
    // Asked before the change too, for the same reason.
    const rule = await this.ruleNow();
    const result = await change();
    const after = await this.liveRow(id);
    if (after === null) throw this.notFound(id);
    return { result, endpoint: this.withSwitchedOff(after, counted, rule) };
  }

  /**
   * Narrow a stored row to what a caller may see, its staging switch shown
   * as `rule` has one.
   */
  private toSummary(
    row: WebhookRow,
    rule: WebhookRule | undefined,
    now: Date = new Date()
  ): WebhookEndpointSummary {
    const secrets = this.liveSecretEntries(row);
    return {
      id: row.id,
      name: row.name,
      urlPrefix: storedUrlPrefix(row),
      enabled: row.enabled,
      eventTypes: (Array.isArray(row.eventTypes)
        ? row.eventTypes
        : []) as WebhookEventSubscription[],
      // Names are kept so an operator can see which headers are configured;
      // values are not, because delivery sends them verbatim and they are
      // routinely a credential for the receiver.
      headers: redactHeaderValues(row.headers),
      // Derived from the live primary rather than the stored column so the two
      // never drift; falls back to the column for a row with no live secret.
      secretPrefix: secrets[0]?.prefix ?? row.secretPrefix,
      secrets: secrets.map(entry => ({
        prefix: entry.prefix,
        isPrimary: entry.expiresAt === null,
        createdAt: new Date(entry.createdAt),
        expiresAt: entry.expiresAt ? new Date(entry.expiresAt) : null,
      })),
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      // Worked out here, at read time, so the mark shows twelve hours into a
      // run whether or not a delivery was tried since.
      failing: storedFailingMark(
        {
          enabled: row.enabled,
          failureCount: row.failureCount,
          failingSince: row.failingSince,
        },
        now
      ),
      // Filled by `toSummaries`, which reads the missed events.
      switchedOff: null,
      sendFromStaging: stagingSwitchView(rule, row.sendFromStaging),
    };
  }

  /**
   * Register an endpoint and return its signing secret once.
   *
   * The secret is generated here rather than accepted from the caller so it is
   * always the length and shape the signing path and a receiver's Standard
   * Webhooks library expect, and so it is never shared between endpoints.
   */
  async createEndpoint(
    input: CreateWebhookEndpointInput,
    createdBy: string | null,
    actor?: RequestActor | null
  ): Promise<CreatedWebhookEndpoint> {
    await this.assertDeliverableUrl(input.url);
    // Asked before anything is written: an answer that fails after the
    // write would lose the secret this call hands over once.
    const rule = await this.ruleNow();

    const secret = generateWebhookSecret();
    const now = new Date();
    // A single primary entry (never-expiring). List-shaped from the first write,
    // so a rotation appends an overlapping secret rather than migrating a shape.
    const entry = newSecretEntry(secret, now);
    const row = {
      id: crypto.randomUUID(),
      name: input.name,
      // Sealed before it is written: the address often carries the receiver's
      // key, and only delivery and the test send open it again.
      url: sealWebhookUrl(input.url),
      urlPrefix: webhookUrlPrefix(input.url),
      enabled: input.enabled ?? true,
      eventTypes: input.eventTypes,
      filter: null,
      headers: input.headers ?? null,
      secretHash: [entry],
      secretPrefix: entry.prefix,
      fieldAllowlist: null,
      createdBy,
      createdAt: now,
      updatedAt: now,
    };

    // The endpoint and its row in one transaction: a row is never written
    // for an endpoint that was not, nor an endpoint left unrecorded.
    await this.query(() =>
      this.withTransaction(async tx => {
        // The person first, before the endpoint's row (`lockActivityActor`).
        await lockActivityActor(tx, actor, this.adapter, this.dialect);
        await (tx as DrizzleInsertExecutor).insert(this.table).values(row);
        await recordWebhookChange(tx, {
          action: "create",
          webhookId: row.id,
          name: row.name,
          actor,
        });
      })
    );
    await this.refreshRecordingGate();

    // A new endpoint starts with its staging switch off.
    return { endpoint: this.toSummary(row, rule), secret };
  }

  /** Every registered endpoint, newest first. */
  async listEndpoints(): Promise<WebhookEndpointSummary[]> {
    const rows = await this.query(
      async () =>
        (await this.db
          .select()
          .from(this.table)
          // Retired endpoints are kept for their delivery history but are not
          // part of the live set, so they never appear in a list.
          .where(isNull(this.table.deletedAt))
          .orderBy(desc(this.table.createdAt))) as WebhookRow[]
    );
    return this.toSummaries(rows);
  }

  /**
   * One endpoint, or null when there is no live endpoint with this id.
   *
   * A retired (soft-deleted) endpoint reads as null, the same as one that never
   * existed: it is kept only for its delivery history and is not part of the
   * manageable set. Callers cannot, and should not, tell the two apart. Every
   * read here filters `deleted_at IS NULL` for that reason, and `updateEndpoint`
   * relies on it to refuse edits to a retired row.
   */
  async getEndpoint(id: string): Promise<WebhookEndpointSummary | null> {
    const row = await this.liveRow(id);
    return row === null ? null : ((await this.toSummaries([row]))[0] ?? null);
  }

  /**
   * @experimental Every live endpoint with a failure run or an open
   * switch-off, as it stands now, in one read filtered in the database and
   * never touching the outbox: what a check run on every read of the Inbox
   * asks. Those are the only endpoints that can be marked failing or still
   * be switched off; the marks themselves are read as `getEndpoint` reads
   * them.
   */
  async troubledEndpoints(
    now: Date = new Date()
  ): Promise<WebhookEndpointState[]> {
    return this.statesWhere(
      {
        or: [
          { column: "failingSince", op: "IS NOT NULL" },
          {
            and: [
              { column: "switchedOffAt", op: "IS NOT NULL" },
              { column: "switchedOffUntil", op: "IS NULL" },
            ],
          },
        ],
      },
      now
    );
  }

  /**
   * @experimental These live endpoints as they stand now, in one read per
   * 500 ids that never touches the outbox; an id with no live endpoint has
   * no state.
   */
  async endpointStates(
    ids: readonly string[],
    now: Date = new Date()
  ): Promise<WebhookEndpointState[]> {
    const unique = [...new Set(ids)];
    const states: WebhookEndpointState[] = [];
    for (let at = 0; at < unique.length; at += STATE_ID_CHUNK) {
      states.push(
        ...(await this.statesWhere(
          {
            column: "id",
            op: "IN",
            value: unique.slice(at, at + STATE_ID_CHUNK),
          },
          now
        ))
      );
    }
    return states;
  }

  /**
   * Live endpoints matching `where`, as their states: only the columns a
   * state is read from, its failing mark and switch-off record read by the
   * same functions as the full reads.
   */
  private async statesWhere(
    where: WhereClause | WhereCondition,
    now: Date
  ): Promise<WebhookEndpointState[]> {
    const rows = await this.query(() =>
      this.adapter.select<StateRow>("nextly_webhooks", {
        columns: STATE_COLUMNS,
        where: {
          and: [{ column: "deletedAt", op: "IS NULL" }, where],
        },
      })
    );
    return rows.map(row => ({
      id: String(row.id),
      name: String(row.name),
      urlPrefix: storedUrlPrefix(row),
      enabled: row.enabled === true || row.enabled === 1,
      failing: storedFailingMark(row, now),
      switchedOff: switchOffRecord(row),
    }));
  }

  /**
   * Change an endpoint. Only the named fields move.
   *
   * A URL is re-validated on the way in, because an update is exactly how an
   * endpoint that passed at registration would be re-pointed somewhere it
   * should not reach.
   */
  async updateEndpoint(
    id: string,
    patch: UpdateWebhookEndpointInput,
    actor?: RequestActor | null
  ): Promise<WebhookEndpointSummary> {
    if (patch.url !== undefined || patch.sendFromStaging !== undefined) {
      // Not found before anything else is judged, as every other read
      // answers it.
      if (!(await this.isLive(id))) throw this.notFound(id);
    }
    if (patch.sendFromStaging !== undefined) {
      await this.assertStagingSwitch(id);
    }
    if (patch.url !== undefined) await this.assertDeliverableUrl(patch.url);
    const { endpoint } = await this.changeThenRead(id, () =>
      this.writeUpdate(id, patch, actor)
    );
    return endpoint;
  }

  /** The update's write, and what follows it once committed. */
  private async writeUpdate(
    id: string,
    patch: UpdateWebhookEndpointInput,
    actor: RequestActor | null | undefined
  ): Promise<void> {
    // The row is read under its lock and written in the same transaction, so
    // what the write decides from it (turned back on or not) is what is
    // stored: a switch-off committed first is read as off and undone whole,
    // one committed after finds the change already made.
    const alerts = webhookDisabledAlerts(this.logger);
    if (patch.enabled !== undefined) await alerts.ready();
    const written = await this.query(() =>
      this.adapter.transaction(async tx => {
        const before = await this.lockedForChange<WebhookRow>(tx, id, actor);
        if (before === null) return false;
        const row = before.value;
        const now = new Date();
        const changes = updateColumns(row, patch, now);
        await tx.update("nextly_webhooks", changes, {
          and: [{ column: "id", op: "=", value: id }],
        });
        // Done here rather than in `setEnabled` so that disabling through a
        // plain field update cannot skip it, and in the same transaction, so
        // the endpoint is never off with deliveries still queued for it.
        if (patch.enabled === false) await endQueuedDeliveries(tx, id, now);
        // Enabled or disabled by a person: its failing or disabled alert is
        // over, fixed in this transaction, judged against the row as it
        // stood under the lock.
        if (
          patch.enabled !== undefined &&
          Boolean(row.enabled) !== patch.enabled
        ) {
          await alerts.fixed(tx, id);
        }
        // In the same transaction, under the row's lock, judged against the
        // row as it stood: a switch-off the site committed first is read as
        // off, so turning it on is recorded as turning it on.
        await recordUpdate(tx, id, before, patch, actor, this.dialect);
        return true;
      })
    );
    if (!written) throw this.notFound(id);
    // Invalidated for every field, not only `enabled`: the cached list carries
    // url, event types and headers too, and a stale copy would keep delivering
    // to the old target.
    await this.refreshRecordingGate();
    if (patch.enabled === false) {
      // Turned off, its failures are no longer anyone's to fix. After the
      // write, and never failing it: an alert left open is closed as soon as
      // anyone reads it, since the alert finds the webhook off.
      await deliveryFailureAlerts(this.logger).fixed(id);
    }
  }

  /** Whether there is a live endpoint with this id: present and not deleted. */
  private async isLive(id: string): Promise<boolean> {
    const rows = await this.query(
      async () =>
        (await this.db
          .select({ id: this.table.id })
          .from(this.table)
          .where(and(eq(this.table.id, id), isNull(this.table.deletedAt)))
          .limit(1)) as Array<{ id: string }>
    );
    return rows.length > 0;
  }

  /**
   * End the deliveries still outstanding for an endpoint that was just disabled
   * or retired.
   *
   * Delivery refuses a disabled endpoint when it attempts one, which covers a
   * drain running during the window. It does not cover the window itself: with
   * no drain between disabling and re-enabling, those rows are still due and
   * would go out in a burst afterwards, which is the opposite of what disabling
   * promised.
   *
   * They are ended rather than held for the same reason delivery ends them.
   * Sending events an operator switched off, hours late, is worse than not
   * sending them, and replaying is a separate deliberate act.
   *
   * The `executor` is either the shared connection or a transaction, so a delete
   * can end the deliveries in the same transaction that retires the endpoint.
   * The `reason` is recorded on each row so the retained history says why they
   * stopped — "disabled" or "deleted" — rather than always "disabled".
   */
  /**
   * The locks a person's change to an endpoint takes, in order, in `tx`:
   * their account first (`lockActivityActor`), then the endpoint's live row,
   * read under its lock as the change's baseline, or `null` when no live
   * endpoint has the id.
   */
  private async lockedForChange<R>(
    tx: TransactionContext,
    id: string,
    actor: RequestActor | null | undefined
  ): Promise<LockedBaseline<R> | null> {
    await lockActivityActor(tx, actor, this.adapter, this.dialect);
    return lockedLiveBaseline<R>(tx, id);
  }

  private cancelQueuedDeliveries(
    executor: DrizzleWriteExecutor,
    webhookId: string,
    reason: string
  ): Promise<unknown> {
    return executor
      .update(this.deliveries)
      .set({
        status: "failed",
        nextAttemptAt: null,
        lockedBy: null,
        lockedUntil: null,
        lastError: reason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(this.deliveries.webhookId, webhookId),
          // A held delivery too: turned off, it must not go out later.
          inArray(this.deliveries.status, ["pending", "retrying", "held"])
        )
      );
  }

  /**
   * Stop delivering without discarding the endpoint.
   *
   * Kept distinct from deletion because they are different intentions and only
   * one is reversible. An endpoint id tends to end up in someone's
   * infrastructure, so removing the row is the operation that cannot be undone.
   */
  async setEnabled(
    id: string,
    enabled: boolean,
    actor?: RequestActor | null
  ): Promise<WebhookEndpointSummary> {
    return this.updateEndpoint(id, { enabled }, actor);
  }

  /**
   * Retire an endpoint while keeping its delivery history.
   *
   * The row is soft-deleted rather than removed: it disappears from every read
   * and stops receiving deliveries, but stays in the table so the delivery
   * ledger keeps a real endpoint on the other end of its foreign key. "What did
   * we send to that integration, and did it arrive?" is answerable after the
   * endpoint is gone, which is exactly when it tends to be asked.
   *
   * Disabling remains the way to pause an endpoint you intend to bring back;
   * this is for one you are finished with but whose record still matters. A row
   * once retired is not resurrected — a later registration is a new endpoint.
   */
  async deleteEndpoint(id: string, actor?: RequestActor | null): Promise<void> {
    // Whether it is there, not how it reads: retiring an endpoint never
    // waits on its missed events being counted.
    if (!(await this.isLive(id))) throw this.notFound(id);

    const now = new Date();
    // Retiring the endpoint and ending its deliveries happen in one transaction.
    // The tombstone hides the row from every read, so a delete that stamped the
    // tombstone but then failed to cancel would leave deliveries queued with no
    // way to retry — a second delete returns not-found. One transaction makes it
    // all-or-nothing: a failure rolls the tombstone back and the endpoint stays
    // visible and retryable.
    //
    // The signing secrets and static headers are cleared. A retired endpoint
    // never delivers again, so the receiver credentials they hold serve no
    // purpose and should not linger; attribution (name, url, event types) is
    // what the delivery history needs and is what is kept.
    await this.query(() =>
      this.adapter.transaction(async tx => {
        // The endpoint read live under its row lock, for the row that
        // records its deletion. Of two deletions at once, the second waits
        // here until the first commits and then finds it gone: only the
        // deletion that found it live retires it and records it.
        const live = await this.lockedForChange<{ name: string }>(
          tx,
          id,
          actor
        );
        if (live === null) return;
        const txDb = tx.getDrizzle<DrizzleWriteExecutor>();
        await txDb
          .update(this.table)
          .set({
            deletedAt: now,
            enabled: false,
            updatedAt: now,
            secretHash: [],
            headers: null,
          })
          .where(eq(this.table.id, id));
        await this.cancelQueuedDeliveries(txDb, id, "webhook deleted");
        await recordWebhookChange(tx, {
          action: "delete",
          webhookId: id,
          name: live.value.name,
          actor,
        });
      })
    );
    await this.refreshRecordingGate();
    // Deleted, its failures are no longer anyone's to fix. After the delete
    // commits, and never failing it: an alert left open is closed as soon as
    // anyone reads it, since the alert finds the webhook deleted.
    await deliveryFailureAlerts(this.logger).fixed(id);
  }

  /**
   * Recover the active signing secrets.
   *
   * Separate from every other read so the route can require a stronger
   * permission for it: the secret is what proves a request came from this
   * install, and it should not arrive incidentally in a list response.
   *
   * Returns every active secret because rotation keeps more than one alive at
   * a time, and a caller reconciling their configuration needs to see them all.
   *
   * A retired endpoint is not found here, like every other read: its secrets are
   * also cleared on delete, so there would be nothing to return in any case.
   */
  async revealSecrets(id: string): Promise<string[]> {
    const rows = await this.query(
      async () =>
        (await this.db
          .select()
          .from(this.table)
          .where(and(eq(this.table.id, id), isNull(this.table.deletedAt)))
          .limit(1)) as WebhookRow[]
    );

    const row = rows[0];
    if (!row) throw this.notFound(id);

    // Only live secrets are revealed: an expired overlap secret no longer signs
    // anything, so returning it would just be a stale key to reconcile against.
    return this.liveSecretEntries(row).map(entry =>
      decryptWebhookSecret(entry.ciphertext)
    );
  }

  /**
   * Validate a requested overlap window, defaulting when omitted. Enforced in
   * the service (not only the route) so a Direct-API caller cannot store an
   * out-of-range window that would keep an old key alive indefinitely.
   */
  private resolveOverlapSeconds(value: number | undefined): number {
    if (value === undefined) return WEBHOOK_ROTATION_DEFAULT_OVERLAP_SECONDS;
    if (
      !Number.isInteger(value) ||
      value < 0 ||
      value > WEBHOOK_ROTATION_MAX_OVERLAP_SECONDS
    ) {
      throw NextlyError.validation({
        errors: [
          {
            path: "overlapSeconds",
            code: "out_of_range",
            message: `Overlap must be a whole number of seconds between 0 and ${WEBHOOK_ROTATION_MAX_OVERLAP_SECONDS}.`,
          },
        ],
        logContext: { reason: "webhook-overlap-out-of-range", value },
      });
    }
    return value;
  }

  /**
   * Read the endpoint's secrets under a `FOR UPDATE` row lock, let `mutate`
   * compute the next entry list, and write it back in the same transaction.
   *
   * The lock serializes concurrent secret writes: a second rotation blocks until
   * the first commits, then reads the updated row, so it can never overwrite the
   * first's freshly-issued primary from a stale snapshot. The retired-row check
   * runs inside the lock as well, so a rotation or expiry cannot write a secret
   * back onto an endpoint a concurrent `deleteEndpoint` just soft-deleted and
   * cleared. `secret_prefix` follows the new primary (the first entry). A missing
   * or retired row throws not-found.
   */
  private async withLockedSecrets<T>(
    id: string,
    mutate: (
      row: { secretHash: unknown; secretPrefix: string; createdAt: Date },
      now: Date
    ) => { entries: StoredSecretEntry[]; result: T; moved: boolean },
    operation: "secret-rotated" | "old-secrets-expired",
    actor: RequestActor | null | undefined
  ): Promise<T> {
    const outcome = await this.query(() =>
      this.adapter.transaction(async tx => {
        const row = (
          await this.lockedForChange<{
            name: string;
            secretHash: unknown;
            secretPrefix: string;
            createdAt: Date;
          }>(tx, id, actor)
        )?.value;
        if (row === undefined) return null;

        const now = new Date();
        const { entries, result, moved } = mutate(row, now);
        await tx.update(
          "nextly_webhooks",
          {
            secret_hash: entries,
            secret_prefix: entries[0]?.prefix ?? row.secretPrefix,
            updated_at: now,
          },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        // Named, never the secret: a rotation always moves the secret, an
        // expiry only when it retired one.
        if (moved) {
          await recordWebhookChange(tx, {
            action: "update",
            webhookId: id,
            name: row.name,
            operation,
            actor,
          });
        }
        return { result };
      })
    );
    if (outcome === null) throw this.notFound(id);
    return outcome.result;
  }

  /**
   * Rotate the signing secret, keeping the previous one valid for an overlap
   * window so a receiver can switch over without dropping a delivery.
   *
   * A fresh secret becomes the primary that new deliveries are prefixed by. The
   * previous primary is stamped `expiresAt = now + overlapSeconds` and stays
   * live (and signed with, via the Standard Webhooks multi-signature header)
   * until then; `overlapSeconds = 0` retires it at once. At most one overlapping
   * secret is kept — rotating again while one is still overlapping retires the
   * older one — so a delivery never carries more than two signatures, and
   * already-expired entries are pruned. The read-modify-write runs under a row
   * lock, so concurrent rotations serialize rather than lose a secret. The new
   * secret is returned once.
   */
  async rotateSecret(
    id: string,
    input: RotateWebhookSecretInput = {},
    actor?: RequestActor | null
  ): Promise<CreatedWebhookEndpoint> {
    const overlapSeconds = this.resolveOverlapSeconds(input.overlapSeconds);

    const { result: secret, endpoint } = await this.changeThenRead(id, () =>
      this.rotateLockedSecrets(id, overlapSeconds, actor)
    );
    return { endpoint, secret };
  }

  /** The rotation's write under the row lock, and the registry refreshed. */
  private async rotateLockedSecrets(
    id: string,
    overlapSeconds: number,
    actor: RequestActor | null | undefined
  ): Promise<string> {
    const secret = await this.withLockedSecrets(
      id,
      (row, now) => {
        const fresh = generateWebhookSecret();
        const primary = newSecretEntry(fresh, now);

        // Only the outgoing primary earns an overlap window. Any other live entry
        // is already an overlap from an earlier rotation; a new rotation
        // supersedes it, so it is dropped rather than accumulated — bounding the
        // signature header at two.
        const previousPrimary = this.liveSecretEntries(row, now).find(
          entry => entry.expiresAt === null
        );
        const entries: StoredSecretEntry[] = [primary];
        if (previousPrimary && overlapSeconds > 0) {
          entries.push({
            ...previousPrimary,
            expiresAt: new Date(
              now.getTime() + overlapSeconds * 1000
            ).toISOString(),
          });
        }
        return { entries, result: fresh, moved: true };
      },
      "secret-rotated",
      actor
    );

    // The delivery path reads secrets from its own row, but the cached registry
    // still lists this endpoint; invalidate so nothing serves a stale copy.
    await this.refreshRecordingGate();
    return secret;
  }

  /**
   * Retire every overlapping secret immediately, leaving only the primary. The
   * deliberate way to cut a rotation's overlap short once the receiver has
   * switched. Runs under the same row lock, so it cannot race a rotation or a
   * delete. A no-op (beyond a timestamp touch) when there is nothing to expire.
   */
  async expireOldSecrets(
    id: string,
    actor?: RequestActor | null
  ): Promise<WebhookEndpointSummary> {
    const { endpoint } = await this.changeThenRead(id, async () => {
      await this.withLockedSecrets(
        id,
        (row, now) => {
          const live = this.liveSecretEntries(row, now);
          const primaryOnly = live.filter(entry => entry.expiresAt === null);
          return {
            entries: primaryOnly,
            result: undefined,
            moved: primaryOnly.length < live.length,
          };
        },
        "old-secrets-expired",
        actor
      );
      await this.refreshRecordingGate();
    });
    return endpoint;
  }

  /**
   * Send a signed synthetic `webhook.ping` to the endpoint and report whether it
   * was reachable and accepted. A pure connectivity probe: it reads the endpoint
   * RAW (real headers + secrets, unlike the read-redacted summary) and posts
   * out-of-band, writing nothing to the outbox or the delivery queue. Works on a
   * disabled endpoint too, so an operator can verify a receiver before enabling
   * it. `transport` is injectable so tests drive outcomes without real network.
   */
  async testEndpoint(
    id: string,
    options?: {
      transport?: DeliverTransport;
      pingId?: string;
      now?: () => Date;
    }
  ): Promise<WebhookTestResult> {
    const rows = await this.query(
      async () =>
        (await this.db
          .select()
          .from(this.table)
          .where(and(eq(this.table.id, id), isNull(this.table.deletedAt)))
          .limit(1)) as WebhookRow[]
    );
    const row = rows[0];
    if (!row) throw this.notFound(id);

    // The site's environment decides whether a test goes out, by the check
    // delivery makes, before anything is opened or signed: a local site
    // sends none, a staging site only for an endpoint switched on for it.
    const notSent = await notSentFor(this.adapter, await this.ruleNow(), id);
    if (notSent !== null) return { delivered: false, latencyMs: 0, notSent };

    // The address first: a database moved under another main secret has
    // both it and the signing secrets sealed with the old one, and the address
    // is what the person can say how to fix.
    const url = urlToSend(row, id);
    const secrets = this.liveSecretEntries(row).map(entry =>
      decryptWebhookSecret(entry.ciphertext)
    );
    if (secrets.length === 0) {
      // A delivery must be signed; without a secret there is nothing to sign.
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This endpoint has no active signing secret to sign a test event.",
        logContext: { entity: "webhook-endpoint", id },
      });
    }

    return runEndpointProbe({
      webhookId: id,
      url,
      headers: storedHeaders(row),
      secrets,
      pingId: options?.pingId ?? crypto.randomUUID(),
      transport: options?.transport,
      now: options?.now,
    });
  }

  /**
   * Re-arm a past delivery for another attempt. Scoped by `(webhookId,
   * deliveryId)` so a delivery can only be re-sent through the endpoint that
   * owns it.
   *
   * The unique `(webhook_id, event_id)` index forbids a second delivery row for
   * the same event, so this UPDATES the existing row back to a due state rather
   * than inserting: `pending`, `next_attempt_at = now`, lock cleared, and the
   * attempt budget reset — while the capped `attempts[]` history is left intact
   * so the prior failures stay visible. The delivery id (the Standard-Webhooks
   * `webhook-id`) is reused, so a receiver that already processed it dedupes.
   * The caller triggers the drain; the row is now claimable.
   *
   * Guards, resolved in this order: 404 if the delivery is unknown or belongs to
   * another endpoint (a mistyped or never-created `webhookId` yields no scoped
   * row and so is a not-found, never mistaken for a deleted endpoint); 409 if the
   * delivery is still in flight (a drain worker holds an unexpired lease); 409 if
   * the endpoint has been deleted or is disabled (delivering to it would fail).
   *
   * All of it runs in one transaction under a `FOR UPDATE` lock on the delivery
   * row (a no-op on SQLite, whose transactions already serialize writers). The
   * lock is the write's own lock, so a drain worker that would claim the delivery
   * blocks until this commits, and a worker already holding an unexpired lease is
   * seen and refused rather than revoked. Reading the row before writing is also
   * how the outcome is known, so success is reported only when the row was armed.
   *
   * The endpoint's state is read inside the same transaction rather than through
   * `getEndpoint` beforehand: `getEndpoint` cannot tell a soft-deleted endpoint
   * from one that never existed (both read back as null), which would report a
   * bogus id as a deleted-endpoint conflict instead of a not-found. Because a
   * delivery row outlives its endpoint's soft-delete (the tombstone only cancels
   * queued rows), confirming the delivery first and then inspecting the endpoint
   * row's `deleted_at`/`enabled` distinguishes the three cases cleanly.
   */
  async redeliverDelivery(
    webhookId: string,
    deliveryId: string
  ): Promise<void> {
    // The failure alerts this redelivery acts on, read before the delivery is
    // made runnable: once the re-arm commits, a runner may send it, fail it
    // and record a new failure before the alert is told, and that one must
    // stay open. Read outside the transaction, so a failed read can never
    // abort the re-arm.
    const actedOn = await openFailuresOfDelivery(
      webhookId,
      deliveryId,
      this.logger
    );
    const outcome = await this.query(() =>
      this.adapter.transaction(async tx => {
        const rows = await tx.select<{ lockedUntil: Date | null }>(
          "nextly_webhook_deliveries",
          {
            where: {
              and: [
                { column: "id", op: "=", value: deliveryId },
                { column: "webhookId", op: "=", value: webhookId },
              ],
            },
            limit: 1,
            forUpdate: true,
          }
        );
        const delivery = rows[0];
        if (!delivery) return "not-found" as const;

        const leaseHeld =
          delivery.lockedUntil != null &&
          delivery.lockedUntil.getTime() > Date.now();
        if (leaseHeld) return "in-flight" as const;

        // The delivery exists, so its endpoint row does too (a hard delete
        // cascades the delivery away). A tombstone (`deleted_at`) or a cleared
        // `enabled` flag means the re-attempt would fail permanently.
        const endpoints = await tx.select<{
          enabled: boolean | number;
          deletedAt: Date | null;
        }>("nextly_webhooks", {
          where: { and: [{ column: "id", op: "=", value: webhookId }] },
          limit: 1,
        });
        const endpoint = endpoints[0];
        if (!endpoint || endpoint.deletedAt != null) {
          return "endpoint-deleted" as const;
        }
        // Truthiness, not a strict compare: SQLite stores the flag as 0/1.
        if (!endpoint.enabled) return "endpoint-disabled" as const;

        const now = new Date();
        await tx.update(
          "nextly_webhook_deliveries",
          {
            status: "pending",
            next_attempt_at: now,
            attempt_count: 0,
            locked_by: null,
            locked_until: null,
            updated_at: now,
          },
          {
            and: [
              { column: "id", op: "=", value: deliveryId },
              { column: "webhookId", op: "=", value: webhookId },
            ],
          }
        );
        return "rearmed" as const;
      })
    );

    if (outcome === "not-found") {
      throw NextlyError.notFound({
        logContext: { entity: "webhook-delivery", webhookId, deliveryId },
      });
    }
    if (outcome === "in-flight") {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This delivery is currently being sent; try again once it settles.",
        logContext: { entity: "webhook-delivery", webhookId, deliveryId },
      });
    }
    if (outcome === "endpoint-deleted") {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This endpoint has been deleted; its deliveries cannot be re-sent.",
        logContext: { entity: "webhook-endpoint", id: webhookId },
      });
    }
    if (outcome === "endpoint-disabled") {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This endpoint is disabled; enable it before re-sending deliveries.",
        logContext: { entity: "webhook-endpoint", id: webhookId },
      });
    }
    // Re-sent, its failure is being acted on: its open alert is fixed, after
    // the re-arm commits and never failing it.
    await deliveryFailureAlerts(this.logger).redelivered(
      webhookId,
      deliveryId,
      actedOn
    );
  }

  /**
   * @experimental Resend the events an endpoint missed while the site had it
   * switched off, once, as new deliveries due now; the offer then ends.
   * Offered only after a person turned it back on: only events from the
   * switched-off window are sent, never one delivered after it was turned
   * back on. Returns how many were queued. The caller triggers the drain.
   *
   * @throws {NextlyError} `NOT_FOUND` for no live endpoint; `CONFLICT` while
   *   it is still off, or when there is no offer to act on.
   */
  async resendMissedEvents(
    id: string,
    actor?: RequestActor | null
  ): Promise<{ resent: number }> {
    const resent = await this.settleMissedEvents(
      id,
      async (tx, row, window) => {
        const missed = await missedEvents(tx, toEndpoint({ ...row }), window);
        return resendMissedEvents(tx, id, missed, new Date());
      },
      "missed-resent",
      actor
    );
    return { resent };
  }

  /**
   * @experimental Decline to resend an endpoint's missed events: the offer
   * ends and nothing is sent. Offered under the same rule as the resend.
   *
   * @throws {NextlyError} as {@link resendMissedEvents} does.
   */
  async declineMissedEvents(
    id: string,
    actor?: RequestActor | null
  ): Promise<void> {
    await this.settleMissedEvents(
      id,
      () => Promise.resolve(0),
      "missed-declined",
      actor
    );
  }

  /**
   * Act on an endpoint's offer to resend its missed events, under a lock on
   * its row, and end the offer in the same transaction: of two answers given
   * at once, the second finds no offer.
   */
  private async settleMissedEvents(
    id: string,
    act: (
      tx: TransactionContext,
      row: WebhookRow,
      window: MissedEventsWindow
    ) => Promise<number>,
    operation: "missed-resent" | "missed-declined",
    actor: RequestActor | null | undefined
  ): Promise<number> {
    const outcome = await this.query(() =>
      this.adapter.transaction(async tx => {
        const row = (await this.lockedForChange<WebhookRow>(tx, id, actor))
          ?.value;
        if (row === undefined) return "not-found" as const;
        const window = missedWindowOf(row);
        if (window === null) return "no-offer" as const;
        // Truthiness, not a strict compare: SQLite stores the flag as 0/1.
        if (window.until === null || !row.enabled) {
          return "still-off" as const;
        }
        const count = await act(tx, row, window);
        await tx.update(
          "nextly_webhooks",
          {
            switched_off_at: null,
            switched_off_reason: null,
            switched_off_until: null,
            updated_at: new Date(),
          },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        // The person's answer, in the transaction that ends the offer: of
        // two answers given at once, only the one that found it is recorded.
        await recordWebhookChange(tx, {
          action: "update",
          webhookId: id,
          name: row.name,
          operation,
          ...(operation === "missed-resent" ? { resent: count } : {}),
          actor,
        });
        return { count };
      })
    );
    if (outcome === "not-found") throw this.notFound(id);
    if (outcome === "no-offer") {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This endpoint has no missed events to resend: it was not disabled after failing, or the offer was already answered.",
        logContext: { entity: "webhook-endpoint", id },
      });
    }
    if (outcome === "still-off") {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This endpoint is disabled; enable it before resending its missed events.",
        logContext: { entity: "webhook-endpoint", id },
      });
    }
    return outcome.count;
  }

  private notFound(id: string): NextlyError {
    return NextlyError.notFound({
      logContext: { entity: "webhook-endpoint", id },
    });
  }
}
