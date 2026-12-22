/**
 * A restore's part in keeping each public address to one page, as the trash
 * wires it: the re-claim the restore runs on its transaction, handed in only
 * where a plugin keeps a record of addresses, and the refusal a person is
 * told where another page took an address meanwhile.
 *
 * The address work itself is handed in (`reclaim`), described here by its
 * shape alone, so the restore imports nothing of it. The refusal is thrown
 * on the transaction naming no page, which rolls the restore back; once it
 * has, the trash names what the caller may be told
 * ({@link restoreRefusalFor}), reading nothing on the rolled-back
 * transaction.
 *
 * @module domains/trash/restore-addresses
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { entityReadFor } from "../../auth/entity-read-access";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors/nextly-error";

import { collectionOf } from "./collections-now";
import { deletedReaderOf, type DeletedReadCaller } from "./deleted-read";
import { trashLabelOf } from "./move-to-trash";
import type { RestoreDeps, RestoredEntryRef } from "./restore-types";

/** A holder of an address, as the record names it. */
interface AddressHolderShape {
  collection: string;
  id: string;
  label?: string;
}

/** An address a restored entry would hold that another page holds now. */
export interface ReclaimClash {
  entry: { collection: string; id: string };
  document: Record<string, unknown>;
  address: { locale: string; path: string };
  heldBy: AddressHolderShape;
}

/** The re-claim, as the address work hands it over. */
export type Reclaim = (
  tx: TransactionContext,
  entries: readonly {
    collection: string;
    id: string;
    read(): Promise<Record<string, unknown> | undefined>;
  }[]
) => Promise<ReclaimClash | null>;

/** A reader of one collection's entries on a transaction, in read shape. */
export type EntryReader = (
  tx: TransactionContext,
  id: string
) => Promise<{ document: Record<string, unknown> } | undefined>;

/** What a refusal thrown on the transaction was about, by the refusal. */
const refused = new WeakMap<
  object,
  { clash: ReclaimClash; entry: RestoredEntryRef; own: boolean }
>();

/**
 * The re-claim a restore runs once its rows are back, reading each entry
 * with its collection's reader (`readers`, by slug, each made before the
 * transaction). Where another page holds an address it throws a `DUPLICATE`
 * naming no page, kept so {@link restoreRefusalFor} can name what the caller
 * may be told once the restore has rolled back.
 */
function reclaimAddressesWith(
  reclaim: Reclaim,
  readers: ReadonlyMap<string, EntryReader>,
  trashId: string
): NonNullable<RestoreDeps["reclaimAddresses"]> {
  return async (tx, entries) => {
    const clash = await reclaim(
      tx,
      entries.map(entry => ({
        collection: entry.collection,
        id: entry.id,
        read: async () =>
          (await readers.get(entry.collection)?.(tx, entry.id))?.document,
      }))
    );
    if (clash === null) return;
    const entry = entries.find(
      each =>
        each.collection === clash.entry.collection && each.id === clash.entry.id
    ) ?? {
      ...clash.entry,
      member: true,
      nameable: false,
    };
    // Two entries of this restore resolving to one address: the holder is
    // back in the trash once the restore rolls back, so it is no page to
    // send the caller to, and is never named.
    const own = entries.some(
      each =>
        each.collection === clash.heldBy.collection &&
        each.id === clash.heldBy.id
    );
    const refusal = refusalOf(clash, entry, trashId, {}, { own });
    refused.set(refusal, { clash, entry, own });
    throw refusal;
  };
}

/** The names a refusal may carry: of the member, and of the holding page. */
interface Names {
  member?: string;
  holder?: string;
}

/**
 * The refusal of a restore over `clash`, naming only `names`: the address,
 * and where it is a member's, that an entry deleted together with this one
 * held it. Where the holder is another entry of the same restore (`own`),
 * the refusal says so and names neither. Both entries go to the log, with
 * anything in `log`.
 */
function refusalOf(
  clash: ReclaimClash,
  entry: RestoredEntryRef,
  trashId: string,
  names: Names,
  {
    own = false,
    log = {},
  }: { own?: boolean; log?: Record<string, unknown> } = {}
): NextlyError {
  const { address, heldBy } = clash;
  const where = `${address.path} (${address.locale})`;
  if (own) {
    return NextlyError.duplicate({
      message: `Two entries restored together would both have ${where}, so this entry cannot be restored. Change how their collections build that address so they differ, then restore this entry again.`,
      logContext: {
        reason: "public-address-held-twice-on-restore",
        trashId,
        address,
        holder: clash.entry,
        heldBy,
        ...log,
      },
    });
  }
  const holder = names.holder ?? "another page";
  const subject = entry.member
    ? `An entry deleted together with this one${
        names.member === undefined ? "" : ` (${names.member})`
      } had ${where}, which is now the address of ${holder}`
    : `${where} is now the address of ${holder}`;
  // A page the caller may not read is changed by someone who may.
  const next =
    names.holder === undefined
      ? "Ask someone who can edit that page to change its address, then restore this entry again."
      : "Give that page another address, then restore this entry again.";
  return NextlyError.duplicate({
    message: `${subject}, so this entry cannot be restored. ${next}`,
    logContext: {
      reason: "public-address-held-on-restore",
      trashId,
      address,
      holder: clash.entry,
      heldBy,
      ...log,
    },
  });
}

