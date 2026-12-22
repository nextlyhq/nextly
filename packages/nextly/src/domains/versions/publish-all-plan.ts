/**
 * What a publish of every language does, judged before anything is written:
 * each language's pending change in the order it was saved, the languages
 * that go live as they are stored, the refusals a publish makes over shared
 * fields, and the one shared state the publish leaves.
 *
 * One implementation for every kind of document that publishes all its
 * languages at once, so each kind judges such a publish by the same rules. A
 * kind supplies only what is its own: the document's live values, read under
 * its lock, and how a refusal is named to its caller.
 *
 * @module domains/versions/publish-all-plan
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError, type SharedFieldsConflictPublicData } from "../../errors";
import { isBlank, populateTranslationStatus } from "../i18n/companion-join";
import type { SanitizedLocalizationConfig } from "../i18n/config/types";
import { resolveLocaleChain } from "../i18n/resolve-locale";
import type { CompanionSchema } from "../i18n/runtime/companion-io";

import {
  leftOverText,
  withoutLeftOver,
  type LeftOverText,
} from "./left-over-text";
import {
  combinedDraft,
  draftsKeptByPart,
  type PartKeys,
  SHARED_DRAFT_SLOT,
  sharedFieldsJudged,
} from "./part-drafts";
import {
  differingFields,
  editedSharedFields,
  outOfDateSharedFields,
  sameSharedValue,
  sharedEditOrder,
  type SharedEditTime,
  type SharedViews,
  snapshotRecord,
} from "./shared-publish-base";
import { type VersionRef, VersionsRepository } from "./versions-repository";

/** One language's pending change, as the versions store holds it. */
export type PendingChange = Awaited<
  ReturnType<VersionsRepository["findAllWorkingDrafts"]>
>[number] & {
  /** What an earlier release left in the shared part that keeps this change from going live. */
  readonly leftOver?: readonly LeftOverText[];
};

/**
 * Where a language's held share of a structured field (a repeater or group
 * keeping one structure across languages) finds the rest of the field: the
 * document's part keys, and its live document in that language, read only
 * where the document has such a field.
 */
export interface PendingStructure {
  readonly keys: PartKeys;
  readonly liveIn: (locale: string) => Promise<Record<string, unknown>>;
}

/**
 * Every language's pending change, in the order their languages last saved,
 * the shared draft first where there is one. They are applied to one main row
 * in this order, so where two changed one shared field the later save's value
 * is the one left, whatever order the database returns the rows in.
 *
 * Each language's change holds a structured field whole, its held text laid
 * on the shared draft's structure or the live one (`structure`). A caller
 * that reads only which languages are pending passes `null`, and gets the
 * changes' values unassembled.
 */
export async function pendingChangesInSaveOrder(
  db: TransactionContext | DrizzleAdapter,
  ref: VersionRef,
  structure: PendingStructure | null
): Promise<PendingChange[]> {
  const repo = new VersionsRepository(db);
  const drafts = await withSharedPart(
    await repo.findAllWorkingDrafts(ref),
    structure
  );
  if (drafts.length < 2) return drafts;
  const newest = await repo.newestVersionNoByLocale(
    ref,
    drafts.map(draft => draft.locale)
  );
  const savedAt = (draft: PendingChange) => newest.get(draft.locale) ?? 0;
  // The shared draft goes first however late it saved: it lays down a new field group instance's
  // structure for each language's write to put its text onto.
  const sharedFirst = (draft: PendingChange) =>
    draft.locale === SHARED_DRAFT_SLOT ? 0 : 1;
  return [...drafts].sort(
    (a, b) => sharedFirst(a) - sharedFirst(b) || savedAt(a) - savedAt(b)
  );
}

/**
 * Under per-language storage, each language's change as the document it puts
 * live: its own values with the shared draft's (`part-drafts`), so every
 * language publishes the shared changes with it and no language's change
 * stands for them alone. The shared draft stays a change of its own, first,
 * so a document whose only changes are shared still puts them live: its
 * structured fields are their structures alone, which a write puts on the
 * main row without touching any language's text. Without per-language storage
 * the drafts are returned as stored.
 */
