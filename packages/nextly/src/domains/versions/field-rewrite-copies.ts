/**
 * What a field rewrite does to a document's copies, whichever write path holds
 * the document's row lock: each copy's new value decided before any is
 * written, each draft saved as a save of it is, the shared bases of the
 * language drafts moved with the live value, and the history event that names
 * the rewrite.
 *
 * A collection entry and a Single store their live copies differently, so
 * each write path reads and writes its own live copy. Everything about the
 * drafts and the history is the same for both, and lives here once.
 *
 * @module domains/versions/field-rewrite-copies
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { withRuleLanguage } from "../../auth/access/rule-language";
import type { RequestActor } from "../../auth/request-actor";
import { isFieldGroupField } from "../../collections/fields/guards";
import { NextlyError } from "../../errors";
import {
  errorFromServiceEnvelope,
  type ServiceErrorEnvelope,
} from "../../errors/from-service-envelope";
import { pathsKeptFromCaller } from "../../shared/lib/denied-change";
import type {
  FieldGroupReach,
  NamedField,
} from "../../shared/lib/password-fields";
import { assignRepeaterRowIds } from "../../shared/lib/repeater-row-ids";
import { ruleDocuments } from "../../shared/lib/rule-documents";
import type { WriteEventInput } from "../content-events/write-event";
import { keepDeniedAtStoredOnUpdate } from "../field-groups/field-group-write-access";
import type { SharedStructureShape } from "../i18n/shared-structure";

import { structuredSharesChanged } from "./draft-hold";
import { storeDraftSave } from "./draft-save";
import {
  draftSlotsHolding,
  draftSlotsOf,
  copyLabel,
  copyWords,
  rewrittenValue,
  type DraftSlot,
  type FieldRewriteCopy,
  type FieldRewriteValue,
} from "./field-rewrite";
import {
  combinedDraft,
  draftSlotParts,
  draftsKeptByPart,
  findPartDrafts,
  partKeysOf,
  partsWritten,
  sharedChangeIn,
  type PartKeys,
} from "./part-drafts";
import {
  outOfDateSharedFields,
  recordSharedBase,
  sameSharedValue,
  type SharedViews,
} from "./shared-publish-base";
import type { VersionCaptureService } from "./version-capture-service";
import {
  VersionsRepository,
  type VersionRef,
  type VersionRow,
} from "./versions-repository";

/**
 * The live copy as a rewrite compares it with the language drafts: its shared
 * fields, the view some are compared through, and the document as a version
 * snapshot holds it.
 */
export interface RewriteLiveShared {
  shared: readonly string[];
  views: SharedViews;
  document: Record<string, unknown>;
}

/** Each copy's new value, decided before any copy is written. */
export interface RewriteCopiesDecided {
  liveCopy: FieldRewriteCopy;
  liveValue: unknown;
  /** The live value the rewrite replaces. */
  liveCurrent: unknown;
  /** Whether the live value moves; `drafts` holds only those that do. */
  liveChanges: boolean;
  /** Each draft whose value moves, with the value it replaces (`current`). */
  drafts: { slot: DraftSlot; value: unknown; current: unknown }[];
  /**
   * Every draft holding the field, moved or not: a draft whose own value
   * stays still had its base against a live value that may move.
   */
  held: DraftSlot[];
}

/**
 * How a rewrite of a shared field is judged under its row lock, from the languages that show the
 * live copy: as a publish of the shared part is, so the refusal asked for that case before the
 * transaction is thrown, and each copy's field rules are asked in each language that shows it
 * (the languages answered). Null where nothing is live, or where the rewrite is in the default
 * language and the default alone shows it, whose checks are its own, as a save of the default
 * language is judged. A rewrite in another language is judged as shared even where its own
 * language alone is live, as a save in it is: such a save is held, and its publish asks every
 * language, while the rewrite is written live at once.
 */
export function sharedRewriteJudgedIn(args: {
  showing: readonly string[];
  /** The language the rewrite's own checks are told: its own, the default for a shared field's. */
  rewrittenIn: string | undefined;
  defaultLocale: string | undefined;
  refusal: ServiceErrorEnvelope | null;
}): readonly string[] | null {
  if (args.showing.length === 0) return null;
  if (
    args.rewrittenIn === args.defaultLocale &&
    args.showing.every(locale => locale === args.defaultLocale)
  ) {
    return null;
  }
  if (args.refusal) throw errorFromServiceEnvelope(args.refusal);
  return args.showing;
}

