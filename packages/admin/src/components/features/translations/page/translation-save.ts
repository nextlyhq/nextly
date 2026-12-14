/**
 * What saving one language of a document sends, of its fields of their own
 * (`nested-text` has those inside containers): the translatable fields the
 * translator changed, and where each came from. Nothing else: a shared field belongs to every language, and a field sent
 * unchanged would be recorded as made again from its source.
 *
 * @module components/features/translations/page/translation-save
 */

import { isFieldTranslated } from "@admin/components/features/entries/translation-meta";
import { sameFieldValue } from "@admin/components/features/versions/same-form-value";
import type { TranslationUnit } from "@admin/services/translationUnits";

import type { TranslationField } from "./translation-fields";

/** The key a save names where its values came from under. */
export const PROVENANCE_KEY = "_provenance";

/** Where a text came from: written in its own language, or translated from another. */
export type ProvenanceClaim =
  | { origin: "original" }
  | {
      origin: "translated";
      sourceLocale: string;
      /** The fingerprint of the source as the translator was shown it. */
      sourceFingerprint: string;
    };

/** What a save says of one text. */
export interface TextClaim {
  /**
   * What names the text in a claim of its own; undefined for one the server
   * does not list, which its field's claim speaks for.
   */
  name: string | undefined;
  /** Undefined where nothing is said: recorded as from the default language. */
  claim: ProvenanceClaim | undefined;
}

/** The fields among `rows` whose value differs from what the form started from. */
export function changedRows(
  rows: readonly TranslationField[],
  values: Readonly<Record<string, unknown>>,
  startedFrom: Readonly<Record<string, unknown>>
): TranslationField[] {
  return rows.filter(
    ({ field, name }) =>
      !sameFieldValue(field.type, values[name], startedFrom[name])
  );
}

/** The body of the save. A cleared field claims nothing: nothing was written. */
export function translationPayload(
  rows: readonly TranslationField[],
  values: Readonly<Record<string, unknown>>,
  startedFrom: Readonly<Record<string, unknown>>,
  claimOf: (path: string) => TextClaim
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const claims: Record<string, ProvenanceClaim> = {};
  for (const { name } of changedRows(rows, values, startedFrom)) {
    // An emptied text field is stored as no value, as the editor stores it.
    const value = values[name] === "" ? null : values[name];
    payload[name] = value;
    const { claim } = claimOf(name);
    if (claim !== undefined && isFieldTranslated(value)) claims[name] = claim;
  }
  return Object.keys(claims).length === 0
    ? payload
    : { ...payload, [PROVENANCE_KEY]: claims };
}

/**
 * Where a text came from, by the source it is shown beside: the text as it was
 * shown, so one changed since is not taken for what it was made from. Nothing is
 * said where the server didn't say its sources: one was being saved, which is no
 * reason to call a translation original. Nor where it lists no text and the
 * page couldn't read the other languages: `pageKnows` says whether it could.
 *
 * Shared by the translation page and the queue's item, which save through the
 * same payload and so must speak of their sources in one voice.
 */
export function claimFrom(
  from: string | undefined,
  unit: TranslationUnit | undefined,
  pageKnows: boolean
): ProvenanceClaim | undefined {
  if (from === undefined) {
    const known = unit === undefined ? pageKnows : unit.sources !== undefined;
    return known ? { origin: "original" } : undefined;
  }
  const source = unit?.sources?.find(({ locale }) => locale === from);
  return source === undefined
    ? undefined
    : {
        origin: "translated",
        sourceLocale: from,
        sourceFingerprint: source.fingerprint,
      };
}