async function withSharedPart(
  drafts: PendingChange[],
  structure: PendingStructure | null
): Promise<PendingChange[]> {
  if (!draftsKeptByPart()) return drafts;
  const stored = drafts.find(draft => draft.locale === SHARED_DRAFT_SLOT);
  // Every publish that takes the shared part meets all it was left with.
  const shared =
    stored && structure
      ? {
          ...stored,
          snapshot: withoutLeftOver(
            snapshotRecord(stored.snapshot),
            structure.keys.structured
          ),
          leftOver: await leftOverText(stored, {
            ...structure,
            parts: () => Promise.resolve(drafts),
          }),
        }
      : stored;
  const languages: PendingChange[] = [];
  for (const draft of drafts) {
    if (draft.locale === SHARED_DRAFT_SLOT) continue;
    languages.push({
      ...draft,
      snapshot: await withLanguageShare(
        draft.locale,
        { shared, language: draft },
        structure
      ),
    });
  }
  return shared ? [shared, ...languages] : languages;
}

/**
 * Each language's change of `drafts` as it goes live without the shared
 * part: its own values alone, a structured field's held text laid on the live
 * structure (`structure`) rather than the shared draft's. The shared draft,
 * kept under no language, is left out.
 */
export async function languageChangesAlone(
  drafts: readonly PendingChange[],
  structure: PendingStructure | null
): Promise<PendingChange[]> {
  const leftOver = structure
    ? await leftOverText(
        drafts.find(draft => draft.locale === SHARED_DRAFT_SLOT),
        { ...structure, parts: () => Promise.resolve(drafts) }
      )
    : [];
  const languages: PendingChange[] = [];
  for (const draft of drafts) {
    if (draft.locale === SHARED_DRAFT_SLOT) continue;
    languages.push({
      ...draft,
      leftOver: leftOver.filter(text => text.locale === draft.locale),
      snapshot: await withLanguageShare(
        draft.locale,
        { language: draft },
        structure
      ),
    });
  }
  return languages;
}

/**
 * One language's change as the document it puts live: its values over the
 * shared draft's, a structured field put back together over the live
 * document in that language (`combinedDraft`). Without a structure source,
 * or a structured field, the drafts' values laid one over the other.
 */
async function withLanguageShare(
  locale: string,
  parts: { shared?: PendingChange; language: PendingChange },
  structure: PendingStructure | null
): Promise<Record<string, unknown>> {
  const keys = structure?.keys;
  if (!structure || !keys || keys.structured.size === 0) {
    return combinedDraft({}, parts, {
      keys: keys ?? NO_STRUCTURED_KEYS,
      live: {},
    });
  }
  return combinedDraft({}, parts, {
    keys,
    live: await structure.liveIn(locale),
  });
}

/** Part keys naming no field: what a caller without a structure source assembles by. */
const NO_STRUCTURED_KEYS: PartKeys = {
  language: new Set(),
  shared: new Set(),
  structured: new Map(),
};

/**
 * The pending changes as each language's validation judges them. Under
 * per-language storage the shared draft holds no language's values, so judged
 * alone, as no language, every required translated field would look missing.
 * So the shared draft is judged through the languages it goes live in: its
 * values laid under each one's own, including a language going live as it is
 * stored with nothing pending of its own, so every shared value is judged
 * under the caller's field rules; and as the default language's change where
 * no language is judged. Without per-language storage the changes are
 * returned as they are.
 */
export function pendingChangesByLanguage<
  T extends { readonly locale: string | null; readonly snapshot: unknown },
>(pending: readonly T[], defaultLocale: string | null): T[] {
  if (!draftsKeptByPart()) return [...pending];
  const shared = pending.find(change => change.locale === SHARED_DRAFT_SLOT);
  const languages = pending.filter(
    change => change.locale !== SHARED_DRAFT_SLOT
  );
  if (languages.length === 0) {
    return pending.map(change => ({ ...change, locale: defaultLocale }));
  }
  if (shared === undefined) return languages;
  const sharedValues = snapshotRecord(shared.snapshot);
  return languages.map(change => ({
    ...change,
    snapshot: { ...sharedValues, ...snapshotRecord(change.snapshot) },
  }));
}

