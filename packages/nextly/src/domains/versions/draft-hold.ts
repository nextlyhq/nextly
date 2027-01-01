/**
 * Whether one write holds its edit as a working draft, and under which key.
 *
 * Pure and exported so the rule can be tested directly. It composes the two
 * questions that were already separate — is this document eligible for the
 * split, and which locale keys its draft — into the single answer every write
 * path needs, so no caller can arrive at "hold" without also arriving at a key.
 *
 * Holding without a key is the failure this shape makes unrepresentable. A
 * draft written under a slot no later read looks in is lost in the worst
 * possible way: the author is told the save succeeded.
 *
 * @module domains/versions/draft-hold
 */

import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import { NextlyError } from "../../errors/nextly-error";
import { isPublicState } from "../../lib/content-states";
import { addressableFields } from "../../shared/addressable-fields";
import { toSnakeCase } from "../../shared/lib/case-conversion";
import { isJsonFieldType } from "../collections/services/collection-utils";
import {
  languageIsLive,
  type LanguageStatuses,
} from "../i18n/runtime/language-lifecycle";
import {
  type SharedStructureShape,
  sameStructure,
  splitSharedStructure,
} from "../i18n/shared-structure";

import { isDraftSplitEligible } from "./draft-split-eligibility";
import { hasLifecycle } from "./recorded-status";
import type { ComponentSchemas } from "./restore-snapshot";
import { differingFields, type SharedViews } from "./shared-publish-base";
import { workingDraftLocale } from "./working-draft-locale";

export interface DraftHoldInput {
  collectionHasStatus: boolean;
  draftsVersioningEnabled: boolean;
  documentLocalized: boolean;
  /**
   * Whether the document keeps any of its content per language (`keepsContentPerLanguage`), the
   * answer the rules' language reads: a document not marked translated that keeps a value per
   * language shows its shared values in every language too. Read as `documentLocalized` where a
   * caller does not say.
   */
  keepsContentPerLanguage?: boolean;
  /**
   * Whether the site has one language alone (`hasOneLanguage`), so no other language shows a
   * shared value. Read as no where a caller does not say.
   */
  oneLanguage?: boolean;
  fields: FieldConfig[];
  componentSchemas: ComponentSchemas | null;
  /** The entity's kind, for the eligibility rule only a Single applies. */
  entityKind?: "collection" | "single";
  /** The status this write names, if any. A write that names one is not held. */
  namedStatus: unknown;
  /** The committed status of the row being written. */
  liveStatus: unknown;
  /**
   * Whether this write changes a shared value while some language of the document is live: every
   * live language shows that value, so the write holds it, named status or not, unless it publishes
   * (a publish of a language carrying a shared change is judged as one of the shared part too).
   */
  changesLiveShared?: boolean;
  /**
   * Whether the language this write is for already holds a working draft: a save that does not
   * publish goes on into it, so what it holds is never left behind the language's own row, where
   * a read of the draft would hide the save and a publish of it would undo it.
   */
  continuesHeldDraft?: boolean;
  /**
   * The locale this write is for. A surface with no locale concept passes
   * nothing, which is what makes it decline a localized document rather than
   * key one under the wrong slot.
   */
  requestLocale?: string | null;
  /**
   * The app's default locale, for a request that named none.
   *
   * A write that names no locale still lands somewhere — the default language —
   * so its pending change has to key there too. Without this, a localized
   * document edited without an explicit locale is refused a hold and its edit
   * goes live, which is the opposite of what the caller asked for.
   */
  defaultLocale?: string | null;
}

export interface DraftHoldDecision {
  hold: boolean;
  draftLocale: string | null;
  /**
   * Whether the document may have a working draft at all. A publish promotes a
   * stored draft only while this holds: one left from before the schema made
   * the document ineligible is hidden from every read, so promoting it would
   * write values the publisher never saw.
   */
  eligible: boolean;
  /**
   * Whether the write is refused: it changes a shared value while a language is live, which waits
   * for a publish of the shared part, and the document can keep no pending change to wait in.
   * Refused rather than written live, wherever a publish could take the change instead.
   */
  refusesSharedEdit: boolean;
  /**
   * Whether a shared value this write changes is the written language's alone to judge: the site
   * has one language, and the document can keep no pending change. Such a save is live at once, as
   * a save of its text is, and `update` allows it: it is neither refused nor asked as a publish of
   * the shared part. A document that can hold a draft is never answered so.
   */
  sharedEditIsItsOwn: boolean;
}

