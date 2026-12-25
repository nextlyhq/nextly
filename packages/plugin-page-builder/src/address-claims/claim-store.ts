/**
 * Claiming, waiting for and releasing served addresses, inside the
 * transaction of the save that takes or gives one up.
 *
 * Every write here runs in the caller's transaction, so a claim stands or
 * falls with the save it belongs to, and every read runs on that
 * transaction's connection too (`ownCollections.listEntriesInTransaction`):
 * it sees what the transaction wrote, takes no second connection from the
 * pool (which on a pool of one would wait for the connection the save
 * holds), and on PostgreSQL and MySQL reads the latest commit under a row
 * lock, whatever the isolation level. A lock row is read for update, so two
 * saves contending for one take turns. Each transaction's own writes and
 * deletions are still kept beside it, which a read on its connection already
 * reflects, so they agree with it.
 *
 * Two holders of one address are refused by the claim key's unique index:
 * the second insert fails, and the refusal names the first. A paginated
 * list's space and an address inside it have different keys, so the index
 * cannot see them collide; both take the space's lock row first, so the
 * second waits for the first to commit and then reads its claim.
 *
 * @module address-claims/claim-store
 */
import { createHash } from "node:crypto";

import {
  NextlyError,
  type PluginCollectionTransaction,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import {
  claimKey,
  collectionLockKey,
  holderLockKey,
  pathOf,
  servedAddress,
  spaceHolding,
  spaceWaitingKey,
  waitingKey,
  type ClaimKind,
  type ServedAddress,
} from "./claim-key";

/** A document that holds, or waits for, an address. */
export interface Holder {
  readonly collection: string;
  readonly id: string;
}

/** A claim as stored. Its keys are stored keys (see {@link storedKey}). */
export interface ClaimRow {
  readonly id: string;
  readonly key: string;
  readonly kind: ClaimKind;
  readonly address: ServedAddress | null;
  readonly holder: Holder | null;
  /**
   * For an address claim, the key of the space that would hold it; for a
   * wait for a list's later pages, the key of that list's space.
   */
  readonly space: string | null;
  /** For a waiting row, the key of the claim it waits on. */
  readonly blockedBy: string | null;
}

/** The claims collection, as the store reaches it. */
export interface Claims {
  readonly services: Pick<
    PluginRouteContext["services"],
    "collections" | "ownCollections"
  >;
  /** The collection's slug as stored, which a host may have renamed. */
  readonly slug: string;
  /** The database the site runs on, which decides how a lock is held. */
  readonly dialect: PluginRouteContext["dialect"];
}

export type Tx = PluginCollectionTransaction;

/** Names a holder in a refusal, as the person asking may see it. */
export type DescribeHolder = (holder: Holder) => Promise<string>;

/** Which of a holder's claims a release gives up: all of them by default. */
export interface ReleaseScope {
  /** Only those in this language. */
  readonly locale?: string;
  /** Only those on this address. */
  readonly address?: ServedAddress;
  /**
   * Only claims of this kind: `"space"` for a list that stops paginating but
   * keeps its own address.
   */
  readonly kind?: "address" | "space";
}

/** How many claims one read asks for; a read pages through the rest. */
const READ_PAGE = 500;

/**
 * A key as the unique column stores it: its SHA-256, in hex. Two keys are one
 * stored key exactly when they are the same text, on every dialect: the hex
 * digits compare alike under any collation (MySQL's default one would read
 * `/About` and `/about` as one value), and the length is fixed, so a long
 * address fits wherever a short one does.
 */
export function storedKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** What one transaction has written and deleted, by the store's own hand. */
interface Pending {
  /** Ids of committed rows it deleted. */
  readonly gone: Set<string>;
  /** Rows it wrote, by stored key. */
  readonly written: Map<string, ClaimRow>;
}

const pendingByTransaction = new WeakMap<object, Pending>();

function pendingOf(tx: Tx): Pending {
  const key: object = sharedKeys.get(tx) ?? tx;
  let pending = pendingByTransaction.get(key);
  if (pending === undefined) {
    pending = { gone: new Set(), written: new Map() };
    pendingByTransaction.set(key, pending);
  }
  return pending;
}

/** The transaction each token stands for, where several tokens share one. */
const sharedKeys = new WeakMap<Tx, object>();

/**
 * Keep what is written through `tx` with what other tokens of the same
 * transaction wrote, under `key`: the in-transaction phase hands each
 * handler call a token of its own and one key for the whole transaction, so
 * pages saved in one batch see each other's claims.
 */
export function sharePending(tx: Tx, key: object): void {
  sharedKeys.set(tx, key);
}

/**
 * Up to `limit` committed claims matching `where`, from `page`, with how many
 * match in all.
 */
export async function committedClaims(
  claims: Claims,
  where: Record<string, unknown>,
  { limit, page = 1 }: { limit: number; page?: number }
): Promise<{ rows: ClaimRow[]; total: number }> {
  const { data, pagination } = await claims.services.ownCollections.listEntries(
    claims.slug,
    {
      where,
      pagination: { limit, page },
      sort: { field: "claimKey", direction: "asc" },
      depth: 0,
    }
  );
  return { rows: data.map(rowOf), total: pagination.total };
}

/**
 * Every claim `matches` accepts, as `tx` sees the store. `where` narrows the
 * read; `matches` decides, so a comparison the database makes loosely (MySQL
 * compares text without regard to case) is made again exactly.
 */
async function claimsIn(
  claims: Claims,
  tx: Tx,
  where: Record<string, unknown>,
  matches: (row: ClaimRow) => boolean,
  /**
   * `update` for a read that goes on to write the rows it read; `none` for
   * one that only finds which locks to take, before taking them.
   */
  lock: "share" | "update" | "none" = "share"
): Promise<ClaimRow[]> {
  const { gone, written } = pendingOf(tx);
  const found: ClaimRow[] = [];
  for (let page = 1; ; page++) {
    const { data } =
      await claims.services.ownCollections.listEntriesInTransaction(
        tx,
        claims.slug,
        {
          where,
          pagination: { limit: READ_PAGE, page },
          sort: { field: "claimKey", direction: "asc" },
          depth: 0,
        },
        { lock }
      );
    const rows = data.map(rowOf);
    found.push(...rows.filter(row => !gone.has(row.id) && matches(row)));
    // A short page ends the read: the total beside it is an unlocked count,
    // which rows committed meanwhile may already have outgrown.
    if (rows.length < READ_PAGE) break;
  }
  for (const row of written.values()) {
    if (matches(row) && !found.some(seen => seen.id === row.id)) {
      found.push(row);
    }
  }
  return found;
}

/**
 * Every document holding an address or waiting for one, among the claims
 * `where` narrows to, that `keep` accepts, each once, as `tx` sees the store:
 * read on the transaction's own connection, as every read inside a save is,
 * so a save holding the pool's last connection never waits for a second.
 * Read holding nothing by default: it only finds whom to release, and each
 * is released under its own locks ({@link releaseClaims}), which a locking
 * read here would precede. On MySQL such a read can answer from a snapshot
 * older than the locks taken since, so whoever reads holders this way checks
 * them afterwards with {@link refuseUnseenHolders}.
 */
export async function holdersIn(
  claims: Claims,
  tx: Tx,
  where: Record<string, unknown>,
  keep: (holder: Holder) => boolean,
  lock: "none" | "share" = "none"
): Promise<Holder[]> {
  const rows = await claimsIn(
    claims,
    tx,
    { kind: { in: ["address", "waiting"] }, ...where },
    row =>
      (row.kind === "address" || row.kind === "waiting") &&
      row.holder !== null &&
      keep(row.holder),
    lock
  );
  const holders = new Map<string, Holder>();
  for (const { holder } of rows) {
    if (holder !== null) holders.set(holderName(holder), holder);
  }
  return [...holders.values()];
}

/** One text per holder, for telling holders apart. */
function holderName(holder: Holder): string {
  return `${holder.collection}\u0000${holder.id}`;
}

/**
 * Refuse, as a conflict, a write that dealt with the holders
 * {@link holdersIn} found holding nothing, when a read of the latest commit
 * finds a holder among the same claims that it did not see, and so left as
 * it was. `seen` is every holder the write dealt with: those the first read
 * found, and any it went on to serve itself.
 *
 * On MySQL the first read can answer from a snapshot older than the lock the
 * write took over these claims (a collection's, say), when the transaction
 * had read something before taking it: a save that committed a claim in
 * between is then missing from it. Reading under a share lock reads the
 * latest commit instead. The read is made last, once the write holds every
 * lock it took: made first, its locks on these rows and the gaps beside them
 * would be held while the write waits for an address's lock, and a save
 * holding that lock and writing a claim into one of those gaps would wait for
 * this one, which the database would refuse as a deadlock. Releasing the
 * holder found late would take its address's lock after this read, in that
 * same order, so the write is refused instead, and the save may run again.
 */
export async function refuseUnseenHolders(
  claims: Claims,
  tx: Tx,
  where: Record<string, unknown>,
  keep: (holder: Holder) => boolean,
  seen: Iterable<Holder>
): Promise<void> {
  const dealtWith = new Set([...seen].map(holderName));
  const missed = (await holdersIn(claims, tx, where, keep, "share")).filter(
    holder => !dealtWith.has(holderName(holder))
  );
  const [first] = missed;
  if (first === undefined) return;
  throw NextlyError.conflict({
    message:
      "Another save changed who holds or waits for this address just now. Try again.",
    logContext: {
      reason: "address-holders-read-raced",
      holder: `${first.collection}/${first.id}`,
      missed: missed.length,
    },
  });
}

/** The claims keyed by any of `keys` (canonical keys), as `tx` sees them. */
function keyed(
  claims: Claims,
  tx: Tx,
  keys: readonly string[],
  lock: "share" | "update" = "share"
): Promise<ClaimRow[]> {
  const stored = keys.map(storedKey);
  return claimsIn(
    claims,
    tx,
    { claimKey: { in: stored } },
    row => stored.includes(row.key),
    lock
  );
}

/**
 * Every kind a row may have. A row of any other is read as a lock, the one
 * kind nothing is served from or released for.
 */
const CLAIM_KINDS: readonly ClaimKind[] = [
  "address",
  "space",
  "waiting",
  "lock",
];

/** A stored row read back, every column checked rather than trusted. */
function rowOf(entry: unknown): ClaimRow {
  const row = entry as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const locale = text(row.locale);
  const path = text(row.path);
  const holderCollection = text(row.holderCollection);
  const holderId = text(row.holderId);
  return {
    id: String(row.id),
    key: String(row.claimKey),
    kind: CLAIM_KINDS.find(kind => kind === row.kind) ?? "lock",
    address:
      locale === null || path === null ? null : servedAddress(locale, path),
    holder:
      holderCollection === null || holderId === null
        ? null
        : { collection: holderCollection, id: holderId },
    space: text(row.space),
    blockedBy: text(row.blockedBy),
  };
}

function sameHolder(a: Holder | null, b: Holder): boolean {
  return a !== null && a.collection === b.collection && a.id === b.id;
}

function sameAddress(a: ServedAddress | null, b: ServedAddress): boolean {
  return a !== null && a.locale === b.locale && pathOf(a) === pathOf(b);
}

/** The columns of a claim of `kind` held by `holder` on `address`. */
function columns(
  kind: ClaimKind,
  key: string,
  address: ServedAddress,
  holder: Holder | null
): Record<string, unknown> {
  return {
    claimKey: storedKey(key),
    kind,
    locale: address.locale,
    path: pathOf(address),
    holderCollection: holder?.collection ?? null,
    holderId: holder?.id ?? null,
  };
}

/** An address claim, with the space it falls in, if any. */
function addressColumns(
  address: ServedAddress,
  holder: Holder
): Record<string, unknown> {
  const space = spaceHolding(address);
  return {
    ...columns("address", claimKey("address", address), address, holder),
    space: space === null ? null : storedKey(claimKey("space", space)),
  };
}

/**
 * Write a claim, answering the row written, or null when its key is already
 * held. The insert runs under a savepoint (or, on MySQL, fails alone), so a
 * refused one leaves the transaction usable.
 */
async function insert(
  claims: Claims,
  tx: Tx,
  data: Record<string, unknown>
): Promise<ClaimRow | null> {
  let created: unknown;
  try {
    created = await claims.services.collections.createEntryInTransaction(
      tx,
      claims.slug,
      data,
      // The plugin's own bookkeeping, as itself.
      { as: "system" }
    );
  } catch (error) {
    if (NextlyError.isCode(error, "DUPLICATE")) return null;
    throw error;
  }
  const row = rowOf({ ...data, ...(created as object) });
  pendingOf(tx).written.set(row.key, row);
  return row;
}

/**
 * Delete a claim, and remember this transaction did.
 *
 * A row another save committed after this transaction's snapshot was taken (at
 * REPEATABLE READ, which a MySQL site or server may keep, every plain read
 * answers from it) can be found by the store's locking reads and still be
 * missing to the delete. The save
 * is then refused as a conflict and rolls back: nothing it did stands, the
 * row it met is left as it was, and its caller may save again, which sees it.
 */
async function remove(claims: Claims, tx: Tx, row: ClaimRow): Promise<void> {
  try {
    await claims.services.collections.deleteEntryInTransaction(
      tx,
      claims.slug,
      row.id,
      { as: "system" }
    );
  } catch (error) {
    if (!NextlyError.isCode(error, "NOT_FOUND")) throw error;
    throw NextlyError.conflict({
      message:
        "Another save changed who holds or waits for this address just now. Try again.",
      logContext: { reason: "address-claim-changed", claimId: row.id },
      cause: error instanceof Error ? error : undefined,
    });
  }
  const { gone, written } = pendingOf(tx);
  gone.add(row.id);
  if (written.get(row.key)?.id === row.id) written.delete(row.key);
}

/**
 * Hold `list`'s lock row until this transaction ends, so whatever else
 * claims in that space waits, then reads what this transaction claimed. One
 * that exists is held by reading it for update; one created here is held by
 * its insert, another transaction creating it waiting on the key's index for
 * this one to end. An address's lock row is created by the save that first
 * claims it, so the waits and releases that contend for it later only read
 * it for update, and write nothing ({@link holdLockRow}). (On MySQL two
 * saves creating one lock row at once can deadlock. The database then
 * refuses one of the two: that save fails and rolls back, nothing claimed by
 * it, and its caller may save again. The adapter does not run a deadlocked
 * transaction again itself, so the store avoids deadlocks by taking its
 * locks before the rows they guard.)
 *
 * SQLite runs one writer at a time, so a transaction there already has every
 * claim to itself, and takes no lock.
 */
async function lock(
  claims: Claims,
  tx: Tx,
  list: ServedAddress
): Promise<void> {
  const key = claimKey("lock", list);
  await holdLockRow(claims, tx, key, columns("lock", key, list, null));
}

/**
 * Hold `holder`'s own lock row until this transaction ends, so whatever else
 * reconciles that holder's claims waits for this transaction, then reads
 * what it left. The start-up pass takes it before it reads the page it
 * reconciles, and a save of that page takes it while the pass runs, so the
 * pass never reconciles a page from a row a save has since changed. Taken
 * before any address's lock, in both.
 */
export async function lockHolder(
  claims: Claims,
  tx: Tx,
  holder: Holder
): Promise<void> {
  const key = holderLockKey(holder);
  await holdLockRow(claims, tx, key, {
    claimKey: storedKey(key),
    kind: "lock",
  });
}

/**
 * Hold `collection`'s own lock row until this transaction ends (see
 * {@link collectionLockKey}): taken by an entry's save before it reads where
 * its collection is served, and by whatever changes that, so neither commits
 * past the other unseen. Taken before any holder's or address's lock.
 */
export async function lockCollection(
  claims: Claims,
  tx: Tx,
  collection: string
): Promise<void> {
  const key = collectionLockKey(collection);
  await holdLockRow(claims, tx, key, {
    claimKey: storedKey(key),
    kind: "lock",
  });
}

/**
 * Hold the lock row keyed `key` until this transaction ends, created with
 * `created` where none is stored yet (see {@link lock}).
 *
 * Held by reading it for update, never by writing it: on PostgreSQL and
 * MySQL `SELECT … FOR UPDATE` takes the row's exclusive lock, which another
 * transaction's read for update or write waits on until this one commits or
 * rolls back, and reads the latest commit whatever this transaction's
 * snapshot. A write would take the same lock and add a row version, a
 * content event, media usage and cache tags to every hold. A row created
 * here is held by its insert, and another transaction inserting the same key
 * waits on the unique index until this one ends, then finds it.
 */
async function holdLockRow(
  claims: Claims,
  tx: Tx,
  key: string,
  created: Record<string, unknown>
): Promise<void> {
  if (claims.dialect === "sqlite") return;
  if ((await keyed(claims, tx, [key], "update")).length > 0) return;
  if ((await insert(claims, tx, created)) !== null) return;
  // Created by a transaction that committed while this one inserted: held
  // now that it is there.
  if ((await keyed(claims, tx, [key], "update")).length > 0) return;
  throw NextlyError.internal({
    logContext: { reason: "address-lock-vanished", key },
  });
}

/**
 * Lock each of `addresses`, in key order, so two saves never wait on each
 * other crosswise.
 */
async function lockInOrder(
  claims: Claims,
  tx: Tx,
  addresses: readonly ServedAddress[]
): Promise<void> {
  const byKey = new Map(addresses.map(at => [claimKey("lock", at), at]));
  // Plain code-unit order, the same in every process, whatever its locale.
  for (const key of [...byKey.keys()].sort()) {
    const at = byKey.get(key);
    if (at !== undefined) await lock(claims, tx, at);
  }
}

/**
 * The addresses whose locks serialise claiming, waiting for and releasing
 * `address`: its own, and the space that holds it, if any.
 */
function locksFor(address: ServedAddress): ServedAddress[] {
  const space = spaceHolding(address);
  return space === null ? [address] : [address, space];
}

/**
 * The claims an address claim would contend with: the address itself, and
 * the space that holds it, if any, read under their locks.
 */
async function heldAt(
  claims: Claims,
  tx: Tx,
  address: ServedAddress
): Promise<ClaimRow[]> {
  const space = spaceHolding(address);
  await lockInOrder(claims, tx, locksFor(address));
  return keyed(claims, tx, [
    claimKey("address", address),
    ...(space === null ? [] : [claimKey("space", space)]),
  ]);
}

/**
 * The refusal of a claim on `address` that `held` stands in the way of,
 * naming its holder. A holder no longer stored (released meanwhile) is not
 * named: the save is refused all the same, and trying again settles it.
 */
async function refusal(
  address: ServedAddress,
  held: ClaimRow | undefined,
  describe: DescribeHolder
): Promise<NextlyError> {
  const path = pathOf(address);
  const holder = held?.holder ?? null;
  if (holder === null) {
    return NextlyError.conflict({
      message: `${path} was taken by another document just now. Try again.`,
      logContext: { reason: "address-claimed", path },
    });
  }
  const named = await describe(holder);
  const list = held?.kind === "space" ? held.address : null;
  const message =
    list === null
      ? `${path} is already the address of ${named}.`
      : `${path} is one of the later pages of the list at ${pathOf(list)}, on ${named}.`;
  return NextlyError.conflict({
    message,
    logContext: {
      reason: "address-claimed",
      path,
      holderCollection: holder.collection,
      holderId: holder.id,
    },
  });
}

/**
 * Give `holder` the address, or refuse naming who holds it: the address
 * itself, or the paginated list whose later pages it is one of. Claiming an
 * address one already holds changes nothing.
 */
export async function claimAddress(
  claims: Claims,
  tx: Tx,
  claim: {
    readonly address: ServedAddress;
    readonly holder: Holder;
    readonly describe: DescribeHolder;
  }
): Promise<void> {
  const held = await heldAt(claims, tx, claim.address);
  const other = held.find(row => !sameHolder(row.holder, claim.holder));
  if (other !== undefined) {
    throw await refusal(claim.address, other, claim.describe);
  }
  if (held.length > 0) return;
  if (
    (await insert(claims, tx, addressColumns(claim.address, claim.holder))) !==
    null
  ) {
    return;
  }
  // Claimed by a save that committed while this one wrote.
  const [winner] = await keyed(claims, tx, [
    claimKey("address", claim.address),
  ]);
  if (sameHolder(winner?.holder ?? null, claim.holder)) return;
  throw await refusal(claim.address, winner, claim.describe);
}

/**
 * Give `holder`, a paginated list at `list`, every later page's address
 * (`/news/page/2`, …), or refuse naming a document already at one of them.
 * The space is one claim however many pages the list has, so a list that
 * grows or shrinks writes nothing here.
 */
export async function claimSpace(
  claims: Claims,
  tx: Tx,
  claim: {
    readonly list: ServedAddress;
    readonly holder: Holder;
    readonly describe: DescribeHolder;
  }
): Promise<void> {
  const blocking = await spaceBlockers(claims, tx, claim);
  if (blocking === "claimed") return;
  const [first] = blocking;
  throw await refusal(
    first?.kind === "address" && first.address !== null
      ? first.address
      : laterPage(claim.list),
    first,
    claim.describe
  );
}

/**
 * Give `holder` the later pages of its list at `list` if nothing is in their
 * way, or leave it waiting on each claim that is: a document at one of them,
 * or another holder of the space. It takes them once every one of those is
 * released. Used where nobody is saving the page (the start-up pass), so its
 * list goes unpaged rather than its page being refused.
 *
 * The list's later pages go only with its own address: a holder waiting for
 * `list` itself (another document is served there) waits for the later
 * pages behind the same claims, so the hand-over that serves it at the
 * address pages its list, and until then the later pages are no one's.
 * A holder not served at `list` that holds its later pages already (stored
 * before this rule, while it waited for the address) gives them up here,
 * handing them on to whoever waits among them, and then waits as any other.
 */
export async function claimSpaceOrWait(
  claims: Claims,
  tx: Tx,
  claim: { readonly list: ServedAddress; readonly holder: Holder }
): Promise<"claimed" | "waiting"> {
  const atList = await listAddressBlockers(claims, tx, claim);
  if (atList !== "held") {
    // Under the list's lock, taken just now and the only one giving up its
    // space needs, so the release adds none; serving a document that waited
    // among the later pages takes that page's locks, as every hand-over does.
    await releaseClaims(claims, tx, claim.holder, {
      address: claim.list,
      kind: "space",
    });
  }
  // Not served at the list's address, and nothing there to wait on: every
  // caller claims or waits for the address first, so this takes nothing
  // rather than pages a list no one is served at.
  if (atList !== "held" && atList.length === 0) return "waiting";
  const blocking =
    atList === "held" ? await spaceBlockers(claims, tx, claim) : atList;
  if (blocking === "claimed") return "claimed";
  for (const row of blocking) {
    // Already waiting on this one is a duplicate key, and changes nothing.
    await insert(claims, tx, {
      ...columns(
        "waiting",
        spaceWaitingKey(claim.holder, claim.list, row.key),
        claim.list,
        claim.holder
      ),
      // Marks the wait as one for the list's later pages, not its address.
      space: storedKey(claimKey("space", claim.list)),
      blockedBy: row.key,
    });
  }
  return "waiting";
}

/**
 * The claims in the way of `claim.holder` being served at its list's own
 * address, read under the address's locks: "held" where it holds the
 * address, else each other document's claim there (the address itself, or
 * a list's space holding it), which its wait for the later pages waits on.
 */
async function listAddressBlockers(
  claims: Claims,
  tx: Tx,
  claim: { readonly list: ServedAddress; readonly holder: Holder }
): Promise<ClaimRow[] | "held"> {
  const held = await heldAt(claims, tx, claim.list);
  const address = storedKey(claimKey("address", claim.list));
  const own = (row: ClaimRow) => sameHolder(row.holder, claim.holder);
  if (held.some(row => row.key === address && own(row))) return "held";
  return held.filter(row => !own(row));
}

/**
 * The claims in the way of `claim`'s space, read under the list's lock: its
 * holder, where another holds it, or else every address claimed inside it.
 * "claimed" when there are none and the space is now `claim`'s (or already
 * was). The one reading both a refusal and a wait are decided from.
 */
async function spaceBlockers(
  claims: Claims,
  tx: Tx,
  claim: { readonly list: ServedAddress; readonly holder: Holder }
): Promise<ClaimRow[] | "claimed"> {
  await lock(claims, tx, claim.list);
  const key = claimKey("space", claim.list);
  const [existing] = await keyed(claims, tx, [key]);
  if (existing !== undefined) {
    return sameHolder(existing.holder, claim.holder) ? "claimed" : [existing];
  }
  const stored = storedKey(key);
  // The holder's own address inside the space is no blocker: a page moving
  // from `/news/page/2` to `/news` as it starts paginating gives that
  // address up in the same reconcile, which claims before it releases.
  const inside = await claimsIn(
    claims,
    tx,
    { kind: { equals: "address" }, space: { equals: stored } },
    row =>
      row.kind === "address" &&
      row.space === stored &&
      !sameHolder(row.holder, claim.holder)
  );
  if (inside.length > 0) return inside;
  if (
    (await insert(
      claims,
      tx,
      columns("space", key, claim.list, claim.holder)
    )) !== null
  ) {
    return "claimed";
  }
  // Taken by a save that committed meanwhile, now read.
  const [winner] = await keyed(claims, tx, [key]);
  if (winner === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "space-held-by-no-claim" },
    });
  }
  return sameHolder(winner.holder, claim.holder) ? "claimed" : [winner];
}

