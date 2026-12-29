/**
 * The AI apps this site knows, and how a client ID becomes one of them.
 *
 * Two ways in, and they differ on purpose in when the network is used:
 *
 * - {@link resolveClient} is for a signed-in person's request, the one step
 *   where an app is checked before consent. It may fetch the app's client
 *   metadata document, and so it takes the person: there is no way to call
 *   it for an anonymous request, which keeps "make this site fetch an
 *   address" from being something anyone can ask for.
 * - {@link knownClient} is for the steps after consent, exchanging a code and
 *   revoking a token, which an app makes on its own. It reads the table and
 *   never fetches.
 *
 * A document is kept in `mcp__apps` for as long as its server said, held
 * between 5 minutes and 24 hours, and fetched again only once that has
 * passed. A fetch that fails for a reason that may pass (a timeout, no
 * connection, a 5xx) lets a copy fetched within the last 7 days stand in; a
 * refusal (a redirect, another status, an address the fetcher would not
 * reach, an invalid document) never does, is never kept, and takes the copy
 * out of use until a fetch succeeds again.
 *
 * Fetches are limited before they are made: one a minute per client, and per
 * person and for the whole site by {@link CLIENT_DOCUMENT_LIMIT_RULES}. A
 * fetch the limits refuse is answered as one that failed for a while.
 *
 * @module oauth/registry
 */
import { createHash } from "node:crypto";

import type { LimitRule, PluginContext } from "@nextlyhq/plugin-sdk";
import { and, eq, isNull } from "@nextlyhq/plugin-sdk/db";
import { isUniqueViolation, type InferRow } from "@nextlyhq/plugin-sdk/schema";

import { apps } from "../schema/tables";

import { readClientId, type ClientIdRefusal } from "./client-id";
import {
  fetchClientDocument,
  type ClientDocumentFetcher,
  type DocumentFetchFailure,
} from "./document-fetch";

/** How an app came to be known. */
export type AppKind = "metadata-document" | "by-hand";

/** An app the site knows, as consent and the later steps read it. */
export interface KnownApp {
  readonly id: string;
  readonly kind: AppKind;
  readonly clientId: string;
  /** Given by the app, or by whoever added it by hand: never verified. */
  readonly name: string;
  /** Who published its details: the client ID's hostname, or null when added by hand. */
  readonly host: string | null;
  readonly redirectUris: readonly string[];
  /**
   * The SHA-256 of what consent shows from the app's document (its name and
   * return addresses), or null for an app added by hand, whose details never
   * change. A person's answer names the one they were shown, and the
   * connection records it, so details that changed are never agreed to
   * unseen.
   */
  readonly detailsHash: string | null;
}

/** A condition a read or write is narrowed by. */
type Condition = ReturnType<typeof eq>;

/** Every one of `conditions`, as one condition. */
export function allOf(first: Condition, ...rest: Condition[]): Condition {
  return and(first, ...rest) ?? first;
}

/** The SHA-256 of a client ID as 64 hex digits: the key its row is found by. */
export function clientKeyOf(clientId: string): string {
  return createHash("sha256").update(clientId, "utf8").digest("hex");
}

/**
 * A stored redirect list, read back as written. A stored value that is not a
 * JSON list of strings, which nothing here writes, reads as no addresses, so
 * the app can return nowhere.
 */
export function storedRedirectUris(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) && parsed.every(uri => typeof uri === "string")
      ? parsed
      : [];
  } catch {
    return [];
  }
}

/** A row as the app it describes. */
function knownAppOf(row: {
  id: string;
  kind: string;
  clientId: string;
  name: string;
  host: string | null;
  redirectUris: string;
  metadataHash: string | null;
}): KnownApp {
  return {
    id: row.id,
    kind: row.kind === "by-hand" ? "by-hand" : "metadata-document",
    clientId: row.clientId,
    name: row.name,
    host: row.host,
    redirectUris: storedRedirectUris(row.redirectUris),
    detailsHash: row.metadataHash,
  };
}

/** The row for `clientId`, removed or not: the client key is never reused. */
function rowOf(db: PluginContext["db"], clientId: string) {
  const table = db.table(apps);
  return db
    .select(apps)
    .where(eq(table.clientKey, clientKeyOf(clientId)))
    .first();
}

/** The live row for `clientId`: not removed. */
function liveRow(db: PluginContext["db"], clientId: string) {
  const table = db.table(apps);
  return db
    .select(apps)
    .where(
      allOf(eq(table.clientKey, clientKeyOf(clientId)), isNull(table.removedAt))
    )
    .first();
}