/** How a document carries its languages' statuses. */
export interface PublishableShape {
  /** Whether the MAIN row carries the draft/published lifecycle. */
  readonly hasMainStatus: boolean;
  /** Whether stored translations exist AND each carries its own status. */
  readonly translationsPublishable: boolean;
}

/** Each language's status as committed before this publish moved it. */
export interface PriorStatuses {
  /** The main row's, which is the whole document's for an unlocalized one. */
  readonly mainStatus: unknown;
  /** Each stored translation's `_status`, keyed by locale. */
  readonly companion: ReadonlyMap<string, string | null>;
}

/**
 * The languages this publish judges as stored, beside its pending changes:
 * those it puts live from their stored rows alone, and, when a pending change
 * may rewrite the shared values beneath them, those already live too. A
 * language that was live and is not touched was judged as published when it
 * went live, and a pending change is judged on its own account.
 *
 * The main row is one of them where nothing else carries it: shared content
 * goes live with the main row's status even where no translation is stored,
 * as on a document whose only edits were shared ones, so it is judged then too.
 */
export function languagesGoingLiveAsStored(
  shape: PublishableShape,
  pending: ReadonlyArray<{ locale: string | null }>,
  prior: PriorStatuses,
  /**
   * The languages the app configures. A removed language's row can outlive
   * it, and no request can reach it to repair, so it is not judged.
   */
  configured: ReadonlySet<string>
): { locale: string | null; snapshot: Record<string, never> }[] {
  const held = new Set(pending.map(change => change.locale));
  // A pending change can write shared values to the main row, which every
  // language's document reads, so a language already live is changed by it as
  // surely as one going live: with anything pending, every stored translation
  // is judged.
  const changesShared = pending.length > 0;
  const translations = shape.translationsPublishable
    ? [...prior.companion]
        .filter(
          ([locale, status]) =>
            !held.has(locale) &&
            (configured.size === 0 || configured.has(locale)) &&
            (changesShared || status !== "published")
        )
        .map(([locale]) => ({ locale, snapshot: {} }))
    : [];
  // Each of these is judged on the main row too, so it carries it already.
  if (translations.length > 0 || pending.length > 0) return translations;
  if (!shape.hasMainStatus || prior.mainStatus === "published") return [];
  return [{ locale: null, snapshot: {} }];
}

/** A refusal over shared fields, named as the publishing caller may read them. */
export type RefuseSharedFields = (refused: {
  fields: string[];
  live: Record<string, unknown>;
  reason?: SharedFieldsConflictPublicData["reason"];
  /** The languages whose pending change the refusal is over, where it names them. */
  locales?: string[];
}) => Promise<NextlyError>;

/** The document's shared values as they are live, read under its lock. */
export interface LiveSharedDocument {
  live: Record<string, unknown>;
  /** The fields every language shares. */
  shared: readonly string[];
  views: SharedViews;
  /**
   * Shared fields each language keeps its own copy of, such as a translated
   * component's shared parts: judged here but never merged.
   */
  byHand: ReadonlySet<string>;
}

/**
 * What a publish of every language finds over the shared fields, before it
 * writes or refuses anything. One verdict, read by the publish (which refuses
 * on it) and by its preview (which reports it), so what the preview says the
 * publish does is what the publish does.
 */
export interface SharedVerdict {
  /**
   * Each pending change behind live, keyed by its language, with the shared
   * fields someone else published after it began: the out-of-date change a
   * single publish refuses too, and nothing is merged on its behalf.
   */
  outOfDate: ReadonlyMap<string | null, readonly string[]>;
  /**
   * Shared parts of a component kept per language that a change edited, when
   * more than one language publishes. Each language's promotion writes its
   * own copy of the component, so whichever went last would undo the others'
   * edit, and the edit can't be merged into another language's instances
   * safely. Published one language at a time, the later one is out of date
   * and its editor copies the shared parts by hand.
   */
  unmergeable: readonly string[];
  /** Text an earlier release left in the shared part, where a language waits without its own. */
  leftOver: readonly LeftOverText[];
  /** Shared fields two changes edited whose order history can't prove. */
  unordered: readonly string[];
  /** The fields the publish merges: every shared one but those kept by hand. */
  merged: readonly string[];
  /**
   * The live shared values, each overlaid by the change that edited it last:
   * where two changes edited one field, the one whose edit of THAT field is
   * the later, from its language's version history, whichever language saved
   * anything last.
   */
  state: Record<string, unknown>;
}

