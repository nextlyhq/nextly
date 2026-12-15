/**
 * One default template per collection, and any named alternates: which
 * collections may have one, and the guard that keeps a second default out
 * and names the first, gives an alternate only to a collection with a
 * default, and keeps one collection's templates' names apart.
 *
 * The `collection` field is unique, so the database itself refuses a second
 * default template for a collection, on every dialect, under concurrent writes, and
 * whatever a hook running after this guard does to the data: the invariant
 * lives in the index over the value stored, not in anything a hook computes.
 * It holds whatever a template's state, so publishing, unpublishing, a
 * working draft's promotion and a restore cannot make two: a collection has
 * one template document, and a new design for a live template is that
 * template's working draft.
 *
 * The guard below judges a new template's collection and, before the
 * database is asked, finds the template already drawing it, so the refusal
 * names it. Two creates racing past that read both reach the index, and the
 * one that loses is refused there with the database's own duplicate error;
 * the template route reads the holder again and names it.
 *
 * @module templates/template-guard
 */
import {
  NextlyError,
  type PluginCollectionTransaction,
} from "@nextlyhq/plugin-sdk";

import {
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";
import type { TemplateTargets } from "../fields/list-query-judgement";
import { JUDGEMENT_CONTEXT } from "../judged-writes";

import {
  designShapeProblem,
  designShapeRefusal,
  isAlternate,
  isConverting,
  isEntryDesign,
  withAlternateKept,
  withoutEmptyEntryFields,
} from "./entry-designs";
import type { TemplateRetargetVerdict } from "./template-actions-contract";
import type { PickServices } from "./template-picks";
import {
  TEMPLATE_ENTRY_ADDRESS_FIELD,
  TEMPLATE_TARGET_FIELDS,
} from "./template-preview-contract";
import {
  addressRefusal,
  heldAddressMessage,
  storedAddressOf,
  storedAddressProblem,
  writtenAddressOf,
  TEMPLATE_ADDRESS_FIELD,
  type AddressHolderRead,
} from "./template-routing";
import { templateTargetOf } from "./template-target";

/** The template drawing a collection, as a refusal names it. */
export interface TemplateHolder {
  readonly id: string;
  readonly title: string;
}

/** The template drawing `collection`, read as the system, or `null`. */
export type TemplateHolderRead = (
  collection: string
) => Promise<TemplateHolder | null>;

/** The part of the plugin's own reads the holder lookup makes. */
export interface OwnTemplateReads {
  listEntries(
    slug: string,
    options: {
      where: Record<string, unknown>;
      pagination: { limit: number; page?: number };
      sort?: { field: string; direction: "asc" | "desc" };
      /** The columns read, where a read needs only some of them. */
      select?: Record<string, boolean>;
      depth: number;
    }
  ): Promise<{ data: readonly unknown[] }>;
}

/**
 * The holder lookup over the plugin's own reads: hook-free and as the system,
 * so a site's read hook cannot hide the template that draws a collection, and
 * every state of it is seen, a draft included.
 */
export function templateHolderReader(
  own: OwnTemplateReads,
  templatesCollection: string
): TemplateHolderRead {
  return async collection => {
    const found = await own.listEntries(templatesCollection, {
      where: { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
      pagination: { limit: 1 },
      depth: 0,
    });
    const row = found.data[0] as Record<string, unknown> | undefined;
    if (row === undefined || typeof row.id !== "string") return null;
    return { id: row.id, title: titleOf(row.title) };
  };
}

/** One of a collection's templates, its default or an alternate, by its name. */
export interface NamedTemplate {
  readonly id: string;
  readonly title: string;
  /** Whether it is the collection's default template. */
  readonly isDefault: boolean;
}

/** A collection's templates, read as the system in every state, or none. */
export type CollectionTemplatesRead = (
  collection: string
) => Promise<readonly NamedTemplate[]>;

/**
 * How many of a collection's templates one read takes: the largest page a
 * read answers, so a collection with more is read a page at a time.
 */
export const COLLECTION_TEMPLATES_PAGE = 500;

/**
 * The reader of a collection's templates over the plugin's own reads, hook-free
 * and as the system, as the holder lookup is: its default and every alternate,
 * each by its title, so a second template given a name the collection already
 * uses is refused whoever may see the first.
 */
export function collectionTemplatesReader(
  own: OwnTemplateReads,
  templatesCollection: string
): CollectionTemplatesRead {
  return async collection => {
    const rows: unknown[] = [];
    // A page at a time, in one order, until a short page: a read answers at
    // most a page, so a name past the first would otherwise go unseen.
    for (let page = 1; ; page += 1) {
      const found = await own.listEntries(templatesCollection, {
        where: {
          or: [
            { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
            { [TEMPLATE_ALTERNATE_OF_FIELD]: { equals: collection } },
          ],
        },
        pagination: { limit: COLLECTION_TEMPLATES_PAGE, page },
        sort: { field: "id", direction: "asc" },
        // The columns a name is judged by: a template's design document can
        // be large, and many alternates are read here.
        select: {
          id: true,
          title: true,
          [TEMPLATE_COLLECTION_FIELD]: true,
          [TEMPLATE_ALTERNATE_OF_FIELD]: true,
        },
        depth: 0,
      });
      rows.push(...found.data);
      if (found.data.length < COLLECTION_TEMPLATES_PAGE) break;
    }
    return rows.flatMap(value => {
      const row = recordOf(value);
      if (row === null || typeof row.id !== "string") return [];
      // Compared again exactly: a database may compare the text loosely.
      const isDefault = row[TEMPLATE_COLLECTION_FIELD] === collection;
      if (!isDefault && row[TEMPLATE_ALTERNATE_OF_FIELD] !== collection) {
        return [];
      }
      return [{ id: row.id, title: titleOf(row.title), isDefault }];
    });
  };
}

/**
 * A template's name as two are compared: trimmed, composed and without case,
 * so "Jobs · Featured" and " jobs · featured" are one name.
 */
export function nameKeyOf(title: unknown): string {
  return typeof title === "string"
    ? title.trim().normalize("NFC").toLowerCase()
    : "";
}

/**
 * The refusal of a name another of the collection's templates already has,
 * naming that template, or null where the name is free. `self` is the
 * template being written, never its own rival.
 */
export function sameNameProblem(
  collection: string,
  title: unknown,
  templates: readonly NamedTemplate[],
  self: string | null
): string | null {
  const key = nameKeyOf(title);
  if (key === "") return null;
  const rival = templates.find(
    template => template.id !== self && nameKeyOf(template.title) === key
  );
  return rival === undefined
    ? null
    : `The collection "${collection}" already has a template named "${rival.title}". Give this one another name.`;
}

/** The refusal of a template's name, on its title field. */
function templateNameRefusal(message: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path: "title", code: "TEMPLATE_NAME_TAKEN", message }],
    logContext: { reason: "template-name-taken" },
  });
}