/** Who restores, as the trash knows them. */
type Caller = DeletedReadCaller;

/**
 * `error` as `caller` is told it: a restore refused over an address names the
 * page holding it where the caller may read every entry of its collection,
 * and a member only where they may read that collection's deleted entries;
 * any other error is answered as it is.
 */
export async function restoreRefusalFor(
  error: unknown,
  caller: Caller,
  trashId: string
): Promise<unknown> {
  const kept =
    typeof error === "object" && error !== null && refused.get(error);
  if (!kept) return error;
  const { clash, entry, own } = kept;
  if (own) return error;
  try {
    return refusalOf(clash, entry, trashId, {
      holder: await holderName(caller, clash.heldBy, clash.address.locale),
      ...(entry.member && entry.nameable
        ? { member: await memberName(entry.collection, clash.document) }
        : {}),
    });
  } catch (namingFailed) {
    // Naming is a courtesy: a check or read that fails while working it out
    // leaves the refusal naming nothing, rather than turning the refusal into
    // a failure of its own. The log keeps why.
    return refusalOf(
      clash,
      entry,
      trashId,
      {},
      {
        log: {
          namingFailed:
            namingFailed instanceof Error
              ? namingFailed.message
              : String(namingFailed),
        },
      }
    );
  }
}

/**
 * The page holding an address, as the caller may be told it, or undefined
 * where they may not: never a holder of no collection of the site (a
 * plugin's own, such as a redirect), and only to trusted code or a caller
 * who may read every entry of its collection, since a read rule's filter
 * cannot be judged here without a read of the entry for them. Named by its
 * label as it is now, from a field with no read rule of its own, the
 * record's label standing in only where none is read.
 */
async function holderName(
  caller: Caller,
  heldBy: AddressHolderShape,
  locale: string
): Promise<string | undefined> {
  const collection = await collectionOf(heldBy.collection);
  if (collection === undefined) return undefined;
  if (caller.overrideAccess !== true) {
    const read = await entityReadFor(collection.slug, deletedReaderOf(caller));
    if (read.allowed !== true) return undefined;
  }
  const label =
    (await labelNow(collection, heldBy.id, locale)) ??
    recordedLabel(collection, heldBy);
  return label === undefined
    ? `an entry of "${collection.slug}"`
    : `"${label}" in "${collection.slug}"`;
}

/**
 * The holder's label as it is now, read as trusted code; undefined where none
 * is read. A read that fails names no label: the refusal stands either way,
 * and the record's label stands in.
 */
async function labelNow(
  collection: NonNullable<Awaited<ReturnType<typeof collectionOf>>>,
  id: string,
  locale: string
): Promise<string | undefined> {
  let document: unknown;
  try {
    const found = await getService("collectionsHandler")
      .getEntryService()
      .getEntry({
        collectionName: collection.slug,
        entryId: id,
        overrideAccess: true,
        depth: 0,
        status: "all",
        locale,
      });
    document = found.success ? found.data : undefined;
  } catch {
    return undefined;
  }
  if (!isDocument(document)) return undefined;
  return trashLabelOf(collection.slug, document, collection.fields)?.label;
}

/** Whether a read answered a document: a plain object, not a list. */
function isDocument(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The label the record kept for the holder, where its title has no read
 * rule of its own: the record takes a page's label from its title.
 */
function recordedLabel(
  collection: NonNullable<Awaited<ReturnType<typeof collectionOf>>>,
  heldBy: AddressHolderShape
): string | undefined {
  if (heldBy.label === undefined || heldBy.label === "") return undefined;
  return trashLabelOf(
    collection.slug,
    { title: heldBy.label },
    collection.fields
  )?.label;
}

/** A member as the refusal names it: its label and its collection. */
async function memberName(
  slug: string,
  document: Record<string, unknown>
): Promise<string> {
  const collection = await collectionOf(slug);
  const label =
    collection === undefined
      ? undefined
      : trashLabelOf(slug, document, collection.fields)?.label;
  return label === undefined ? `in "${slug}"` : `"${label}" in "${slug}"`;
}

/**
 * The address part of a restore's dependencies: none where `reclaim` is
 * undefined (no plugin keeps a record of addresses), so the restore does no
 * address work; otherwise the re-claim, with a reader for the entry's
 * collection and for each collection of what its deletion took, by the slug
 * each has now. Each reader is made here, before the transaction, since
 * making one reads what a read inside it can only consult.
 */
export async function restoreAddressDeps(
  reclaim: Reclaim | undefined,
  at: {
    trashId: string;
    slug: string;
    reader: EntryReader;
    deletedWith: readonly { collection: string; collectionId?: string }[];
    readerOf(slug: string): Promise<EntryReader>;
  }
): Promise<Pick<RestoreDeps, "reclaimAddresses">> {
  if (reclaim === undefined) return {};
  const readers = new Map<string, EntryReader>([[at.slug, at.reader]]);
  for (const member of at.deletedWith) {
    const now = await collectionOf(member.collection, member.collectionId);
    if (now === undefined || readers.has(now.slug)) continue;
    readers.set(now.slug, await at.readerOf(now.slug));
  }
  return {
    reclaimAddresses: reclaimAddressesWith(reclaim, readers, at.trashId),
  };
}
