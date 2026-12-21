"use client";

/**
 * Whether to offer the author their own recovery point back when an editor
 * opens, and the values to restore if they accept.
 *
 * The other half of `useDocumentAutosave`. Recording without offering is a loop
 * that never closes: the work is stored and nobody is ever told it exists.
 *
 * @module hooks/useAutosaveRecovery
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FieldConfig } from "nextly/config";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";

import { unansweredFieldsOf } from "@admin/components/features/entries/unanswered-fields";
import { useCurrentUserId } from "@admin/hooks/useCurrentUserId";
import {
  documentRecordingKey,
  emptyThePoint,
} from "@admin/hooks/useDocumentAutosave";
import { useLocalization } from "@admin/hooks/useLocalization";
import { holdRecordingsUntilAnswered } from "@admin/hooks/useSnapshotAutosave";
import { canonicalJson } from "@admin/lib/canonical-json";
import {
  forgetTabPreference,
  recallTabPreference,
  rememberTabPreference,
} from "@admin/lib/device-memory/device-memory";
import {
  DOCUMENT_VERSION_KEY,
  versionOf,
  type StaleVersion,
} from "@admin/lib/document-version";
import { takenInto } from "@admin/lib/form/emptied-fields";
import {
  versionApi,
  type AutosaveDetail,
  type VersionScope,
} from "@admin/services/versionApi";

/**
 * Where "Not now" is remembered: this browser tab's session storage, keyed by
 * the document, holding the identity of the recovery point put off; this
 * page's memory alone where the site turned remembering off.
 *
 * Session storage is copied into a tab duplicated from this one or opened from
 * it, so the point stays put off there too; a tab opened on its own, or a new
 * window, starts without it.
 */
function putOffKey(documentKey: string): string {
  return `nextly:recovery-not-now:${documentKey}`;
}

/** Where "Not now" waits while the signed-in account is not yet known. */
const PENDING_PUT_OFF_KEY = "nextly:recovery-not-now:pending";

/** A put-off waiting for the account: the document and the point. */
interface PendingPutOff {
  documentKey: string;
  identity: string;
}