/**
 * The collections stored templates draw, by template id, read as the system
 * over the plugin's own reads, every state of each, in ONE read however many
 * ids are asked: a template missing from the answer is not stored or names
 * none. What template lists are judged against when a save does not carry
 * the collection, and when a component save judges the templates placing it.
 */
function templateTargetsReader(
  own: OwnTemplateReads,
  templatesCollection: string
): (ids: readonly string[]) => Promise<ReadonlyMap<string, string>> {
  return async ids => {
    const targets = new Map<string, string>();
    if (ids.length === 0) return targets;
    const found = await own.listEntries(templatesCollection, {
      where: { id: { in: [...ids] } },
      pagination: { limit: ids.length },
      depth: 0,
    });
    for (const value of found.data) {
      const row = recordOf(value);
      // A collection's template names it as `collection`, an entry's own
      // design as `entryCollection`: the one rule `templateTargetOf` keeps.
      const target = templateTargetOf(row);
      if (typeof row?.id === "string" && target !== undefined) {
        targets.set(row.id, target.collection);
      }
    }
    return targets;
  };
}

/**
 * Where templates live and what each stored one draws, as a save's
 * judgement reads them (`TemplateTargets`): the templates collection under
 * the host's name for it, the fields a template names its collection in,
 * and the reader of those collections from the stored templates.
 */
export function templateTargets(
  own: OwnTemplateReads,
  templatesCollection: string
): TemplateTargets {
  return {
    collection: templatesCollection,
    fields: TEMPLATE_TARGET_FIELDS,
    storedTargetsOf: templateTargetsReader(own, templatesCollection),
  };
}

/**
 * The lookup of the template storing an address, over the plugin's own reads,
 * hook-free and as the system, as the holder lookup above is, so a read hook
 * cannot hide the collection an address belongs to.
 */
export function addressHolderReader(
  own: OwnTemplateReads,
  templatesCollection: string
): AddressHolderRead {
  return async address => {
    const found = await own.listEntries(templatesCollection, {
      where: { [TEMPLATE_ADDRESS_FIELD]: { equals: address } },
      pagination: { limit: 10 },
      depth: 0,
    });
    // Matched again exactly: a database may compare text loosely.
    for (const entry of found.data) {
      const row = recordOf(entry);
      const collection = row?.[TEMPLATE_COLLECTION_FIELD];
      if (
        row?.[TEMPLATE_ADDRESS_FIELD] === address &&
        (typeof row.id === "string" || typeof row.id === "number") &&
        typeof collection === "string"
      ) {
        return { id: String(row.id), collection };
      }
    }
    return null;
  };
}

/** How many templates one read of every stored address takes. */
const ADDRESS_READ_PAGE = 100;

/**
 * Every collection whose template stores an address, with it, as last
 * committed: the plugin's own read, hook-free and as the system. A site has
 * a template per collection at most, so the walk is short.
 */
export function storedAddressesReader(
  own: OwnTemplateReads,
  templatesCollection: string
): () => Promise<ReadonlyMap<string, string>> {
  return async () => {
    const addresses = new Map<string, string>();
    for (let page = 1; ; page += 1) {
      const found = await own.listEntries(templatesCollection, {
        where: {},
        pagination: { limit: ADDRESS_READ_PAGE, page },
        // A unique order, so no template moves between pages of the walk.
        sort: { field: "id", direction: "asc" },
        depth: 0,
      });
      for (const entry of found.data) {
        const row = recordOf(entry);
        const collection = row?.[TEMPLATE_COLLECTION_FIELD];
        const address = storedAddressOf(row?.[TEMPLATE_ADDRESS_FIELD]);
        if (typeof collection === "string" && address !== null) {
          addresses.set(collection, address);
        }
      }
      if (found.data.length < ADDRESS_READ_PAGE) return addresses;
    }
  };
}

