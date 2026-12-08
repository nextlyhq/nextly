/**
 * Single entry point for security-sensitive event recording. Callers
 * pass a structured event; the writer persists it to the `audit_log`
 * table via the database adapter.
 *
 * Behaviour contract:
 *
 *   - **Never throws, but for one case.** Auth handlers must not fail-open
 *     or fail-closed because the audit table is unreachable. A DB failure
 *     logs a structured warning via `getNextlyLogger()` and the request
 *     continues. The exception is a row written in the caller's transaction
 *     whose failure ended that transaction (a MySQL deadlock, say): it
 *     escapes, so the change fails rather than report success for work the
 *     database already undid.
 *   - **Append-only.** This writer never offers an update path. Rows are
 *     deleted only by the retention pass and edited only by erasure, which a
 *     source test holds (`__tests__/append-only.test.ts`), and
 *     `docs/audit-log/append-only.mdx` gives the database permissions that
 *     hold the site's database user to the same: a column-scoped UPDATE for
 *     erasure, and DELETE for retention. A blanket UPDATE revoke stops
 *     `eraseActorPersonalData`, which runs inside the user-deletion
 *     transaction, and so stops account deletion outright; revoking DELETE
 *     stops retention silently, since a pass must never fail the request that
 *     offered it.
 *   - **Metadata is opaque JSON.** The `metadata` field stays generic
 *     so we can extend coverage without a migration each time. Callers
 *     pass dialect-portable JSON-serialisable values only.
 *
 * There is no hash chain (each row signing the one before it): under
 * concurrent auth events a chain needs a lock around every write on the hot
 * path, and it would only show a rewrite after the fact. The database
 * permissions above stop the site rewriting rows, and a copy nobody on the
 * site can edit comes from keeping one outside it, which the same page
 * describes.
 *
 * @module domains/audit/audit-log-writer
 * @since 1.0.0
 */

import { randomUUID } from "crypto";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getColumns, sql, type SQL } from "drizzle-orm";

import type { RequestActor } from "../../auth/request-actor";
import { getDialectTables } from "../../database/index";
import { isMissingColumnError } from "../../database/missing-column";
import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import { env } from "../../lib/env";
import { getNextlyLogger } from "../../observability/logger";
import { pluginTransactionInFlow } from "../../plugins/database/plugin-transaction-in-flow";
import type { PrincipalRef } from "../../plugins/principals/types";
import { drizzleHandleOf } from "../../shared/lib/drizzle-handle-of";
import type { RowLockServer } from "../../shared/lib/row-lock";
import type { SerializingAdapter } from "../../shared/lib/run-adapter-transaction";
import {
  takesSavepoints,
  underSavepoint,
  type SavepointHolder,
} from "../../shared/lib/under-savepoint";
import {
  isWriteIntegrityFailure,
  markWriteIntegrityFailure,
} from "../../shared/write-integrity";
import { isValidUUID } from "../auth/services/role/utils";
import { pluginSettingsSecrets } from "../plugins/settings-service";

import { keepDeclaredFacts } from "./activity-types";
import { storedAttribution, type ActorAttribution } from "./attribution";
import { isAuditReason } from "./audit-reasons";
import { CORE_DOTTED_AUDIT_KINDS } from "./core-dotted-kinds";
import {
  erasureNeedsLock,
  insertErasureAware,
  type ErasureAwareDb,
  type ErasureAwareInsert,
  type ErasureAwareOutcome,
} from "./erasure-aware-insert";
import { runLockedWrite } from "./person-write";
import {
  holdsDeletionLock,
  principalDigestTablesOf,
  readPrincipalDigests,
  type PrincipalDigestDb,
  type PrincipalDigestTables,
} from "./principal-digest";
import {
  AUDIT_METADATA_KEYS,
  isSecurityKind,
  securityKindDeclaration,
  type SecurityKind,
} from "./security-kinds";

/**
 * A kind of row core writes to the security log. Declared, with its Type, its
 * label and the facts its rows may carry, in `security-kinds.ts`; this name is
 * kept for every caller that already imports it from here.
 */
export type AuditEventKind = SecurityKind;

/**
 * Whether a retained value is one this package controls.
 *
 * Allowlisting the KEY is not enough for any of them. `reason` is chosen by an
 * application-supplied `AuthStrategy`; `originalCode` and `legacyCode` are
 * copied from an error's own `code`, and that is `NextlyErrorCodeLike` — any
 * string, so a plugin's error names whatever it likes. Either way the value
 * would land on a row with no actor, which no later deletion can find.
 *
 * A value outside its vocabulary is dropped rather than stored. It still
 * reaches the logger through `logContext`; what it does not do is enter a
 * retained trail nothing can associate with a subject.
 */
function isRetainableValue(
  key: (typeof AUDIT_METADATA_KEYS)[number],
  value: unknown
): boolean {
  if (key === "reason") return isAuditReason(value);
  // Strategy names come from application and plugin code, so there is no list
  // to check against. The SHAPE is bounded instead: a short, lowercase
  // identifier cannot carry an address, a message or anything else that would
  // put a person on a row nothing can later find.
  if (key === "strategy") return isStrategyName(value);
  return isCanonicalErrorCode(value);
}

/** The shape a strategy name must have to be retained on an audit row. */
const STRATEGY_NAME_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

/** Whether a value is a strategy name rather than free text wearing the key. */
export function isStrategyName(value: unknown): value is string {
  return typeof value === "string" && STRATEGY_NAME_PATTERN.test(value);
}

/**
 * Whether a value names a code the canonical status table defines.
 *
 * Own properties only. `in` walks the prototype chain, so `constructor`,
 * `toString` and `__proto__` would pass a membership test they are not members
 * of — and the value being tested is chosen by whoever threw the error.
 */