/**
 * Judge the pending changes of a publish of every language over the shared
 * fields. Every change that is current began from the live shared values, and
 * each brings only the shared fields it edited itself, measured against its
 * own base. Combining the edits of changes that are all current is not the
 * field-by-field merge an out-of-date change is refused to avoid: no change is
 * behind live, so none of its values reverts another's.
 */
export async function judgeSharedValues(
  tx: TransactionContext,
  ref: VersionRef,
  pending: readonly PendingChange[],
  document: LiveSharedDocument
): Promise<SharedVerdict> {
  const { live, shared, views, byHand } = document;
  const outOfDate = new Map<string | null, readonly string[]>();
  // Kept by part (`part-drafts`), the shared draft is the shared change
  // itself, and each language's change carries the shared draft's values
  // rather than a copy of the live ones it began from, so neither is judged on
  // them. What a language's draft does keep a copy of is a translated
  // component's shared parts (`byHand`): those are judged against the base its
  // draft began from, so a copy another language has since published past is
  // out of date rather than put back.
  const kept = draftsKeptByPart();
  for (const draft of kept
    ? pending.filter(change => change.locale !== SHARED_DRAFT_SLOT)
    : pending) {
    const fields = await outOfDateSharedFields(tx, {
      ref,
      locale: draft.locale,
      shared: sharedFieldsJudged(shared, byHand),
      live,
      pending: snapshotRecord(draft.snapshot),
      views,
    });
    if (fields.length > 0) outOfDate.set(draft.locale, fields);
  }
  // A shared part kept per language is unmergeable only where the changes
  // holding it disagree with each other: each language's copy goes live as
  // that language saved it, so changes that agree leave the same shared part
  // in every copy whichever goes last, and one that edited it alone is the
  // only copy to win.
  const unmergeable =
    pending.length < 2
      ? []
      : [...byHand].filter(name => {
          const holding = pending
            .map(draft => snapshotRecord(draft.snapshot))
            .filter(values => name in values);
          const [first] = holding;
          return (
            first !== undefined &&
            holding.some(
              values => differingFields([name], values, first, views).length > 0
            )
          );
        });
  // A translated component's shared parts are judged above but not merged:
  // each language's component also holds its own translated values, so it
  // goes live as that language saved it.
  const merged = shared.filter(name => !byHand.has(name));
  const { state, unordered } = draftsKeptByPart()
    ? partDraftsSharedState(pending, live, merged)
    : await mergedSharedState(tx, ref, pending, {
        live,
        shared: merged,
      });
  return {
    outOfDate,
    unmergeable,
    leftOver: pending.flatMap(change => change.leftOver ?? []),
    unordered,
    merged,
    state,
  };
}

/**
 * The pending changes as a publish of every language writes them, each
 * carrying the one shared state the publish leaves, or the refusal its verdict
 * calls for. Refused first, naming every field, when any change is out of
 * date; then over shared parts that can't be merged; then over edits whose
 * order history can't prove, which is never decided by a guess. Every change
 * is written with the same shared state, so the order the rows are applied in
 * no longer decides it.
 */