/** A stored title as a refusal names it. */
function titleOf(value: unknown): string {
  const title = typeof value === "string" ? value.trim() : "";
  return title === "" ? "Untitled" : title;
}

/**
 * Whether the person refused may read the holder, so the refusal names it by
 * its title, or only by its id.
 */
export type MayReadTemplate = (id: string) => Promise<boolean>;

/**
 * The refusal of a second template for `collection`, naming the first: by its
 * title where the person may read it, by its id where they may not.
 */
export async function secondTemplateRefusal(
  collection: string,
  holder: TemplateHolder,
  mayRead: MayReadTemplate
): Promise<NextlyError> {
  const named = (await mayRead(holder.id).catch(() => false))
    ? `"${holder.title}" (${holder.id})`
    : `a template you cannot open (${holder.id})`;
  return NextlyError.conflict({
    reason: "state",
    message:
      `The collection "${collection}" already has a default template: ${named}. ` +
      "A collection has one default template; change that one, or make this one an alternate of it.",
    logContext: {
      reason: "second-collection-template",
      collection,
      holder: holder.id,
    },
  });
}

/** A collection's record as the registry answers it, or `null` when absent. */
export type CollectionRecordRead = (
  slug: string
) => Promise<Record<string, unknown> | null>;

/**
 * The one rule for pointing a saved template at another collection, asked by
 * the guard of every write that changes it and by the template form, through
 * the retarget route, before it offers the change.
 *
 * A template keeps the collection it draws while that collection exists
 * under its name: only a renamed or removed one may be replaced, so a rename
 * never strands its design. And a template storing an address moves live
 * addresses wherever it draws, so it is pointed elsewhere only once that
 * address is removed, which needs the routing permission.
 *
 * The collection is asked first: while it exists, removing the address would
 * not let the change through, so naming the address would send an editor to
 * take a collection's addresses down for nothing. `read` is `null` where
 * nothing may be read, inside a transaction whose dry run judged the write
 * before, and the address alone is judged.
 */
export async function retargetVerdict(
  collection: unknown,
  address: string | null,
  read: CollectionRecordRead | null
): Promise<TemplateRetargetVerdict> {
  if (
    read !== null &&
    typeof collection === "string" &&
    (await read(collection)) !== null
  ) {
    return "collection-exists";
  }
  return address === null ? "allowed" : "address-blocks";
}

/** The field whose value is an entry's part of its address. */
const ENTRY_ADDRESS_FIELD = TEMPLATE_ENTRY_ADDRESS_FIELD;

/**
 * Why `collection` cannot have a template, or `null` when it can.
 *
 * A template draws a collection's entries at their own addresses, and an
 * entry's part of its address is its `slug` text field, so a collection
 * without one has nothing to serve an entry at. The page builder's own
 * collections are refused: a page is served as itself, and the stores pages
 * are built from are never served at all. So is a collection kept out of the
 * admin, as a plugin's private bookkeeping is.
 */
export async function templateCollectionProblem(
  collection: string,
  read: CollectionRecordRead,
  ownCollections: ReadonlySet<string>
): Promise<string | null> {
  // The plugin's own collections are judged before anything is read.
  return ownCollections.has(collection)
    ? templateRecordProblem(collection, null, ownCollections)
    : templateRecordProblem(collection, await read(collection), ownCollections);
}

/**
 * {@link templateCollectionProblem}'s judgement of a record already in hand:
 * the registry's, on a write, or the site's code declaring the collection,
 * which the page builder reads without a statement.
 */
export function templateRecordProblem(
  collection: string,
  record: Record<string, unknown> | null,
  ownCollections: ReadonlySet<string>
): string | null {
  if (ownCollections.has(collection)) {
    return `"${collection}" belongs to the page builder, and its documents are not drawn with a template.`;
  }
  if (record === null) {
    return `There is no collection "${collection}" to give a template.`;
  }
  // A plugin's private collection is recorded as hidden from the admin, which
  // is the one trace of it the registry keeps; a collection kept out of the
  // admin is no one's content to design an entry page for.
  if (record.internal === true || recordOf(record.admin)?.hidden === true) {
    return `The collection "${collection}" is kept out of the admin, so its entries are not drawn with a template.`;
  }
  return hasAddressField(record)
    ? null
    : `The collection "${collection}" has no text field named "${ENTRY_ADDRESS_FIELD}", ` +
        "so its entries have no address to be served at. Add one, then give it a template.";
}