function isCanonicalErrorCode(value: unknown): boolean {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(NEXTLY_ERROR_STATUS, value)
  );
}

/**
 * Copy the allowlisted diagnostic keys out of an error's context.
 *
 * Callers pass the whole `logContext`; anything not listed is dropped rather
 * than stored, so a new key added for logging cannot silently become a new
 * field in the audit trail.
 */
export function projectAuditMetadata(
  context: Record<string, unknown> | undefined
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  if (!context) return projected;
  for (const key of AUDIT_METADATA_KEYS) {
    // Reading the key can itself throw: `logContext` is written by application
    // code, which may expose a getter or a Proxy trap. This runs inside the
    // auth handlers' catch blocks, so an escaping exception costs the caller
    // both the typed error response and the audit row — a key that cannot be
    // read is simply not retained.
    let value: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(context, key)) continue;
      value = context[key];
    } catch {
      continue;
    }
    if (!isRetainableValue(key, value)) continue;
    projected[key] = value;
  }
  return projected;
}

/**
 * Build the metadata of a recorded failure from the error that caused it.
 *
 * The three handlers that record one — login, challenge resolution, initial
 * password — assembled this themselves and so could disagree; the code in
 * particular was stored unchecked while the context beside it was projected.
 * Deciding it once means a value cannot reach the row by a route that forgot
 * to ask.
 *
 * A code the canonical table does not define is reported as an internal
 * failure, which is the status `NextlyError` already resolves such a code to.
 */
/**
 * Report the detail a failure carried but the trail does not retain.
 *
 * Two things the shape of this has to defend against, because `logContext` is
 * an open channel an application hook writes:
 *
 * Its keys are nested rather than spread. Spreading let a hook supply `kind`,
 * `requestId` or `code` and overwrite the classification and correlation this
 * adds — so a failure could be made unsearchable as an auth failure, or
 * attributed to a request that never happened.
 *
 * And it cannot throw. This runs inside the auth handlers' catch blocks, and
 * the default logger serialises with `JSON.stringify`, which throws on a
 * BigInt or a cycle. A second exception there escapes the handler, so the
 * caller gets neither the typed error response nor the audit row — a diagnostic
 * aid taking down the request it exists to explain.
 */
function reportWithheldDetail(err: NextlyError, requestId?: string): void {
  // Read once and reused. Two reads of an accessor-backed property can answer
  // differently, so one that passes `instanceof Error` and then returns
  // undefined would throw on `.message` — inside this try, discarding the whole
  // report including the context and message that were perfectly readable.
  const cause = read(() => err.cause);
  // `.message` is a read of application-supplied state too — an Error subclass
  // can back it with an accessor, so passing `instanceof Error` says nothing
  // about whether reading it is safe.
  const causeMessage =
    cause instanceof Error ? read(() => cause.message) : undefined;
  try {
    getNextlyLogger().warn({
      kind: "auth-failed",
      requestId,
      code: read(() => err.code),
      context: read(() => err.logContext),
      // The operator-only message. The row never keeps it, so this is the only
      // place it is readable, and an error may carry nothing else.
      logMessage: read(() => err.logMessage),
      cause: causeMessage,
    });
  } catch {
    /* an unserialisable context is not a reason to fail the request */
  }
}

/**
 * Report a failure that is not a `NextlyError`.
 *
 * Nothing about it survives into the row beyond `INTERNAL_ERROR`, and the auth
 * handlers do no other logging, so this is the only record that the failure had
 * a shape at all. Non-throwing for the same reason as the typed report: it runs
 * inside a catch block whose contract is that it never fails the request.
 */