/**
 * Judges a moved copy of a rewrite: its own checks once, in the language the rules are already told
 * (`own`); and, for a rewrite judged in every language that shows it (`languages`), the field rules
 * of each other language there (`shownIn`), each told that language alone, as a shared change is
 * judged where it shows. The copy's own language is judged by its own checks alone, as a writer's
 * own values are. Throws the first refusal.
 */
export async function judgeRewrittenCopy(args: {
  languages: readonly string[] | null;
  copy: FieldRewriteCopy;
  own: () => Promise<void>;
  shownIn: (locale: string) => Promise<void>;
}): Promise<void> {
  await args.own();
  for (const locale of args.languages ?? []) {
    if (locale === args.copy.locale) continue;
    await withRuleLanguage({ locale, locales: [locale] }, () =>
      args.shownIn(locale)
    );
  }
}

/**
 * A rewritten copy's value, and the value it replaces, as another language is shown them: each a
 * whole value of the field, its structure and shared values from the copy and that language's own
 * text on any structure it holds (`sharedChangeIn`), so a text written in one language never reads
 * as an edit of another's.
 */
export function rewriteShownIn(args: {
  field: string;
  value: unknown;
  current: unknown;
  keys: PartKeys;
  /** The language's live document. */
  live: Record<string, unknown>;
}): { value: unknown; current: unknown } {
  const shown = (value: unknown) =>
    sharedChangeIn(
      { [args.field]: value },
      { keys: args.keys, live: args.live }
    )[args.field];
  return { value: shown(args.value), current: shown(args.current) };
}

/**
 * Each copy's new value: the live copy's and that of every draft holding the
 * field, decided before any is judged (`judgeRewriteCopies`) or written, so
 * how a rewrite is judged can follow from what it changes. A copy whose value
 * the rewrite leaves as it was is neither judged nor written: it keeps its
 * copy, its date and its events as they were.
 */
export async function proposeRewriteCopies(args: {
  set: FieldRewriteValue;
  field: string;
  /** The language a translated field is rewritten in; null for a shared one. */
  translatedIn: string | null;
  /** The field's current live value. */
  liveValue: unknown;
  /** Every working draft the document holds. */
  workingDrafts: readonly VersionRow[];
  /**
   * A new value as the copy stores it, where the write path reduces what it
   * is given (a populated reference to its id): compared, judged and written
   * in that form, so a value that stores as it was changes nothing.
   */
  stored?: (value: unknown) => unknown;
}): Promise<RewriteCopiesDecided> {
  const { set, field, translatedIn } = args;
  const stored = args.stored ?? ((value: unknown) => value);
  const held = draftSlotsHolding(
    draftSlotsOf(args.workingDrafts),
    field,
    translatedIn === null ? null : { locale: translatedIn }
  );
  const liveCopy: FieldRewriteCopy = { form: "live", locale: translatedIn };
  const liveValue = stored(await rewrittenValue(set, args.liveValue, liveCopy));
  const liveChanges = !sameSharedValue(liveValue, args.liveValue);
  const drafts: RewriteCopiesDecided["drafts"] = [];
  for (const slot of held) {
    const copy: FieldRewriteCopy = { form: "draft", locale: slot.locale };
    const current = slot.snapshot[field];
    const value = stored(await rewrittenValue(set, current, copy));
    if (sameSharedValue(value, current)) continue;
    drafts.push({ slot, value, current });
  }
  return {
    liveCopy,
    liveValue,
    liveCurrent: args.liveValue,
    liveChanges,
    drafts,
    held,
  };
}

/**
 * Each copy a rewrite moves, judged by `allowed` against the value it
 * replaces, the live copy first, before any copy is written: one that fails
 * leaves every copy as it was.
 */
export async function judgeRewriteCopies(
  decided: RewriteCopiesDecided,
  allowed: (
    copy: FieldRewriteCopy,
    value: unknown,
    current: unknown
  ) => Promise<void>
): Promise<void> {
  if (decided.liveChanges) {
    await allowed(decided.liveCopy, decided.liveValue, decided.liveCurrent);
  }
  for (const draft of decided.drafts) {
    await allowed(
      { form: "draft", locale: draft.slot.locale },
      draft.value,
      draft.current
    );
  }
}