/**
 * What a write that changes a shared value does while the document is live in some language:
 * nothing, where no language is live to show it (`"none"`); hold it until a publish that includes
 * the shared part (`"hold"`, `DraftHoldInput.changesLiveShared`); or refuse it (`"refuse"`), where
 * the write takes its own language down while another language stays live.
 */
export type SharedEditWhileLive = "none" | "hold" | "refuse";

/**
 * The refusal of a write that takes its own language down and changes a shared value another live
 * language shows: held whole, the language would stay live, and written in place, the shared value
 * would go live in every other language. Taken down on its own first, the language's next save
 * holds the shared change as any other does.
 */
export function sharedEditTakingLanguageDownRefusal(
  logContext: Record<string, unknown>
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "This save unpublishes its language and also changes a shared field, which the other live languages show. Save it in two steps: unpublish the language on its own first, then save the shared change, which waits for a publish that includes the shared part.",
    logContext: { reason: "shared-edit-taking-language-down", ...logContext },
  });
}

/**
 * A write's values, or a stored row's, for `fields`, keyed by field name and read in one shape:
 * each value under its field name or else its column name (spelled as the write spells it, as a
 * row or a Single's payload carries it), a JSON-backed one decoded where it arrives as text. So one value compares
 * equal whichever path wrote or read it, and a shared value a write leaves as it was is never
 * counted as changed. A field the record does not carry is left out.
 */
export function inFieldShape(
  fields: readonly { name: string; json: boolean }[],
  record: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const shaped: Record<string, unknown> = {};
  for (const field of fields) {
    // Spelled as the write spells a column (`toSnakeCase`), so every name shape matches.
    const column = toSnakeCase(field.name);
    // Its own keys only: a name an object inherits, such as `constructor`, is no value it holds.
    const key = Object.hasOwn(record, field.name)
      ? field.name
      : Object.hasOwn(record, column)
        ? column
        : undefined;
    if (key === undefined) continue;
    const value = record[key];
    shaped[field.name] =
      field.json && typeof value === "string" ? decodedJson(value) : value;
  }
  return shaped;
}

/** Each named field of `fields`, and whether its value is kept as JSON, for `inFieldShape`. */
export function namedFieldShapes(
  fields: readonly unknown[]
): { name: string; json: boolean }[] {
  // A group with no name stores its fields at this level: each is named here.
  return addressableFields(fields).flatMap(field => {
    const { name, type } = field as { name?: unknown; type?: unknown };
    return typeof name === "string" && typeof type === "string"
      ? [
          {
            name,
            json: isJsonFieldType(
              type,
              field as { hasMany?: boolean; relationTo?: unknown }
            ),
          },
        ]
      : [];
  });
}

/**
 * Whether `name` is the lifecycle's status, which a publish moves and is judged as a publish: only
 * on an entity with Draft/Published (`hasLifecycle`). Without one, a field named `status` is a
 * value of the document's own, shared or translated as the storage keeps it.
 */
function isLifecycleStatusField(name: string, entity: unknown): boolean {
  return name === "status" && hasLifecycle(entity);
}

/**
 * Of the fields a document's comparison names shared (`sharedComparison`), those a save's change
 * to is a change to the shared part: never the lifecycle's status (`isLifecycleStatusField`), which a
 * publish moves and is judged as a publish, nor a password, which is kept as a hash. `entity` is
 * the collection's or Single's record.
 */
export function comparedSharedFields(
  shared: readonly string[],
  fields: readonly unknown[],
  entity: unknown
): string[] {
  const passwords = new Set(
    addressableFields(fields).flatMap(field => {
      const { name, type } = field as { name?: unknown; type?: unknown };
      return type === "password" && typeof name === "string" ? [name] : [];
    })
  );
  return shared.filter(
    name => !isLifecycleStatusField(name, entity) && !passwords.has(name)
  );
}