function reportUntypedFailure(err: unknown, requestId?: string): void {
  try {
    getNextlyLogger().warn({
      kind: "auth-failed",
      requestId,
      code: "INTERNAL_ERROR",
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  } catch {
    /* an unserialisable failure is not a reason to fail the request */
  }
}

/**
 * Read a property of an application-supplied error without letting it throw.
 *
 * These errors are constructed by plugins, so any field may be accessor-backed
 * or proxied. Every read of one happens through here, because a read that
 * escapes takes down the request: this runs inside the auth handlers' catch
 * blocks, where an exception costs the caller the typed response and the audit
 * row alike. A property that cannot be read is simply absent.
 */
function read<T>(get: () => T): T | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}

export function auditFailureMetadata(
  err: unknown,
  requestId?: string
): Record<string, unknown> {
  // An untyped failure is the case with the LEAST in the row and the most in
  // the error: a plugin hook throwing an ordinary Error records nothing but
  // INTERNAL_ERROR, so the message and stack reach the operator here or are
  // lost entirely.
  if (!NextlyError.is(err)) {
    reportUntypedFailure(err, requestId);
    return { code: "INTERNAL_ERROR" };
  }

  // Reported here rather than by each caller, for the same reason the metadata
  // is built here: the two halves are one contract — free text and identifiers
  // go to the operator log, core-controlled values go to the retained trail —
  // and a caller that projects without reporting silently discards the only
  // actionable detail a failure carried. Keeping both in one place is what
  // stops them diverging per handler.
  // Reported whenever anything is withheld, which includes a code the trail
  // will not keep: a plugin naming its own code and carrying no context would
  // otherwise leave INTERNAL_ERROR as the only trace of a failure it alone can
  // explain.
  // Reported whenever anything the error carried does not reach the row: a
  // context that is projected away, a code that is replaced, or a cause the row
  // has nowhere to put. A canonical code with no context still has a cause
  // worth reading, and this is the only place it would be read from.
  // Read once. `code` can be accessor-backed on an application-supplied error,
  // so validating one read and storing another would let a value that failed
  // the check be the one that lands on the row.
  const code: unknown = read(() => err.code);
  const codeIsOurs = isCanonicalErrorCode(code);
  // Every read of an application-supplied error is guarded, the ones in this
  // CONDITION included. An accessor that throws here would escape ahead of the
  // report's own guard, and this runs inside the auth handlers' catch blocks —
  // so the caller would lose both the typed response and the audit row to a
  // check about whether to write a log line.
  const carriesDetail =
    read(() => err.logContext) !== undefined ||
    !codeIsOurs ||
    read(() => err.cause) !== undefined ||
    read(() => err.logMessage) !== undefined;
  if (carriesDetail) reportWithheldDetail(err, requestId);

  return {
    code: codeIsOurs ? code : "INTERNAL_ERROR",
    ...projectAuditMetadata(read(() => err.logContext)),
  };
}

/**
 * Which kind of caller acted, as an audit row records it: a staff user, an
 * API key, core itself, nobody identified, or a plugin's kind of signed-in
 * person (`<plugin>:<name>`, which no other value can be, as it alone holds a
 * colon).
 *
 * Four more name the machinery that acts on its own: an `automation` (a job
 * or a schedule, for the person who set it up), a `release` (a scheduled
 * publish), a `plugin` acting for itself, and a `deployment`. `system` is
 * read as `core` is. How a reader words each is `actor-kinds.ts`.
 */
export type AuditActorKind =
  | "staff"
  | "apiKey"
  | "core"
  | "system"
  | "anonymous"
  | "automation"
  | "release"
  | "plugin"
  | "deployment"
  | `${string}:${string}`;

/** The kind of caller a request actor is, as an audit row records it. */
export function auditActorKindOf(actor: RequestActor): AuditActorKind {
  switch (actor.type) {
    case "user":
      return "staff";
    case "apiKey":
      return "apiKey";
    case "system":
      return "core";
    case "principal":
      // Always carried by a `principal` actor; one without names nobody.
      return actor.principal
        ? (actor.principal.kind as AuditActorKind)
        : "anonymous";
  }
}

export interface AuditEvent {
  kind: AuditEventKind;
  /**
   * Which kind of caller acted. Defaults from the parties named: the
   * person's kind for `actorPrincipal`, `staff` for `actorUserId`, and
   * `anonymous` for neither.
   */
  actorKind?: AuditActorKind;
  /** The user performing the action; null when unauthenticated (failed login, failed CSRF). */
  actorUserId?: string | null;
  /** The user being acted on; null when not account-scoped. */
  targetUserId?: string | null;
  /**
   * A plugin-defined person performing the action. Never in `actorUserId`:
   * a person's id there would be read as a staff user's.
   */
  actorPrincipal?: PrincipalRef | null;
  /** A plugin-defined person acted on. Never in `targetUserId`. */
  targetPrincipal?: PrincipalRef | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** JSON-serialisable details. Goes into the dialect's JSON column. */
  metadata?: Record<string, unknown>;
  /**
   * Who stands behind the actor: an agent acting for them, the door, the
   * credential by id, an approval, a grant, an undo or a deployment. Stored
   * in the row's attribution columns; the actor stays the person.
   */
  attribution?: ActorAttribution;
}

/** How one row is written, as opposed to what it records. */
export interface AuditWriteOptions {
  /**
   * The transaction of the change the row records: the adapter's transaction
   * context, or a Drizzle handle on it. The row is then written inside it,
   * whoever the actor, so it commits with the change and a change rolled
   * back leaves no row. A row that cannot be stored is undone alone and the
   * change goes on; a failure that ended the transaction itself escapes
   * `write`. A strict row handed the context takes the context's own
   * savepoint, or none where the server takes none. Without one, a row is
   * written as it always was: a sign-in that fails keeps its row although its
   * request fails.
   */
  tx?: unknown;
  /**
   * Let a row that cannot be stored fail the write rather than be logged and
   * absorbed, for a caller whose own record of the change must not outlive a
   * missing row: written with `tx`, the failure rolls back the caller's
   * transaction with it, so the caller can try again later. Also refuses a
   * write with nowhere to go (no adapter dialect, no `audit_log` table in the
   * schema bundle), which is otherwise skipped with a warning.
   */
  strict?: boolean;
}

export interface AuditLogWriter {
  write(event: AuditEvent, options?: AuditWriteOptions): Promise<void>;
}

/**
 * No-op writer used when the DI container is not yet initialised or
 * when the adapter is unavailable. Lets handlers call the writer
 * unconditionally without nil-checking.
 */
export const NULL_AUDIT_LOG_WRITER: AuditLogWriter = {
  async write() {
    /* drop on the floor */
  },
};

/**
 * Build a writer that persists events through the DI-provided database
 * adapter. The factory captures `getService` so the writer resolves
 * the adapter lazily on each write — handlers can be constructed before
 * the DI container finishes initialising.
 */
/**
 * The dialect of the adapter a write is going through.
 *
 * Every Drizzle adapter declares `dialect` directly; `getCapabilities()` is
 * consulted only as a secondary source for adapters that predate it. Returns
 * undefined rather than guessing, because the caller must not fall back to the
 * environment: that is the coupling this exists to remove.
 */
/** The dialects a row can be built for; anything else is not one we support. */
const SUPPORTED_DIALECTS: readonly SupportedDialect[] = [
  "postgresql",
  "mysql",
  "sqlite",
];

function isSupportedDialect(value: unknown): value is SupportedDialect {
  return (
    typeof value === "string" &&
    (SUPPORTED_DIALECTS as readonly string[]).includes(value)
  );
}

export function adapterDialect(adapter: unknown): SupportedDialect | undefined {
  const candidate = adapter as {
    dialect?: unknown;
    getCapabilities?: () => { dialect?: unknown } | undefined;
  };
  // Narrowed against the supported set rather than accepted as any string: the
  // row shape and the erasure decision are both chosen from this, so a value
  // that is merely string-typed would pick a branch by accident.
  if (isSupportedDialect(candidate?.dialect)) return candidate.dialect;
  const fromCapabilities = candidate?.getCapabilities?.()?.dialect;
  return isSupportedDialect(fromCapabilities) ? fromCapabilities : undefined;
}

/**
 * The server facts the erasure lock depends on. The adapter reports whether
 * its server takes a shared row lock; one that does not say is left unknown,
 * and gets the lock every server accepts.
 */
export function rowLockServer(
  adapter: unknown,
  dialect: SupportedDialect
): RowLockServer {
  const capabilities = (
    adapter as { getCapabilities?: () => { sharedRowLock?: boolean } }
  ).getCapabilities?.();
  return { dialect, sharedRowLock: capabilities?.sharedRowLock };
}

/**
 * Encode `metadata` for whichever column type this dialect uses.
 *
 * The column is `jsonb` on PostgreSQL and `json` on MySQL, where the driver
 * serialises an object itself and handing it a pre-encoded string would store
 * a JSON string rather than an object. On SQLite it is plain `text`, which
 * cannot bind an object at all — the insert fails, and because the writer
 * swallows its own failures the loss is silent.
 *
 * Decided from the column rather than a dialect string so the two stay in step
 * if either schema changes.
 */
function encodeMetadata(
  table: unknown,
  metadata: Record<string, unknown> | undefined
): unknown {
  if (metadata === undefined) return null;
  const column = (
    getColumns(table as Parameters<typeof getColumns>[0]) as Record<
      string,
      { dataType?: string } | undefined
    >
  ).metadata;
  return column?.dataType === "string" ? JSON.stringify(metadata) : metadata;
}

/**
 * Offer a retention pass after an auth event is recorded.
 *
 * Isolated from the write's own error handling on purpose. Resolving a service
 * that an installation never registered is not a failed write, and letting it
 * reach the writer's catch would report a row that was stored perfectly well as
 * having failed.
 *
 * A small budget, because a user is waiting on the login this hangs off. The
 * drain spends the configured one, where nothing is.
 */
async function offerRetentionPass(
  getService: (name: string) => unknown
): Promise<void> {
  try {
    const runner = getService(RETENTION_RUNNER_SERVICE);
    if (!offersRetention(runner)) return;
    await runner.maybeRun(WRITE_PATH_BATCHES);
  } catch {
    /* no runner registered, or nothing configured to prune */
  }
}

/** The service name the DI container registers a retention runner under. */
const RETENTION_RUNNER_SERVICE = "retentionRunner";

/** Batches a pass offered from a request path may take. */
const WRITE_PATH_BATCHES = 1;

/**
 * Whether a resolved service can run a retention pass.
 *
 * A structural check rather than a cast: the container is keyed by string, so
 * the compiler cannot know what a name resolves to, and asserting a shape that
 * was never verified would turn a rename into a runtime failure inside a catch
 * that hides it.
 */
function offersRetention(
  value: unknown
): value is { maybeRun(maxBatches?: number): Promise<void> } {
  return (
    typeof (value as { maybeRun?: unknown } | undefined)?.maybeRun ===
    "function"
  );
}

/**
 * The audit row for an event, split into what erasure does and does not touch.
 *
 * The address and the client NAME the person, so they are decided by the
 * write rather than stored unconditionally. An attributed event that resolves
 * its actor before a deletion but lands after both that deletion and its
 * post-commit sweep would otherwise keep the deleted person's identifiers
 * permanently — the account they belong to no longer exists for any later
 * erasure to key on. Unattributed events (a failed sign-in for an address
 * owning no account) name nobody and are stored as they are.
 *
 * A PLUGIN's metadata is decided too, on the actor AND the target, as
 * deletion clears it for either. Core's projection keeps only values this
 * package controls, but a plugin row carries what the plugin chose within its
 * declared keys — an email, a provider subject — which deletion clears and a
 * write racing it must not put back. The address and the client stay the
 * actor's alone. A plugin's kind always carries its `<slug>.` prefix, and the
 * only core kinds containing a dot are those `CORE_DOTTED_AUDIT_KINDS` names,
 * which no plugin may declare.
 */
function auditRowInput(
  event: AuditEvent,
  table: unknown,
  usersTable: unknown
): ErasureAwareInsert {
  const metadata = encodeMetadata(table, storedFacts(event));
  const pluginRow = isPluginKind(event.kind);
  const actorUserId = event.actorUserId ?? null;
  const targetUserId = event.targetUserId ?? null;
  const actorPrincipal = event.actorPrincipal ?? NO_PERSON;
  const targetPrincipal = event.targetPrincipal ?? NO_PERSON;
  return {
    table: table as ErasureAwareInsert["table"],
    users: usersTable as ErasureAwareInsert["users"],
    row: {
      id: randomUUID(),
      kind: event.kind,
      actorKind: actorKindOf(event),
      actorUserId,
      targetUserId,
      // The person's own columns, apart from the staff ones, so a person is
      // never read as a staff user, nor one who is not as an erased account.
      actorPrincipalKind: actorPrincipal.kind,
      actorPrincipalId: actorPrincipal.id,
      targetPrincipalKind: targetPrincipal.kind,
      targetPrincipalId: targetPrincipal.id,
      ...(pluginRow ? {} : { metadata }),
      createdAt: new Date(),
      // Never erased: the person an agent acted for is the actor above, so
      // their erasure runs through the actor's columns, and what remains
      // here names software, doors and ids.
      ...storedAttribution(event.attribution, "audit", {
        actorIsPerson: actorUserId !== null || event.actorPrincipal != null,
      }),
    },
    identity: {
      ipAddress: event.ipAddress ?? null,
      userAgent: event.userAgent ?? null,
    },
    ...(pluginRow ? { namesEitherParty: { metadata } } : {}),
    actorUserId,
    targetUserId,
  };
}

/**
 * The metadata a row keeps. A core row keeps the facts its kind declares,
 * the rest dropped and reported, naming the kind. A plugin's row is kept as
 * given: it was held to the plugin's own declaration before it reached the
 * writer (`projectPluginAuditEvent`). A kind core does not declare, which
 * only a caller past the types can pass, keeps no facts at all.
 */
function storedFacts(event: AuditEvent): Record<string, unknown> | undefined {
  if (isPluginKind(event.kind)) return event.metadata;
  const kind: unknown = event.kind;
  const facts = isSecurityKind(kind) ? securityKindDeclaration(kind).facts : [];
  return keepDeclaredFacts(event.metadata, facts, {
    trail: "audit",
    kind: String(kind),
  });
}

/**
 * Whether `kind` is a plugin's: it carries a `<slug>.` prefix and is not one
 * of the few core kinds that contain a dot.
 */
function isPluginKind(kind: string): boolean {
  return kind.includes(".") && !CORE_DOTTED_AUDIT_KINDS.has(kind);
}

/** The person columns of a row that names no person in a role. */
const NO_PERSON = { kind: null, id: null } as const;

/** The kind of caller recorded on a row: as given, or from its parties. */
function actorKindOf(event: AuditEvent): AuditActorKind {
  if (event.actorPrincipal) return event.actorPrincipal.kind as AuditActorKind;
  if (event.actorKind) return event.actorKind;
  return event.actorUserId ? "staff" : "anonymous";
}

/**
 * Say that a plugin row was stored without its metadata because its target
 * names no account.
 *
 * Stored that way on purpose: a target deleted before the write and one that
 * never existed look the same, and neither may keep data about them. But a
 * plugin passing an identifier that is not a user id — a provider subject, an
 * email — loses its metadata on every write, so the operator is told. The
 * metadata values stay out of the log, as they stay out of the row.
 *
 * So does the target itself: in exactly the misuse this warning exists for it
 * is an email, which the row was stored without metadata to avoid keeping.
 * The warning says only how long it is and whether it has a user id's shape
 * (a UUID), which tells a deleted account from an identifier that was never
 * one. Not a hash either: an email is guessable enough that its hash names it.
 */
function reportTargetAbsent(event: AuditEvent): void {
  if (Object.keys(event.metadata ?? {}).length === 0) return;
  const target = event.targetUserId ?? "";
  getNextlyLogger().warn({
    kind: "plugin-audit-metadata-dropped",
    eventKind: event.kind,
    reason: "target-account-absent",
    targetLength: target.length,
    targetIsUserIdShaped: isValidUUID(target),
  });
}

/**
 * Write a row naming a plugin-defined person: read under the shared
 * deleted-people lock whether each person it names was reported deleted, and
 * write the row already erased for one who was, naming them by digest.
 */
async function writeNamingPerson(
  db: ErasureAwareDb & PrincipalDigestDb,
  server: RowLockServer,
  tables: PrincipalDigestTables,
  event: AuditEvent,
  input: ErasureAwareInsert,
  secrets: readonly string[]
): Promise<ErasureAwareOutcome> {
  const digests = await readPrincipalDigests(
    db,
    server,
    tables,
    "shared",
    secrets
  );
  const { actorPrincipal, targetPrincipal } = event;
  const actorGone = actorPrincipal
    ? await digests.isDeleted(actorPrincipal)
    : false;
  const targetGone = targetPrincipal
    ? await digests.isDeleted(targetPrincipal)
    : false;
  return insertErasureAware(db, server, {
    ...input,
    row: {
      ...input.row,
      // A deleted person is named by digest only: no table keeps their id.
      ...(actorGone && actorPrincipal
        ? { actorPrincipalId: digests.digest(actorPrincipal) }
        : {}),
      ...(targetGone && targetPrincipal
        ? { targetPrincipalId: digests.digest(targetPrincipal) }
        : {}),
    },
    reportedGone: { actor: actorGone, target: targetGone },
  });
}

/** What a writer reads besides the container. */
export interface AuditLogWriterOptions {
  /**
   * The install's secrets, current first, that seal the key naming deleted
   * people. Defaults to `NEXTLY_SECRET` and `NEXTLY_SECRET_PREVIOUS`.
   */
  secrets?: () => readonly string[];
}

/** What a row is written through: the adapter, its dialect and its tables. */
interface AuditTarget {
  adapter: SerializingAdapter & { getDrizzle(): unknown };
  dialect: SupportedDialect;
  schema: ReturnType<typeof getDialectTables>;
  table: unknown;
  usersTable: unknown;
}

/**
 * The adapter, dialect and tables a row is written through, or undefined
 * when there is nothing to write it to.
 */
function auditTargetOf(
  adapter: unknown,
  event: AuditEvent
): AuditTarget | undefined {
  // Resolve tables from the adapter actually being written through, not
  // from the process-wide DB_DIALECT: env.ts caches that on first read,
  // so a process whose cache was populated by a different dialect would
  // build rows in the wrong shape for this connection.
  const dialect = adapterDialect(adapter);
  if (!dialect) {
    // Falling back to the environment here would restore exactly the
    // coupling above, and silently: the row would be built for whatever
    // dialect happened to be validated first and the insert would fail
    // inside the catch below. Skipping loudly is the lesser harm.
    getNextlyLogger().warn({
      kind: "audit-log-write-skipped",
      eventKind: event.kind,
      reason: "adapter did not report a dialect",
    });
    return undefined;
  }
  const schema = getDialectTables(dialect);
  const table = (schema as { auditLog?: unknown }).auditLog;
  // The accounts table the attribution is checked against. Absent on the
  // same older schema bundles that lack `auditLog`, and the erasure
  // decision cannot be made without it.
  const usersTable = (schema as { users?: unknown }).users;
  // Dialect tables may not include auditLog if the consumer is running
  // against an older schema bundle. Don't throw.
  if (!table || !usersTable) return undefined;
  return {
    adapter: adapter as AuditTarget["adapter"],
    dialect,
    schema,
    table,
    usersTable,
  };
}

/**
 * Write one row: in the caller's transaction `tx` when one is handed over,
 * otherwise in the transaction its decision needs (`runLockedWrite`).
 */
async function writeRow(
  target: AuditTarget,
  event: AuditEvent,
  tx: unknown,
  secrets: () => readonly string[],
  strict = false
): Promise<ErasureAwareOutcome> {
  const { adapter, dialect, schema, table, usersTable } = target;
  const input = auditRowInput(event, table, usersTable);
  const server = rowLockServer(adapter, dialect);
  const namesPerson = Boolean(event.actorPrincipal || event.targetPrincipal);
  const write = (executor: ErasureAwareDb) =>
    namesPerson
      ? writeNamingPerson(
          executor as ErasureAwareDb & PrincipalDigestDb,
          server,
          principalDigestTablesOf(schema),
          event,
          input,
          secrets()
        )
      : insertErasureAware(executor, server, input);
  const joinsCaller = tx !== undefined;
  // A strict row joined to the caller's transaction is written in it, on
  // PostgreSQL and MySQL alike, under the savepoint `writeStrictInCaller`
  // sets where the transaction takes one. A row naming a person is refused
  // first where it would leave its transaction. SQLite runs its writes one
  // at a time as it always does (`runLockedWrite`).
  if (joinsCaller && strict && dialect !== "sqlite") {
    return writeStrictInCaller(adapter, dialect, tx, namesPerson, write);
  }
  // Every other path writes through the Drizzle handle, whether the caller
  // gave that or the transaction context it belongs to.
  const handle = joinsCaller ? drizzleHandleOf(tx) : undefined;
  if (
    joinsCaller &&
    dialect === "mysql" &&
    savepointLandsInTransaction(adapter, handle)
  ) {
    return writeInSavepoint(handle, () => write(handle as ErasureAwareDb));
  }
  if (joinsCaller && namesPerson) {
    refuseRowLeavingItsTransaction(adapter, dialect, handle);
  }
  return runLockedWrite(
    adapter,
    joinsCaller ? handle : adapter.getDrizzle(),
    dialect,
    write,
    // A row joining the caller's transaction always takes the transaction
    // path, which is what joins it, as a savepoint on PostgreSQL and SQLite:
    // a row naming no account would otherwise go straight to the pool, on a
    // connection of its own, and outlive the change's rollback.
    { namesPerson, needsLock: joinsCaller || erasureNeedsLock(input) },
    "audit write"
  );
}

/**
 * Write a strict row in the caller's transaction `tx`, refusing first a row
 * naming a person that would leave its transaction.
 *
 * In a savepoint, so a row the writer then absorbs (a log behind the code,
 * `refusesChange`) is undone alone and the change goes on: on PostgreSQL a
 * failed insert would otherwise end the whole transaction. Handed the
 * adapter's transaction context, the row takes the context's own savepoint
 * where the server takes them, and none where it does not (TiDB,
 * `takesSavepoints`), where a failed insert undoes only itself. Handed a
 * Drizzle handle alone, the savepoint is set through it.
 */
function writeStrictInCaller<R>(
  adapter: unknown,
  dialect: SupportedDialect,
  tx: unknown,
  namesPerson: boolean,
  write: (executor: ErasureAwareDb) => Promise<R>
): Promise<R> {
  const handle = drizzleHandleOf(tx);
  if (namesPerson) refuseRowLeavingItsTransaction(adapter, dialect, handle);
  const run = () => write(handle as ErasureAwareDb);
  return handle === tx
    ? writeInSavepoint(handle, run)
    : writeInContextSavepoint(tx as SavepointHolder, run);
}

/**
 * Run `write` under a savepoint of the transaction context `context`, or
 * plainly where it takes none. Without one, a deadlock or a lock wait the
 * server gave up on may have ended the whole transaction, which no savepoint
 * can tell: such a failure is marked one the change cannot be kept through,
 * so nothing commits what is left of it.
 *
 * The one way a strict row joins its change's transaction context: a
 * security row here, and a person's activity row
 * (`recordSettingsActivityIn`), each under a savepoint named by `prefix`.
 */
export async function writeInContextSavepoint<R>(
  context: SavepointHolder,
  write: () => Promise<R>,
  prefix = "nextly_audit_row"
): Promise<R> {
  try {
    return await underSavepoint(context, write, prefix);
  } catch (error) {
    if (!takesSavepoints(context) && mysqlErrorIn(error, LOCK_ENDING_ERRNOS)) {
      throw markWriteIntegrityFailure(error);
    }
    throw error;
  }
}

/**
 * Refuse a row naming a person, joined to the caller's transaction `tx`,
 * while the calling flow is inside a plugin transaction that holds the
 * deleted-people lock and `tx` is not that transaction. Such a row is
 * written in the plugin's transaction, so as not to wait on the lock it
 * holds (`runLockedWrite`), and would then commit with the plugin's work
 * even when the change it records, in `tx`, rolls back. Nothing in Nextly
 * passes `tx` with a person named; the refusal keeps the row from ever
 * outliving its change. Escapes the writer, so the change fails.
 */
function refuseRowLeavingItsTransaction(
  adapter: unknown,
  dialect: SupportedDialect,
  tx: unknown
): void {
  if (dialect === "sqlite") return;
  const flow = pluginTransactionInFlow();
  if (flow === undefined || !holdsDeletionLock(flow)) return;
  if (runsOnOpenTransaction(adapter, tx)) return;
  throw escaping(
    NextlyError.internal({
      logContext: {
        reason: "audit-row-outside-its-transaction",
        message:
          "A security row naming a person was written with `tx` while the flow is in a plugin transaction holding the deleted-people lock, and `tx` is not that transaction. It would commit with the plugin's transaction, not the change.",
      },
    })
  );
}

/**
 * Whether a savepoint sent through `tx` lands in a transaction, so the row
 * can be written in a savepoint of its own (MySQL).
 *
 * Drizzle's own transaction handle ({@link isDrizzleTransaction}) always
 * runs inside the transaction it was opened for, on that transaction's one
 * connection, whether or not the adapter knows of it: one an outermost
 * transaction opened through a Drizzle handle gives its work, which the
 * adapter does not record, or one opened outside any of the adapter's
 * transactions. Any other handle does only when the adapter built it for
 * the transaction the calling flow has open ({@link runsOnOpenTransaction}).
 * A handle on the pool is neither: each statement sent through it could run
 * on a connection of its own.
 */
function savepointLandsInTransaction(adapter: unknown, tx: unknown): boolean {
  return isDrizzleTransaction(tx) || runsOnOpenTransaction(adapter, tx);
}

/**
 * Whether `tx` runs on the transaction the calling flow has open on
 * `adapter`. Only when the flow has one open: then either the adapter
 * built `tx` for it, which it records for the handles a joined part or a
 * transaction context is given (`runsOn`), or `tx` is Drizzle's own
 * transaction handle ({@link isDrizzleTransaction}), taken to be the one
 * the flow's outermost transaction gave its work, which the adapter does not
 * record. With no transaction open, or an adapter that cannot say, false.
 */
function runsOnOpenTransaction(adapter: unknown, tx: unknown): boolean {
  const inFlow = (
    adapter as {
      transactionInFlow?: () =>
        | { runsOn(executor: unknown): boolean }
        | undefined;
    }
  ).transactionInFlow;
  if (typeof inFlow !== "function") return false;
  const open = inFlow.call(adapter as object);
  if (open === undefined) return false;
  return open.runsOn(tx) || isDrizzleTransaction(tx);
}

/**
 * Whether `tx` is a Drizzle transaction handle rather than a database
 * handle. Drizzle gives `rollback()` to its transaction class alone, the
 * object a `transaction(work)` call hands `work`, and never to the database
 * handle a pool or a single connection is wrapped in: having it is what
 * makes a handle one that runs inside a transaction. Should an upgrade of
 * Drizzle drop it, a joined row on MySQL takes the flat path again and the
 * failed insert fails the whole change, which the MySQL integration test of
 * a security log behind the code catches.
 */
function isDrizzleTransaction(tx: unknown): boolean {
  return (
    typeof tx === "object" &&
    tx !== null &&
    typeof (tx as { rollback?: unknown }).rollback === "function"
  );
}

/**
 * Errors the writer lets escape: they ended the caller's transaction, so the
 * change it records cannot report success.
 */
const endsCallersTransaction = new WeakSet<object>();

/**
 * MySQL errors after which InnoDB has rolled back the whole transaction,
 * not only the failed statement, or the connection holding it is gone: a
 * deadlock (1213), the lock table full (1206), and the server gone or the
 * connection lost (2006, 2013). A lock wait that timed out (1205) is not
 * here: it undoes the whole transaction only where the server is set to,
 * and then the savepoint is gone too, which the rollback to it finds.
 */
const MYSQL_TRANSACTION_ENDING_ERRNOS: ReadonlySet<number> = new Set([
  1206, 1213, 2006, 2013,
]);

/** Driver codes for a connection that is gone. */
const CONNECTION_LOST_CODES: ReadonlySet<string> = new Set([
  "PROTOCOL_CONNECTION_LOST",
  "ECONNRESET",
  "EPIPE",
]);

/**
 * MySQL errors after which a transaction with no savepoint may be gone: a
 * deadlock (1213), and a lock wait that timed out (1205), which undoes the
 * whole transaction where the server is set to.
 */
const LOCK_ENDING_ERRNOS: ReadonlySet<number> = new Set([1205, 1213]);

/**
 * Whether `error`, or an error it was caused by, carries one of `errnos`, or
 * names a lost connection where `codes` are asked about too. Drizzle wraps
 * the driver's error, and the driver's carries the number.
 */
function mysqlErrorIn(
  error: unknown,
  errnos: ReadonlySet<number>,
  codes: ReadonlySet<string> = new Set()
): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const { errno, code, cause } = current as {
      errno?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (typeof errno === "number" && errnos.has(errno)) return true;
    if (typeof code === "string" && codes.has(code)) return true;
    current = cause;
  }
  return false;
}