/** Whether a registry record declares a top-level `slug` text field. */
function hasAddressField(record: Record<string, unknown>): boolean {
  const own = Array.isArray(record.fields) ? record.fields : null;
  const schema = record.schemaDefinition;
  const nested =
    typeof schema === "object" &&
    schema !== null &&
    Array.isArray((schema as { fields?: unknown }).fields)
      ? (schema as { fields: unknown[] }).fields
      : null;
  return (own ?? nested ?? []).some(
    value =>
      typeof value === "object" &&
      value !== null &&
      (value as { name?: unknown }).name === ENTRY_ADDRESS_FIELD &&
      (value as { type?: unknown }).type === "text"
  );
}

/** The refusal of a template for a collection that cannot have one. */
export function templateCollectionRefusal(message: string): NextlyError {
  return NextlyError.validation({
    errors: [
      { path: TEMPLATE_COLLECTION_FIELD, code: "NOT_TEMPLATABLE", message },
    ],
    logContext: { reason: "template-collection-refused" },
  });
}

/**
 * The hook context key a template action's own write carries when the action
 * asked the guard's questions before opening its transaction, and asks the
 * ones that can change meanwhile again inside it: giving an entry its own
 * design checks the entry before, and holds it in the write's transaction.
 */
export const ASKED_BEFORE_CONTEXT = "pageBuilder.templateAskedBefore";

/**
 * The hook context key under which the guard leaves, for the write's
 * in-transaction phase (`entry-design-write`), the collections a template
 * write names as the guard let it through: its `collection` and its
 * `entryCollection`, each as text or null for none.
 *
 * A collection the guard lets a write newly name has passed
 * {@link templateCollectionProblem}, here or in the template action that
 * asked before it wrote. A hook running after the guard can still rewrite
 * either field, so the phase lets a write newly name only a collection the
 * guard let through. It asks that rather than judging the collection
 * again: judging reads the collection's record, which inside the write's
 * transaction would take a second connection from the pool, and on a pool
 * of one wait for the connection the transaction holds.
 */
export const GUARDED_COLLECTIONS_CONTEXT =
  "pageBuilder.templateGuardedCollections";

/** The fields a template names the collection it draws from in. */
export const TEMPLATE_COLLECTION_FIELDS: readonly [
  typeof TEMPLATE_COLLECTION_FIELD,
  typeof TEMPLATE_ENTRY_COLLECTION_FIELD,
  typeof TEMPLATE_ALTERNATE_OF_FIELD,
] = [
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ALTERNATE_OF_FIELD,
] as const;

