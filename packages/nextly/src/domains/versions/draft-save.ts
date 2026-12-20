/**
 * Holding a save as the working draft, and keeping it in the history.
 *
 * A save that names no status on a published document does not change what is
 * live: it is stored as the document's working draft, one row per document and
 * language that every later save rewrites. On its own that row keeps only the
 * newest save, credited to whoever saved last. So the same step also records
 * the save as a durable version, numbered, retried and retained like every
 * other version, and credited to the person who made it.
 *
 * Both steps live here, behind one function, so no write path can hold a draft
 * without recording it. The version mirrors the draft row it was saved into:
 * the same language key and the same snapshot. A write path that stores
 * several drafts in one save (one per part of a document) calls this once per
 * draft, and each part's save becomes that part's version.
 *
 * @module domains/versions/draft-save
 */

import type { FieldConfig } from "../../collections/fields/types";
import type { SystemColumnEntity } from "../../lib/system-columns";
import {
  fieldsOfRow,
  isDecimalOfRow,
  writtenOtherwise,
} from "../field-groups/decimals-by-value";
import { withInstancesAlike } from "../field-groups/one-instance";
import { componentRowContentEntries } from "../field-groups/storage/component-row-content";

import { NO_PART, type ChangedParts } from "./changed-parts";
import type { VersionsDbApi } from "./db-api";
import { draftSlotParts } from "./part-drafts";
import { resolveComponentSchemas } from "./restore-version";
import { sourcesHeld, type FieldSources } from "./restored-from";
import { documentSystemKeys } from "./snapshot-system-keys";
import type { VersionCaptureService } from "./version-capture-service";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/** One held save. */
export interface DraftSaveInput {
  ref: VersionRef;
  /** The working draft's language key: null for a document with no languages. */
  locale: string | null;
  /**
   * The language the save's version is recorded under, when it is not the
   * draft's key. A document without languages keys its draft under none, yet
   * a snapshot carrying a component was read in the default language, and
   * every other save of it is recorded under that; its draft's version is
   * recorded the same way, so a comparison pairs them. Absent: the draft's key.
   */
  versionLocale?: string | null;
  /** The working draft after this save, as it is stored. */
  snapshot: Record<string, unknown>;
  /**
   * What this save replaces: the previous working draft, or the live document
   * on the first held save. A save whose content equals it records no version.
   */
  replaces: Record<string, unknown>;
  /** Who saved, or null when the write carried no person. */
  createdBy: string | null;
  /** The version this save restored, when it is a restore. */
  sourceVersionNo?: number | null;
  /** The fields named as restored, and their versions; see `restored-from`. */
  restoredFrom?: FieldSources;
  /**
   * The parts this save wrote, which its version records: the language it
   * held values in and whether it held shared ones (`partsWritten`), or the
   * shared part alone for a document kept as one part.
   */
  changedParts: ChangedParts;
  /**
   * Durable versions kept for the document, from its versions config; `false`
   * or omitted leaves history unbounded, as for every capture.
   */
  maxPerDoc?: number | false;
  /**
   * Stores the working draft in place of the one-row write, on the same
   * handle: under per-language storage a held save keeps a shared draft and a
   * language's draft (`part-drafts`) rather than one row of the whole
   * document. The version below is recorded from `snapshot` either way. Each
   * draft row it stores records the part it holds (`draftSlotParts`).
   */
  storeWorkingDraft?: (repo: VersionsRepository) => Promise<void>;
}

/** The version a held save recorded, or null when it changed nothing. */
export interface DraftSaveResult {
  versionNo: number | null;
}

/** The language a held save's version is recorded under. */
function versionLocaleOf(input: DraftSaveInput): string | null {
  return input.versionLocale === undefined ? input.locale : input.versionLocale;
}

/**
 * The name a version carries that keeps what a restore set aside: the content
 * a restore replaced, so history reads it as the undo point it is rather
 * than an ordinary save.
 */
export const BEFORE_RESTORE_LABEL = "Before restore";

/**
 * Store the working draft and record the save as a version, inside `tx`.
 *
 * The version's snapshot leaves out `status`. A held draft is built on the live
 * document, so its snapshot carries the live status, which says nothing about
 * the save. The version row's own `status` (`draft`) is what the version is,
 * and a restore of a snapshot that names no status cannot publish or unpublish
 * anything: on a published document it is held as a draft, like any save.
 */
