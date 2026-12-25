/**
 * What a restore as draft says once it is done.
 *
 * @module components/features/versions/restored-notice
 */
import type { FieldConfig } from "nextly/config";

import { fieldLabel, type LabelledField } from "@admin/lib/field-label";

import { placeOf } from "./restore-plan";
import { formFieldsWithin } from "./snapshot-to-form-values";

/** The names a notice lists before it counts the rest. */
const NAMED_AT_MOST = 5;

const isHidden = (field: unknown): boolean =>
  (field as { admin?: { hidden?: boolean } }).admin?.hidden === true;

/**
 * The notice: each field the restore left as the draft has it, by the name the editor shows, and
 * where the draft before it is kept. A field the form hides, or one hidden from the person, is
 * never named.
 */
export function restoredNotice(
  savedAt: string,
  left: readonly string[],
  fields: readonly unknown[] = [],
  withheld: readonly string[] = []
): string {
  const names = formFieldsWithin(fields as FieldConfig[])
    .filter(
      ({ field, within }) =>
        left.includes(field.name) &&
        !withheld.includes(field.name) &&
        ![...within, field].some(isHidden)
    )
    .map(({ field, within }) =>
      [...placeOf(within), fieldLabel(field as LabelledField)].join(" › ")
    );
  if (names.length === 0) {
    return `Restored as draft from ${savedAt}. Your previous draft is in History as "Before restore".`;
  }
  const more = names.length - NAMED_AT_MOST;
  const said =
    more > 0 ? [...names.slice(0, NAMED_AT_MOST), `${more} more`] : names;
  const list = new Intl.ListFormat("en", { type: "conjunction" }).format(said);
  const stay =
    names.length === 1
      ? "it stays as it is now, with everything in it"
      : "they stay as they are now, with everything in them";
  return `Restored as draft from ${savedAt} as far as possible. This restore couldn't bring back ${list} completely, so ${stay}. If this changed your draft, the one before is in History as "Before restore".`;
}