/**
 * Whether a save setting the keys `touched` can change a shared value at all: it sets a field the
 * storage does not keep translated whole, or a field group, which holds shared instances whatever
 * it translates. A save of translated values alone cannot, and is judged without reading the live
 * document. `translatedWhole` is the storage's answer (`translatedAsStored(...).whole`), so a field
 * stored on the shared row is never taken for a translated one by what it declares: one laid out in
 * a group with no name, or a relation kept in a junction marked translated. The lifecycle's status
 * is never one (`isLifecycleStatusField`); `entity` is the collection's or Single's record.
 */
export function mayChangeShared(
  fields: readonly unknown[],
  touched: ReadonlySet<string>,
  translatedWhole: ReadonlySet<string>,
  entity: unknown
): boolean {
  return addressableFields(fields).some(field => {
    const { name, type } = field as { name?: unknown; type?: unknown };
    if (typeof name !== "string" || typeof type !== "string") return false;
    if (
      !touched.has(name) ||
      isLifecycleStatusField(name, entity) ||
      type === "password"
    ) {
      return false;
    }
    return (
      isFieldGroupField(field as Parameters<typeof isFieldGroupField>[0]) ||
      !translatedWhole.has(name)
    );
  });
}

/**
 * The structured containers whose shared part `intended` changes against `live`: a group or
 * repeater keeping one structure in every language with translations inside
 * (`LocalizedFieldRef.sharedStructure`). Its rows, their order and its shared values are every
 * language's; only its text is the written language's. Of `names` only, where given.
 */
export function structuredSharesChanged(
  refs: readonly { name: string; sharedStructure?: SharedStructureShape }[],
  intended: Readonly<Record<string, unknown>>,
  live: Readonly<Record<string, unknown>>,
  names?: ReadonlySet<string>
): string[] {
  return refs.flatMap(ref => {
    const shape = ref.sharedStructure;
    if (shape === undefined || !Object.hasOwn(intended, ref.name)) return [];
    if (names !== undefined && !names.has(ref.name)) return [];
    const after = splitSharedStructure(intended[ref.name], shape).structure;
    const before = splitSharedStructure(live[ref.name], shape).structure;
    return sameStructure(after, before) ? [] : [ref.name];
  });
}

/**
 * The shared fields a language's change kept whole edits against the live document, as a publish
 * of it writes them: each shared field it holds compared through its view (`differingFields`), and
 * each structured container by its shared structure alone, whose text is the language's. One
 * judgement for an entry and a Single, each reading its own live document (`comparison`).
 */
export function wholeChangeSharedEdits(args: {
  /** The live document, its shared fields and the view each is compared through. */
  comparison: {
    shared: readonly string[];
    views: SharedViews;
    live: Readonly<Record<string, unknown>>;
  };
  fields: readonly unknown[];
  /** The translations table's fields, each container's shape read with its components. */
  refs: readonly { name: string; sharedStructure?: SharedStructureShape }[];
  /** The language's change, holding the whole document. */
  change: Readonly<Record<string, unknown>>;
  /** The collection's or Single's record, which says whether `status` is the lifecycle's. */
  entity: unknown;
}): string[] {
  const { comparison, change } = args;
  return [
    ...differingFields(
      comparedSharedFields(comparison.shared, args.fields, args.entity).filter(
        name => Object.hasOwn(change, name)
      ),
      change,
      comparison.live,
      comparison.views
    ),
    ...structuredSharesChanged(args.refs, change, comparison.live),
  ];
}

