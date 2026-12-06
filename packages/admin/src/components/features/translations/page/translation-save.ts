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