export async function sharedStateForPublish(
  tx: TransactionContext,
  ref: VersionRef,
  pending: readonly PendingChange[],
  document: LiveSharedDocument,
  refuse: RefuseSharedFields
): Promise<PendingChange[]> {
  if (pending.length === 0) return [];
  const verdict = await judgeSharedValues(tx, ref, pending, document);
  const { live } = document;
  if (verdict.leftOver.length > 0) {
    throw await refuse(leftOverRefused(verdict.leftOver, live));
  }
  const stale = new Set([...verdict.outOfDate.values()].flat());
  if (stale.size > 0) throw await refuse({ fields: [...stale], live });
  if (verdict.unmergeable.length > 0) {
    throw await refuse({
      fields: [...verdict.unmergeable],
      live,
      reason: "shared-edits-unmergeable",
    });
  }
  if (verdict.unordered.length > 0) {
    throw await refuse({
      fields: [...verdict.unordered],
      live,
      reason: "shared-edits-unordered",
    });
  }
  return withVerdictState(pending, verdict);
}

/** The refusal of a publish that met left-over text, as every kind of publish hands it on. */
export function leftOverRefused(
  leftOver: readonly LeftOverText[],
  live: Record<string, unknown>
): Parameters<RefuseSharedFields>[0] {
  return {
    fields: [...new Set(leftOver.map(text => text.field))],
    locales: [...new Set(leftOver.map(text => text.locale))],
    live,
    reason: "restored-text-not-placed",
  };
}

/**
 * The pending changes each carrying the one shared state a verdict leaves,
 * as a publish writes them once nothing refuses.
 */
export function withVerdictState(
  pending: readonly PendingChange[],
  verdict: SharedVerdict
): PendingChange[] {
  return pending.map(draft =>
    withSharedState(draft, verdict.merged, verdict.state)
  );
}

/** Shared fields as the caller may read them: the others are counted, never named. */
export interface NamedFields {
  fields: string[];
  hiddenCount?: number;
}

/**
 * What a publish of every language does to one configured language. Exactly
 * one, the first that applies in this order: a pending change behind live
 * refuses the publish; a pending change goes live; a language already live
 * stays as it is; a language with content of its own goes live; and a
 * language with none goes live showing the first language it falls back to
 * that has content, or nothing where fallback is off.
 */
export type LanguageOutcome =
  | ({ locale: string; outcome: "out-of-date" } & NamedFields)
  | { locale: string; outcome: "goes-live-with-pending-change" }
  | { locale: string; outcome: "stays-published" }
  | { locale: string; outcome: "goes-live" }
  | { locale: string; outcome: "shows-fallback"; fallback: string | null };

/**
 * What refuses a publish of every language as a whole, whichever languages it
 * reaches: shared edits that can't be combined or ordered, and a pending
 * change the promotion's own gate refuses, because it edits a field the
 * caller may not write (`pending-change-forbidden`) or the document it would
 * leave is invalid (`pending-change-invalid`).
 */
export type PublishAllBlocker = {
  reason:
    | "restored-text-not-placed"
    | "shared-edits-unmergeable"
    | "shared-edits-unordered"
    | "pending-change-forbidden"
    | "pending-change-invalid";
} & NamedFields;

/** One field a promotion's gate refuses, as its validation refusal lists it. */
export interface PromotionIssue {
  path: string;
  code: string;
}

/**
 * The fields a promotion's gate refusal lists, or undefined for any other
 * error: the gate refuses as a validation error, one issue per field.
 */
export function promotionIssuesOf(
  error: unknown
): PromotionIssue[] | undefined {
  if (!NextlyError.is(error) || error.code !== "VALIDATION_ERROR") {
    return undefined;
  }
  const errors = (error.publicData as { errors?: unknown } | undefined)?.errors;
  if (!Array.isArray(errors)) return undefined;
  const issues = errors.flatMap(issue =>
    issue &&
    typeof issue === "object" &&
    typeof (issue as { path?: unknown }).path === "string"
      ? [
          {
            path: (issue as { path: string }).path,
            code:
              typeof (issue as { code?: unknown }).code === "string"
                ? (issue as { code: string }).code
                : "",
          },
        ]
      : []
  );
  return issues.length > 0 ? issues : undefined;
}

/**
 * The blockers a promotion's gate refusal amounts to, each field named as the
 * caller may read it: those the caller may not write, and those the document
 * would leave invalid. A nested path counts as its top-level field.
 */