/**
 * The app `clientId` names, from the table alone: for the steps that run
 * after consent, which never fetch. Null for an ID the site does not know,
 * or one whose app was removed.
 */
export async function knownClient(
  db: PluginContext["db"],
  clientId: string
): Promise<KnownApp | null> {
  const row = await liveRow(db, clientId);
  return row === null ? null : knownAppOf(row);
}

/**
 * Write on the live row of `clientId` that a person connects the app now. Ask
 * {@link knownClient} after it, rather than read from this whether the row was
 * there: MySQL may count a row that already held the value as not changed.
 */
export async function noteConnected(
  db: PluginContext["db"],
  clientId: string
): Promise<void> {
  const table = db.table(apps);
  await db
    .update(apps, { lastConnectedAt: new Date() })
    .where(
      allOf(eq(table.clientKey, clientKeyOf(clientId)), isNull(table.removedAt))
    );
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a document fetched before may stand in while a new fetch fails for a while. */
export const DOCUMENT_STALE_LIMIT_MS: number = 7 * DAY;

/** The limit rules a document fetch reserves on, by name. */
const RULES = {
  /** One live fetch a minute for each client ID. */
  perClient: "client-document",
  /** Per signed-in person. */
  perPerson: "client-documents-per-person",
  /** For the whole site. */
  perSite: "client-documents-per-site",
} as const;

/**
 * The limit rules, as `contributes.limits` declares them. A person connecting
 * apps fetches a document or two; these bound what a person, or everyone at
 * once, can make the site fetch.
 */
export const CLIENT_DOCUMENT_LIMIT_RULES: Record<string, LimitRule> = {
  [RULES.perClient]: { type: "window", windows: [{ max: 1, perMs: MINUTE }] },
  [RULES.perPerson]: {
    type: "window",
    windows: [
      { max: 10, perMs: MINUTE },
      { max: 60, perMs: HOUR },
    ],
  },
  [RULES.perSite]: {
    type: "window",
    windows: [
      { max: 30, perMs: MINUTE },
      { max: 300, perMs: HOUR },
    ],
  },
};

/** The one key every fetch counts under for the whole site. */
const SITE_KEY = "site";

/** What {@link resolveClient} needs. */
export interface ClientResolverDeps {
  readonly ctx: Pick<PluginContext, "db" | "dialect" | "limits">;
  /** Fetches documents; core's outbound helper in production. */
  readonly fetchDocument: ClientDocumentFetcher;
  /** This site's own hostnames (`site-hosts.ts`). */
  readonly siteHosts: ReadonlySet<string>;
  readonly now?: () => Date;
  /** How long to wait for a copy another request is fetching; 3 seconds when left out. */
  readonly waitForCopyMs?: number;
}

/** Why a client was not resolved. */
export type ClientRefusal =
  | { readonly temporary: false; readonly reason: ClientIdRefusal | "unknown" }
  | {
      readonly temporary: true;
      readonly reason: "limited";
      /** When a fetch would be admitted, in milliseconds; absent when the limits could not be asked. */
      readonly retryAfterMs?: number;
    }
  | DocumentFetchFailure;

/** Where a resolved app's details came from. */
export type ResolvedFrom =
  /** An app added by hand. */
  | "by-hand"
  /** The document as kept, within the time its server allowed. */
  | "kept"
  /** The document, fetched now. */
  | "fetched"
  /** The document as kept past that time, because a fetch now failed for a while. */
  | "kept-past-expiry";

/** What resolving a client ID came to. */
export type ResolvedClient =
  | {
      readonly ok: true;
      readonly app: KnownApp;
      readonly from: ResolvedFrom;
      /** Whether a fetch now found its details changed from the copy kept. */
      readonly detailsChanged: boolean;
    }
  | ({ readonly ok: false } & ClientRefusal);

/**
 * Resolve `clientId` for a request `person` made while signed in.
 *
 * An app added by hand is looked up and nothing is fetched. A document
 * address is checked as text first (`client-id.ts`), refusing one on this
 * site, and only then looked up, and fetched when no copy is current.
 */
export async function resolveClient(
  deps: ClientResolverDeps,
  clientId: string,
  person: { readonly userId: string }
): Promise<ResolvedClient> {
  const read = readClientId(clientId, deps.siteHosts);
  if (read.kind === "refused") {
    return { ok: false, temporary: false, reason: read.reason };
  }

  const row = await rowOf(deps.ctx.db, clientId);
  // A removed app signs nobody in, and its document is not fetched again.
  if (row !== null && row.removedAt !== null) {
    return { ok: false, temporary: false, reason: "unknown" };
  }
  if (read.kind === "by-hand") {
    return row !== null && row.kind === "by-hand"
      ? resolved(row, "by-hand")
      : { ok: false, temporary: false, reason: "unknown" };
  }
  // A document address never names an app added by hand; a row of that kind
  // under its key is not this app.
  const kept = row !== null && row.kind === "metadata-document" ? row : null;

  const now = (deps.now ?? (() => new Date()))();
  if (kept !== null && isAfter(kept.metadataExpiresAt, now)) {
    return resolved(kept, "kept");
  }
  return refreshDocument(
    deps,
    { clientId, host: read.host },
    kept,
    now,
    person
  );
}

/** A stored row of `mcp__apps`. */
type AppRow = InferRow<typeof apps>;

/** A resolved app, from a row, where its details came from as given. */
function resolved(row: AppRow, from: ResolvedFrom): ResolvedClient {
  return { ok: true, app: knownAppOf(row), from, detailsChanged: false };
}

/**
 * What a failure to fetch answers: the kept copy, when the failure may pass
 * and the copy was fetched within the stale limit, otherwise the failure.
 */
function standIn(
  kept: AppRow | null,
  now: Date,
  failure: ClientRefusal
): ResolvedClient {
  const fetchedAt = kept?.metadataFetchedAt;
  return failure.temporary &&
    kept !== null &&
    fetchedAt instanceof Date &&
    now.getTime() - fetchedAt.getTime() < DOCUMENT_STALE_LIMIT_MS
    ? resolved(kept, "kept-past-expiry")
    : { ok: false, ...failure };
}

/**
 * Fetch a document no current copy answers for, within the limits, and keep
 * what it says.
 */
async function refreshDocument(
  deps: ClientResolverDeps,
  document: { readonly clientId: string; readonly host: string },
  kept: AppRow | null,
  now: Date,
  person: { readonly userId: string }
): Promise<ResolvedClient> {
  const { clientId } = document;
  const clientKey = clientKeyOf(clientId);
  const admitted = await reserveFetch(
    deps.ctx.limits,
    clientKey,
    person.userId
  );
  if (admitted !== true) {
    const standing = standIn(kept, now, admitted);
    if (standing.ok) return standing;
    return (await copyKeptMeanwhile(deps, clientId, admitted)) ?? standing;
  }

  const fetched = await fetchClientDocument(deps.fetchDocument, clientId);
  if (!fetched.ok) {
    // A refusal ends what the kept copy may do: it stands in for no later
    // request, a retry the limits turn away included, until a fetch succeeds.
    if (!fetched.failure.temporary && kept !== null) {
      await forgetKeptCopy(deps.ctx.db, kept.id);
    }
    return standIn(kept, now, fetched.failure);
  }

  const values = {
    name: fetched.document.name,
    host: document.host,
    redirectUris: JSON.stringify(fetched.document.redirectUris),
    metadataHash: fetched.document.hash,
    metadataFetchedAt: now,
    metadataExpiresAt: new Date(now.getTime() + fetched.lifetimeMs),
  };
  const id = await keepDocument(deps.ctx, kept?.id ?? null, {
    clientId,
    clientKey,
    createdAt: now,
    values,
  });
  // Removed while the document was being fetched: it stays removed.
  if (id === null) return { ok: false, temporary: false, reason: "unknown" };

  return {
    ok: true,
    app: {
      id,
      kind: "metadata-document",
      clientId,
      name: values.name,
      host: values.host,
      redirectUris: fetched.document.redirectUris,
      detailsHash: fetched.document.hash,
    },
    from: "fetched",
    detailsChanged:
      kept !== null && kept.metadataHash !== fetched.document.hash,
  };
}

/** How long a person waits for a copy that another request is fetching. */
const COPY_WAIT_MS = 3_000;
/** How long between two looks for it. */
const COPY_LOOK_MS = 200;

/**
 * The copy of `clientId` another request keeps while this one waits, or
 * undefined when none comes in time. Two people who connect the same new app
 * at once ask for one document, and the limit admits one of them: the other
 * is answered with what the first fetch kept. A limit store that did not
 * answer admitted nobody, so nothing is waited for.
 */
async function copyKeptMeanwhile(
  deps: ClientResolverDeps,
  clientId: string,
  refusal: ClientRefusal
): Promise<ResolvedClient | undefined> {
  if (!("retryAfterMs" in refusal)) return undefined;
  // Counted in looks, not on a clock, so it ends whatever the clock does.
  const looks = Math.ceil((deps.waitForCopyMs ?? COPY_WAIT_MS) / COPY_LOOK_MS);
  for (let look = 0; look <= looks; look += 1) {
    if (look > 0) {
      await new Promise(resolve => setTimeout(resolve, COPY_LOOK_MS));
    }
    const row = await liveRow(deps.ctx.db, clientId);
    const now = (deps.now ?? (() => new Date()))();
    if (
      row !== null &&
      row.kind === "metadata-document" &&
      isAfter(row.metadataExpiresAt, now)
    ) {
      return resolved(row, "kept");
    }
  }
  return undefined;
}

/**
 * Take a kept document out of use: with no fetch time and no expiry it is
 * neither current nor able to stand in. Its details stay, so the next good
 * fetch can still tell whether they changed.
 */
async function forgetKeptCopy(
  db: PluginContext["db"],
  id: string
): Promise<void> {
  const table = db.table(apps);
  await db
    .update(apps, { metadataFetchedAt: null, metadataExpiresAt: null })
    .where(eq(table.id, id));
}

/** Whether `value` is a date after `now`. */
function isAfter(value: unknown, now: Date): boolean {
  return value instanceof Date && value.getTime() > now.getTime();
}

/**
 * Reserve one fetch on all three rules at once, before it is made. True when
 * admitted; otherwise the refusal to answer with. With no limiter lent, or a
 * limit store that does not answer, nothing is fetched.
 */
async function reserveFetch(
  limits: PluginContext["limits"],
  clientKey: string,
  userId: string
): Promise<true | ClientRefusal> {
  if (limits === undefined) return { temporary: true, reason: "limited" };
  const reservation = await limits.reserve([
    { rule: RULES.perClient, key: clientKey },
    { rule: RULES.perPerson, key: userId },
    { rule: RULES.perSite, key: SITE_KEY },
  ]);
  if (reservation.status === "admitted") return true;
  return reservation.status === "refused"
    ? {
        temporary: true,
        reason: "limited",
        retryAfterMs: reservation.retryAfterMs,
      }
    : { temporary: true, reason: "limited" };
}

/**
 * Write a fetched document over the row kept for it, or as a new row, and
 * give back the row's id; null when the row was removed meanwhile. Every
 * write is held to a live row, so a removed app is never written back into
 * use. Two first fetches of one client at once both insert, and the unique
 * key lets one in: the other then writes over the row that one made.
 */
async function keepDocument(
  ctx: Pick<PluginContext, "db" | "dialect">,
  keptId: string | null,
  row: {
    clientId: string;
    clientKey: string;
    createdAt: Date;
    values: {
      name: string;
      host: string;
      redirectUris: string;
      metadataHash: string;
      metadataFetchedAt: Date;
      metadataExpiresAt: Date;
    };
  }
): Promise<string | null> {
  const { db } = ctx;
  const table = db.table(apps);
  if (keptId !== null) {
    const changed = await db
      .update(apps, row.values)
      .where(allOf(eq(table.id, keptId), isNull(table.removedAt)));
    if (changed > 0) return keptId;
    // Removed meanwhile, whose key is held and is refused below; or forgotten
    // as unused (`document-rows.ts`), and then met again now.
  }
  try {
    const inserted = await db.insertReturning(apps, {
      kind: "metadata-document",
      clientId: row.clientId,
      clientKey: row.clientKey,
      createdAt: row.createdAt,
      ...row.values,
    });
    return inserted.id;
  } catch (error) {
    if (!isUniqueViolation(ctx.dialect, error)) throw error;
    // The key is held: by a row another fetch just made, or by one removed.
    const changed = await db
      .update(apps, row.values)
      .where(
        allOf(
          eq(table.clientKey, row.clientKey),
          eq(table.kind, "metadata-document"),
          isNull(table.removedAt)
        )
      );
    if (changed === 0) return null;
    const winner = await liveRow(db, row.clientId);
    return winner !== null && winner.kind === "metadata-document"
      ? winner.id
      : null;
  }
}