/** The second page of the list at `list`, the first address its space holds. */
export function laterPage(list: ServedAddress): ServedAddress {
  return { locale: list.locale, segments: [...list.segments, "page", "2"] };
}

/**
 * Give `holder` the address if nothing holds it, or leave it waiting on each
 * claim that does: it is served there once every one of them is released.
 * Used where a document's address follows from something else (a template
 * published over existing entries), so the document keeps its save and goes
 * unserved rather than being refused.
 */
export async function claimOrWait(
  claims: Claims,
  tx: Tx,
  claim: { readonly address: ServedAddress; readonly holder: Holder }
): Promise<"claimed" | "waiting"> {
  const blocking = await blockingClaims(claims, tx, claim);
  if (blocking === "claimed") return "claimed";
  for (const row of blocking) {
    // Already waiting on this one is a duplicate key, and changes nothing.
    await insert(claims, tx, {
      ...columns(
        "waiting",
        waitingKey(claim.holder, claim.address, row.key),
        claim.address,
        claim.holder
      ),
      blockedBy: row.key,
    });
  }
  return "waiting";
}

/**
 * The claims in the way of `claim`, or "claimed" when there are none and the
 * address is now `claim`'s (or already was).
 */
async function blockingClaims(
  claims: Claims,
  tx: Tx,
  claim: { readonly address: ServedAddress; readonly holder: Holder }
): Promise<ClaimRow[] | "claimed"> {
  const held = await heldAt(claims, tx, claim.address);
  if (held.some(row => sameHolder(row.holder, claim.holder))) return "claimed";
  if (held.length > 0) return held;
  if (
    (await insert(claims, tx, addressColumns(claim.address, claim.holder))) !==
    null
  ) {
    return "claimed";
  }
  // Taken by a save that committed meanwhile, now read.
  const taken = await keyed(claims, tx, [claimKey("address", claim.address)]);
  if (taken.length === 0) {
    throw NextlyError.internal({
      logContext: { reason: "address-held-by-no-claim" },
    });
  }
  return taken;
}