export async function promotionBlockers(
  issues: readonly PromotionIssue[],
  name: (
    fields: readonly string[]
  ) => Promise<{ named: string[]; hidden: number }>
): Promise<PublishAllBlocker[]> {
  const fieldsOf = (forbidden: boolean) => [
    ...new Set(
      issues
        .filter(issue => (issue.code === "FORBIDDEN") === forbidden)
        .map(issue => issue.path.split(".")[0] ?? issue.path)
    ),
  ];
  const blockers: PublishAllBlocker[] = [];
  for (const [reason, fields] of [
    ["pending-change-forbidden", fieldsOf(true)],
    ["pending-change-invalid", fieldsOf(false)],
  ] as const) {
    if (fields.length === 0) continue;
    const { named, hidden } = await name(fields);
    blockers.push({
      reason,
      fields: named,
      ...(hidden > 0 ? { hiddenCount: hidden } : {}),
    });
  }
  return blockers;
}

/** A verdict's fields named as the caller may read them. */
export interface NamedVerdict {
  outOfDate: ReadonlyMap<string | null, NamedFields>;
  blockers: PublishAllBlocker[];
}

/**
 * Name a verdict's fields through the caller's field read rules, as a refusal
 * of the publish names them.
 */
export async function nameVerdict(
  verdict: SharedVerdict,
  name: (
    fields: readonly string[]
  ) => Promise<{ named: string[]; hidden: number }>
): Promise<NamedVerdict> {
  const named = async (fields: readonly string[]): Promise<NamedFields> => {
    const { named: readable, hidden } = await name(fields);
    return { fields: readable, ...(hidden > 0 ? { hiddenCount: hidden } : {}) };
  };
  const outOfDate = new Map<string | null, NamedFields>();
  for (const [locale, fields] of verdict.outOfDate) {
    outOfDate.set(locale, await named(fields));
  }
  const blockers: PublishAllBlocker[] = [];
  if (verdict.leftOver.length > 0) {
    const fields = new Set(verdict.leftOver.map(text => text.field));
    blockers.push({
      reason: "restored-text-not-placed",
      ...(await named([...fields])),
    });
  }
  if (verdict.unmergeable.length > 0) {
    blockers.push({
      reason: "shared-edits-unmergeable",
      ...(await named(verdict.unmergeable)),
    });
  }
  if (verdict.unordered.length > 0) {
    blockers.push({
      reason: "shared-edits-unordered",
      ...(await named(verdict.unordered)),
    });
  }
  return { outOfDate, blockers };
}

/**
 * A language's status before a publish of every language: its translation
 * row's, or, for the default language with no row of its own, the document's,
 * which the default language shows. Undefined for any other language with no
 * row: it has never been published. What the outcomes report and what the
 * events record both read this, so the two agree on which language was live.
 */
function languageStatusBefore(
  locale: string,
  args: {
    defaultLocale: string;
    prior: ReadonlyMap<string, string | null>;
    mainStatus: unknown;
  }
): unknown {
  if (args.prior.has(locale)) return args.prior.get(locale);
  return locale === args.defaultLocale ? args.mainStatus : undefined;
}

/**
 * The languages a publish of every language tells, each with its status
 * before: those that go live, and those already live whose pending change
 * goes live, a change that creates the language's translation row included.
 * Each one's status before is read as the outcomes read it. Only languages the
 * app still configures are told: a locale removed from configuration can leave
 * stale translation rows and changes behind, and an event tagged with a
 * locale that normal reads and writes reject would mislead a consumer routing
 * by locale. One answer for every kind of document, so a collection entry and
 * a Single tell one publish to the same languages.
 */
export function languagesTold(args: {
  /** The configured languages; none configured tells every one. */
  configured: ReadonlySet<string>;
  defaultLocale: string;
  /** Each stored translation's status before the publish. */
  prior: ReadonlyMap<string, string | null>;
  /** The languages whose pending change the publish promotes. */
  promoted: ReadonlySet<string>;
  /** The document's own status before the publish, on its main row. */
  mainStatus: unknown;
}): { locale: string; priorStatus: unknown; promoted: boolean }[] {
  return [...new Set([...args.prior.keys(), ...args.promoted])]
    .filter(locale => args.configured.size === 0 || args.configured.has(locale))
    .map(locale => ({
      locale,
      priorStatus: languageStatusBefore(locale, args),
      promoted: args.promoted.has(locale),
    }))
    .filter(
      language => language.priorStatus !== "published" || language.promoted
    );
}