/** A JSON value stored as text, decoded; text that is not JSON as it is. */
function decodedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Decide whether this write holds its edit, and under which locale key. */
export function resolveDraftHold(input: DraftHoldInput): DraftHoldDecision {
  const draftLocale = workingDraftLocale({
    documentLocalized: input.documentLocalized,
    requestLocale: input.requestLocale,
    defaultLocale: input.defaultLocale,
  });
  const eligible = isDraftSplitEligible({
    collectionHasStatus: input.collectionHasStatus,
    draftsVersioningEnabled: input.draftsVersioningEnabled,
    fields: input.fields,
    componentSchemas: input.componentSchemas,
    entityKind: input.entityKind,
    documentLocalized: input.documentLocalized,
  });
  const holdsEdit =
    input.namedStatus === undefined && input.liveStatus === "published";
  const holdsShared =
    input.changesLiveShared === true && input.namedStatus !== "published";
  const holdsPending =
    input.continuesHeldDraft === true && input.namedStatus !== "published";
  const hold =
    eligible &&
    (holdsEdit || holdsShared || holdsPending) &&
    // A localized document whose locale this write cannot name is not held.
    !(input.documentLocalized && draftLocale === null);
  // Only where the document has a lifecycle: without one no publish could take the change, and
  // every save is the document as it stands.
  const sharedEditIsItsOwn = input.oneLanguage === true && !eligible;
  const refusesSharedEdit =
    holdsShared &&
    !eligible &&
    !sharedEditIsItsOwn &&
    input.collectionHasStatus &&
    (input.keepsContentPerLanguage ?? input.documentLocalized);
  return { hold, draftLocale, eligible, refusesSharedEdit, sharedEditIsItsOwn };
}

/**
 * The refusal of a save that changes a shared value while a language is live, on a document that
 * can keep no pending change for it to wait in (`DraftHoldDecision.refusesSharedEdit`): written in
 * place, the value would go live in every language. Says what to do instead.
 */
export function sharedEditCannotWaitRefusal(
  logContext: Record<string, unknown>
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "This save changes a shared field while a language is published, and this document can't keep a pending change for it. Publish the change instead, which needs someone allowed to publish every language, or make it while no language is published.",
    logContext: { reason: "shared-edit-cannot-wait", ...logContext },
  });
}

/** What a save is about to write, once its last hook has run and its row is locked. */
export interface SaveAboutToWrite {
  /** Whether it is held as a working draft (`resolveDraftHold`). */
  hold: boolean;
  /** Whether the collection or Single has Draft/Published. */
  hasLifecycle: boolean;
  /**
   * The statuses that say whether the language written is live before the save. None for a create,
   * which writes over nothing.
   */
  before?: LanguageStatuses;
  /** The status it writes, or undefined where it names none. */
  writtenStatus: unknown;
  /** Whether it changes a value that a live language shows (`DraftHoldInput.changesLiveShared`). */
  changesLiveShared: boolean;
}

/**
 * Whether a save changes what visitors see: it is not held, and it writes over what is live
 * (`languageIsLive`), puts something live, or changes a shared value another live language shows.
 * Without Draft/Published every save does.
 */
export function savesLive(save: SaveAboutToWrite): boolean {
  if (save.hold) return false;
  return (
    !save.hasLifecycle ||
    save.changesLiveShared ||
    (save.before !== undefined && languageIsLive(save.before)) ||
    (typeof save.writtenStatus === "string" &&
      isPublicState(save.writtenStatus))
  );
}

/**
 * The status the row is stored with, of what a save's last hook left: a key that names the status
 * column under another spelling (`Status`) is stored there too, so where any of them is public, that.
 */
export function statusToStore(
  data: Readonly<Record<string, unknown>>
): unknown {
  const named = Object.entries(data)
    .filter(
      ([key, value]) => value !== undefined && toSnakeCase(key) === "status"
    )
    .map(([, value]) => value);
  return (
    named.find(value => typeof value === "string" && isPublicState(value)) ??
    named.at(-1)
  );
}

/** Refuse a save that may only leave a draft where it would change what visitors see. */
export function refuseSaveGoingLive(
  save: SaveAboutToWrite,
  logContext: Record<string, unknown>
): void {
  if (!savesLive(save)) return;
  throw NextlyError.conflict({
    reason: "state",
    message: save.hasLifecycle
      ? "This would change what visitors see, and only a draft can be saved here. Nothing was saved."
      : "Nothing can be saved here as a draft: Draft/Published is off, so visitors would see the change at once. Nothing was saved.",
    data: { draftRefusal: "would-go-live" },
    logContext: { reason: "save-would-go-live", ...logContext },
  });
}