/**
 * The locks releasing `row` takes: an address claim's (its own and its
 * space's, the locks a wait for it takes), and a space's.
 */
function locksOf(row: ClaimRow): ServedAddress[] {
  if (row.address === null) return [];
  if (row.kind === "address") return locksFor(row.address);
  return row.kind === "space" ? [row.address] : [];
}

/** Whether `row`, one of the holder's, is within `scope`. */
function inScope(row: ClaimRow, scope: ReleaseScope): boolean {
  if (scope.kind !== undefined && row.kind !== scope.kind) return false;
  if (scope.address !== undefined) {
    return sameAddress(row.address, scope.address);
  }
  return scope.locale === undefined || row.address?.locale === scope.locale;
}

/**
 * Give up the addresses and spaces `holder` holds, and what it waits for,
 * within `scope` (a language, or one address; everything by default), then
 * serve each document that was waiting only on what was given up. A
 * document moving one language's address releases that one and keeps the
 * rest.
 */
export async function releaseClaims(
  claims: Claims,
  tx: Tx,
  holder: Holder,
  scope: ReleaseScope = {}
): Promise<void> {
  const locale = scope.address?.locale ?? scope.locale;
  const where = {
    holderCollection: { equals: holder.collection },
    holderId: { equals: holder.id },
    ...(locale === undefined ? {} : { locale: { equals: locale } }),
  };
  const mine = (row: ClaimRow) =>
    sameHolder(row.holder, holder) && inScope(row, scope);
  // Read twice: once holding nothing, to find the locks to take, and again
  // under them. A locking read first would hold the holder's rows, and on
  // MySQL the gaps beside them in its index, while this save waits for an
  // address's lock; a save holding that lock and writing a wait into one of
  // those gaps would then wait for this one, and the database would refuse
  // one of the two as a deadlock.
  const locks = (await claimsIn(claims, tx, where, mine, "none")).flatMap(
    locksOf
  );
  await lockInOrder(claims, tx, locks);
  const held = await claimsIn(claims, tx, where, mine);
  // A claim the first read did not see (on MySQL its snapshot can be older
  // than the locking read) needs a lock this save does not hold. Taking it
  // now, after the locking read, would wait in the order the first read was
  // there to avoid, so the release is refused instead: nothing is changed,
  // and the save may run again.
  const taken = new Set(locks.map(at => claimKey("lock", at)));
  if (held.flatMap(locksOf).some(at => !taken.has(claimKey("lock", at)))) {
    throw NextlyError.conflict({
      message:
        "Another save changed who holds or waits for this address just now. Try again.",
      logContext: {
        reason: "address-claim-release-raced",
        holder: `${holder.collection}/${holder.id}`,
      },
    });
  }
  for (const row of held) {
    if (row.kind !== "lock") await remove(claims, tx, row);
  }
  for (const row of held) {
    if (row.kind === "address" || row.kind === "space") {
      await handOver(claims, tx, row.key);
    }
  }
}

