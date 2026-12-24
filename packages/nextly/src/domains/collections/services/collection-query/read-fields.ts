/**
 * Which fields a read addresses and may show: a collection's fields, the columns a
 * translation condition reads, hidden columns, each field's trust, and who is reading.
 */

import type { SQLWrapper } from "drizzle-orm";

import type {
  RichTextOutputFormat,
  RichTextStyles,
} from "@nextly/lib/rich-text-html";
import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import type { CompanionSchema } from "../../../../services/collection-file-manager";
import type { TrustBound } from "../../../../services/collections/trust-grant";
import { addressableFields } from "../../../../shared/addressable-fields";
import { hiddenColumnMatcher } from "../../../../shared/lib/password-fields";
import type { UserContext } from "../collection-types";

/**
 * A collection's declared top-level fields.
 *
 * The stored record carries them under `schemaDefinition.fields` for a
 * Builder collection and `fields` for a code-first one. Read through one
 * function because the draft-overlay decision and the read assembly both need
 * them, and a second copy of this fallback would be a second place for the two
 * to disagree about what the collection declares.
 */
/**
 * A collection's fields as they are ADDRESSED on this table, with unnamed
 * presentational containers flattened into the level they sit in.
 *
 * Deliberately not `collectionFieldsFor`, which answers a different question:
 * the top-level declarations, which is what the draft overlay and the filter
 * assembly need. A field nested in an unnamed group gets a column at THIS
 * level, so the runtime schema has it and the widget source advertises it,
 * while the top-level array never mentions it. Judging a group key from the
 * top-level array therefore found no declaration for a column that exists --
 * leaving a date field refused as storing no date, and a decimal grouped
 * without the scale its author declared.
 *
 * Uses the shared walk rather than a second traversal, at its default setting,
 * which treats every unnamed container as transparent. That is what core's own
 * callers use and is a superset of the narrower view the source builder takes,
 * so a column that exists always has a declaration here.
 *
 * NOT COVERED BY A TEST IN THIS SUITE, stated rather than left to look
 * covered. An unnamed container is a REGISTRY shape: the code-first config
 * refuses a field without a name (FIELD_NAME_REQUIRED), so `defineCollection`
 * cannot build the case and the harness these tests use builds collections
 * that way. Reverting this call to `collectionFieldsFor` fails nothing here.
 * What IS pinned is the other half of the mismatch --
 * `collection-sources.test.ts` proves the source publishes such a field as a
 * top-level date, so a guard reading the top-level array refuses something the
 * source advertised.
 */
export function addressedFieldsFor(collection: unknown): FieldDefinition[] {
  return addressableFields(
    collectionFieldsFor(collection)
  ) as unknown as FieldDefinition[];
}

export function collectionFieldsFor(collection: unknown): FieldDefinition[] {
  const record = collection as Record<string, unknown>;
  const schemaDefinition = record.schemaDefinition as
    | Record<string, unknown>
    | undefined;
  return (schemaDefinition?.fields || record.fields || []) as FieldDefinition[];
}

/**
 * Whether a component path names a hidden contributed column of `tableName`:
 * the whole path, which is the column the component predicate emits, or its
 * first segment, the column a deeper path is read out of.
 */
export function namesHiddenColumn(tableName: string, path: string): boolean {
  const isHidden = hiddenColumnMatcher(tableName);
  return isHidden(path) || isHidden(path.split(".")[0]);
}

/**
 * The companion table a translation condition reads: its name, the main table's id
 * column it joins on, every localized column, and the ones among them that are not text.
 */
export function translationConditionColumns(
  companion: CompanionSchema,
  mainIdColumn: unknown
) {
  return {
    companionTableName: companion.companionTableName,
    mainIdColumn,
    localizedColumns: companion.localizedFields.map(f => f.column),
    // A number, date or JSON column is non-blank when not null: compared
    // with an empty string, PostgreSQL refuses the filter.
    nonTextColumns: companion.localizedFields
      .filter(f => f.nonText)
      .map(f => f.column),
  };
}

/**
 * Whether this read is trusted for FIELD contents, which is not the same as
 * being trusted for rows.
 *
 * `overrideAccess` grants both, and a caller may deliberately hand the field
 * half back with `enforceFieldAccess` — a preview link reads a never-published
 * row as trusted while still hiding fields its recipient may not see. The
 * filter, sort and search guards all protect field CONTENTS, so every one of
 * them must follow the field decision rather than the row one. Asked in a
 * single place because three callers agreeing today is not three callers that
 * stay agreed.
 */
export function fieldTrustOf(params: {
  overrideAccess?: boolean;
  enforceFieldAccess?: boolean;
}): boolean {
  return params.overrideAccess === true && params.enforceFieldAccess !== true;
}

/**
 * A Drizzle table as this service reads it: columns addressed by name.
 *
 * Narrower than `any` on purpose. The helpers below index this to build
 * conditions, so `any` would drop checking from every one of those lookups and
 * from the values handed to the query builder — which is what the repository
 * prohibits rather than the dynamism itself. The value is genuinely dynamic
 * (the table is built from user schema at runtime) and genuinely a column map,
 * and this says exactly that.
 */
export type DynamicSchema = Record<string, SQLWrapper | undefined>;

/**
 * What a read's caller asked of the response pipeline: who is reading, how far
 * that reader is trusted, and how the result is shaped. A listing and a read by
 * id hand `finalizeReadRows` the same facts, so they are named once here.
 */
export function readCallerOf(params: {
  user?: UserContext;
  fieldAccessUser?: UserContext;
  overrideAccess?: boolean;
  enforceFieldAccess?: boolean;
  trusted?: TrustBound;
  authenticatedScope?: AuthenticatedScope;
  select?: Record<string, boolean>;
  richTextFormat?: RichTextOutputFormat;
  richTextStyles?: RichTextStyles;
  locale?: string;
}) {
  return {
    user: params.user,
    fieldAccessUser: params.fieldAccessUser,
    overrideAccess: params.overrideAccess,
    enforceFieldAccess: params.enforceFieldAccess,
    trusted: params.trusted,
    authenticatedScope: params.authenticatedScope,
    select: params.select,
    richTextFormat: params.richTextFormat,
    richTextStyles: params.richTextStyles,
    locale: params.locale,
  };
}
