/**
 * What an `activity_log` row is about, and what is left of one whose document
 * has since been deleted.
 *
 * Two readers ask this of the same rows: the dashboard's Team activity card
 * and the Activity log. Kept here, once, so the two cannot come to classify a
 * row differently: a legacy row, a settings change filed under a namespace
 * that a collection also holds, and a Single's row without an id are each
 * decided in one place.
 *
 * @module domains/audit/activity-subject
 */

import { authorizationGroups } from "../../auth/entity-read-access";
import {
  activityEventOf,
  activityMetadataOf,
  isSettingsNamespace,
} from "../../services/dashboard/activity-changes";
import type {
  DocumentRef,
  DocumentVisibilityScope,
} from "../../services/lib/document-visibility";
import { existingDocumentIds } from "../../services/lib/readable-documents";

import { namesAnotherKindNow } from "./kind-registered-now";

/**
 * What an activity row is about.
 *
 * 🔴 RECORDED rather than inferred from the slug, because the slug cannot always
 * decide it. `assertGlobalResourceSlugAvailable` lets a resource that already
 * held a now-reserved name keep it, so an upgraded install can have a real
 * collection called `email-providers` — and registry membership then classifies
 * the settings namespace of the same name as a collection document. Its id is
 * not in that collection, so the read path refuses it and the row is treated as
 * history for a deleted document: stripped of the very changed-field detail a
 * credential rotation exists to record.
 */
export type ActivitySubjectKind = "collection" | "single" | "settings";

/**
 * What a feed row is, once the registry has been consulted.
 *
 * 🔴 THREE states, because two of them were one and the collapse was a hole. An
 * install-level event has no document to authorize and is kept on the strength
 * of the caller's scope; a document is authorized through the read path; and a
 * row that NAMES a document nothing can currently decide is neither — it is
 * dropped. Returning `null` for both the first and the third handed every
 * undecidable row's raw title and metadata straight to the reader.
 */
export type ActivitySubject =
  | { kind: "install-level" }
  | { kind: "undecidable" }
  | { kind: "document"; ref: DocumentRef };

