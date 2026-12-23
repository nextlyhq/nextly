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
import { addressableFields } from "../../shared/addressable-fields";
import { toSnakeCase } from "../../shared/lib/case-conversion";
import { isJsonFieldType } from "../collections/services/collection-utils";
import { isFieldLocalized } from "../i18n/classify-fields";
import {
  type SharedStructureShape,
  sameStructure,
  splitSharedStructure,
} from "../i18n/shared-structure";

import { isDraftSplitEligible } from "./draft-split-eligibility";
import type { ComponentSchemas } from "./restore-snapshot";
import { workingDraftLocale } from "./working-draft-locale";

export interface DraftHoldInput {
  collectionHasStatus: boolean;
  draftsVersioningEnabled: boolean;
  documentLocalized: boolean;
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
    const key =
      field.name in record ? field.name : column in record ? column : undefined;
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
 * Of the fields a document's comparison names shared (`sharedComparison`), those a save's change
 * to is a change to the shared part: never the document's status, which a publish moves and is
 * judged as a publish, nor a password, which is kept as a hash.
 */
export function comparedSharedFields(
  shared: readonly string[],
  fields: readonly unknown[]
): string[] {
  const passwords = new Set(
    addressableFields(fields).flatMap(field => {
      const { name, type } = field as { name?: unknown; type?: unknown };
      return type === "password" && typeof name === "string" ? [name] : [];
    })
  );
  return shared.filter(name => name !== "status" && !passwords.has(name));
}

/**
 * Whether a save setting the keys `touched` can change a shared value at all: it sets a field that
 * is not translated, or a field group, which holds shared instances whatever it translates. A save
 * of translated values alone cannot, and is judged without reading the live document.
 */
export function mayChangeShared(
  fields: readonly unknown[],
  touched: ReadonlySet<string>
): boolean {
  return addressableFields(fields).some(field => {
    const { name, type } = field as { name?: unknown; type?: unknown };
    if (typeof name !== "string" || typeof type !== "string") return false;
    if (!touched.has(name) || name === "status" || type === "password") {
      return false;
    }
    return (
      isFieldGroupField(field as Parameters<typeof isFieldGroupField>[0]) ||
      !isFieldLocalized(field as Parameters<typeof isFieldLocalized>[0], true)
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
    if (shape === undefined || !(ref.name in intended)) return [];
    if (names !== undefined && !names.has(ref.name)) return [];
    const after = splitSharedStructure(intended[ref.name], shape).structure;
    const before = splitSharedStructure(live[ref.name], shape).structure;
    return sameStructure(after, before) ? [] : [ref.name];
  });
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
  return { hold, draftLocale, eligible };
}