/**
 * Serve each document that waited on the released claim `key` and on
 * nothing else; one still waiting on another claim keeps waiting for it.
 */
async function handOver(claims: Claims, tx: Tx, key: string): Promise<void> {
  const waits = await claimsIn(
    claims,
    tx,
    { kind: { equals: "waiting" }, blockedBy: { equals: key } },
    row => row.kind === "waiting" && row.blockedBy === key
  );
  // The waits for addresses first: a list's later pages go to a holder only
  // once it is served at the list's address, so a holder waiting for both on
  // this claim is given the address before its list is paged.
  const ordered = [
    ...waits.filter(row => !isSpaceWait(row)),
    ...waits.filter(row => isSpaceWait(row)),
  ];
  for (const wait of ordered) {
    const { holder, address } = wait;
    if (holder === null || address === null) continue;
    await remove(claims, tx, wait);
    // A wait for a list's later pages is marked by its space; one for an
    // address is not, and the two are settled apart.
    const forSpace = isSpaceWait(wait);
    const still = await claimsIn(
      claims,
      tx,
      {
        kind: { equals: "waiting" },
        holderCollection: { equals: holder.collection },
        holderId: { equals: holder.id },
      },
      row =>
        row.kind === "waiting" &&
        sameHolder(row.holder, holder) &&
        sameAddress(row.address, address) &&
        isSpaceWait(row) === forSpace
    );
    if (still.length > 0) continue;
    // Read again rather than assumed free: another claim may have been taken
    // there while it waited, a waiter served just now included, and it then
    // waits on that one.
    if (forSpace) {
      await claimSpaceOrWait(claims, tx, { list: address, holder });
    } else {
      await claimOrWait(claims, tx, { address, holder });
    }
  }
}