export async function storeDraftSave(
  tx: VersionsDbApi,
  capture: VersionCaptureService,
  input: DraftSaveInput
): Promise<DraftSaveResult> {
  const repo = new VersionsRepository(tx);
  if (input.storeWorkingDraft) {
    await input.storeWorkingDraft(repo);
  } else {
    await repo.upsertWorkingDraft({
      ref: input.ref,
      locale: input.locale,
      snapshot: input.snapshot,
      createdBy: input.createdBy,
      // The one draft of the slot records the part that slot holds.
      parts: draftSlotParts(input.locale),
    });
  }
  const entity = input.ref.scopeKind === "single" ? "single" : "collection";
  const isRestore = typeof input.sourceVersionNo === "number";
  // A save that changes nothing captures no version, a restore included. A
  // restore's version is one retention keeps whatever the cap, so a repeated
  // restore of what the draft holds would otherwise keep a row each time. It
  // still leaves its trace: the save's event records every restore, naming its
  // version, with or without a version of its own (`recordSaveEvent`).
  if (await holdsSameContent(tx, input.snapshot, input.replaces, entity)) {
    return { versionNo: null };
  }

  // A restore held as a draft replaces the working draft, not the live row, so
  // what it replaces is the undo point: recorded first, under the name every
  // restore's undo point carries, so it takes the number just below the
  // restore's own, which retention keeps. No retention runs here; the restore's
  // capture below trims once, with that protection in place.
  if (isRestore) {
    await capture.capture(tx, {
      ref: input.ref,
      status: "draft",
      snapshot: withoutStatus(input.replaces),
      createdBy: input.createdBy,
      locale: versionLocaleOf(input),
      // What the draft held before the restore, which this version writes
      // nowhere: it changes no part.
      changedParts: NO_PART,
      label: BEFORE_RESTORE_LABEL,
      // A held draft exists only under the Draft/Published lifecycle.
      lifecycle: true,
    });
  }

  const recorded = withoutStatus(input.snapshot);
  const fieldSources = input.restoredFrom
    ? await sourcesHeld(tx, input.ref, input.restoredFrom, recorded)
    : undefined;
  const { versionNo } = await capture.capture(tx, {
    ref: input.ref,
    status: "draft",
    snapshot: recorded,
    createdBy: input.createdBy,
    locale: versionLocaleOf(input),
    sourceVersionNo: input.sourceVersionNo ?? null,
    fieldSources: fieldSources ?? null,
    changedParts: input.changedParts,
    maxPerDoc: input.maxPerDoc,
    lifecycle: true,
  });
  return { versionNo };
}

/** A snapshot without the live status a held draft is built on. */
function withoutStatus(
  snapshot: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => key !== "status")
  );
}

/**
 * Whether two document snapshots hold the same content: equal in every key an
 * editor writes, whatever their framework keys (id, timestamps, author, status)
 * say. A save moves `updatedAt` every time, so comparing whole snapshots would
 * call every save a change.
 *
 * A component instance (a nested row that names its component type) is a row of
 * its own, and a save rewrites its timestamps too, so those are left out of
 * it as well. A plain group has no framework columns: a key there is content.
 *
 * Nor does it matter in which shape a field holds its one instance of several field groups, in the
 * list a read gives or by itself ({@link withInstancesAlike}).
 *
 * Key order does not matter. Values are compared as the JSON they are stored
 * as, because one side is usually read back from the database (a date as its
 * string) and the other built in memory (a date as a Date).
 */
export function sameContent(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  /** The kind of document compared: its framework keys differ by kind. */
  entity: SystemColumnEntity = "collection"
): boolean {
  return (
    canonicalJson(comparedContent(a, entity)) ===
    canonicalJson(comparedContent(b, entity))
  );
}

/**
 * What of a document is compared: what an editor writes, its one instance of several field groups
 * in one shape. Both steps ask here, or a decimal written another way would count as a change
 * wherever the instance also came in its other shape.
 */
function comparedContent(
  document: Record<string, unknown>,
  entity: SystemColumnEntity
): unknown {
  return withInstancesAlike(contentOf(document, documentSystemKeys(entity)));
}

/**
 * Whether two document snapshots hold the same content ({@link sameContent}),
 * the decimals in their field groups compared by the number they write: read
 * as `"1.250000"` and sent back as `1.25`, a value has not changed.
 *
 * The groups' definitions are read only where the two differ in nothing but
 * how some numbers in their field groups are written, so a save that changes
 * anything else, as nearly every one does, reads nothing more.
 */
export async function holdsSameContent(
  tx: VersionsDbApi,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  entity: SystemColumnEntity = "collection"
): Promise<boolean> {
  if (sameContent(a, b, entity)) return true;
  const numbers = writtenOtherwise(
    comparedContent(a, entity),
    comparedContent(b, entity)
  );
  if (numbers === null) return false;
  const groups = new Map<string, readonly FieldConfig[]>();
  for (const { group, name } of numbers) {
    let fields = groups.get(group);
    if (fields === undefined) {
      fields = await fieldsOfGroup(tx, group);
      groups.set(group, fields);
    }
    const field = fields.find(each => each.name === name);
    // A text that happens to be digits has changed with any character of it.
    if (!isDecimalOfRow(field)) return false;
  }
  return true;
}

/** The fields one field group's instance holds, read on the save's connection. */
async function fieldsOfGroup(
  tx: VersionsDbApi,
  slug: string
): Promise<readonly FieldConfig[]> {
  const executor = (tx as { getDrizzle?: () => unknown }).getDrizzle?.();
  const schemas = await resolveComponentSchemas(
    [{ name: slug, type: "fieldGroup", component: slug }] as never,
    executor
  );
  const schema = schemas.get(slug);
  return schema === undefined || schema.resolved === false
    ? []
    : fieldsOfRow(schema.fields);
}

function contentOf(
  document: Record<string, unknown>,
  ignored: ReadonlySet<string>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(document).filter(([key]) => !ignored.has(key))
  );
}

/**
 * JSON with object keys sorted at every depth, and component rows' timestamps
 * left out, so equal content is equal text.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          componentRowContentEntries(inner as Record<string, unknown>).sort(
            ([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)
          )
        )
      : inner
  );
}