/**
 * Each configured language's outcome, in the order the app configures them.
 *
 * What is kept under no language (a pending change, or its verdict) is the
 * document's, which the default language shows, so it counts there, as the
 * publish counts it. A default language with no translation row of its own is
 * live when the document is.
 */
export function languageOutcomes(args: {
  configured: readonly string[];
  defaultLocale: string;
  /** The languages holding a pending change; null for the document's own. */
  pending: ReadonlySet<string | null>;
  outOfDate: NamedVerdict["outOfDate"];
  /** Each stored translation's status before the publish. */
  prior: ReadonlyMap<string, string | null>;
  /** The document's own status before the publish, on its main row. */
  mainStatus: unknown;
  /** Whether a language has content of its own, as reads judge it. */
  hasOwnContent: (locale: string) => boolean;
  /** The languages a read of a language resolves through, itself first. */
  fallbackChain: (locale: string) => readonly string[];
}): LanguageOutcome[] {
  const own = (locale: string | null) => locale ?? args.defaultLocale;
  const pending = new Set([...args.pending].map(own));
  const outOfDate = new Map<string, NamedFields>();
  for (const [locale, fields] of args.outOfDate) {
    outOfDate.set(own(locale), fields);
  }
  return args.configured.map((locale): LanguageOutcome => {
    const stale = outOfDate.get(locale);
    if (stale) return { locale, outcome: "out-of-date", ...stale };
    if (pending.has(locale)) {
      return { locale, outcome: "goes-live-with-pending-change" };
    }
    const status = languageStatusBefore(locale, args);
    if (status === "published") return { locale, outcome: "stays-published" };
    if (args.hasOwnContent(locale)) return { locale, outcome: "goes-live" };
    const fallback =
      args
        .fallbackChain(locale)
        .find(code => code !== locale && args.hasOwnContent(code)) ?? null;
    return { locale, outcome: "shows-fallback", fallback };
  });
}

/**
 * Each configured language's outcome for a document whose translations are
 * stored in `companion`, read on `tx` before anything is written: the one
 * reading of {@link languageOutcomes} every kind of document gives, so a
 * collection entry and a Single report one publish the same way.
 */
export async function storedLanguageOutcomes(
  tx: TransactionContext,
  args: {
    companion: CompanionSchema;
    localization: SanitizedLocalizationConfig;
    entryId: string;
    /** The pending changes as stored, before their shared values are merged. */
    pending: readonly PendingChange[];
    /** Each stored translation's status before the publish. */
    prior: ReadonlyMap<string, string | null>;
    /** The document's own status before the publish, on its main row. */
    mainStatus: unknown;
    outOfDate: NamedVerdict["outOfDate"];
  }
): Promise<LanguageOutcome[]> {
  const { companion, localization } = args;
  const configured = localization.locales.map(locale => locale.code);
  // Whether each language has content of its own, as the translation
  // overview judges it, so the two never disagree.
  const row: Record<string, unknown> = { id: args.entryId };
  await populateTranslationStatus({
    db: tx.getDrizzle<Parameters<typeof populateTranslationStatus>[0]["db"]>(),
    companionTable: companion.table,
    localizedFields: companion.localizedFields,
    rows: [row],
    locales: configured,
    defaultLocale: localization.defaultLocale,
    hasStatus: companion.hasStatus,
    // A publishable companion is one that is there.
    readiness: "ready",
  });
  const overview = (row._translations ?? {}) as Record<
    string,
    { translated?: boolean } | undefined
  >;
  // Content of its own as the publish leaves it: a language whose pending
  // change goes live has what that change holds, by the overview's rule (a
  // translated value that isn't blank); every other one keeps what it has.
  const pendingContent = new Map(
    args.pending.flatMap(draft => {
      if (draft.locale === null) return [];
      const values = snapshotRecord(draft.snapshot);
      return [
        [
          draft.locale,
          companion.localizedFields.some(f => !isBlank(values[f.name])),
        ] as const,
      ];
    })
  );
  return languageOutcomes({
    configured,
    defaultLocale: localization.defaultLocale,
    pending: new Set(args.pending.map(draft => draft.locale)),
    outOfDate: args.outOfDate,
    prior: args.prior,
    mainStatus: args.mainStatus,
    hasOwnContent: locale =>
      locale === localization.defaultLocale ||
      (pendingContent.get(locale) ?? overview[locale]?.translated === true),
    // The chain a read of the language resolves through, so the language
    // named is the one its readers see.
    fallbackChain: locale =>
      resolveLocaleChain(localization, locale, undefined) ?? [locale],
  });
}

