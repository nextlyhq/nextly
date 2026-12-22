/**
 * What a restore of a trashed entry reads and answers: the collection and field
 * groups it puts the entry back into, what it reads besides the database, and
 * its result. Kept apart from the restore itself so the parts of a restore
 * that live in their own files share them without importing the restore.
 *
 * @module domains/trash/restore-types
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import type { SensitiveFieldSource } from "../webhooks/sensitive-fields";

import type { EntityFieldsOf } from "./restore-relations";

/**
 * A field of the collection as the restore reads it: what the site's event
 * strips by, and whether its value is unique.
 */
export type RestoreField = SensitiveFieldSource & {
  options?: unknown;
  unique?: unknown;
};

/** The collection a trashed entry belonged to, as it is now. */
export interface RestoreCollection {
  tableName: string;
  fields: readonly RestoreField[];
  /**
   * Whether it has the Draft/Published lifecycle: only then is `status` its
   * system column, which a restore puts back as a draft. Without it a field
   * named `status` is the author's own, kept as it was.
   */
  lifecycle: boolean;
  /** Its registry id: another collection made under the same slug has another. */
  id?: string;
}

/** What a restore reads besides the database. */
export interface RestoreDeps {
  adapter: Pick<
    DrizzleAdapter,
    | "transaction"
    | "select"
    | "tableExists"
    | "tableExistsThrough"
    | "getCapabilities"
  >;
  /**
   * The collection as it is now, with its slug now: found by its registry
   * `id` where one is given, so a rename since still finds it, and by `slug`
   * otherwise; undefined where it is gone.
   */
  collectionOf(
    slug: string,
    id?: string
  ): Promise<(RestoreCollection & { slug: string }) | undefined>;
  /**
   * Whether the caller may read a deleted document of the collection `slug`:
   * a conflicting value of an entry the deletion took with the trashed one is
   * answered only then. Left out for trusted code, which may read every one.
   */
  mayReadDeleted?(slug: string): Promise<boolean>;
  /** Every field group's table and fields, as they are now. */
  fieldGroups(): Promise<
    readonly {
      slug: string;
      tableName: string;
      fields: readonly RestoreField[];
    }[]
  >;
  /** The fields of a collection or Single, as they are now. */
  entityFieldsOf: EntityFieldsOf;
  /**
   * Takes the entry, on the restore's transaction, out of every release not
   * yet out that would publish it, answering each release changed.
   */
  withdrawFromReleases(
    tx: TransactionContext,
    entry: { collection: string; id: string }
  ): Promise<TakenOutOfRelease[]>;
  /**
   * The entry `id`, read on the restore's transaction once its rows are
   * back, as the write events carry it (the same assembly a delete's event
   * document is read by); undefined where it is not there.
   */
  eventDocument(
    tx: TransactionContext,
    id: string
  ): Promise<
    { document: Record<string, unknown>; locale?: string } | undefined
  >;
  /**
   * Puts the public addresses of the entry and of each entry its deletion
   * took with it back in step, on the restore's transaction, once their rows
   * are back and before anything is recorded as restored: throws where
   * another page holds one now, which rolls the whole restore back. Supplied
   * only where a plugin keeps a record of who holds each address; left out,
   * the restore does no address work.
   */
  reclaimAddresses?(
    tx: TransactionContext,
    entries: readonly RestoredEntryRef[]
  ): Promise<void>;
}

/**
 * An entry a restore has written back, as its addresses are re-claimed: the
 * entry itself (`member` false) or one its deletion took with it, by its
 * collection's slug now, and whether the caller may be told which entry a
 * member is (`nameable`), by the rule a restore's other refusals name one by.
 */
export interface RestoredEntryRef {
  collection: string;
  id: string;
  member: boolean;
  nameable: boolean;
}

/**
 * A release a restore took the entry out of: one that would have published
 * it at its instant, where a restore brings the entry back as a draft. An
 * ordinary release loses the entry; a single-document release, whose one
 * document it was, is cancelled and keeps it.
 */
export interface TakenOutOfRelease {
  releaseId: string;
  title: string;
  cancelled: boolean;
}

/** One value another entry has taken since the item was trashed. */
export interface TrashConflict {
  /** The field whose value is taken. */
  field: string;
  /**
   * The value the trashed entry held; left out where the field has its own
   * read rule, which a restore cannot judge for a row that is not there.
   */
  value?: unknown;
  /** The language the value is in, for a translated field. */
  locale?: string;
}

/** What a restore is asked to do. */
export interface RestoreEntryInput {
  trashId: string;
  /** Who restores it. */
  actor: RequestActor;
  actorName?: string | null;
}

/**
 * What a restore could not put back as it was: links to or from entries
 * deleted since, its own relation fields whose target was deleted since, put
 * back empty, and the releases that would have published it, which it was
 * taken out of. Present only where there is any.
 */
export interface NotPutBack {
  links: number;
  relationsCleared: string[];
  releases: TakenOutOfRelease[];
}

export type RestoreEntryResult =
  | {
      restored: true;
      collection: string;
      id: string;
      notPutBack?: NotPutBack;
    }
  | { restored: false; conflicts: TrashConflict[] };

/** A field group's table and fields, as the registry holds them now. */
export interface RestoreFieldGroup {
  slug: string;
  tableName: string;
  fields: readonly RestoreField[];
}