/** Whether `error`, or an error it was caused by, ended its MySQL transaction. */
function endsMysqlTransaction(error: unknown): boolean {
  return mysqlErrorIn(
    error,
    MYSQL_TRANSACTION_ENDING_ERRNOS,
    CONNECTION_LOST_CODES
  );
}

/** `error`, marked to escape the writer (see {@link endsCallersTransaction}). */
function escaping(error: unknown): unknown {
  if (typeof error === "object" && error !== null) {
    endsCallersTransaction.add(error);
    return error;
  }
  const wrapped = NextlyError.internal({
    logContext: { reason: "audit-write-ended-transaction" },
  });
  endsCallersTransaction.add(wrapped);
  return wrapped;
}

/** The Drizzle surface a MySQL savepoint is set through. */
interface StatementDb {
  execute(query: SQL): Promise<unknown>;
}

/**
 * Run `write` in a savepoint of the caller's transaction `tx`, set through
 * `tx` itself: on MySQL for every joined row, and on PostgreSQL for a strict
 * one, whose failed insert would otherwise end the whole transaction.
 *
 * On MySQL a nested transaction joins flat, and any failure inside one fails
 * the whole change at its commit, so the row is written in a savepoint the
 * writer sets itself. A row that cannot be stored (a missing column, a
 * missing table) is rolled back to the savepoint, alone, and the change
 * commits without it, as PostgreSQL's savepoint and SQLite's already let
 * it. But a deadlock or a lost connection has already rolled the whole
 * transaction back, and so has anything after which the savepoint can no
 * longer be rolled back to: those escape the writer, so the change fails
 * rather than report success for work that is gone.
 */