/** `value` when it is a string, so a driver's `null` or number cannot pass. */
export function stringOr(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The kind the ROW states, or undefined on a row written before the column. */
export function statedKindOf(
  row: Record<string, unknown>
): ActivitySubjectKind | undefined {
  const stated = row.subjectKind;
  return stated === "collection" || stated === "single" || stated === "settings"
    ? stated
    : undefined;
}

/**
 * Whether a row states one kind of content while its slug is registered now
 * as the other: a collection's row (or one from before rows stated their
 * kind, which is a collection's or a settings change's, never a Single's)
 * under a slug a Single has since taken, or a Single's row under a slug a
 * collection now holds. Such a row is about something gone, and no read rule
 * the slug answers to now may judge it. The one rule for this, which the
 * dashboard's feed and the Activity log both read rows by.
 */
export function statesAnotherKind(
  row: Record<string, unknown>,
  kinds: ReadonlyMap<string, "collection" | "single">
): boolean {
  const slug = stringOr(row.collection);
  if (slug === undefined) return false;
  return namesAnotherKindNow(slug, statedKindOf(row), kinds);
}

/** A decided document subject, with the language the write was made in. */
function documentSubject(
  kind: "collection" | "single",
  slug: string,
  entryId: string,
  row: Record<string, unknown>
): ActivitySubject {
  // 🔴 The language the write was made IN, so the read rule is evaluated for
  // that translation. A localized field answers differently per language, so a
  // row judged without one is judged against the default — and an edit made in
  // a language the rule denies would still show its title.
  return {
    kind: "document",
    ref: { kind, slug, entryId, locale: stringOr(row.locale) ?? null },
  };
}

/**
 * What to do with a row that states no kind — one written before the column.
 *
 * 🔴 The column is nullable and NOT backfilled, so every upgraded installation
 * keeps rows like these indefinitely and this is the only classification they
 * ever get. The settings namespaces are therefore named EXPLICITLY rather than
 * inferred from a registry miss: reading "not in the registry" as install-level
 * returns a document whose collection has just been removed with its raw title,
 * metadata and actor and no rule applied, which an HMR reload between the scope
 * query and this pass makes ordinary.
 *
 * The COLLISION is the case that cannot be resolved, and it is resolved the only
 * safe way. A resource that already held a now-reserved name may keep it, so a
 * slug can be both a settings namespace and a registered collection — and a
 * legacy row carries nothing saying which it was. Guessing "settings" would
 * return a real document's row unauthorized, so it is dropped. Rows written from
 * here on state their kind and are never ambiguous; what is lost is legacy
 * settings detail, on colliding installations only.
 *
 * A row from before the column is a COLLECTION's or a settings change's, never
 * a Single's: Singles were not recorded until every row they write stated its
 * kind. So a legacy row under a slug the registry now holds as a Single is a
 * collection row whose slug a Single has since taken, and it is dropped rather
 * than shown as that Single's. The kept-off filters read such a row as a
 * collection's too, so the two never disagree about what it is.
 */
function legacySubject(
  row: Record<string, unknown>,
  slug: string,
  entryId: string,
  kinds: ReadonlyMap<string, "collection" | "single">
): ActivitySubject {
  const registered = kinds.get(slug);
  if (isSettingsNamespace(slug)) {
    return registered ? { kind: "undecidable" } : { kind: "install-level" };
  }
  if (registered !== "collection") return { kind: "undecidable" };
  return documentSubject(registered, slug, entryId, row);
}

/**
 * What a feed row is, once the registry has been consulted.
 *
 * The row's `collection` is a FREE STRING whose namespace is deliberately wider
 * than the registries — settings mutations are filed under names that are
 * neither a collection nor a single — so what the row STATES, and failing that
 * the registry, is what separates a content event from an install-level one.
 */
export function subjectOf(
  row: Record<string, unknown>,
  kinds: ReadonlyMap<string, "collection" | "single">
): ActivitySubject {
  const slug = stringOr(row.collection);
  const entryId = stringOr(row.entryId);
  const stated = statedKindOf(row);

  // A Single's row with no document id names a document no read check can be
  // asked about, and a Single's row is shown only once one has answered. Every
  // Single row is written with its live id, so this drops only a row that was
  // not, rather than showing it to everyone as an install-level event.
  if (stated === "single" && !entryId) return { kind: "undecidable" };

  // A row about a kind of content the slug no longer is, with a document or
  // without one: nothing the slug answers to now may judge it, so it is
  // neither shown on the strength of the slug's read nor taken for an
  // install-level event.
  if (statesAnotherKind(row, kinds)) return { kind: "undecidable" };

  // No entry id, or a row that says it is a settings change: an install-level
  // event with no document to authorize.
  if (!slug || !entryId || stated === "settings") {
    return { kind: "install-level" };
  }

  // A row that STATES a document kind is a document — but only a registered
  // slug supplies a read path to ask, so one whose collection has gone is
  // undecidable rather than install-level.
  if (stated) {
    return kinds.has(slug)
      ? documentSubject(stated, slug, entryId, row)
      : { kind: "undecidable" };
  }

  return legacySubject(row, slug, entryId, kinds);
}

/** One existence probe's worth of refused rows: a collection, in a language. */
interface ProbeUnit {
  slug: string;
  locale: string | null;
  entries: { row: Record<string, unknown>; entryId: string }[];
}

/**
 * `refused` grouped into the units one existence probe can answer for.
 *
 * Per collection AND language, matching how the read path is asked: a localized
 * document is a different row per translation, so one probe per slug would ask
 * about whichever language the read defaulted to.
 *
 * Singles are excluded, and their absence is deliberate rather than an omission.
 * A Single's document is REPLACED rather than removed, so
 * `resolveSingleDocumentId` still answers and the read path can decide — there
 * is no "gone" case here for a probe to find.
 */
function probeUnits(
  refused: readonly Record<string, unknown>[],
  scope: DocumentVisibilityScope
): ProbeUnit[] {
  const units = new Map<string, ProbeUnit>();
  for (const row of refused) {
    const subject = subjectOf(row, scope.kinds);
    if (subject.kind !== "document" || subject.ref.kind !== "collection") {
      continue;
    }
    const ref = subject.ref;
    const locale = ref.locale ?? null;
    const key = `${ref.slug} ${locale ?? ""}`;
    const entry = { row, entryId: ref.entryId };
    const unit = units.get(key);
    if (unit) unit.entries.push(entry);
    else units.set(key, { slug: ref.slug, locale, entries: [entry] });
  }
  return [...units.values()];
}

/**
 * An activity row with nothing left of the document it names: the event, not
 * the document. The one redaction for a row whose document a reader may not be
 * told about, whichever reason withholds it.
 *
 * 🔴 The IDENTIFIER goes with the title. Keeping `entryId` returns the denied
 * document's id to every caller with collection access — the same thing the
 * authorization pass exists to withhold, minus the words. What is left says an
 * event happened, not which document it happened to.
 *
 * `userName` and `userEmail` stay, deliberately: an audit trail that cannot
 * say WHO deleted something is not one, and that is the trade this redaction
 * was chosen to make.
 */
export function withoutDocument(
  row: Record<string, unknown>
): Record<string, unknown> {
  // What happened (a publish, an unpublish, a save) stays, read from the full
  // row before its marks go: it names no document, and without it a redacted
  // publish would read as whatever the marks left behind say.
  const keptEvent =
    row.keptEvent !== undefined
      ? row.keptEvent
      : (activityEventOf({
          action: row.action,
          metadata: activityMetadataOf(row.metadata),
          subjectKind: row.subjectKind,
          collection: row.collection,
        }) ?? null);
  // Whether the row named a document before it went, so a reader can tell a
  // deleted entry's row from one about its whole collection, still without
  // saying which entry.
  const namedDocument =
    row.namedDocument === true || stringOr(row.entryId) !== undefined;
  return {
    ...row,
    entryId: null,
    entryTitle: null,
    metadata: null,
    keptEvent,
    namedDocument,
  };
}

/**
 * The refused rows that describe documents which no longer EXIST, redacted.
 *
 * 🔴 Without this, every deletion disappears from the feed. A collection
 * delete removes the row and only then appends `entry.deleted`, so the
 * document the event names can never be found again — and a filter that keeps
 * only readable documents therefore drops the deletion, and all earlier
 * history for that document, for everyone including a super admin. The most
 * consequential events in the trail were the ones it silently lost.
 *
 * Refused and GONE are the same absence to a read that enforces access, so
 * they are told apart by a privileged existence probe — asked only about rows
 * already refused, and used only to decide whether anything remains to
 * authorize.
 *
 * What survives is the event, not the document: the stored title and metadata
 * are dropped, because the rule that would have decided who may read them died
 * with the document and nothing can evaluate it now. A reader learns that
 * something was deleted, by whom and when; they do not learn what it was
 * called.
 */
export async function historyOfRemovedDocuments(
  refused: readonly Record<string, unknown>[],
  scope: DocumentVisibilityScope,
  /** Told the collection of each probe that could not answer, where given. */
  onProbeFailure?: (slug: string, error: unknown) => void
): Promise<Map<Record<string, unknown>, Record<string, unknown>>> {
  const kept = new Map<Record<string, unknown>, Record<string, unknown>>();
  if (refused.length === 0) return kept;

  // 🔴 BOUNDED CONCURRENCY, not a sequential loop. Each unit is a full
  // collection read, and a page can hold refused rows across as many
  // collection/language pairs as it has rows — so one page could issue a
  // hundred serial reads AFTER the authorization pass that is already bounded,
  // and ten refill rounds could make that a thousand for one dashboard
  // request. `authorizationGroups` is the same bound the authorization pass
  // uses, and its first group of one keeps a cold per-user permission cache
  // filled once rather than missed by everything behind it.
  const units = probeUnits(refused, scope);
  const byKey = new Map(units.map((unit, index) => [String(index), unit]));
  for (const group of authorizationGroups([...byKey.keys()])) {
    const settled = await Promise.allSettled(
      group.map(async key => {
        const unit = byKey.get(key) as ProbeUnit;
        const existing = await existingDocumentIds(
          unit.slug,
          unit.entries.map(entry => entry.entryId),
          unit.locale
        );
        return { unit, existing };
      })
    );
    settled.forEach((outcome, index) => {
      if (outcome.status === "rejected") {
        onProbeFailure?.(
          (byKey.get(group[index]) as ProbeUnit).slug,
          outcome.reason
        );
      }
    });
    for (const outcome of settled) {
      // A probe that could not answer has told us nothing, and nothing must
      // not read as "deleted" -- that would publish a refused row.
      if (outcome.status !== "fulfilled") continue;
      const { unit, existing } = outcome.value;
      for (const entry of unit.entries) {
        if (existing.has(entry.entryId)) continue;
        kept.set(entry.row, withoutDocument(entry.row));
      }
    }
  }
  return kept;
}