/** Whether `row` waits for a list's later pages rather than an address. */
function isSpaceWait(row: ClaimRow): boolean {
  return row.kind === "waiting" && row.space !== null;
}

/**
 * The waits among `waits` for what `desired` no longer holds: an address the
 * holder moved from or stopped being published at, or the later pages of a
 * list it no longer splits. Dropped, so releasing what blocked one never
 * hands the holder an address or a space it gave up.
 */
function staleWaitsOf(
  waits: readonly ClaimRow[],
  desired: DesiredClaims
): ClaimRow[] {
  const wantedAddresses = new Set(
    desired.addresses.map(at => claimKey("address", at))
  );
  const wantedSpaces = new Set(desired.spaces.map(at => claimKey("space", at)));
  return waits.filter(row => {
    if (row.address === null) return true;
    return isSpaceWait(row)
      ? !wantedSpaces.has(claimKey("space", row.address))
      : !wantedAddresses.has(claimKey("address", row.address));
  });
}

/**
 * What among `held` (a holder's claims and waits) `desired` no longer holds:
 * the claims to release, and the waits to drop. The one reading reconciling
 * and the start-up fallback share.
 */
function staleClaimsOf(
  held: readonly ClaimRow[],
  desired: DesiredClaims
): { readonly release: ClaimRow[]; readonly waits: ClaimRow[] } {
  const wanted = new Set([
    ...desired.addresses.map(at => storedKey(claimKey("address", at))),
    ...desired.spaces.map(at => storedKey(claimKey("space", at))),
  ]);
  return {
    // The site's root (`/`) is never given up by reconciling: no slug and no
    // template address names it, so what a document's own fields say it
    // holds never includes it. The home page holds it because the site chose
    // it (`home-page/service`), and only that choice, or the page's delete,
    // gives it up, whatever the page's saves leave it holding otherwise.
    release: held.filter(
      row => row.kind !== "waiting" && !wanted.has(row.key) && !isRootClaim(row)
    ),
    waits: staleWaitsOf(
      held.filter(row => row.kind === "waiting"),
      desired
    ),
  };
}