async function writeInSavepoint<R>(
  tx: unknown,
  write: () => Promise<R>
): Promise<R> {
  const run = (query: SQL) => (tx as StatementDb).execute(query);
  const name = sql.identifier(`audit_row_${randomUUID().replaceAll("-", "")}`);
  try {
    await run(sql`SAVEPOINT ${name}`);
  } catch (error) {
    throw endsMysqlTransaction(error) ? escaping(error) : error;
  }
  let result: R;
  try {
    result = await write();
  } catch (error) {
    if (endsMysqlTransaction(error)) throw escaping(error);
    try {
      await run(sql`ROLLBACK TO SAVEPOINT ${name}`);
    } catch {
      throw escaping(error);
    }
    throw error;
  }
  try {
    await run(sql`RELEASE SAVEPOINT ${name}`);
  } catch (error) {
    throw escaping(error);
  }
  return result;
}

/** Whether `err` was marked to escape the writer ({@link escaping}). */
function escapesWriter(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && endsCallersTransaction.has(err)
  );
}

/**
 * Whether a row's failure refuses the change it records: any failure of a
 * strict write, but one. A security log behind the code, an install whose
 * `audit_log` lacks a column this code writes because `nextly migrate` has
 * not run yet, loses the row and keeps the change, as every writer's rows
 * do, so the upgrade window never stops people being given roles or keys
 * being revoked. Told by the one reading of a missing column
 * (`isMissingColumnError`), never by a message's wording.
 */