/** The put-offs waiting for the account; none where storage refuses. */
function pendingPutOffs(): PendingPutOff[] {
  try {
    const raw = recallTabPreference(PENDING_PUT_OFF_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is PendingPutOff =>
            typeof item === "object" &&
            item !== null &&
            typeof (item as PendingPutOff).documentKey === "string" &&
            typeof (item as PendingPutOff).identity === "string"
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * Replace the waiting put-offs, through the device memory: the tab's session
 * storage, or this page's memory alone where the site turned remembering off
 * or the storage refuses them.
 */
function writePendingPutOffs(pending: readonly PendingPutOff[]): void {
  if (pending.length === 0) {
    forgetTabPreference(PENDING_PUT_OFF_KEY);
  } else {
    rememberTabPreference(PENDING_PUT_OFF_KEY, JSON.stringify(pending));
  }
}

/**
 * "Not now", kept for the signed-in author. Pressed before the account is
 * known (the recovery read can answer first), it waits in the tab's session
 * storage, every one of them and across a reload, and answers for its own
 * document until the account is known; then each is stored for that account.
 * Stored under no one, a later load knowing the account would miss it.
 */
function usePutOff(
  author: string | null,
  documentKey: string
): {
  putOff: (identity: string) => void;
  isPutOff: (identity: string) => boolean;
} {
  useEffect(() => {
    if (author === null) return;
    const pending = pendingPutOffs();
    if (pending.length === 0) return;
    for (const one of pending) {
      rememberPutOff(`${author}|${one.documentKey}`, one.identity);
    }
    writePendingPutOffs([]);
  }, [author]);
  const key = `${author ?? ""}|${documentKey}`;
  return {
    putOff: useCallback(
      (identity: string) => {
        if (author !== null) {
          rememberPutOff(key, identity);
          return;
        }
        const others = pendingPutOffs().filter(
          one => one.documentKey !== documentKey
        );
        writePendingPutOffs([...others, { documentKey, identity }]);
      },
      [author, documentKey, key]
    ),
    isPutOff: useCallback(
      (identity: string) =>
        author === null
          ? pendingPutOffs().some(
              one =>
                one.documentKey === documentKey && one.identity === identity
            )
          : wasPutOff(key, identity),
      [author, documentKey, key]
    ),
  };
}

/**
 * Whether a recovery point holds exactly what the document stores, in the
 * language it was recorded in. Strict, and offered whenever in doubt: hiding a
 * point loses work, while offering one needlessly costs a dismissal. A point
 * in another language than the form shows is never judged equal, and neither
 * is one lacking a field the server withheld (a password, a field this author
 * may not read): passing over a missing key would also pass over a property
 * an edit deleted.
 */
function holdsStored(
  point: AutosaveDetail,
  stored: unknown,
  locale: string | null,
  defaultLocale: string | null,
  whole: WholeValues
): boolean {
  if (!recordedIn(point, locale, defaultLocale)) return false;
  // A recording leaves out the fields the document's answer didn't name and
  // nobody changed: those alone are no difference.
  const values = whole(pointValues(point.snapshot) as Record<string, unknown>);
  return canonicalJson(values) === canonicalJson(stored);
}

/** A point's values with the unanswered fields it leaves out (`UnansweredFields.whole`). */
type WholeValues = ReturnType<typeof unansweredFieldsOf>["whole"];

/**
 * A point's values: its snapshot without the version its edits began from,
 * which says where they came from rather than what they are.
 */
function pointValues(snapshot: unknown): unknown {
  if (typeof snapshot !== "object" || snapshot === null) return snapshot;
  const { [DOCUMENT_VERSION_KEY]: _startedFrom, ...values } =
    snapshot as Record<string, unknown>;
  return values;
}

/**
 * Whether a point holds no values at all: what a Discard, and edits undone
 * back to the stored document, leave behind (see `emptyThePoint`). Nothing in
 * it can be restored, so it is never offered, whatever the document holds
 * since.
 */
function holdsNoValues(point: AutosaveDetail): boolean {
  const values = pointValues(point.snapshot);
  return (
    typeof values === "object" &&
    values !== null &&
    Object.keys(values).length === 0
  );
}

/**
 * Whether a stored point holds work from an earlier visit that a recording
 * would destroy: values, other than what the document already stores. A point
 * in another language counts, since the author has one point per document
 * whatever the language, and a recording in this one replaces it.
 */
function holdsEarlierWork(
  point: AutosaveDetail | null | undefined,
  stored: Parameters<typeof holdsStored>[1],
  locale: string | null,
  defaultLocale: string | null,
  whole: WholeValues
): boolean {
  if (!point || holdsNoValues(point)) return false;
  return !holdsStored(point, stored, locale, defaultLocale, whole);
}

/**
 * Hold this tab's recordings of the document while an earlier visit's point
 * waits for its author's answer: see `holdRecordingsUntilAnswered`.
 *
 * Held from the moment the editor opens, before the read answers: an edit
 * made in that moment would otherwise be recorded over the point it brings.
 * Not where the read failed, which would hold every recording for good.
 */
function useHoldWhileUnanswered(
  scope: VersionScope | null,
  read: { answered: boolean; isError: boolean; isPending: boolean },
  earlierWork: () => boolean
): void {
  const held =
    scope !== null &&
    !read.answered &&
    !read.isError &&
    (read.isPending || earlierWork());
  const document = documentRecordingKey(scope);
  useEffect(() => {
    if (document === null || !held) return;
    return holdRecordingsUntilAnswered(document);
  }, [document, held]);
}

/**
 * Whether the form holds edits, as its subscription last said: read when an
 * answer is acted on, after a round trip, rather than at render.
 */
function useFormHoldsEdits(
  form: UseFormReturn<Record<string, unknown>>
): () => boolean {
  const dirty = useRef(false);
  useEffect(() => {
    dirty.current = form.formState.isDirty;
    return form.subscribe({
      formState: { isDirty: true },
      callback: ({ isDirty }) => {
        dirty.current = isDirty === true;
      },
    });
  }, [form]);
  return useCallback(() => dirty.current, []);
}

/**
 * A string's 53-bit hash (cyrb53), to name a recovery point's content in a
 * short key rather than storing the whole document.
 */
function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Which recovery point this is: when it was stored, in which language, and what
 * it holds. The time alone is not enough, since SQLite stores it to the second
 * and a point rewritten within that second, with newer work or in another
 * language, keeps the same time.
 */
function pointIdentity(point: AutosaveDetail): string {
  return [
    point.updatedAt,
    point.locale ?? "",
    hash53(canonicalJson(point.snapshot)),
  ].join("|");
}

/** Whether this tab already put off the recovery point named `at`. */
function wasPutOff(documentKey: string, at: string): boolean {
  // Through the device memory, which reads storage that refuses as nothing.
  return recallTabPreference(putOffKey(documentKey)) === at;
}

/** Remember that this tab put off the recovery point named `at`. */
function rememberPutOff(documentKey: string, at: string): void {
  // Kept through the device memory: in this page's memory alone where the
  // site turned remembering off or the storage refuses it.
  rememberTabPreference(putOffKey(documentKey), at);
}

const NO_FIELDS: readonly FieldConfig[] = [];

export interface UseAutosaveRecoveryOptions {
  /** The document to read a recovery point for, or `null` when there is none. */
  scope: VersionScope | null;
  /**
   * The form an accepted offer is written back into.
   *
   * Taken by the hook rather than left to each editor, because HOW a recovery
   * point is applied is part of the same rule as whether to offer it — and the
   * entry and Single editors must not be able to answer it differently.
   */
  form: UseFormReturn<Record<string, unknown>>;
  /**
   * The language the form shows, or `null` where the document has none. A
   * recovery point recorded in another language is never judged equal to it.
   */
  locale?: string | null;
  /**
   * The document's declared fields, by which an offer says how many of them
   * it would empty.
   */
  fields?: readonly FieldConfig[];
  /**
   * How many saves this editor has made. A save deletes the author's recovery
   * point on the server, so after one, an offer still on screen is for work the
   * document now holds: restoring it would put older values back over what was
   * just saved. It is withdrawn rather than read again, since a read now could
   * surface a point written since the save while the form holds newer values,
   * which is why the offer is read only once.
   */
  savedCount?: number;
  /**
   * Told, when an offer is taken, the version the point's edits began from,
   * or undefined for a point saved before versions: a save of the restored
   * edits is judged by it.
   */
  onRestored?: (startedFrom: string | undefined) => void;
}

export interface AutosaveRecoveryOffer {
  /** When the server stored it, for "unsaved changes from N minutes ago". */
  savedAt: Date;
  /** The values to write back into the form if the author accepts. */
  snapshot: unknown;
  /**
   * Whether the point is from an older version of the document, which someone
   * else (or no one in particular) has written since: restoring it replaces
   * those changes, and the offer says so.
   */
  olderVersion: boolean;
  /**
   * The version the point's edits began from, which a save of them is judged
   * by once restored; undefined for a point saved before versions.
   */
  startedFrom?: string;
  /** What changed since that version, as a refused save says it. */
  changedSince?: StaleVersion;
  /** The point was saved without its starting version. */
  startingVersionUnknown: boolean;
  /**
   * How many fields that hold something now the point holds empty; absent
   * where there are none. With any, only the author's own Restore takes the
   * point in: Save leaves it on offer, since a cleared field and a text an
   * editor lost look the same here.
   */
  emptiedFields?: number;
}

/** What came of a checked restore; see `restoreChecked`. */
export type RestoreOutcome = "restored" | "changed" | "gone" | "unchecked";

export interface UseAutosaveRecoveryResult {
  /** The offer to present, or `null` when there is nothing worth offering. */
  offer: AutosaveRecoveryOffer | null;
  /**
   * Whether the question has been answered yet.
   *
   * `offer === null` alone cannot distinguish "there is nothing to offer" from
   * "the read has not come back", and the two want different treatment: the
   * first is final, the second is a moment that will pass. Callers that render
   * on the answer need this to avoid asserting the negative early, and so does
   * any test of the suppression rules, which are otherwise satisfied by a
   * result that simply has not arrived.
   */
  isResolved: boolean;
  /**
   * "Not now": stop offering this recovery point for the rest of this browser
   * tab's session, reloads included.
   *
   * It does NOT delete the stored recovery point, deliberately: a newer one,
   * from edits made after, is offered again, and so is this one in a tab or
   * window opened on its own (a tab duplicated from this one, or opened from
   * it, shares its session storage and keeps it put off), so an author never
   * discovers work gone because they closed an offer. What it ends is the same
   * offer returning on every load of the editor. Nor do this editor's
   * recordings replace the point afterwards: they wait until it is restored,
   * discarded or saved over (see `holdRecordingsUntilAnswered`).
   */
  dismiss: () => void;
  /**
   * Discard: stop offering this recovery point for good, in this tab and in
   * every later session or tab. Unlike `dismiss`, the point is emptied on the
   * server (see `emptyThePoint`). Only while the form holds no edits, and
   * only while the stored point is still the one offered: edits made since,
   * here or in another tab, are newer work, which their recording keeps.
   */
  discard: () => void;
  /**
   * Accept the offer: write the recovered values into the form and stop
   * offering. A no-op when there is nothing on offer, so a caller may wire it
   * to a control it renders before the read has come back.
   *
   * An offer read as current is asked about again first, since the read is
   * not repeated while the editor stays open: a write since then makes it an
   * older version, and it is then shown as one rather than restored, so the
   * author decides with the warning in front of them. So the restore happens
   * later, when the answer is in: a caller with steps of its own around it
   * passes them as `apply`, which runs in place of `take` once the offer is
   * confirmed, and calls `take` itself.
   */
  restore: (apply?: () => void) => void;
  /**
   * `restore`, answering what came of it, for a caller that acts once the
   * restore is settled (a Save that keeps the offered changes): `restored`
   * when the point was written (by `apply` where given), `changed` when it was
   * not because the point is no longer what was offered (written since; the
   * offer is drawn again from the answer, as `restore` does, and still
   * stands), `gone` when the answer offers nothing any more (saved, emptied
   * or deleted since), and
   * `unchecked` when it could not be asked about again or the editor moved to
   * another language meanwhile (nothing written, the offer kept). `restore` is this with the answer
   * ignored, so the two cannot come to differ.
   */
  restoreChecked: (apply?: () => void) => Promise<RestoreOutcome>;
  /**
   * Read the author's point again and offer it, once edits were just kept as
   * one: an editor that loads the current version over its refused edits.
   */
  recheck: () => void;
  /** Write the offered values into the form now, unasked: see `restore`. */
  take: () => void;
}

/**
 * Whether `point` was recorded in the editor's language `locale`.
 *
 * A point belongs to the language it was recorded in: restored into another
 * language's form it would put one language's text in another's fields. The
 * default language has two spellings, no language on the editor's canonical
 * address and its code under `?locale=`, so both sides are read as the
 * default first. The offer and the restore both ask this, so the two cannot
 * disagree about which language a point is in.
 */
function recordedIn(
  point: Pick<AutosaveDetail, "locale">,
  locale: string | null,
  defaultLocale: string | null
): boolean {
  return (point.locale ?? defaultLocale) === (locale ?? defaultLocale);
}

/**
 * An offer, asked about again before it is restored: still as offered, or the
 * answer the offer should now be drawn from (from an older version, or gone).
 * One already shown as older is not asked again, since the author chose it
 * with the warning in front of them. A read that fails restores nothing: the
 * offer stays as it was, to be chosen again, since restoring an answer that
 * could not be checked could put back an older version without its warning.
 */
async function askedAgain(
  offer: AutosaveRecoveryOffer,
  point: AutosaveDetail,
  scope: VersionScope | null
): Promise<
  | { stillCurrent: true }
  | {
      stillCurrent: false;
      fresh: AutosaveDetail | null;
      /** The read failed, so nothing is known to have changed. */
      unchecked?: true;
    }
> {
  if (offer.olderVersion || !scope) return { stillCurrent: true };
  try {
    const fresh = await versionApi.getAutosave(scope);
    // The same point, still current: a rewrite since, from another tab, is
    // newer work, and the offer is drawn again from it.
    const same =
      fresh !== null && pointIdentity(fresh) === pointIdentity(point);
    return same && fresh.superseded === undefined
      ? { stillCurrent: true }
      : { stillCurrent: false, fresh };
  } catch {
    return { stillCurrent: false, fresh: point, unchecked: true };
  }
}

/**
 * The restore half of an offer: ask about it again (see `askedAgain`), then
 * write it into the form, or draw the offer again from the new answer.
 */
function useRestoreOffer({
  offer,
  point,
  scope,
  form,
  queryKey,
  setDismissed,
  locale,
  defaultLocale,
  onRestored,
  offers,
}: {
  offer: AutosaveRecoveryOffer | null;
  /** The stored point the offer was drawn from. */
  point: AutosaveDetail | null | undefined;
  scope: VersionScope | null;
  form: UseFormReturn<Record<string, unknown>>;
  queryKey: readonly unknown[];
  setDismissed: (dismissed: boolean) => void;
  /** The language the editor shows now. */
  locale: string | null;
  defaultLocale: string | null;
  onRestored?: (startedFrom: string | undefined) => void;
  /** Whether a point read again makes an offer: see `offerOf`. */
  offers: (point: AutosaveDetail | null) => boolean;
}): Pick<UseAutosaveRecoveryResult, "restore" | "restoreChecked" | "take"> {
  const queryClient = useQueryClient();
  // The language the editor shows when the re-read below answers, which may
  // not be the one the restore was asked in: the author can switch language
  // during the round trip. Kept in a ref, since the answer arrives after the
  // render that asked.
  //
  // Set during render, not in an effect: an answer can settle after the
  // render that switched language has committed and before its passive
  // effects run, and a ref still holding the old language then would let the
  // old language's work through.
  const currentLocale = useRef(locale);
  currentLocale.current = locale;
  const take = useCallback(() => {
    if (!offer) return;
    /*
     * `reset` with `keepDefaultValues` so the form goes DIRTY: the recovered
     * values are not what the server holds, and treating them as the new
     * baseline would let the reader navigate away believing they were stored.
     */
    // Without the version it began from, which is not a value of the form:
    // the editor judges the next save by it instead.
    const values = pointValues(offer.snapshot) as Record<string, unknown>;
    form.reset(unansweredFieldsOf(form).whole(values), {
      keepDefaultValues: true,
    });
    onRestored?.(offer.startedFrom);
    setDismissed(true);
  }, [offer, form, setDismissed, onRestored]);

  // Written since, or gone: the offer is drawn again from this answer.
  const redraw = useCallback(
    (fresh: AutosaveDetail | null) => queryClient.setQueryData(queryKey, fresh),
    [queryClient, queryKey]
  );
  const restoreChecked = useCallback(
    async (apply?: () => void): Promise<RestoreOutcome> => {
      // Nothing on offer: the offer no longer stands, so nothing is written.
      if (!offer || !point) return "gone";
      const answer = await askedAgain(offer, point, scope);
      // Switched language meanwhile: the point is another language's work
      // now, and written it would fill this language's fields with it. The
      // editor draws its own offer for the language it shows. Nothing about
      // the point itself is known to have changed, so not `changed`.
      if (!recordedIn(point, currentLocale.current, defaultLocale)) {
        return "unchecked";
      }
      if (answer.stillCurrent) {
        (apply ?? take)();
        return "restored";
      }
      redraw(answer.fresh);
      if (answer.unchecked === true) return "unchecked";
      // Drawn again, the offer still stands (newer work, or the same work
      // from an older version), or there is nothing left to offer.
      return offers(answer.fresh) ? "changed" : "gone";
    },
    [offer, point, scope, take, redraw, defaultLocale, offers]
  );
  // The same restore with its answer ignored, for a control that only asks.
  const restore = useCallback(
    (apply?: () => void) => {
      void restoreChecked(apply);
    },
    [restoreChecked]
  );
  return { restore, restoreChecked, take };
}

/**
 * The offer a stored point makes, or null when it makes none: dismissed, put
 * off in this tab, unreadable, or holding what the document already stores.
 */
function offerOf(
  data: AutosaveDetail | null | undefined,
  dismissed: boolean,
  isPutOff: (identity: string) => boolean,
  stored: Parameters<typeof holdsStored>[1],
  locale: string | null,
  defaultLocale: string | null,
  fields: readonly FieldConfig[],
  whole: WholeValues
): AutosaveRecoveryOffer | null {
  if (dismissed || !data) return null;
  // Discarded, or edits undone back to the stored document: nothing to offer.
  if (holdsNoValues(data)) return null;
  // Offered only in the language it was typed in: see `recordedIn`.
  if (!recordedIn(data, locale, defaultLocale)) return null;
  const savedAt = new Date(data.updatedAt);
  if (Number.isNaN(savedAt.getTime())) return null;
  // Put off in this tab already: see `dismiss`.
  if (isPutOff(pointIdentity(data))) return null;
  // A recovery point holding what the document already stores is no unsaved
  // work: an author who undid back to the saved document left one behind,
  // and offering it back on every load restores nothing.
  if (holdsStored(data, stored, locale, defaultLocale, whole)) return null;
  const startedFrom = versionOf(data.snapshot);
  // Restored as counted: what the point leaves out of a group or a row stays.
  const taken = takenInto(stored, data.snapshot, fields);
  return {
    savedAt,
    snapshot: taken.values,
    // Written since the point began, by anyone, the author included, or by
    // a write the server cannot name: offered, and said to be from an older
    // version. Not withheld when the later writes were all the author's
    // own: a save of theirs deletes the point, so one still here outlived
    // a write that did not store it, such as publishing every language,
    // and it is the only copy of that work.
    olderVersion: data.superseded !== undefined,
    ...(startedFrom === undefined ? {} : { startedFrom }),
    ...(data.changedSince ? { changedSince: data.changedSince } : {}),
    startingVersionUnknown: data.startingVersionUnknown === true,
    ...(taken.emptied === 0 ? {} : { emptiedFields: taken.emptied }),
  };
}

/**
 * The key a document's recovery point is read under. Keyed by the document,
 * so switching entries asks again rather than reusing the previous document's
 * answer; memoised on those fields, so the restore, which writes the answer
 * back under it, is not rebuilt on every render.
 */
function useRecoveryQueryKey(scope: VersionScope | null): readonly unknown[] {
  const scopeId = scope?.kind === "single" ? scope.documentId : scope?.entryId;
  return useMemo(
    () => recoveryQueryKey(scope?.kind, scope?.slug, scopeId),
    [scope?.kind, scope?.slug, scopeId]
  );
}

/** {@link useRecoveryQueryKey}'s key, outside a component. */
function recoveryQueryKey(
  kind: VersionScope["kind"] | undefined,
  slug: string | undefined,
  documentId: string | undefined
): readonly unknown[] {
  return ["autosave-recovery", kind, slug, documentId];
}

/**
 * Start reading the recovery point for `scope` as a page first renders,
 * under the key and with the request the editor's offer reads it with, so
 * the editor finds it on its way or answered when it opens. `null` starts
 * nothing: pass the scope only where the editor would read it, a saved
 * document whose collection keeps recovery points, for a person who may
 * change it.
 */
export function useStartRecoveryPointRead(scope: VersionScope | null): void {
  const queryClient = useQueryClient();
  if (scope === null) return;
  const queryKey = recoveryQueryKey(
    scope.kind,
    scope.slug,
    scope.kind === "single" ? scope.documentId : scope.entryId
  );
  // In render, as `usePrefetchQuery` starts its read; an answer kept, or a
  // read on its way, is left alone, as the offer keeps its answer for good.
  // Not one an editor that closed marked old (see `useForgetAnswerOnClose`):
  // the next editor asks again, so it is read again here too. A read that
  // failed is marked old as well, but is left alone, as before: asked again
  // on every render of the page, an answer could arrive mid-edit.
  const state = queryClient.getQueryState(queryKey);
  if (
    state !== undefined &&
    !(state.isInvalidated && state.status === "success")
  ) {
    return;
  }
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: () => versionApi.getAutosave(scope),
    staleTime: Infinity,
  });
}

/**
 * Marks the editor's answer old when it closes, or moves to another document,
 * so the next editor to open on that document asks the server again. Not
 * while another editor of the same document still reads it (an entry's
 * quick edit of itself, say): that editor keeps the answer it opened with.
 *
 * The answer is read once per open and kept with no expiry, which is right
 * while the editor stays open (see the read in `useAutosaveRecovery`); but the
 * admin's query cache outlives the editor. An editor opened again a few
 * minutes later (a remount, or leaving the page and coming back) would offer
 * the point as it was then: a save since emptied it, or this author recorded
 * newer work into it. Offering that old copy shows minutes-old work as the
 * last visit's, and a Save that keeps it finds the point changed and stores
 * nothing; and an old "nothing" lets the next recordings replace newer work
 * without asking.
 *
 * Marked rather than removed: an editor of the same document opening in the
 * same commit has already found this answer in the cache, and a removed one
 * would leave it reading a copy the cache no longer holds.
 */
function useForgetAnswerOnClose(queryKey: readonly unknown[]): void {
  const queryClient = useQueryClient();
  useEffect(
    () => () => {
      // Run after this editor's own read has let go of the answer: this
      // hook is called after the read, and an unmount's cleanups run in that
      // order. An editor opening in the same commit has not taken it yet.
      const query = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (query === undefined || query.getObserversCount() > 0) return;
      void queryClient.invalidateQueries({
        queryKey,
        exact: true,
        refetchType: "none",
      });
    },
    [queryClient, queryKey]
  );
}

/**
 * The read as this open of the editor may act on it: an answer marked old by
 * an editor that closed is no answer while the new read is on its way, so
 * nothing is offered from it and recordings wait (as for the first read); and
 * none at all where that read failed, since offering it would be guessing.
 */
function currentAnswer(read: {
  data: AutosaveDetail | null | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  isStale: boolean;
}): {
  data: AutosaveDetail | null | undefined;
  isPending: boolean;
  isError: boolean;
} {
  // With no expiry, an answer is stale only once marked old (or never read).
  if (!read.isStale) return read;
  return {
    data: undefined,
    isPending: read.isPending || read.isFetching,
    isError: read.isError,
  };
}

/**
 * @param options - the document to read for, and the form an offer restores into
 * @returns the offer to present, and ways to accept it or stop presenting it
 */
export function useAutosaveRecovery({
  scope,
  form,
  locale = null,
  fields = NO_FIELDS,
  savedCount = 0,
  onRestored,
}: UseAutosaveRecoveryOptions): UseAutosaveRecoveryResult {
  // Recovery points are each author's own, so a "Not now" is too: another
  // account signed in to this tab is offered its own point.
  const author = useCurrentUserId();
  const queryKey = useRecoveryQueryKey(scope);
  // Which language "no language" is, so the two spellings of the default
  // language name one language.
  const { defaultLocale } = useLocalization();
  const [dismissed, setDismissed] = useState(false);
  // Whether the author has answered the point the editor opened with: taken
  // it, discarded it, or saved over it. "Not now" is no answer: the point is
  // kept, so this editor's recordings must not replace it.
  const [answered, setAnswered] = useState(false);
  // Withdrawn once a save lands: see `savedCount`. Both answers belong to the
  // document they were given for: an editor that moves to another document
  // offers that one's recovery point, whatever was dismissed or saved before.
  const [savesSeen, setSavesSeen] = useState(savedCount);
  const documentKey = JSON.stringify(queryKey);
  const [documentSeen, setDocumentSeen] = useState(documentKey);
  if (documentSeen !== documentKey) {
    setDocumentSeen(documentKey);
    setSavesSeen(savedCount);
    setDismissed(false);
    setAnswered(false);
  } else if (savesSeen !== savedCount) {
    setSavesSeen(savedCount);
    setDismissed(true);
    // A save deletes the point on the server: nothing is left to keep.
    setAnswered(true);
  }

  const read = useQuery({
    queryKey,
    queryFn: () => (scope ? versionApi.getAutosave(scope) : null),
    enabled: scope !== null,
    // Read once when the editor opens. Refetching on focus would surface an
    // offer mid-edit, and by then the form already holds newer values than the
    // recovery point does.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  useForgetAnswerOnClose(queryKey);
  // An answer marked old is not this open's: see `currentAnswer`.
  const { data, isPending, isError } = currentAnswer(read);

  const { putOff, isPutOff } = usePutOff(author, documentKey);
  const dismiss = useCallback(() => {
    setDismissed(true);
    if (data) putOff(pointIdentity(data));
  }, [data, putOff]);

  const holdsEdits = useFormHoldsEdits(form);
  const discard = useCallback(() => {
    setAnswered(true);
    // Put off at once, as Not now is, so the offer goes in this tab whatever
    // the write below answers.
    dismiss();
    if (!scope || !data || holdsEdits()) return;
    // Emptied only while it is still the point offered: one rewritten since,
    // by another tab or by a field recording its own state, is newer work.
    void emptyThePoint(scope, data.locale, async () => {
      if (holdsEdits()) return false;
      try {
        const now = await versionApi.getAutosave(scope);
        return now !== null && pointIdentity(now) === pointIdentity(data);
      } catch {
        return false;
      }
    });
  }, [dismiss, scope, data, holdsEdits]);

  // The document as stored, which the form was loaded with.
  const stored = form.formState.defaultValues;
  const { whole } = unansweredFieldsOf(form);

  // A document with no address is answered without asking: there is nothing to
  // read, and that is a final answer rather than a pending one.
  const isResolved = scope === null || isError || !isPending;

  // No comparison against the document's own timestamp, deliberately.
  //
  // A real save now DELETES this author's recovery point, so a row existing at
  // all already means there is unsaved work. Asking "is it newer than the
  // document" would be asking a question the data answers by existing.
  //
  // It would also be the wrong question to ask. The two timestamps live in
  // different tables and do not share a clock: one records UTC and the other
  // local time carrying a `Z`, so the comparison was wrong by the server's
  // offset and silently withheld every offer on a Single.
  //
  // Computed rather than returned from an early exit so the accept action below
  // can close over it: hooks run unconditionally, and a `useCallback` cannot sit
  // after a `return`.
  const offer = useMemo(
    () =>
      offerOf(
        data,
        dismissed,
        isPutOff,
        stored,
        locale,
        defaultLocale ?? null,
        fields,
        whole
      ),
    [dismissed, data, stored, locale, defaultLocale, isPutOff, fields, whole]
  );

  // Taken, not put off: the form holds the work now, so nothing is offered,
  // and the editor's recordings keep it from here.
  const taken = useCallback((taking: boolean) => {
    setDismissed(taking);
    if (taking) setAnswered(true);
  }, []);
  // Whether a point read again still makes an offer, by the rule the offer
  // above is drawn by.
  const offers = useCallback(
    (point: AutosaveDetail | null) =>
      offerOf(
        point,
        false,
        isPutOff,
        stored,
        locale,
        defaultLocale ?? null,
        fields,
        whole
      ) !== null,
    [isPutOff, stored, locale, defaultLocale, fields, whole]
  );
  const { restore, restoreChecked, take } = useRestoreOffer({
    offer,
    point: data,
    scope,
    form,
    queryKey,
    setDismissed: taken,
    locale,
    defaultLocale: defaultLocale ?? null,
    onRestored,
    offers,
  });

  // Read again, offered again: once edits were just kept as a point, the
  // offer to restore them shows at once rather than on the next open.
  const queryClient = useQueryClient();
  const recheck = useCallback(() => {
    setDismissed(false);
    // The point read again is this editor's own edits, just kept: its
    // recordings go on keeping them.
    setAnswered(true);
    void queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  useHoldWhileUnanswered(scope, { answered, isError, isPending }, () =>
    holdsEarlierWork(data, stored, locale, defaultLocale ?? null, whole)
  );

  return {
    offer,
    isResolved,
    dismiss,
    discard,
    restore,
    restoreChecked,
    take,
    recheck,
  };
}