/** Whether `address` is the site's root, `/`, in its language. */
export function isRootAddress(address: ServedAddress | null): boolean {
  return address !== null && address.segments.length === 0;
}

/** Whether `row` is a claim on the site's root: the home page's. */
export function isRootClaim(row: ClaimRow): boolean {
  return row.kind === "address" && isRootAddress(row.address);
}

/**
 * The languages `holder` holds the site's root in, as `tx` sees them: none
 * for every page but the home page.
 */
export async function rootLocalesHeld(
  claims: Claims,
  tx: Tx,
  holder: Holder
): Promise<string[]> {
  return rootLocalesOf(await heldBy(claims, tx, holder));
}

/**
 * Who holds the site's root in any of the languages `roots` name, each once,
 * as `tx` sees the store, read under a share lock so a choice of home page
 * reads the latest commit before it moves the root.
 */
export async function rootHolders(
  claims: Claims,
  tx: Tx,
  roots: readonly ServedAddress[]
): Promise<Holder[]> {
  const rows = await keyed(
    claims,
    tx,
    roots.map(root => claimKey("address", root))
  );
  const holders = new Map<string, Holder>();
  for (const row of rows) {
    if (isRootClaim(row) && row.holder !== null) {
      holders.set(holderName(row.holder), row.holder);
    }
  }
  return [...holders.values()];
}

/** The languages the root claims among `rows` are held in. */
export function rootLocalesOf(rows: readonly ClaimRow[]): string[] {
  return rows.flatMap(row =>
    isRootClaim(row) && row.address !== null ? [row.address.locale] : []
  );
}