function refusesChange(err: unknown, options: AuditWriteOptions): boolean {
  return options.strict === true && strictRowRefusesChange(err);
}

/**
 * Whether a strict row's failure refuses the change it records: every
 * failure but a log behind the code (`isMissingColumnError`), which loses the
 * row and keeps the change. The one rule for every strict row, security and
 * activity alike (`recordSettingsActivityIn`).
 */
export function strictRowRefusesChange(err: unknown): boolean {
  return !isMissingColumnError(err);
}

/** Report a row that could not be written, which the change goes on without. */
function reportWriteFailure(event: AuditEvent, err: unknown): void {
  getNextlyLogger().warn({
    kind: "audit-log-write-failed",
    eventKind: event.kind,
    error: err instanceof Error ? err.message : String(err),
  });
}

export function buildAuditLogWriter(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getService: (name: string) => any,
  options: AuditLogWriterOptions = {}
): AuditLogWriter {
  const secrets = options.secrets ?? (() => pluginSettingsSecrets(env));
  return {
    async write(
      event: AuditEvent,
      options: AuditWriteOptions = {}
    ): Promise<void> {
      try {
        const target = auditTargetOf(getService("adapter"), event);
        if (!target) {
          if (options.strict) {
            throw NextlyError.internal({
              logContext: {
                reason: "audit-write-has-no-target",
                eventKind: event.kind,
              },
            });
          }
          return;
        }
        const outcome = await writeRow(
          target,
          event,
          options.tx,
          secrets,
          options.strict === true
        );
        if (outcome.targetAbsent) reportTargetAbsent(event);

        // Offer a retention pass, for the same reason content writes do: there
        // is no scheduler to hang one off. Every other trigger is a content
        // mutation, so an installation taking authentication traffic and no
        // content writes — an app whose editing happens elsewhere, or one
        // simply between edits — would never offer one at all, and this is the
        // table that grows with that traffic. The runner gates it, so the
        // common case is one comparison. Failures are absorbed there; a login
        // must not fail because housekeeping could not run.
        await offerRetentionPass(getService);
      } catch (err) {
        // The one failure that escapes: the caller's transaction is gone, or
        // what is left of it cannot be kept (a write-integrity failure). A
        // strict write lets every failure escape (`AuditWriteOptions.strict`)
        // but a log behind the code.
        if (
          escapesWriter(err) ||
          isWriteIntegrityFailure(err) ||
          refusesChange(err, options)
        ) {
          throw err;
        }
        reportWriteFailure(event, err);
      }
    },
  };
}