/** A collection field's value as it is compared: text, or null for none. */
export function namedCollection(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Leave in the write's shared hook context the collections the template
 * names as the guard let the write through ({@link GUARDED_COLLECTIONS_CONTEXT}):
 * what `data` names, and on an update, the stored row's for a field `data`
 * leaves out.
 */
function recordGuardedCollections(
  hook: Record<string, unknown>,
  data: Record<string, unknown> | null
): void {
  const shared = recordOf(hook.context);
  if (data === null || shared === null || !Object.isExtensible(shared)) return;
  const original =
    hook.operation === "create" ? null : recordOf(hook.originalData);
  const guarded: Record<string, string | null> = {};
  for (const field of TEMPLATE_COLLECTION_FIELDS) {
    guarded[field] = namedCollection(
      Object.prototype.hasOwnProperty.call(data, field)
        ? data[field]
        : original?.[field]
    );
  }
  shared[GUARDED_COLLECTIONS_CONTEXT] = guarded;
}

/** What the guard is built with. */
export interface TemplateGuardSetup {
  /** The RESOLVED templates slug: a host may rename it. */
  readonly templatesCollection: string;
  /** The page builder's own collections, by their resolved slugs. */
  readonly ownCollections: () => ReadonlySet<string>;
  readonly readCollection: CollectionRecordRead;
  readonly holderOf: TemplateHolderRead;
  /** A collection's templates, its default and its alternates, by name. */
  readonly templatesOf: CollectionTemplatesRead;
  /**
   * The title template `id`'s working draft holds, read as the system, or
   * null where no working draft waits: what a publish puts live.
   */
  readonly workingDraftTitleOf: (id: string) => Promise<string | null>;
  /** The reads and writes an entry's pick is kept with. */
  readonly picks: PickServices<PluginCollectionTransaction>;
  /** Whether `collection` holds an entry `id`, in any state, read as the system. */
  readonly entryExists: (collection: string, id: string) => Promise<boolean>;
  /**
   * Hold the entry's row for share until `tx` ends, and answer whether it
   * exists: a delete of the entry locks the row for update before removing
   * it, so giving the entry its own design and deleting it take turns.
   */
  readonly holdEntry: (
    tx: PluginCollectionTransaction,
    collection: string,
    id: string
  ) => Promise<boolean>;
  /** Each address declared in code, by collection slug. */
  readonly declaredAddresses: ReadonlyMap<string, string>;
  /** The template storing an address, read as the system. */
  readonly addressHolderOf: AddressHolderRead;
}

/** The parts of a `beforeChange` hook context the guard reads. */
interface GuardContext {
  readonly operation?: unknown;
  readonly data?: unknown;
  readonly originalData?: unknown;
  readonly executor?: unknown;
  /** The write's own hook context, which marks a judging write. */
  readonly context?: unknown;
  readonly user?: unknown;
  readonly req?: unknown;
}

/**
 * The hook registration the guard needs, in the shape the plugin's own
 * context offers it: a handler takes the hook context as it arrives, and the
 * guard reads only what it checks the shape of.
 */
export interface TemplateGuardHooks {
  hooks: {
    on(
      type: string,
      collection: string,
      handler: (context: unknown) => unknown
    ): void;
  };
}

/**
 * Register the guard on the templates collection.
 *
 * `beforeChange`, which runs after every `beforeCreate` and `beforeUpdate`
 * hook and after validation, still before the write. A hook running later
 * can still change the data: the unique indexes hold regardless, and the
 * template's in-transaction phase judges the row it commits again
 * (`entry-design-write`): what it serves, that the collections it names are
 * those the guard let through ({@link GUARDED_COLLECTIONS_CONTEXT}), and a
 * new own design's entry.
 */
export function registerTemplateGuard(
  ctx: TemplateGuardHooks,
  setup: TemplateGuardSetup
): void {
  ctx.hooks.on("beforeChange", setup.templatesCollection, async context => {
    const asked = recordOf(context) ?? {};
    // A restored version from before "Make it a template" keeps the row
    // the alternate it is now.
    const hook = keptAlternate(asked);
    const restored =
      hook === asked ? undefined : (recordOf(hook.data) ?? undefined);
    const addressed = (await guardAddress(setup, hook)) ?? restored;
    // A cleared input names no entry, as a cleared address is none: stored
    // as none rather than as an empty value the unique index would hold.
    const data =
      withoutEmptyEntryFields(addressed ?? recordOf(hook.data)) ?? addressed;
    await guardWrite(setup, data === undefined ? hook : { ...hook, data });
    recordGuardedCollections(hook, data ?? recordOf(hook.data));
    // The data as the guards left it, an emptied address or entry field made
    // none; undefined keeps the write's own.
    return data;
  });
}

/**
 * The hook context with its data as `withAlternateKept` leaves an update of
 * an alternate that restores a version from before it was made one, or as
 * it came.
 */
function keptAlternate(hook: Record<string, unknown>): Record<string, unknown> {
  if (hook.operation !== "update") return hook;
  const kept = withAlternateKept(
    recordOf(hook.originalData),
    recordOf(hook.data)
  );
  return kept === undefined ? hook : { ...hook, data: kept };
}

/**
 * Judge the address a write gives a template, when it gives one: its one
 * spelling, that it is not `/`, that no other collection is given it in code
 * or stores it, and that the template is a collection's own. An emptied
 * address, which a cleared input sends, is stored as none. Answers the data
 * to write where it changed it.
 *
 * Who may set it is not judged here: the field's create and update rules
 * take an address out of a write by anyone without the routing permission,
 * before this runs. The unique index refuses a second template storing an
 * address under concurrent writes; the template's in-transaction phase asks
 * the questions that need no read again, whichever path the write took.
 */
export async function guardAddress(
  setup: TemplateGuardSetup,
  context: GuardContext
): Promise<Record<string, unknown> | undefined> {
  const data = recordOf(context.data);
  if (
    data === null ||
    !Object.prototype.hasOwnProperty.call(data, TEMPLATE_ADDRESS_FIELD)
  ) {
    return undefined;
  }
  const address = writtenAddressOf(data[TEMPLATE_ADDRESS_FIELD]);
  const written =
    address === data[TEMPLATE_ADDRESS_FIELD]
      ? undefined
      : { ...data, [TEMPLATE_ADDRESS_FIELD]: address };
  const original = recordOf(context.originalData);
  if (
    address === null ||
    address === undefined ||
    (context.operation !== "create" &&
      address === storedAddressOf(original?.[TEMPLATE_ADDRESS_FIELD]))
  ) {
    return written;
  }
  const row = { ...original, ...data };
  const notHere = addressHolderProblem(row);
  if (notHere !== null) throw addressRefusal(notHere);
  const collection = row[TEMPLATE_COLLECTION_FIELD];
  const problem = storedAddressProblem(address, collection, {
    declared: setup.declaredAddresses,
  });
  if (problem !== null) throw addressRefusal(problem);
  // Text by now: anything else has a problem above.
  if (typeof address !== "string") return written;
  // Inside a caller's transaction a read would wait on the connection that
  // transaction holds, as `skipsReads` explains. A template action's dry run
  // asked who stores the address before it opened its transaction.
  if (context.executor !== undefined) {
    if (recordOf(context.context)?.[JUDGEMENT_CONTEXT] === true) return written;
    throw addressRefusal(
      "A template's address cannot be checked inside a bulk operation. Set it on the template on its own."
    );
  }
  const unserved = await addressCollectionProblem(setup, collection);
  if (unserved !== null) throw addressRefusal(unserved);
  const holder = await setup.addressHolderOf(address);
  if (holder !== null && holder.id !== original?.id) {
    throw addressRefusal(heldAddressMessage(address, holder));
  }
  return written;
}

/**
 * Why `collection`'s entries cannot be served under an address, or null
 * when they can: one that may not have a template at all (no `slug` text
 * field, kept out of the admin, gone, or the page builder's own), judged as a
 * new template's collection is, and a localized one, whose entries have a
 * slug and a state in each language, which one address per collection cannot
 * follow yet, as a collection given an address in code is refused at start.
 */
export async function addressCollectionProblem(
  setup: Pick<TemplateGuardSetup, "readCollection" | "ownCollections">,
  collection: unknown
): Promise<string | null> {
  if (typeof collection !== "string") return null;
  // One read of the collection's record, both questions asked of it, so a
  // change between two reads cannot pass each half.
  const record = await setup.readCollection(collection);
  const problem = await templateCollectionProblem(
    collection,
    () => Promise.resolve(record),
    setup.ownCollections()
  );
  if (problem !== null) return problem;
  return record?.localized === true
    ? `The collection "${collection}" is localized, and a localized collection's entries cannot be served under a template address yet.`
    : null;
}

/**
 * The address that holds a template to its collection: the write's own where
 * it names one, else the stored one, so a write that removes it may also
 * point the template elsewhere.
 */
function retargetAddressOf(
  data: Record<string, unknown>,
  original: Record<string, unknown> | null
): string | null {
  return storedAddressOf(
    Object.prototype.hasOwnProperty.call(data, TEMPLATE_ADDRESS_FIELD)
      ? data[TEMPLATE_ADDRESS_FIELD]
      : original?.[TEMPLATE_ADDRESS_FIELD]
  );
}

/** Refuse a change of collection the retarget rule does not allow, in its words. */
function refuseRetarget(
  verdict: TemplateRetargetVerdict,
  address: string | null
): void {
  if (verdict === "collection-exists") {
    throw templateCollectionRefusal(
      "A template's collection cannot be changed while that collection exists. Create a template for the other collection instead."
    );
  }
  if (verdict === "address-blocks") {
    throw addressRefusal(
      `This template serves its collection's entries at ${address ?? ""}. Remove its address before pointing it at another collection.`
    );
  }
}

/** Judge one write to a template's collection, refusing it or letting it through. */
export async function guardWrite(
  setup: TemplateGuardSetup,
  context: GuardContext
): Promise<void> {
  const data = recordOf(context.data);
  if (data === null) return;
  const creating = context.operation === "create";
  const original = creating ? null : recordOf(context.originalData);

  // What the template serves, read from the write alone, before anything
  // else: an own design names its entry and no collection, an alternate its
  // collection as an alternate, and no template changes what it serves but
  // an own design "Make it a template" turns into an alternate.
  const shape = designShapeProblem(
    creating ? null : (original ?? {}),
    data,
    isConverting(context.context)
  );
  if (shape !== null) throw designShapeRefusal(shape);
  const row = creating ? data : { ...original, ...data };
  if (
    await judgedAsOneEntrysOrAlternate(setup, context, row, {
      creating,
      original,
    })
  ) {
    return;
  }
  await judgeDefault(setup, context, data, { creating, original });
  await judgeName(setup, context, row, original);
}

/**
 * Judge a write to a collection's default template: it names its
 * collection, a new one a collection that may have one and has no other
 * default, and a saved one keeps its collection but as the retarget rule
 * allows.
 */
async function judgeDefault(
  setup: TemplateGuardSetup,
  context: GuardContext,
  data: Record<string, unknown>,
  write: {
    readonly creating: boolean;
    readonly original: Record<string, unknown> | null;
  }
): Promise<void> {
  const { creating, original } = write;
  const collection = data[TEMPLATE_COLLECTION_FIELD];
  const names = Object.prototype.hasOwnProperty.call(
    data,
    TEMPLATE_COLLECTION_FIELD
  );
  requireCollection(collection, creating || names);
  if (creating) {
    await judgeCollection(setup, context, collection, null);
    return;
  }
  if (!names || collection === original?.[TEMPLATE_COLLECTION_FIELD]) return;
  await judgeRetarget(setup, context, data, original);
}

/**
 * Refuse a default's write that must name its collection and does not. The
 * field itself is not required, since an own design leaves it empty, so it
 * is required here.
 */
function requireCollection(collection: unknown, asked: boolean): void {
  if (asked && (typeof collection !== "string" || collection === "")) {
    throw templateCollectionRefusal(
      "A template names the collection whose entries it draws."
    );
  }
}

/**
 * Judge a saved default pointed at another collection: allowed only as the
 * retarget rule says, never while its collection has alternates, and then
 * judged as a new template's collection is.
 */
async function judgeRetarget(
  setup: TemplateGuardSetup,
  context: GuardContext,
  data: Record<string, unknown>,
  original: Record<string, unknown> | null
): Promise<void> {
  const before = original?.[TEMPLATE_COLLECTION_FIELD];
  const reads = skipsReads(context) ? null : setup.readCollection;
  const address = retargetAddressOf(data, original);
  refuseRetarget(await retargetVerdict(before, address, reads), address);
  if (reads === null) return;
  await refuseRetargetWithAlternates(setup, before);
  const id = original?.id;
  await judgeCollection(
    setup,
    context,
    data[TEMPLATE_COLLECTION_FIELD],
    typeof id === "string" ? id : null
  );
}

/**
 * Judge `row` where it is an alternate or an entry's own design, answering
 * whether it was one: neither names a collection as a default does, so the
 * rest of the guard is not theirs.
 */
async function judgedAsOneEntrysOrAlternate(
  setup: TemplateGuardSetup,
  context: GuardContext,
  row: Record<string, unknown>,
  write: {
    readonly creating: boolean;
    readonly original: Record<string, unknown> | null;
  }
): Promise<boolean> {
  const { creating, original } = write;
  if (isAlternate(row)) {
    await judgeAlternate(setup, context, row, creating, original);
    return true;
  }
  if (!isEntryDesign(row)) return false;
  if (creating) await judgeEntryDesign(setup, context, row);
  return true;
}

/**
 * Refuse pointing a default at another collection while the collection it
 * drew has alternates: they, and the entries' picks of them, stay with that
 * collection, and would be left with no default to be alternates to.
 */
async function refuseRetargetWithAlternates(
  setup: TemplateGuardSetup,
  before: unknown
): Promise<void> {
  if (typeof before !== "string" || before === "") return;
  const templates = await setup.templatesOf(before);
  if (templates.some(template => !template.isDefault)) {
    throw templateCollectionRefusal(
      `The collection "${before}" has other templates beside this one. Delete them before pointing this template at another collection.`
    );
  }
}

/**
 * Judge an alternate template: a new one is given only to a collection that
 * may have a template and has its default, under a name none of the
 * collection's templates has; a saved one keeps its name apart from theirs
 * when it is renamed. "Make it a template" asked all of this before its
 * write, which turns an own design into one.
 */
async function judgeAlternate(
  setup: TemplateGuardSetup,
  context: GuardContext,
  row: Record<string, unknown>,
  creating: boolean,
  original: Record<string, unknown> | null
): Promise<void> {
  const collection = row[TEMPLATE_ALTERNATE_OF_FIELD];
  // Text here: the shape check refused an empty value.
  if (typeof collection !== "string") return;
  if (creating) {
    if (skipsReads(context)) return;
    const problem = await templateCollectionProblem(
      collection,
      setup.readCollection,
      setup.ownCollections()
    );
    if (problem !== null) throw templateCollectionRefusal(problem);
    if ((await setup.holderOf(collection)) === null) {
      throw templateCollectionRefusal(noDefaultMessage(collection));
    }
  }
  await judgeName(setup, context, row, creating ? null : original);
}

/**
 * The refusal of an alternate for a collection with no default template: the
 * default is what every entry that picks nothing is drawn with.
 */
export function noDefaultMessage(collection: string): string {
  return `The collection "${collection}" has no template yet. Give it its default template first; another template is an alternate to it.`;
}

/**
 * Judge a collection's template's name against the collection's other
 * templates, where the write gives one (see {@link nameProblem}). An own
 * design is named for its entry and is not judged.
 */
async function judgeName(
  setup: TemplateGuardSetup,
  context: GuardContext,
  row: Record<string, unknown>,
  original: Record<string, unknown> | null
): Promise<void> {
  // Inside a transaction the read would wait on the connection it holds
  // (see `skipsReads`): a template action asked the name before it opened
  // one, and a name, unlike a default, is not held by the database, so a
  // write made inside another's transaction is let through unasked rather
  // than refused.
  if (context.executor !== undefined) return;
  const problem = await nameProblem(
    setup,
    row,
    original,
    recordOf(context.data) ?? {}
  );
  if (problem !== null) throw templateNameRefusal(problem);
}

/**
 * Why the name `data` gives template `row` is refused, or null where it is
 * free or the write gives none. Every create gives one; an update gives one
 * when it renames, and a publish that sends no title gives its working
 * draft's, since that is the name it puts live: a draft renamed under a name
 * free at the time may meet a template given that name since.
 */
async function nameProblem(
  setup: TemplateGuardSetup,
  row: Record<string, unknown>,
  original: Record<string, unknown> | null,
  data: Record<string, unknown>
): Promise<string | null> {
  const collection = namedCollectionOf(row);
  if (collection === null) return null;
  const self = typeof original?.id === "string" ? original.id : null;
  const given = await nameGiven(setup, row, original, data);
  if (given === null) return null;
  return sameNameProblem(
    collection,
    given,
    await setup.templatesOf(collection),
    self
  );
}

/**
 * The name `data` gives template `row`, or null where it gives none it did
 * not already have: a create gives its title; an update its new title, or,
 * as a publish sending none, its working draft's.
 */
async function nameGiven(
  setup: TemplateGuardSetup,
  row: Record<string, unknown>,
  original: Record<string, unknown> | null,
  data: Record<string, unknown>
): Promise<unknown> {
  if (original === null) return row.title;
  const self = typeof original.id === "string" ? original.id : null;
  let given: unknown = null;
  if (Object.prototype.hasOwnProperty.call(data, "title")) {
    given = data.title;
  } else if (data.status === "published" && self !== null) {
    given = await setup.workingDraftTitleOf(self);
  }
  return given === null || nameKeyOf(given) === nameKeyOf(original.title)
    ? null
    : given;
}

/**
 * Why publishing template `row` would put live a name another of its
 * collection's templates has, asked as the publish's guard asks it, or
 * null. A template action asks it before its dry run's transaction, inside
 * which the guard does not read.
 */
export function publishNameProblem(
  setup: TemplateGuardSetup,
  row: Record<string, unknown>
): Promise<string | null> {
  return nameProblem(setup, row, row, { status: "published" });
}

/** The collection a template is named among: its default's or its alternate's. */
function namedCollectionOf(row: Record<string, unknown>): string | null {
  for (const field of [
    TEMPLATE_COLLECTION_FIELD,
    TEMPLATE_ALTERNATE_OF_FIELD,
  ]) {
    const value = row[field];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

/**
 * Judge a new own design's entry: one in a collection that may have a
 * template, and one that exists. Its uniqueness is the index's to hold.
 */
async function judgeEntryDesign(
  setup: TemplateGuardSetup,
  context: GuardContext,
  data: Record<string, unknown>
): Promise<void> {
  const collection = data[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const id = data[TEMPLATE_ENTRY_ID_FIELD];
  // Both are strings here: the shape check refused anything else.
  if (typeof collection !== "string" || typeof id !== "string") return;
  if (skipsReads(context)) return;
  const problem = await templateCollectionProblem(
    collection,
    setup.readCollection,
    setup.ownCollections()
  );
  if (problem !== null) {
    throw designShapeRefusal({
      path: TEMPLATE_ENTRY_COLLECTION_FIELD,
      message: problem,
    });
  }
  if (!(await setup.entryExists(collection, id))) {
    throw designShapeRefusal({
      path: TEMPLATE_ENTRY_ID_FIELD,
      message: `The collection "${collection}" has no entry "${id}" to give its own design.`,
    });
  }
}

/**
 * Judge the collection a template is to draw: one that may have a template,
 * and that no other template draws. `self` is the template being written, so
 * it is never named as its own rival.
 */
async function judgeCollection(
  setup: TemplateGuardSetup,
  context: GuardContext,
  collection: unknown,
  self: string | null
): Promise<void> {
  // A missing or empty value is the field's own `required` check's to refuse,
  // which has already run.
  if (typeof collection !== "string" || collection === "") return;

  if (skipsReads(context)) return;

  const problem = await templateCollectionProblem(
    collection,
    setup.readCollection,
    setup.ownCollections()
  );
  if (problem !== null) throw templateCollectionRefusal(problem);

  const holder = await setup.holderOf(collection);
  if (holder === null || holder.id === self) return;
  throw await secondTemplateRefusal(collection, holder, id =>
    mayReadAsWriter(context, setup.templatesCollection, id)
  );
}

/**
 * Whether a write is judged without reading, or refused for being in a
 * caller's transaction.
 *
 * Inside a caller's transaction every read the guard makes would take a
 * second connection, which on a small pool waits for the one that
 * transaction holds, while the transaction waits for this hook. A template
 * action's dry run asked the same questions before it opened its
 * transaction, so its judging write goes on to the index. Any other write in
 * a caller's transaction that names a collection is refused rather than let
 * through unjudged.
 */
function skipsReads(context: GuardContext): boolean {
  if (context.executor === undefined) return false;
  const marked = recordOf(context.context);
  if (marked?.[JUDGEMENT_CONTEXT] === true) return true;
  if (marked?.[ASKED_BEFORE_CONTEXT] === true) return true;
  throw templateCollectionRefusal(
    "A template's collection cannot be checked inside a bulk operation. Create or change the template on its own."
  );
}

/**
 * Whether the person making the write may read template `id`, through core's
 * own read access as that person. No person, or no Direct API on the hook's
 * request, answers no, so the refusal names the template by its id alone.
 */
async function mayReadAsWriter(
  context: GuardContext,
  templatesCollection: string,
  id: string
): Promise<boolean> {
  const nextly = directApiOf(context);
  if (nextly === null || recordOf(context.user) === null) return false;
  const row = await nextly.findByID({
    collection: templatesCollection,
    id,
    overrideAccess: false,
    user: context.user,
    status: "all",
    depth: 0,
  });
  return recordOf(row) !== null;
}

/** The one Direct API read the guard makes as the writer. */
interface ReadsById {
  findByID(args: Record<string, unknown>): Promise<unknown>;
}

/** The Direct API on the hook's request, or `null` where it carries none. */
function directApiOf(context: GuardContext): ReadsById | null {
  const nextly = recordOf(recordOf(context.req)?.nextly);
  return nextly !== null && typeof nextly.findByID === "function"
    ? (nextly as unknown as ReadsById)
    : null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Why a template row cannot hold an address at all, or null when it can.
 * Only a collection's base template holds one: the address is where the
 * collection's entries are served.
 */
export function addressHolderProblem(
  row: Readonly<Record<string, unknown>>
): string | null {
  // An entry's own design names the entry it draws, not a collection, and is
  // served at that entry's address.
  if (isEntryDesign(row)) {
    return "An entry's own design has no address of its own: it is drawn at its entry's address.";
  }
  if (isAlternate(row)) {
    return "An alternate template has no address of its own: its entries are served at the address of the collection's default template.";
  }
  const collection = row[TEMPLATE_COLLECTION_FIELD];
  return typeof collection === "string" && collection !== ""
    ? null
    : "Only a collection's template has an address: this template draws no collection.";
}