/** Whether `row` is one of `holder`'s addresses, spaces or waits. */
function heldByHolder(row: ClaimRow, holder: Holder): boolean {
  return (
    sameHolder(row.holder, holder) &&
    (row.kind === "address" || row.kind === "space" || row.kind === "waiting")
  );
}

/** Every address, space and wait `holder` has, as `tx` sees them. */
function heldBy(claims: Claims, tx: Tx, holder: Holder): Promise<ClaimRow[]> {
  return claimsIn(
    claims,
    tx,
    {
      holderCollection: { equals: holder.collection },
      holderId: { equals: holder.id },
    },
    row => heldByHolder(row, holder)
  );
}

/**
 * Every address, space and wait each document `ids` of `collection` has, as
 * last committed, by id: read through the pool, taking no lock, a page of
 * claims at a time, so many holders cost one read. For deciding which of
 * them to reconcile under their locks, never for changing a claim.
 */
export async function committedHoldings(
  claims: Claims,
  collection: string,
  ids: readonly string[]
): Promise<Map<string, ClaimRow[]>> {
  const wanted = new Set(ids);
  const holdings = new Map<string, ClaimRow[]>();
  if (wanted.size === 0) return holdings;
  for (let page = 1; ; page += 1) {
    const { rows } = await committedClaims(
      claims,
      {
        holderCollection: { equals: collection },
        holderId: { in: [...wanted] },
      },
      { limit: READ_PAGE, page }
    );
    for (const row of rows) {
      // Matched again exactly: the database may compare the ids loosely.
      const holder = row.holder;
      if (holder === null || !wanted.has(holder.id)) continue;
      if (!heldByHolder(row, { collection, id: holder.id })) continue;
      holdings.set(holder.id, [...(holdings.get(holder.id) ?? []), row]);
    }
    if (rows.length < READ_PAGE) return holdings;
  }
}

/** What reconciling one holder changes (see {@link changesFor}). */
interface HolderChanges {
  readonly claimAddresses: readonly ServedAddress[];
  readonly claimSpaces: readonly ServedAddress[];
  readonly release: readonly ClaimRow[];
  readonly staleWaits: readonly ClaimRow[];
}

/** Whether `changes` change nothing. */
function changesNothing(changes: HolderChanges): boolean {
  return (
    changes.claimAddresses.length === 0 &&
    changes.claimSpaces.length === 0 &&
    changes.release.length === 0 &&
    changes.staleWaits.length === 0
  );
}

/**
 * What bringing a holder holding `held` to `desired` changes: the addresses
 * and spaces it should hold and does not, the claims it holds and should not,
 * and its waits for what it no longer wants. The one reading reconciling
 * acts on and a pass judges a holder settled by.
 */
function changesFor(
  held: readonly ClaimRow[],
  desired: DesiredClaims
): HolderChanges {
  const owned = held.filter(row => row.kind !== "waiting");
  const heldKeys = new Set(owned.map(row => row.key));
  const { release, waits: staleWaits } = staleClaimsOf(held, desired);
  return {
    claimAddresses: desired.addresses.filter(
      at => !heldKeys.has(storedKey(claimKey("address", at)))
    ),
    claimSpaces: desired.spaces.filter(
      at => !heldKeys.has(storedKey(claimKey("space", at)))
    ),
    release,
    staleWaits,
  };
}

/**
 * Whether a holder holding `held` already holds exactly `desired`: what
 * {@link reconcileHolder} leaves alone, taking no lock.
 */
export function holdsExactly(
  held: readonly ClaimRow[],
  desired: DesiredClaims
): boolean {
  return changesNothing(changesFor(held, desired));
}

/**
 * Give up what `holder` has and `desired` no longer holds, in `tx`: drop its
 * stale waits and release its stale claims, handing each released one on.
 * For a holder that waits rather than reconciles (one refused at start-up),
 * after its current claims and waits are taken, as reconciling claims before
 * it releases.
 *
 * Read twice: once to find the locks to take, and again under them. A
 * release that hands a stale wait over takes the same locks, so by the
 * second read it has either committed, and the address or space it handed
 * the holder is read as a claim and released here, or it waits for this
 * transaction and finds the wait gone. Either way the holder keeps nothing
 * it has left.
 */
export async function dropStaleClaims(
  claims: Claims,
  tx: Tx,
  holder: Holder,
  desired: DesiredClaims
): Promise<void> {
  const first = staleClaimsOf(await heldBy(claims, tx, holder), desired);
  if (first.release.length === 0 && first.waits.length === 0) return;
  await lockInOrder(claims, tx, [
    ...first.release.flatMap(locksOf),
    // A wait's locks are those of what it waits for, which is what a
    // hand-over of it claims.
    ...first.waits.flatMap(row =>
      row.address === null ? [] : locksFor(row.address)
    ),
  ]);
  const now = staleClaimsOf(await heldBy(claims, tx, holder), desired);
  for (const row of now.waits) await remove(claims, tx, row);
  for (const row of now.release) {
    if (row.address === null) continue;
    await releaseClaims(claims, tx, holder, {
      address: row.address,
      kind: row.kind === "space" ? "space" : "address",
    });
  }
}

/**
 * Claim each of `wanted` for `claim.holder`: refused where another document
 * holds it, or, with `claim.wait`, waited for there instead.
 */
async function claimEach(
  claims: Claims,
  tx: Tx,
  claim: {
    readonly holder: Holder;
    readonly describe: DescribeHolder;
    readonly wait: boolean;
  },
  wanted: DesiredClaims
): Promise<void> {
  const { holder, describe, wait } = claim;
  for (const address of wanted.addresses) {
    await (wait
      ? claimOrWait(claims, tx, { address, holder })
      : claimAddress(claims, tx, { address, holder, describe }));
  }
  for (const list of wanted.spaces) {
    await (wait
      ? claimSpaceOrWait(claims, tx, { list, holder })
      : claimSpace(claims, tx, { list, holder, describe }));
  }
}

/** What a holder should hold: its addresses, and the spaces of its lists. */
export interface DesiredClaims {
  readonly addresses: readonly ServedAddress[];
  readonly spaces: readonly ServedAddress[];
}