/** Where a rewrite's copies find the documents their field rules read them over. */
export interface RewriteDocuments {
  /** Each language's live document, read once each. */
  liveIn: (locale: string) => Promise<Record<string, unknown>>;
  /**
   * A copy's own document, as it stands without the rewrite, which the copy's field rules read
   * its new value over (`refuseRewriteKeptByFieldRules`'s `standing`): the live document for the
   * live copy, and for a draft the document as a held save in its language reads it, with every
   * part of the held change laid over the live document there.
   */
  standing: (copy: FieldRewriteCopy) => Promise<Record<string, unknown>>;
}

/**
 * {@link RewriteDocuments}, with `live` the live copy's document, `read` each language's, and
 * `editorsView` a language's live document as its editors are shown it: the view a held save in
 * that language reads (`withPendingChange`, which lays the shared part and the language's own
 * where each is kept apart). A shared field's copies (`translatedIn` null, under `localization`)
 * are judged in the default language, whose document carries its translated values: the live
 * copy over that language's live document, and a draft kept under no language as that language's
 * editors are shown it.
 */
export function rewriteDocuments(args: {
  live: Record<string, unknown>;
  read: (locale: string) => Promise<Record<string, unknown>>;
  editorsView: (
    locale: string | null,
    live: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  /** The language a translated field is rewritten in; null for a shared field. */
  translatedIn: string | null;
  /** The content's languages, when it has several. */
  localization: { defaultLocale: string } | undefined;
}): RewriteDocuments {
  const read = new Map<string, Promise<Record<string, unknown>>>();
  const liveIn = (locale: string) => {
    const document = read.get(locale) ?? args.read(locale);
    read.set(locale, document);
    return document;
  };
  const sharedIn =
    args.translatedIn === null ? args.localization?.defaultLocale : undefined;
  const own = () =>
    sharedIn === undefined ? Promise.resolve(args.live) : liveIn(sharedIn);
  return {
    liveIn,
    standing: async copy => {
      if (copy.form === "live") return own();
      return copy.locale === null
        ? args.editorsView(sharedIn ?? null, await own())
        : args.editorsView(copy.locale, await liveIn(copy.locale));
    },
  };
}

/**
 * Whether a rewrite changes a value every language shows, from the copies it moves: always for a
 * field kept on the shared row whole (`container` without a shared structure, or none); for a
 * group or repeater keeping one structure in every language with text inside, only where a moved
 * copy's structure or shared values differ from those it replaces (`structuredSharesChanged`, as
 * a save is judged). Its text alone is the language's it is written in, which no other language
 * shows.
 */
export function rewriteChangesShared(
  decided: RewriteCopiesDecided,
  container:
    | { name: string; sharedStructure?: SharedStructureShape }
    | undefined
): boolean {
  if (container?.sharedStructure === undefined) return true;
  const moved = [
    ...(decided.liveChanges
      ? [{ value: decided.liveValue, current: decided.liveCurrent }]
      : []),
    ...decided.drafts,
  ];
  return moved.some(
    ({ value, current }) =>
      structuredSharesChanged(
        [container],
        { [container.name]: value },
        { [container.name]: current }
      ).length > 0
  );
}

/**
 * Refuse a copy's new value that the field rules keep from the person a
 * rewrite is made for, judged as an update of that copy is: against the value
 * it replaces, not the new value alone. A group or repeater is written whole,
 * so a replacement that leaves out a child the person may not change would
 * otherwise delete it. The rules put each such value back from the copy, and
 * a rewrite never writes something other than what it was asked to: any value
 * kept from the person, or changed by a rule, refuses it with `FORBIDDEN`,
 * naming each protected field and the copy. Nothing is written.
 */
export async function refuseRewriteKeptByFieldRules(args: {
  field: string;
  /** The copy's new value, as the write stores it. */
  written: unknown;
  /** The value it replaces, in the same form. */
  current: unknown;
  copy: FieldRewriteCopy;
  /** The update's field rules, as the write path applies them to a save. */
  rules: Omit<
    Parameters<typeof keepDeniedAtStoredOnUpdate>[0],
    "data" | "stored"
  >;
  logContext: Record<string, unknown>;
  /**
   * The document of the language the rules are asked in, as it stands without the rewrite: laid
   * under the value judged (`ruleDocuments`), so a rule reads that language's own value of every
   * other field. None judges the field alone.
   */
  standing?: Record<string, unknown>;
}): Promise<void> {
  const { field, written, copy } = args;
  const sent: Record<string, unknown> = { [field]: structuredClone(written) };
  const { after, unchanged } = ruleDocuments({
    stored: { ...args.standing, [field]: structuredClone(args.current) },
    change: { [field]: structuredClone(written) },
  });
  const probe: Record<string, unknown> = after;
  const kept = await keepDeniedAtStoredOnUpdate({
    ...args.rules,
    data: probe,
    stored: unchanged,
    // A field rewrite copies what the system holds, never refused for rows without ids.
    idlessCopies: "keep",
  });
  if (Object.hasOwn(probe, field) && sameSharedValue(probe[field], written)) {
    return;
  }
  // The values kept from the person, each by its path; the field itself
  // where a rule refuses or changes it whole.
  const named = Object.hasOwn(probe, field)
    ? pathsKeptFromCaller(
        { paths: kept.storedPaths, values: kept.storedValues },
        sent
      )
    : [];
  const paths = named.length > 0 ? named : [field];
  throw NextlyError.forbidden({
    publicData: {
      errors: paths.map(path => ({
        path,
        code: "FORBIDDEN",
        message: `You do not have permission to change this field (the ${copyWords(copy)}).`,
        ...(copy.locale === null ? {} : { locale: copy.locale }),
      })),
    },
    logContext: {
      ...args.logContext,
      reason: "field-rewrite-field-rule",
      field,
      paths,
    },
  });
}

/** Every copy a decided rewrite changes, the live copy first. */
export function rewrittenCopies(
  decided: Pick<RewriteCopiesDecided, "liveCopy" | "liveChanges" | "drafts">
): FieldRewriteCopy[] {
  return [
    ...(decided.liveChanges ? [decided.liveCopy] : []),
    ...decided.drafts.map(({ slot }) => ({
      form: "draft" as const,
      locale: slot.locale,
    })),
  ];
}

/**
 * Whether the language drafts' shared bases follow the live value a rewrite
 * moves: only for a shared field of a document with languages, whose drafts
 * each hold the whole document (not where drafts are kept by part).
 */
function basesFollowLive(args: {
  localized: boolean;
  translatedIn: string | null;
}): boolean {
  return args.localized && !draftsKeptByPart() && args.translatedIn === null;
}

/**
 * For each language's pending change, whether it was already behind the live
 * shared values on a field other than the one rewritten. Read before the live
 * copy moves; see {@link moveRewrittenDraftBases}.
 */
export async function draftsBehindLive(
  tx: TransactionContext,
  args: {
    localized: boolean;
    field: string;
    translatedIn: string | null;
    ref: VersionRef;
    liveBefore: RewriteLiveShared;
    slots: readonly DraftSlot[];
  }
): Promise<Map<string, boolean>> {
  const behind = new Map<string, boolean>();
  if (!basesFollowLive(args)) return behind;
  for (const slot of args.slots) {
    if (slot.locale === null) continue;
    const stale = await outOfDateSharedFields(tx, {
      ref: args.ref,
      locale: slot.locale,
      shared: args.liveBefore.shared,
      live: args.liveBefore.document,
      pending: slot.snapshot,
      views: args.liveBefore.views,
    });
    behind.set(
      slot.locale,
      stale.some(name => name !== args.field)
    );
  }
  return behind;
}

/**
 * Move each rewritten language draft's shared base to the live copy as the
 * rewrite left it, where nothing else held it back.
 *
 * A language's pending change that already held this field's live value, or
 * was edited only where the live copy did not move, publishes cleanly against
 * its base. One that held its own edit of the field now holds the rewrite of
 * that edit, which differs from the rewritten live value: its base moves to
 * the version just recorded, so its next publish puts its own value live
 * rather than being refused for disagreeing with live. A change that was
 * already behind on another field keeps its base: moving it would make that
 * field's old value look current.
 */
export async function moveRewrittenDraftBases(
  tx: TransactionContext,
  args: {
    localized: boolean;
    translatedIn: string | null;
    ref: VersionRef;
    slots: readonly DraftSlot[];
    behindBefore: ReadonlyMap<string, boolean>;
    liveAfter: RewriteLiveShared;
  }
): Promise<void> {
  if (!basesFollowLive(args)) return;
  for (const slot of args.slots) {
    if (slot.locale === null || args.behindBefore.get(slot.locale) !== false) {
      continue;
    }
    await recordSharedBase(tx, {
      ref: args.ref,
      locale: slot.locale,
      shared: args.liveAfter.shared,
      live: args.liveAfter.document,
      views: args.liveAfter.views,
    });
  }
}

/**
 * Save a draft's new value as a save of that draft is saved: the draft keeps
 * its author, and a version of it is recorded as made by whoever rewrote it.
 * Where drafts are kept by part, the row is the part and the version is the
 * whole document in that part's language, as a held save records it. Answers
 * the version recorded, or null where the draft's content did not change.
 */
export async function saveRewrittenDraft(
  tx: TransactionContext,
  capture: VersionCaptureService,
  draft: {
    ref: VersionRef;
    field: string;
    fields: readonly NamedField[];
    /** Where a repeater's row ids are followed through inline field groups. */
    reach: FieldGroupReach;
    slot: DraftSlot;
    value: unknown;
    /** The live copy as the rewrite left it, which a part draft completes. */
    liveAfter: Record<string, unknown>;
    maxPerDoc: number | false | undefined;
    /** Who rewrote it, recorded on the version. */
    rewrittenBy: string | null;
    /**
     * The language a version of a draft kept under no language is recorded
     * in, where it carries a field group: that group's own.
     */
    componentLocale: string | null;
  }
): Promise<number | null> {
  const { field, slot, ref } = draft;
  // Repeater rows keep their ids against what this draft held, as the live
  // write's rows do against the live copy: a row without one gets a fresh id,
  // and history matches rows by them.
  const shaped: Record<string, unknown> = {
    [field]: structuredClone(draft.value),
  };
  assignRepeaterRowIds(
    shaped,
    { [field]: slot.snapshot[field] },
    draft.fields,
    draft.reach,
    // A field rewrite writes what the system holds: never refused for a row id.
    { malformedIds: "keep" }
  );
  const patched = { ...slot.snapshot, [field]: shaped[field] };
  let snapshot = patched;
  let replaces = slot.snapshot;
  const keys = await partKeysOf(draft.fields, { executor: tx.getDrizzle() });
  if (draftsKeptByPart()) {
    // The whole document the drafts describe in this part's language, as its
    // next read assembles it, with and without the new value.
    const whole = combinedDraft(
      draft.liveAfter,
      await findPartDrafts(new VersionsRepository(tx), ref, slot.locale),
      { keys, live: draft.liveAfter }
    );
    snapshot = { ...whole, [field]: shaped[field] };
    replaces = { ...whole, [field]: slot.snapshot[field] };
  }
  const { versionNo } = await storeDraftSave(tx, capture, {
    ref,
    locale: slot.locale,
    // Keyed as a held save keys its version: where the document has no
    // languages and the draft carries a field group, under the language that
    // group was read in, so a restore of it keeps the group.
    versionLocale:
      slot.locale ??
      (draft.fields.some(
        f =>
          isFieldGroupField(f) &&
          f.name !== undefined &&
          snapshot[f.name] != null
      )
        ? draft.componentLocale
        : null),
    snapshot,
    replaces,
    createdBy: draft.rewrittenBy,
    // The one field rewritten, in the part of the draft that holds it.
    changedParts: partsWritten({
      locale: slot.locale,
      touched: new Set([field]),
      keys,
      values: { before: replaces, after: snapshot },
    }),
    maxPerDoc: draft.maxPerDoc,
    storeWorkingDraft: repo =>
      repo.upsertWorkingDraft({
        ref,
        locale: slot.locale,
        snapshot: patched,
        createdBy: slot.createdBy,
        parts: draftSlotParts(slot.locale),
      }),
  });
  return versionNo;
}

/**
 * The history event a rewrite records: of its own kind, naming the field,
 * each copy changed and the reason, never an overwrite. A plugin acting as the
 * system is the event's actor; one acting for a person is named beside them.
 */
export function fieldRewriteEvent(args: {
  field: string;
  copies: readonly FieldRewriteCopy[];
  reason: string;
  actor: RequestActor;
  personName: string | null;
  /** The plugin making it, by the name it booted under, when one is. */
  plugin: string | undefined;
  versionNo: number | null;
  localized: boolean;
  translatedIn: string | null;
}): Omit<WriteEventInput, "subject"> {
  const { actor, plugin, translatedIn } = args;
  const byPlugin = plugin !== undefined;
  return {
    kind: "fieldRewritten",
    actor,
    personName: args.personName,
    ...(byPlugin && actor.type === "system" ? { plugin } : {}),
    note: args.reason,
    versionNo: args.versionNo,
    ...(args.localized
      ? {
          parts:
            translatedIn === null
              ? { shared: true }
              : { locales: [translatedIn] },
        }
      : {}),
    payload: {
      field: args.field,
      copies: args.copies.map(copyLabel),
      ...(byPlugin && actor.type !== "system" ? { plugin } : {}),
    },
  };
}