/** One language's edit of a shared field, and when it was made. */
interface SharedEdit extends SharedEditTime {
  value: unknown;
}

/**
 * The live shared values, each overlaid by the change that edited it last,
 * and the fields whose edits history can no longer order.
 */
async function mergedSharedState(
  tx: TransactionContext,
  ref: VersionRef,
  pending: readonly PendingChange[],
  document: { live: Record<string, unknown>; shared: readonly string[] }
): Promise<{ state: Record<string, unknown>; unordered: string[] }> {
  const { live, shared } = document;
  const edits = new Map<string, SharedEdit[]>();
  for (const draft of pending) {
    const values = snapshotRecord(draft.snapshot);
    const edited = await editedSharedFields(tx, {
      ref,
      locale: draft.locale,
      shared,
      pending: values,
    });
    const order = await sharedEditOrder(tx, {
      ref,
      locale: draft.locale,
      fields: edited,
      pending: values,
    });
    for (const name of edited) {
      const time = order.get(name) ?? { after: 0, by: 0 };
      edits.set(name, [
        ...(edits.get(name) ?? []),
        { value: values[name], ...time },
      ]);
    }
  }
  const state: Record<string, unknown> = Object.fromEntries(
    shared.map(name => [name, live[name]])
  );
  const unordered: string[] = [];
  for (const [name, candidates] of edits) {
    const winner = latestEdit(candidates);
    if (winner) state[name] = winner.value;
    else unordered.push(name);
  }
  return { state, unordered };
}

/**
 * The edit history proves later than every edit of another value, or null
 * when none is: two edits whose times overlap can't be ordered.
 */
function latestEdit(edits: readonly SharedEdit[]): SharedEdit | null {
  return (
    edits.find(edit =>
      edits.every(
        other =>
          other === edit ||
          sameSharedValue(other.value, edit.value) ||
          edit.after >= other.by
      )
    ) ?? null
  );
}

/** A pending change carrying the one shared state a publish of every language leaves. */
/**
 * The one shared state a publish of every language leaves, kept by part
 * (`part-drafts`): the live shared values with the shared draft's laid over
 * them. The shared draft is the only change that edits a shared value, so
 * there is no edit to order against another, and none is unordered.
 */
function partDraftsSharedState(
  pending: readonly PendingChange[],
  live: Record<string, unknown>,
  shared: readonly string[]
): { state: Record<string, unknown>; unordered: string[] } {
  const sharedDraft = pending.find(draft => draft.locale === SHARED_DRAFT_SLOT);
  const edited = sharedDraft ? snapshotRecord(sharedDraft.snapshot) : {};
  return {
    state: Object.fromEntries(
      shared.map(name => [name, name in edited ? edited[name] : live[name]])
    ),
    unordered: [],
  };
}

function withSharedState(
  draft: PendingChange,
  shared: readonly string[],
  state: Record<string, unknown>
): PendingChange {
  const values = snapshotRecord(draft.snapshot);
  return {
    ...draft,
    snapshot: {
      ...values,
      ...Object.fromEntries(
        shared.filter(name => name in values).map(name => [name, state[name]])
      ),
    },
  };
}