/**
 * Bring what `holder` holds to `desired`, in `tx`: claim each address and
 * space it should hold and does not, then release each it holds and should
 * not, handing a released one to whatever waited on it. A holder that holds
 * exactly what it should is read and left alone, taking no lock.
 *
 * Every lock the change takes is taken first, in key order, so a save
 * moving `/a` to `/b` and one moving `/b` to `/a` never wait on each other
 * crosswise. Claims come before releases, so a claim that is refused leaves
 * what the holder held in place, and the refusal rolls the save back whole.
 *
 * With `wait`, an address another document holds is not refused: the
 * holder waits for it instead ({@link claimOrWait}), as a document does whose
 * address follows from something no one is saving now (a template published
 * over existing entries, or a start-up pass). So does a list's later pages
 * where a document is published among them ({@link claimSpaceOrWait}): an
 * entry whose template starts splitting its list into pages keeps its
 * address, and its list is paged once the document there gives it up.
 *
 * `desired` may be worked out from what the holder holds now, as a page's
 * save keeps the site's root it holds: the one read of the holder's claims
 * answers both, rather than a second read of the same rows on every save.
 *
 * @returns Whether anything changed.
 */
export async function reconcileHolder(
  claims: Claims,
  tx: Tx,
  holder: Holder,
  desired: DesiredClaims | ((held: readonly ClaimRow[]) => DesiredClaims),
  describe: DescribeHolder,
  options: { readonly wait?: boolean } = {}
): Promise<boolean> {
  const held = await heldBy(claims, tx, holder);
  const changes = changesFor(
    held,
    typeof desired === "function" ? desired(held) : desired
  );
  if (changesNothing(changes)) return false;
  const { claimAddresses, claimSpaces, release, staleWaits } = changes;
  await lockInOrder(claims, tx, [
    ...claimAddresses.flatMap(locksFor),
    ...claimSpaces,
    ...release.flatMap(locksOf),
    ...staleWaits.flatMap(row =>
      row.address === null ? [] : locksFor(row.address)
    ),
  ]);
  for (const row of staleWaits) await remove(claims, tx, row);
  await claimEach(
    claims,
    tx,
    { holder, describe, wait: options.wait === true },
    { addresses: claimAddresses, spaces: claimSpaces }
  );
  for (const row of release) {
    if (row.address === null) continue;
    await releaseClaims(claims, tx, holder, {
      address: row.address,
      kind: row.kind === "space" ? "space" : "address",
    });
  }
  return true;
}

/** Who holds an address, as the route serving it is told. */
export interface AddressHolding {
  readonly holder: Holder;
  /**
   * `"address"` when the holder is served at the address itself, `"space"`
   * when the address is a later page of the holder's paginated list.
   */
  readonly kind: "address" | "space";
}

/**
 * Who holds `address`, as last committed: the document claiming it, else the
 * paginated list whose later pages it is one of, else null. Takes no lock and
 * joins no transaction, so a request reading it never waits on a save; what
 * it answers is what the last committed save left.
 */
export async function committedHolderAt(
  claims: Claims,
  address: ServedAddress
): Promise<AddressHolding | null> {
  // The one reading of an address, with whether its holder is the homepage
  // left off for a caller that does not ask.
  const held = await committedHolderAtWithHome(claims, address);
  return held === null ? null : { holder: held.holder, kind: held.kind };
}

/**
 * Who holds `address` (the document claiming it, else the paginated list
 * whose later pages it is one of, else null), and whether it is the
 * homepage: the document holding the site's root in the address's language
 * too. Asked in the same read as the address itself, so a route
 * learns that a page's own address redirects to the root at no cost of a
 * second read.
 */
export async function committedHolderAtWithHome(
  claims: Claims,
  address: ServedAddress
): Promise<(AddressHolding & { readonly home: boolean }) | null> {
  const space = spaceHolding(address);
  const own = storedKey(claimKey("address", address));
  const list = space === null ? null : storedKey(claimKey("space", space));
  const root = servedAddress(address.locale, "/");
  const rootKey =
    root === null || isRootAddress(address)
      ? null
      : storedKey(claimKey("address", root));
  const keys = [
    own,
    ...(list === null ? [] : [list]),
    ...(rootKey === null ? [] : [rootKey]),
  ];
  const { rows } = await committedClaims(
    claims,
    { claimKey: { in: keys } },
    { limit: keys.length }
  );
  const at = rows.find(row => row.key === own && row.kind === "address");
  const homeHolder =
    rootKey === null
      ? null
      : (rows.find(row => row.key === rootKey && row.kind === "address")
          ?.holder ?? null);
  if (at?.holder) {
    return {
      holder: at.holder,
      kind: "address",
      home: homeHolder !== null && sameHolder(homeHolder, at.holder),
    };
  }
  const over =
    list === null
      ? undefined
      : rows.find(row => row.key === list && row.kind === "space");
  if (over?.holder) return { holder: over.holder, kind: "space", home: false };
  return null;
}

/**
 * Up to `limit` of the addresses held in `locale` by documents of `holders`,
 * as last committed, from `page`, with how many there are in all: what a
 * route pre-renders.
 */
export async function committedAddresses(
  claims: Claims,
  locale: string,
  {
    limit,
    page = 1,
    holders,
  }: {
    limit: number;
    page?: number;
    /** Only addresses held by documents of these collections. */
    holders: readonly string[];
  }
): Promise<{ addresses: ServedAddress[]; total: number }> {
  if (holders.length === 0) return { addresses: [], total: 0 };
  // Narrowed in the database, so only these holders' addresses count toward
  // `limit` and `total`.
  const { rows, total } = await committedClaims(
    claims,
    {
      kind: { equals: "address" },
      locale: { equals: locale },
      holderCollection: { in: [...holders] },
    },
    { limit, page }
  );
  const addresses = rows.flatMap(row =>
    row.kind === "address" &&
    row.holder !== null &&
    holders.includes(row.holder.collection) &&
    row.address !== null &&
    row.address.locale === locale
      ? [row.address]
      : []
  );
  return { addresses, total };
}
